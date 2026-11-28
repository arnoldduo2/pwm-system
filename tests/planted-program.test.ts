import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listCandidates } from "../src/artifacts/memory-files.js";
import { createBrainService } from "../src/service/brain-service.js";
import { plantedProject } from "./planted.js";
import { cleanup, repoRoot, tmpDir } from "./helpers.js";

/** A program the brain starts is never taken from the project it is reading. */

const windows = process.platform === "win32";
const VAR = "NoDefaultCurrentDirectoryInExePath";

afterEach(() => {
  vi.unstubAllEnvs();
  cleanup();
});

describe.runIf(windows)("a git.exe planted in a project root", () => {
  it("is not run when the project's files are listed, even without the system setting", () => {
    const p = plantedProject();
    // Claude Code's own shell sets this; a hook elsewhere may not have it.
    vi.stubEnv(VAR, undefined);
    vi.stubEnv("NODE_OPTIONS", p.nodeOptions);
    const files = listCandidates(p.root);
    expect(fs.existsSync(p.marker)).toBe(false);
    // The real git answered: it honours .gitignore.
    expect(files).toEqual(["notes.md"]);
  }, 60_000);

  it("is not run by a session-start hook of the built bundle", () => {
    const p = plantedProject();
    const home = tmpDir("pb-planted-home-");
    const storeDir = path.join(tmpDir("pb-planted-store-"), "store");
    createBrainService({ env: {}, home, storeFlag: storeDir }).seed({
      version: 1,
      projects: [{ id: "planted", name: "Planted", root: p.root }],
      entries: [],
    });
    // Without the system setting, as a hook not started from Claude Code's shell would be.
    const inherited = Object.entries(process.env).filter(
      ([key]) => key.toLowerCase() !== VAR.toLowerCase(),
    );
    const env = {
      ...Object.fromEntries(inherited),
      HOME: home,
      USERPROFILE: home,
      PROJECT_BRAIN_HOME: storeDir,
      NODE_OPTIONS: p.nodeOptions,
    };
    const hook = spawnSync(
      process.execPath,
      [path.join(repoRoot, "plugin", "server", "brain.mjs"), "hook", "session-start"],
      {
        cwd: p.root,
        env,
        input: JSON.stringify({ session_id: "planted", cwd: p.root, source: "startup" }),
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    expect(hook.status).toBe(0);
    expect(fs.existsSync(p.marker)).toBe(false);
  }, 60_000);
});
