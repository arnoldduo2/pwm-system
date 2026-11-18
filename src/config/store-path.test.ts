import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findDevRepoRoot, resolveStorePath } from "./store-path.js";

const dirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-store-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const repoRoot = path.resolve(import.meta.dirname, "../..");

describe("resolveStorePath", () => {
  it("prefers the flag over everything", () => {
    const dir = tmp();
    const result = resolveStorePath({
      flag: path.join(dir, "flagged"),
      env: { PROJECT_BRAIN_HOME: path.join(dir, "env") },
      userConfigFile: path.join(dir, "none.json"),
      moduleDir: import.meta.dirname,
    });
    expect(result).toEqual({ ok: true, dir: path.join(dir, "flagged"), source: "flag" });
  });

  it("uses PROJECT_BRAIN_HOME when there is no flag", () => {
    const dir = tmp();
    const result = resolveStorePath({
      env: { PROJECT_BRAIN_HOME: path.join(dir, "env") },
      userConfigFile: path.join(dir, "none.json"),
      moduleDir: import.meta.dirname,
    });
    expect(result).toEqual({ ok: true, dir: path.join(dir, "env"), source: "env" });
  });

  it("reads storeDir from the installer config file", () => {
    const dir = tmp();
    const file = path.join(dir, "config.json");
    fs.writeFileSync(file, JSON.stringify({ storeDir: path.join(dir, "chosen") }));
    const result = resolveStorePath({ env: {}, userConfigFile: file, moduleDir: dir });
    expect(result).toEqual({ ok: true, dir: path.join(dir, "chosen"), source: "user-config" });
  });

  it("refuses a broken config file instead of falling through", () => {
    const dir = tmp();
    const file = path.join(dir, "config.json");
    fs.writeFileSync(file, "{ not json");
    const result = resolveStorePath({
      env: {},
      userConfigFile: file,
      moduleDir: import.meta.dirname,
    });
    expect(result.ok).toBe(false);
  });

  it("falls back to .project-brain inside the source repo", () => {
    const dir = tmp();
    const result = resolveStorePath({
      env: {},
      userConfigFile: path.join(dir, "none.json"),
      moduleDir: import.meta.dirname,
    });
    expect(result).toEqual({
      ok: true,
      dir: path.join(repoRoot, ".project-brain"),
      source: "dev-repo",
    });
  });

  it("fails closed outside the repo with nothing configured", () => {
    const dir = tmp();
    const result = resolveStorePath({
      env: { PROJECT_BRAIN_HOME: "  " },
      userConfigFile: path.join(dir, "none.json"),
      moduleDir: dir,
    });
    expect(result.ok).toBe(false);
  });
});

describe("findDevRepoRoot", () => {
  it("finds this repo from a nested folder and nothing from a temp folder", () => {
    expect(findDevRepoRoot(import.meta.dirname)).toBe(repoRoot);
    expect(findDevRepoRoot(tmp())).toBeUndefined();
  });

  it("ignores another project's package.json", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "something-else" }));
    expect(findDevRepoRoot(dir)).toBeUndefined();
  });
});
