import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { allowlistDir, allowlistFile } from "../src/config/allowlist.js";
import { spoolPaths } from "../src/observer/spool-files.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// The shells stop at the source: with capture off, the brain disabled or a root removed, the roots
// file the shell blocks read is emptied without opening the store.

afterEach(cleanup);

function setup(w: LearningWorld, roots: string[]) {
  const dir = allowlistDir(w.home);
  const paths = spoolPaths(dir);
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.writeFileSync(
    allowlistFile(dir),
    JSON.stringify({ version: 1, roots, observe: { shell: true, transcripts: true } }),
  );
  fs.writeFileSync(paths.roots, `${roots.join("\n")}\n`);
  return paths;
}

function cli(w: LearningWorld) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    readStdin: () => Promise.resolve("{}"),
    startMcp: () => Promise.resolve(),
    env: { PROJECT_BRAIN_HOME: w.storeDir },
    cwd: w.shop,
    moduleDir: tmpDir("pb-module-"),
    bundlePath: path.join(w.storeDir, "brain.mjs"),
    home: w.home,
    appData: w.home,
    confirm: () => Promise.resolve(true),
    interactive: true,
    now: w.clock,
  };
  return { io, out, err };
}

describe("the shells stop at the source", () => {
  it("capture off empties the roots file", () => {
    const w = learningWorld();
    const paths = setup(w, [w.shop]);
    const off = w.with({ env: { PROJECT_BRAIN_CAPTURE: "off" } });
    off.ingestShell();
    expect(fs.readFileSync(paths.roots, "utf8")).toBe("");
  });

  it("a disabled brain empties the roots file", () => {
    const w = learningWorld();
    const paths = setup(w, [w.shop]);
    const disabled = w.with({ env: { PROJECT_BRAIN_DISABLED: "1" } });
    expect(() => disabled.ingestShell()).toThrow();
    expect(fs.readFileSync(paths.roots, "utf8")).toBe("");
  });

  it("an enabled brain leaves the roots in place", () => {
    const w = learningWorld();
    const paths = setup(w, [w.shop]);
    w.service.ingestShell();
    expect(fs.readFileSync(paths.roots, "utf8")).toContain(w.shop);
  });

  it("allowlist show still answers when the roots file cannot be written", async () => {
    const w = learningWorld();
    const paths = setup(w, [w.shop]);
    fs.rmSync(paths.roots);
    fs.mkdirSync(paths.roots);
    const a = cli(w);
    expect(await runCli(["allowlist", "show"], a.io)).toBe(0);
    expect(a.out.join("")).toContain(w.shop);
    const b = cli(w);
    expect(await runCli(["allowlist", "check", w.shop], b.io)).toBe(0);
  });

  it("removing a root from the allowlist is carried to the roots file by allowlist show and check", async () => {
    const w = learningWorld();
    const paths = setup(w, [w.shop, w.depot]);
    fs.writeFileSync(
      allowlistFile(allowlistDir(w.home)),
      JSON.stringify({ version: 1, roots: [w.shop], observe: { shell: true, transcripts: true } }),
    );
    const a = cli(w);
    expect(await runCli(["allowlist", "show"], a.io)).toBe(0);
    const text = fs.readFileSync(paths.roots, "utf8");
    expect(text).toContain(w.shop);
    expect(text).not.toContain(w.depot);
    fs.writeFileSync(
      allowlistFile(allowlistDir(w.home)),
      JSON.stringify({ version: 1, roots: [], observe: { shell: true, transcripts: true } }),
    );
    const b = cli(w);
    await runCli(["allowlist", "check", w.shop], b.io);
    expect(fs.readFileSync(paths.roots, "utf8")).toBe("");
  });
});
