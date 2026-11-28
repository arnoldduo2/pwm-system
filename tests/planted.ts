import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { tmpDir } from "./helpers.js";

/**
 * A checkout with a planted git.exe at its root, and the marker it would write. The "git.exe" is a
 * copy of this Node: harmless.
 */
export function plantedProject() {
  const root = tmpDir("pb-planted-");
  const clean = { ...process.env };
  expect(spawnSync("git", ["init", "-q"], { cwd: tmpDir("pb-noop-"), env: clean }).status).toBe(0);
  expect(spawnSync("git", ["init", "-q", root], { env: clean }).status).toBe(0);
  fs.writeFileSync(path.join(root, ".gitignore"), "ignored.md\n");
  fs.writeFileSync(path.join(root, "ignored.md"), "# Ignored\n");
  fs.writeFileSync(path.join(root, "notes.md"), "# Notes\n");
  const aside = tmpDir("pb-marker-");
  const marker = path.join(aside, "planted-ran.txt");
  const preload = path.join(aside, "mark.cjs");
  fs.writeFileSync(
    preload,
    `if (require("path").basename(process.execPath).toLowerCase() === "git.exe") require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`,
  );
  fs.copyFileSync(process.execPath, path.join(root, "git.exe"));
  return { root, marker, nodeOptions: `--require "${preload.replaceAll("\\", "/")}"` };
}
