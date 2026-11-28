import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findExecutable,
  programPath,
  refuseCurrentFolderSearch,
  spawnProgram,
} from "../src/config/executables.js";
import { makeRunner } from "../src/install/claude-code.js";
import { cleanup, tmpDir } from "./helpers.js";
import { plantedProject } from "./planted.js";

/**
 * A program the brain starts is never taken from the folder it runs in or from the project being
 * read. The planted "git.exe" here is a copy of this Node: harmless, and it leaves a marker file
 * when it runs.
 */

const windows = process.platform === "win32";
const VAR = "NoDefaultCurrentDirectoryInExePath";

afterEach(() => {
  vi.unstubAllEnvs();
  cleanup();
});

function place(dir: string, name: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, "x");
  fs.chmodSync(file, 0o755);
  return file;
}

describe("finding a program on PATH", () => {
  const name = windows ? "tool.exe" : "tool";

  it("skips relative entries and anything inside the untrusted folder", () => {
    const root = tmpDir("pb-exe-root-");
    const good = tmpDir("pb-exe-good-");
    place(root, name);
    place(path.join(root, "bin"), name);
    const wanted = place(good, name);
    const entries = [".", "", "bin", root, path.join(root, "bin"), good];
    const env = { PATH: entries.join(path.delimiter) };
    expect(findExecutable("tool", { env, untrusted: [root] })).toBe(wanted);
    const only = { PATH: entries.slice(0, -1).join(path.delimiter) };
    expect(findExecutable("tool", { env: only, untrusted: [root] })).toBeNull();
  });

  it("treats a folder inside the root whose name starts with two dots as inside it", () => {
    const root = tmpDir("pb-exe-root-");
    const tools = path.join(root, "..tools");
    place(tools, name);
    place(path.join(tools, "bin"), name);
    for (const entry of [tools, path.join(tools, "bin")]) {
      const env = { PATH: entry };
      expect(findExecutable("tool", { env, untrusted: [root] }), entry).toBeNull();
    }
    // A neighbour of the root is outside it.
    const beside = `${root}..beside`;
    const wanted = place(beside, name);
    try {
      expect(findExecutable("tool", { env: { PATH: beside }, untrusted: [root] })).toBe(wanted);
    } finally {
      fs.rmSync(beside, { recursive: true, force: true });
    }
  });

  it("takes a program from a folder under the one it runs in, as a home's .local/bin", () => {
    const home = tmpDir("pb-exe-home-");
    const wanted = place(path.join(home, ".local", "bin"), name);
    const env = { PATH: path.join(home, ".local", "bin") };
    expect(programPath(name, { env, cwd: home })).toBe(wanted);
  });

  it("keeps an absolute program and resolves a bare one, never from the current folder", () => {
    const here = tmpDir("pb-exe-cwd-");
    const good = tmpDir("pb-exe-good-");
    place(here, name);
    const wanted = place(good, name);
    const env = { PATH: [here, good].join(path.delimiter) };
    expect(programPath(wanted, { env, cwd: here })).toBe(wanted);
    expect(programPath(name, { env, cwd: here })).toBe(wanted);
    expect(programPath("missing-tool", { env, cwd: here })).toBeNull();
    expect(programPath("sub/tool", { env, cwd: here })).toBeNull();
  });
});

describe("the command runner's own spawn", () => {
  /** A runnable "claude" in `dir`: a copy of this Node on Windows, a script elsewhere. */
  function claudeIn(dir: string): void {
    fs.mkdirSync(dir, { recursive: true });
    if (windows) fs.copyFileSync(process.execPath, path.join(dir, "claude.exe"));
    else {
      fs.writeFileSync(
        path.join(dir, "claude"),
        `#!/bin/sh
echo ${process.version}
`,
      );
      fs.chmodSync(path.join(dir, "claude"), 0o755);
    }
  }
  const run = makeRunner({
    spawn: spawnProgram,
    killTree: () => undefined,
    platform: process.platform,
    comSpec: process.env["ComSpec"],
  });
  /** PATH holding only `dir`, under whatever name this system gives it. */
  const onlyOnPath = (dir: string) => {
    for (const key of Object.keys(process.env)) {
      if (key.toUpperCase() === "PATH") vi.stubEnv(key, dir);
    }
  };

  it("finds a bare claude under the home it runs in", async () => {
    const home = tmpDir("pb-exe-home-");
    const bin = path.join(home, ".local", "bin");
    claudeIn(bin);
    onlyOnPath(bin);
    const result = await run("claude", ["--version"], { timeoutMs: 30_000, cwd: home });
    expect(result.error).toBeUndefined();
    expect(result.stdout.trim()).toBe(process.version);
  }, 60_000);

  it("never runs one lying in the folder itself", async () => {
    const home = tmpDir("pb-exe-home-");
    claudeIn(home);
    onlyOnPath(home);
    const result = await run("claude", ["--version"], { timeoutMs: 30_000, cwd: home });
    expect(result.code).toBeNull();
    expect(result.error).toMatch(/not found/);
  }, 60_000);
});

describe.runIf(windows)("a git.exe planted in the current folder", () => {
  it("is not run by a bare spawn once the process refuses current-folder search", () => {
    const p = plantedProject();
    vi.stubEnv(VAR, undefined);
    const env = { ...process.env, NODE_OPTIONS: p.nodeOptions };
    const bare = (extra: Record<string, string> = {}) => {
      fs.rmSync(p.marker, { force: true });
      const run = spawnSync("git", ["-e", "0"], { cwd: p.root, env: { ...env, ...extra } });
      return { planted: fs.existsSync(p.marker), run };
    };
    // The platform fact the fix rests on: setting it only for the child changes nothing.
    expect(bare({ [VAR]: "1" }).planted).toBe(true);
    refuseCurrentFolderSearch();
    expect(bare().planted).toBe(false);
  }, 60_000);
});
