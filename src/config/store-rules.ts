import fs from "node:fs";
import path from "node:path";

/**
 * Where a store may never live, checked the same way by `brain setup` (before it writes
 * anything) and by store resolution at run time (before any store is opened or created),
 * whatever named the folder: `--store`, PROJECT_BRAIN_HOME or the config file.
 *
 * Names are compared on normalised, case-folded Windows paths, and also through the real path of
 * the nearest existing ancestor and the dev/ino of every existing ancestor, so a junction, a
 * symlink or a `subst` drive cannot dress a refused folder up as another one.
 */

/** Synced to the VPS. Project Brain data never goes there. */
export const VAULT_ROOTS: readonly string[] = ["D:\\APPDEV\\vault", "D:\\APPDEV\\vaults"];

export interface RefusedRoot {
  readonly dir: string;
  /** Completes "<path> is inside <dir>, ...". */
  readonly why: string;
}

/** Claude Code's own plugin folders; a plugin uninstall may delete what is in them. */
export function claudePluginsDir(home: string): string {
  return path.join(home, ".claude", "plugins");
}

/**
 * A store folder must be a full local path. On Windows that means a drive letter and a
 * separator: `C:foo` is relative to that drive's current folder, `\foo` to the current drive,
 * and a network share (`\\server\share`) or device path breaks SQLite's write-ahead log.
 */
export function isLocalAbsolute(dir: string): boolean {
  if (process.platform === "win32") return /^[A-Za-z]:[\\/]/.test(dir);
  return path.isAbsolute(dir) && !dir.startsWith("//");
}

/** `path.win32.resolve`, drive letter upper-case, no trailing separator except at a drive root. */
export function normalise(dir: string): string {
  let resolved = path.win32.resolve(dir);
  resolved = resolved.charAt(0).toUpperCase() + resolved.slice(1);
  if (resolved.length > 3 && /[\\/]$/.test(resolved)) resolved = resolved.slice(0, -1);
  return resolved;
}

const keyOf = (dir: string) => normalise(dir).toLowerCase();

/** Equal, or below: `D:\APPDEV\vaults-old` is not inside `D:\APPDEV\vaults`. */
export function inside(child: string, root: string): boolean {
  const c = keyOf(child);
  const r = keyOf(root);
  return c === r || c.startsWith(r.endsWith("\\") ? r : `${r}\\`);
}

export function sameDir(a: string, b: string): boolean {
  return keyOf(a) === keyOf(b);
}

/** The closest folder at or above `dir` that exists, and the names below it. */
export function nearestExisting(dir: string): { readonly found: string; readonly rest: string[] } {
  let found = dir;
  const rest: string[] = [];
  while (!fs.existsSync(found)) {
    const parent = path.win32.dirname(found);
    if (parent === found) break;
    rest.unshift(path.win32.basename(found));
    found = parent;
  }
  return { found, rest };
}

/** The path as given and as the file system really resolves it (junctions, symlinks, subst). */
export function spellings(dir: string): string[] {
  const out = [dir];
  const { found, rest } = nearestExisting(dir);
  try {
    out.push(normalise(path.win32.join(fs.realpathSync.native(found), ...rest)));
  } catch {
    // An unreadable ancestor: the given spelling is all there is.
  }
  return out;
}

function identity(dir: string): string | null {
  try {
    const stat = fs.statSync(dir, { bigint: true });
    return stat.ino === 0n ? null : `${String(stat.dev)}:${String(stat.ino)}`;
  } catch {
    return null;
  }
}

/** Each existing folder from `dir` up to its drive root. */
export function existingAncestors(dir: string): string[] {
  const out: string[] = [];
  let current = nearestExisting(dir).found;
  for (;;) {
    if (fs.existsSync(current)) out.push(current);
    const parent = path.win32.dirname(current);
    if (parent === current) return out;
    current = parent;
  }
}

export interface HardRootsInput {
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** For tests; default VAULT_ROOTS. */
  readonly vaultRoots?: readonly string[] | undefined;
  /** Host plugin folders beyond Claude Code's. */
  readonly pluginDirs?: readonly string[] | undefined;
}

/**
 * The folders refused everywhere, at setup and at run time: the vaults, host plugin folders,
 * and Windows and program folders (from the environment and from their fixed defaults, so an
 * environment that leaves them out cannot unlock them).
 */
export function hardRefusedRoots(input: HardRootsInput): RefusedRoot[] {
  const refused: RefusedRoot[] = [];
  const add = (dir: string | undefined, why: string) => {
    if (dir === undefined || dir.trim() === "" || !isLocalAbsolute(dir)) return;
    if (refused.some((r) => sameDir(r.dir, dir))) return;
    refused.push({ dir, why });
  };
  for (const vault of input.vaultRoots ?? VAULT_ROOTS) {
    add(vault, "which is synced to the VPS. Project Brain data never goes there.");
  }
  for (const dir of [claudePluginsDir(input.home), ...(input.pluginDirs ?? [])]) {
    add(dir, "which a host owns for its plugins and may delete when one is removed.");
  }
  const programs = "which belongs to Windows or to installed programs.";
  for (const name of ["WINDIR", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)"]) {
    add(input.env[name], programs);
  }
  for (const dir of ["C:\\Windows", "C:\\Program Files", "C:\\Program Files (x86)"]) {
    add(dir, programs);
  }
  return refused;
}

/**
 * Why `dir` may not hold a store, or null. Checks it is a full local path and not a drive root,
 * then every refused root by name (both spellings) and by identity. `checkoutRoot` finds a
 * Project Brain source checkout above a folder; pass it to refuse stores inside one.
 */
export function locationProblem(
  dir: string,
  refused: readonly RefusedRoot[],
  checkoutRoot?: (existing: string) => string | undefined,
): string | null {
  if (!isLocalAbsolute(dir)) return `${dir} is not a full path on a local disk.`;
  const normalised = normalise(dir);
  if (normalised.length <= 3) return `${normalised} is a drive root.`;
  const names = spellings(normalised);
  const ids = existingAncestors(normalised).map(identity);
  for (const root of refused) {
    const rootNames = spellings(root.dir);
    const byName = names.some((n) => rootNames.some((r) => inside(n, r)));
    const rootId = identity(root.dir);
    const byIdentity = rootId !== null && ids.includes(rootId);
    if (byName || byIdentity) return `${normalised} is inside ${root.dir}, ${root.why}`;
  }
  const checkout = checkoutRoot?.(nearestExisting(normalised).found);
  if (checkout !== undefined) {
    return `${normalised} is inside ${checkout}, a Project Brain source checkout. The real store lives outside it.`;
  }
  return null;
}
