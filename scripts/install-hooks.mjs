// Turns on the Project Brain commit gate for this checkout only:
//   git config --local core.hooksPath scripts/hooks
// Shows the change and asks first. Undo with: git config --local --unset core.hooksPath
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { isEntryPoint } from "./lib/entry.mjs";

export const HOOKS_PATH = "scripts/hooks";

/** Hooks in `dir` that a new hooksPath setting would stop running (files or links, not samples). */
export function existingHooks(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => (e.isFile() || e.isSymbolicLink()) && !e.name.endsWith(".sample"))
    .map((e) => e.name)
    .sort();
}

async function main() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const top = git("rev-parse", "--show-toplevel");
  process.chdir(top);
  // The value git really uses, wherever it was set (a global setting, such as husky's, counts).
  let current = "";
  let origin = "";
  try {
    const shown = git("config", "--show-origin", "--get", "core.hooksPath");
    const tab = shown.indexOf("	");
    origin = shown.slice(0, tab);
    current = shown.slice(tab + 1);
  } catch {
    // Not set anywhere: git uses .git/hooks.
  }
  if (current === HOOKS_PATH && origin.includes(".git/config")) {
    console.log(`The commit gate is already on (core.hooksPath = ${HOOKS_PATH}).`);
    return 0;
  }
  const hooksDir = path.resolve(git("rev-parse", "--git-path", "hooks"));
  const hidden = existingHooks(hooksDir);
  console.log(
    [
      "This turns on the Project Brain commit gate for this checkout only. It runs:",
      `  git config --local core.hooksPath ${HOOKS_PATH}`,
      current === ""
        ? ""
        : `It overrides the current setting: core.hooksPath = ${current} (${origin})`,
      hidden.length === 0
        ? ""
        : `These hooks in ${hooksDir} would stop running here: ${hidden.join(", ")}`,
      "Undo with: git config --local --unset core.hooksPath",
    ]
      .filter((l) => l !== "")
      .join("\n"),
  );
  if (!process.stdin.isTTY) {
    console.error("Run this at an interactive terminal to confirm. Nothing was changed.");
    return 1;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question("Type yes to turn it on: ")).trim().toLowerCase();
  rl.close();
  if (answer !== "yes") {
    console.error("Not confirmed. Nothing was changed.");
    return 1;
  }
  git("config", "--local", "core.hooksPath", HOOKS_PATH);
  console.log("Done. Every commit now runs node scripts/gate.mjs first.");
  return 0;
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = await main();
}
