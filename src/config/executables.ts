import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Where a program the brain starts really is. On Windows a bare name is looked for in the
 * working folder before PATH, so a "git.exe" left in a project root would be run by a hook that
 * lists that project's files. Every program is therefore started by a full path taken from PATH,
 * and the process also tells Windows not to search the working folder.
 */

type Env = Readonly<Record<string, string | undefined>>;

export interface FindOptions {
  readonly env?: Env | undefined;
  /** Folders nothing may be taken from, at any depth: the project being read. */
  readonly untrusted?: readonly string[] | undefined;
  /**
   * Folders nothing lying directly in may be taken from, though folders under them may: the one
   * the program runs in, which for the CLI is the user's home, where programs are installed.
   */
  readonly excluded?: readonly string[] | undefined;
}

const windows = process.platform === "win32";

/** A full path that does not depend on the current folder or drive. */
function isFull(entry: string): boolean {
  return windows ? /^([A-Za-z]:[\\/]|\\\\)/.test(entry) : entry.startsWith("/");
}

function real(file: string): string {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
}

/** The way from `folder` to `file`, links followed; "" when they are the same place. */
function wayFrom(folder: string, file: string): string {
  const key = (p: string) => (windows ? p.toLowerCase() : p);
  return path.relative(key(real(folder)), key(real(file)));
}

function isWithin(file: string, folder: string): boolean {
  const way = wayFrom(folder, file);
  // Only ".." itself leads out: a folder inside may be called "..tools".
  return way !== ".." && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way);
}

function isProgram(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (!windows) fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The full path of `name` (on Windows its `.exe`) from PATH, skipping relative entries, anything
 * inside an untrusted folder and anything directly in an excluded one, as a folder or through a
 * link. Null when there is none.
 */
export function findExecutable(name: string, options: FindOptions = {}): string | null {
  const env = options.env ?? process.env;
  const untrusted = options.untrusted ?? [];
  const excluded = options.excluded ?? [];
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH");
  const entries = (pathKey === undefined ? "" : (env[pathKey] ?? "")).split(path.delimiter);
  const file = windows && !/\.exe$/i.test(name) ? `${name}.exe` : name;
  for (const raw of entries) {
    const entry = raw.replaceAll('"', "");
    if (!isFull(entry)) continue;
    const found = path.join(entry, file);
    if (!isProgram(found)) continue;
    if (untrusted.some((dir) => isWithin(entry, dir) || isWithin(found, dir))) continue;
    const directlyIn = (dir: string) =>
      wayFrom(dir, entry) === "" || wayFrom(dir, path.dirname(real(found))) === "";
    if (excluded.some(directlyIn)) continue;
    return found;
  }
  return null;
}

/**
 * What to start for `command`: a full path as it is, a bare name as found on PATH but never lying
 * directly in `cwd`, and null for a relative path or a name that is not found.
 */
export function programPath(
  command: string,
  options: { env?: Env | undefined; cwd: string },
): string | null {
  if (isFull(command)) return command;
  if (/[\\/]/.test(command)) return null;
  return findExecutable(command, { env: options.env, excluded: [options.cwd] });
}

/**
 * How the CLI's command runner starts a program (src/index.ts): no shell, no window, output piped.
 * A bare name is resolved here, never to a file lying in the folder it runs in. Throws when not
 * found.
 */
export function spawnProgram(
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly windowsVerbatimArguments: boolean },
): ChildProcess {
  const program = programPath(command, { cwd: options.cwd });
  if (program === null) throw new Error(`${command} was not found on PATH.`);
  return spawn(program, [...args], {
    cwd: options.cwd,
    windowsVerbatimArguments: options.windowsVerbatimArguments,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * Tell Windows not to look for a program in the working folder. It is read from this process's own
 * environment: setting it only in a child's `env` changes nothing (shown in
 * tests/executables.test.ts). Children inherit it.
 */
export function refuseCurrentFolderSearch(): void {
  process.env["NoDefaultCurrentDirectoryInExePath"] = "1";
}
