import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pilotListFile } from "./pilot-list.js";

/**
 * The observer allowlist (wave 4). Observation is allowlist-only: with no file, shell capture is
 * off; transcript watching of registered projects goes on as before. Once a file exists, both are
 * limited to the roots in it.
 *
 * The file is `<config dir>/allowlist.json`, hand-edited by the owner. Nothing here writes it; the
 * one command that may (`brain bootstrap apply`) needs the owner at a terminal. This module
 * reads and tests paths only and never opens the store.
 */

export const ALLOWLIST_FILE = "allowlist.json";
/** The file is a short list; one larger than this is refused unread. */
export const ALLOWLIST_MAX_BYTES = 1024 * 1024;
export const ALLOWLIST_MAX_ROOTS = 256;
const ROOT_MAX_CHARS = 1024;

export type Allowlist =
  | { readonly state: "absent" }
  | { readonly state: "invalid"; readonly problem: string }
  | {
      readonly state: "ok";
      readonly roots: readonly string[];
      readonly shell: boolean;
      readonly transcripts: boolean;
    };

/** The folder `pilot.json` lives in, which is where the allowlist lives too. */
export function allowlistDir(home: string = os.homedir()): string {
  return path.dirname(pilotListFile(home));
}

export function allowlistFile(configDir: string): string {
  return path.join(configDir, ALLOWLIST_FILE);
}

function isWindows(): boolean {
  return process.platform === "win32";
}

/** Why a root is not acceptable, or null. A root must be a full path to a real folder's name. */
export function rootProblem(root: unknown): string | null {
  if (typeof root !== "string" || root.trim() === "") return "a root must be a non-empty text";
  if (root.length > ROOT_MAX_CHARS) return "a root is longer than 1024 characters";
  if (root.includes("\0")) return "a root holds an invalid character";
  if (isWindows()) {
    if (/^\\\\[?.]\\/.test(root))
      return `${root}: device paths (\\\\?\\ and \\\\.\\) are not accepted`;
    if (/^[a-zA-Z]:$/.test(root) || /^[a-zA-Z]:[\\/]*$/.test(root)) {
      return `${root}: a drive alone is too wide; name a folder on it`;
    }
    if (!/^[a-zA-Z]:[\\/]/.test(root) && !/^\\\\[^\\/]+[\\/][^\\/]+[\\/]*[^\\/]/.test(root)) {
      return `${root}: must be a full path with a drive letter, such as D:\\AppDev`;
    }
  } else if (!path.isAbsolute(root)) {
    return `${root}: must be a full path`;
  }
  if (root.split(/[\\/]/).includes("..")) return `${root}: must not contain ".."`;
  const resolved = path.resolve(root);
  if (path.parse(resolved).root === resolved || path.dirname(resolved) === resolved) {
    return `${root}: the top of a drive is too wide; name a folder on it`;
  }
  return null;
}

/**
 * Read and check the allowlist. `absent` when there is no file; `invalid` (with the reason) for a
 * file that cannot be trusted, which turns observation off rather than widening it.
 */
export function loadAllowlist(configDir: string): Allowlist {
  const file = allowlistFile(configDir);
  let raw: string;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { state: "invalid", problem: `${ALLOWLIST_FILE} is not a file` };
    if (stat.size > ALLOWLIST_MAX_BYTES) {
      return { state: "invalid", problem: `${ALLOWLIST_FILE} is larger than 1 MB` };
    }
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
    return { state: "invalid", problem: `${ALLOWLIST_FILE} cannot be read` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch {
    return { state: "invalid", problem: `${ALLOWLIST_FILE} is not valid JSON` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { state: "invalid", problem: `${ALLOWLIST_FILE} must hold one JSON object` };
  }
  const body = parsed as Record<string, unknown>;
  if (body["version"] !== 1) {
    return { state: "invalid", problem: `${ALLOWLIST_FILE}: "version" must be 1` };
  }
  const roots = body["roots"];
  if (!Array.isArray(roots)) {
    return { state: "invalid", problem: `${ALLOWLIST_FILE}: "roots" must be a list` };
  }
  if (roots.length > ALLOWLIST_MAX_ROOTS) {
    return {
      state: "invalid",
      problem: `${ALLOWLIST_FILE}: ${String(roots.length)} roots; at most ${String(ALLOWLIST_MAX_ROOTS)} are accepted`,
    };
  }
  const clean: string[] = [];
  for (const root of roots) {
    const problem = rootProblem(root);
    if (problem !== null) return { state: "invalid", problem: `${ALLOWLIST_FILE}: ${problem}` };
    clean.push(path.resolve(root as string));
  }
  const observe = body["observe"];
  let shell = false;
  let transcripts = true;
  if (observe !== undefined) {
    if (typeof observe !== "object" || observe === null || Array.isArray(observe)) {
      return { state: "invalid", problem: `${ALLOWLIST_FILE}: "observe" must be an object` };
    }
    const o = observe as Record<string, unknown>;
    for (const key of ["shell", "transcripts"]) {
      if (o[key] !== undefined && typeof o[key] !== "boolean") {
        return {
          state: "invalid",
          problem: `${ALLOWLIST_FILE}: observe.${key} must be true or false`,
        };
      }
    }
    shell = o["shell"] === true;
    transcripts = o["transcripts"] !== false;
  }
  return { state: "ok", roots: [...new Set(clean)], shell, transcripts };
}

function canon(p: string): string {
  const resolved = path.resolve(p);
  const trimmed =
    resolved.length > 1 && /[\\/]$/.test(resolved) && path.parse(resolved).root !== resolved
      ? resolved.slice(0, -1)
      : resolved;
  return isWindows() ? trimmed.toLowerCase() : trimmed;
}

/** The real place of a path: links followed as far as it exists; the rest as written. */
function realOf(p: string): string {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync(resolved);
  } catch {
    // A folder that is not there (yet): follow the nearest one that is.
    const parent = path.dirname(resolved);
    if (parent === resolved) return resolved;
    return path.join(realOf(parent), path.basename(resolved));
  }
}

function within(root: string, here: string): boolean {
  const rel = path.relative(root, here);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The root that contains `folder`, or null. `.` and `..` are resolved; on Windows case does not
 * matter; a sibling that merely starts with the same letters (`D:\AppDev2`) is not inside
 * `D:\AppDev`; links in the folder are followed, so a junction inside a root that leads out of it
 * is not inside. A device path (`\\?\`) is never inside.
 */
export function insideAllowlist(roots: readonly string[], folder: string): string | null {
  if (folder === "" || folder.includes("\0")) return null;
  if (isWindows() && /^\\\\[?.]\\/.test(folder)) return null;
  if (!path.isAbsolute(folder)) return null;
  const lexical = canon(folder);
  const real = canon(realOf(folder));
  for (const root of roots) {
    // The folder as written must be inside the root as written, and where its links lead must be
    // inside where the root's links lead: a link can only narrow what counts, never widen it.
    if (within(canon(root), lexical) && within(canon(realOf(root)), real)) return root;
  }
  return null;
}
