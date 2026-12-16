import fs from "node:fs";
import path from "node:path";
import type { Allowlist } from "../config/allowlist.js";

/** The files of the shell spool and the allowlist roots copy. Plain file work, no store. */

export const SPOOL_FILENAME = "spool.tsv";
export const ROOTS_FILENAME = "roots.txt";
export const LAST_INGEST_FILENAME = "last-ingest.txt";

export interface SpoolPaths {
  readonly dir: string;
  readonly spool: string;
  readonly roots: string;
  readonly lastIngest: string;
}

/** Where the spool, the roots copy and the ingest note live: beside the allowlist. */
export function spoolPaths(configDir: string): SpoolPaths {
  const dir = path.join(configDir, "observe");
  return {
    dir,
    spool: path.join(dir, SPOOL_FILENAME),
    roots: path.join(dir, ROOTS_FILENAME),
    lastIngest: path.join(dir, LAST_INGEST_FILENAME),
  };
}

/** A path in the forms a shell may report it in: native, Git Bash, Cygwin and WSL. */
function shellForms(root: string): string[] {
  const forms = [root];
  const drive = /^([a-zA-Z]):[\\/]+(.*)$/.exec(root);
  if (process.platform === "win32" && drive !== null) {
    const letter = (drive[1] ?? "").toLowerCase();
    const rest = (drive[2] ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
    forms.push(`/${letter}/${rest}`, `/cygdrive/${letter}/${rest}`, `/mnt/${letter}/${rest}`);
  }
  return forms;
}

export function replaceFile(file: string, content: string): void {
  const temp = `${file}.tmp-${String(process.pid)}`;
  fs.writeFileSync(temp, content);
  fs.renameSync(temp, file);
}

/**
 * Empty the roots copy, so every shell block stops at the source. Used while capture is off or the
 * brain is disabled. Never creates the file and never throws.
 */
export function stopShellCapture(rootsFile: string): void {
  try {
    if (fs.statSync(rootsFile).size > 0) replaceFile(rootsFile, "");
  } catch {
    // Never written, or not ours to change: there is nothing to stop.
  }
}

/**
 * Make the plain-text copy of the allowlist roots that the shell blocks read. Empty (or absent
 * when it never existed) while shell capture may not run, so the shells record nothing.
 */
export function syncRootsFile(allowlist: Allowlist, rootsFile: string): void {
  const roots =
    allowlist.state === "ok" && allowlist.shell
      ? allowlist.roots.flatMap((r) => shellForms(r))
      : [];
  const content = roots.length === 0 ? "" : `${roots.join("\n")}\n`;
  let current: string | null;
  try {
    current = fs.readFileSync(rootsFile, "utf8");
  } catch {
    current = null;
  }
  if (current === content) return;
  if (current === null && content === "") return;
  fs.mkdirSync(path.dirname(rootsFile), { recursive: true });
  replaceFile(rootsFile, content);
}
