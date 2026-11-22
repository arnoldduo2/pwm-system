// Run by the post-commit hook. Git records nothing when a commit skips the gate, so this compares
// the new commit's tree with the last tree the gate passed and warns when they differ. It never
// blocks: the commit has already been made. It covers `git commit --no-verify` (or -n), and
// rebase or cherry-pick, which skip pre-commit. It cannot see a commit that skips every hook
// (core.hooksPath overridden, commit-tree), and the stamp file is easy to forge: a warning, not a
// control.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { isEntryPoint } from "./lib/entry.mjs";

/** The warning for this commit, or null when the gate passed exactly this tree. */
export function warningFor(headTree, stamped) {
  if (stamped !== null && stamped.trim() === headTree.trim()) return null;
  return [
    "post-commit: WARNING: this commit did not pass the Project Brain gate",
    stamped === null
      ? "  (no gate pass is recorded for it)."
      : "  (its tree differs from the last tree the gate passed: --no-verify, a rebase or a cherry-pick).",
    "  Run: node scripts/gate.mjs --all",
  ].join("\n");
}

if (isEntryPoint(import.meta.url)) {
  try {
    const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
    const stampFile = git("rev-parse", "--git-path", "pb-gate-pass");
    const stamped = fs.existsSync(stampFile) ? fs.readFileSync(stampFile, "utf8") : null;
    const warning = warningFor(git("rev-parse", "HEAD^{tree}"), stamped);
    if (warning !== null) console.error(warning);
  } catch {
    // A warning hook must never get in the way.
  }
}
