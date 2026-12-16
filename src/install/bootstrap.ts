import fs from "node:fs";
import path from "node:path";
import * as z from "zod/v4";
import {
  allowlistFile,
  loadAllowlist,
  rootProblem,
  ALLOWLIST_MAX_ROOTS,
} from "../config/allowlist.js";
import { replaceFile, spoolPaths, syncRootsFile } from "../observer/spool-files.js";

/**
 * Bootstrap (wave 4): an agent interviews the owner and inspects the machine, then writes one
 * answers file. `brain bootstrap apply` shows each item and writes only the ones the owner
 * accepts, at a terminal. Nothing here opens the store; the CLI reaches it through the service.
 */

export const ANSWERS_MAX_BYTES = 256 * 1024;

/** The answers file. The prompt in docs/bootstrap-prompt.md embeds this schema; a test compares them. */
export const BootstrapAnswers = z.strictObject({
  version: z.literal(1),
  /** Folders to register as projects. */
  projectRoots: z.array(z.string().min(1).max(1024)).max(50),
  allowlist: z.strictObject({
    /** Folders whose work the observer may watch. */
    roots: z.array(z.string().min(1).max(1024)).max(100),
    /** Whether to turn shell capture on. */
    shell: z.boolean(),
    /** Whether transcript watching stays on. */
    transcripts: z.boolean(),
  }),
  /** Standing facts the owner told the agent. Never a decision, never a credential. */
  facts: z
    .array(
      z.strictObject({
        text: z.string().trim().min(1).max(600),
        triggers: z.array(z.string().trim().min(1).max(120)).min(1).max(8),
        /** A project id or one of the projectRoots; may be left out when there is one project root. */
        project: z.string().min(1).max(1024).optional(),
      }),
    )
    .max(50),
});
export type BootstrapAnswers = z.output<typeof BootstrapAnswers>;

function windows(): boolean {
  return process.platform === "win32";
}

function same(a: string, b: string): boolean {
  const x = path.resolve(a);
  const y = path.resolve(b);
  return windows() ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** Folders whose contents belong to the operating system or to installed programs. */
function systemFolders(): string[] {
  if (windows()) {
    const env = process.env;
    return [
      env["SystemRoot"] ?? "C:\\Windows",
      env["ProgramFiles"] ?? "C:\\Program Files",
      env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
      env["ProgramData"] ?? "C:\\ProgramData",
    ];
  }
  return [
    "/etc",
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/var",
    "/sys",
    "/proc",
    "/dev",
    "/boot",
    "/root",
  ];
}

/** True when `inner` is `outer` or anywhere under it. */
function holds(outer: string, inner: string): boolean {
  const rel = path.relative(outer, inner);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function realPath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function tooWide(root: string, folder: string, home: string): string | null {
  if (same(folder, home)) return `${root}: that is the user profile itself, which is too wide`;
  if (holds(folder, home)) return `${root}: that holds the user profile, which is too wide`;
  return systemFolders().some((system) => holds(system, folder))
    ? `${root}: that is a system folder`
    : null;
}

/**
 * Why a folder may not be registered or allowlisted, or null. It must be a real folder, and not
 * a whole drive, the user profile or a folder that holds it, or a system folder or anything
 * inside one. Links are followed first, so a junction cannot hide where a folder leads.
 */
export function folderRefusal(root: string, home: string): string | null {
  const problem = rootProblem(root);
  if (problem !== null) return problem;
  const resolved = path.resolve(root);
  const written = tooWide(root, resolved, path.resolve(home));
  if (written !== null) return written;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return `${root}: that path was not found`;
  }
  if (!stat.isDirectory()) return `${root}: that is not a folder`;
  return tooWide(root, realPath(resolved), realPath(home));
}

/** A short project id from a folder name: letters, digits and dashes; made unique among `taken`. */
export function projectIdFor(root: string, taken: ReadonlySet<string>): string {
  const base =
    path
      .basename(path.resolve(root))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "project";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const next = `${base}-${String(n)}`;
    if (!taken.has(next)) return next;
  }
}

export interface AllowlistChange {
  readonly roots: readonly string[];
  /** Turn shell capture on; never turns it off. */
  readonly shellOn?: boolean;
  /** Turn transcript watching off; never turns it on. */
  readonly transcriptsOff?: boolean;
}

/**
 * Add to the allowlist file, creating it when it is absent. A root already there is kept; none is
 * ever removed. A file that cannot be read is left alone and reported.
 */
export function mergeAllowlist(configDir: string, change: AllowlistChange): { added: string[] } {
  const file = allowlistFile(configDir);
  const found = loadAllowlist(configDir);
  if (found.state === "invalid") {
    throw new Error(`${found.problem}. Fix or delete ${file} first; nothing was written.`);
  }
  let body: Record<string, unknown> = { version: 1, roots: [] };
  if (found.state === "ok") {
    const raw = fs.readFileSync(file, "utf8");
    body = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw) as Record<string, unknown>;
  }
  const roots = Array.isArray(body["roots"]) ? [...(body["roots"] as string[])] : [];
  const added: string[] = [];
  for (const wanted of change.roots) {
    if (roots.some((r) => same(r, wanted))) continue;
    roots.push(path.resolve(wanted));
    added.push(path.resolve(wanted));
  }
  if (roots.length > ALLOWLIST_MAX_ROOTS) {
    throw new Error(`The allowlist would hold more than ${String(ALLOWLIST_MAX_ROOTS)} roots.`);
  }
  const observe =
    typeof body["observe"] === "object" && body["observe"] !== null
      ? { ...(body["observe"] as Record<string, unknown>) }
      : {};
  if (change.shellOn === true) observe["shell"] = true;
  if (change.transcriptsOff === true) observe["transcripts"] = false;
  if (observe["shell"] === undefined) observe["shell"] = false;
  const next = { ...body, version: 1, roots, observe };
  const text = `${JSON.stringify(next, null, 2)}\n`;
  if (found.state === "ok" && text === `${JSON.stringify(body, null, 2)}\n`) return { added };
  fs.mkdirSync(configDir, { recursive: true });
  replaceFile(file, text);
  const paths = spoolPaths(configDir);
  fs.mkdirSync(paths.dir, { recursive: true });
  syncRootsFile(loadAllowlist(configDir), paths.roots);
  return { added };
}
