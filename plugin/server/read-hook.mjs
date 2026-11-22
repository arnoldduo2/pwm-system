// Project Brain: the PostToolUse hook for Read (Phase 5 pilot measurement).
//
// It runs on every file a Claude Code session reads, so it is kept tiny: it loads nothing but
// Node's own modules, and unless the session's folder belongs to a project being piloted
// (~/.config/project-brain/pilot.json, written by `brain pilot start`) it exits at once, printing
// nothing. Only for a piloted project does it hand the event to the main bundle.
// The same check lives in src/config/pilot-list.ts; tests/pilot-capture.test.ts runs both.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function canon(p) {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function piloted(folder) {
  let list;
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(os.homedir(), ".config", "project-brain", "pilot.json"), "utf8"),
    );
    list = Array.isArray(raw.projects) ? raw.projects : [];
  } catch {
    return false;
  }
  const here = canon(folder);
  return list.some(
    (p) =>
      Array.isArray(p?.roots) &&
      p.roots.some((root) => {
        if (typeof root !== "string") return false;
        const rel = path.relative(canon(root), here);
        return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
      }),
  );
}

let input = "";
try {
  input = fs.readFileSync(0, "utf8");
} catch {
  process.exit(0);
}
let cwd;
try {
  cwd = JSON.parse(input)?.cwd;
} catch {
  process.exit(0);
}
if (typeof cwd !== "string" || !piloted(cwd)) process.exit(0);

const bundle = path.join(path.dirname(fileURLToPath(import.meta.url)), "brain.mjs");
spawnSync(process.execPath, [bundle, "hook", "post-tool-use"], {
  input,
  stdio: ["pipe", "ignore", "ignore"],
  timeout: 8000,
});
process.exit(0);
