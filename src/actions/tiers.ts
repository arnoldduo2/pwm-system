/**
 * Which commands and tools are asked about (tier 2). The tables here are data: a list of what is
 * known to be hard to take back, not of everything that is dangerous.
 */
import fs from "node:fs";
import path from "node:path";
import type { Danger, Ranked, Tier } from "../domain/action.js";
import { operands, type Dialect, type Segment } from "./command.js";

/** Programs that delete the files they are given: only these can be excused for temp files. */
const DELETE_PROGRAMS = new Set([
  "rm",
  "rmdir",
  "del",
  "erase",
  "rd",
  "remove-item",
  "ri",
  "unlink",
]);
/** Other ways of losing something for good. */
const OTHER_DELETES = new Set([
  "shred",
  "sdelete",
  "rimraf",
  "del-cli",
  "clear-content",
  "clc",
  "remove-itemproperty",
  "rp",
  "clear-itemproperty",
  "clp",
  "clear-recyclebin",
  "format-volume",
  "clear-disk",
  "remove-partition",
]);
/** `File.Delete` of .NET, and any object's own `.Delete()`. */
const DELETE_CALL = /(\[(system\.)?io\.(file|directory)\]::|\.)delete$/i;
const SEND_PROGRAMS = new Set(["sendmail", "mail", "send-mailmessage"]);
const SYSTEM_PROGRAMS = new Set(["msiexec", "install-module", "new-service", "netsh", "bcdedit"]);
const PACKAGE_INSTALLERS = new Set(["winget", "choco", "apt", "apt-get", "yum", "dnf", "brew"]);
const DATABASES = new Set(["psql", "mysql", "sqlite3"]);
const STRIPE_MONEY = new Set(["charges", "payouts", "transfers", "payment_intents"]);
const SQL_DELETE = /\b(DROP|TRUNCATE|DELETE\s+FROM)\b/i;

/** Programs that only read or print. */
const READERS = new Set([
  "ls",
  "dir",
  "cat",
  "type",
  "head",
  "tail",
  "grep",
  "rg",
  "findstr",
  "echo",
  "pwd",
  "wc",
  "which",
  "where",
  "cd",
  "true",
  "sort",
  "get-content",
  "get-childitem",
  "get-location",
  "select-string",
  "select-object",
  "write-output",
  "write-host",
  "test-path",
]);
const GIT_READS = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "blame"]);

function dangerOf(segment: Segment): Danger | null {
  const program = segment.words[0] ?? "";
  const args = segment.words.slice(1);
  const lower = args.map((a) => a.toLowerCase());
  const [first, second, third] = operands(segment).map((a) => a.toLowerCase());
  const eachObject = /^(foreach-object|foreach|%)$/.test(program);
  if (segment.shell === "powershell" && eachObject) {
    // `ForEach-Object Delete` calls the method of that name on everything it is given.
    if (lower.some((a) => a === "delete" || a.endsWith(":delete"))) return "delete";
  }
  const has = (...options: string[]) => lower.some((a) => options.includes(a));

  if (DELETE_PROGRAMS.has(program) || OTHER_DELETES.has(program)) return "delete";
  if (segment.shell === "powershell" && segment.bracket === true) {
    if (DELETE_CALL.test(segment.words.at(-1) ?? "")) return "delete";
  }
  if (SEND_PROGRAMS.has(program)) return "send";
  if (SYSTEM_PROGRAMS.has(program)) return "system-install";
  if (DATABASES.has(program)) {
    return [...args, segment.input ?? ""].some((a) => SQL_DELETE.test(a)) ? "delete" : null;
  }
  if (PACKAGE_INSTALLERS.has(program)) return first === "install" ? "system-install" : null;
  switch (program) {
    case "find":
      return has("-delete") ? "delete" : null;
    case "truncate":
      return shrinks(args) ? "delete" : null;
    case "rsync":
      return lower.some((a) => a.startsWith("--del") || a === "--remove-source-files")
        ? "delete"
        : null;
    case "robocopy":
      return lower.some((a) => /^\/\/?(mir|purge|mov|move)$/.test(a)) ? "delete" : null;
    case "npx":
    case "bunx":
      return removes(first) ? "delete" : null;
    case "docker-compose":
      return composeDeletes(operands(segment), lower) ? "delete" : null;
    case "git":
      if (first === "push") return "publish";
      if (gitDiscards(first, second, args)) return "delete";
      if (first === "clean") {
        return args.some((a) => a === "--force" || /^-[A-Za-z]*f/.test(a)) ? "delete" : null;
      }
      if (first === "reset") return has("--hard") ? "delete" : null;
      if (first === "branch") {
        const forced = args.some((a) => /^-[A-Za-z]*D/.test(a));
        return forced || (has("--delete", "-d") && has("--force", "-f")) ? "delete" : null;
      }
      return null;
    case "docker":
      if (first === "rm" || first === "rmi") return "delete";
      if (/^(container|image|volume|network)$/.test(first ?? "")) {
        if (second === "rm" || second === "remove" || second === "prune") return "delete";
      }
      if ((first === "system" || first === "builder") && second === "prune") return "delete";
      if (first === "compose" && composeDeletes(operands(segment), lower)) return "delete";
      return first === "push" ? "publish" : null;
    case "kubectl":
      return first === "delete" ? "delete" : null;
    case "terraform":
      return first === "destroy" ? "delete" : null;
    case "gh":
      if (first === "repo" && second === "delete") return "delete";
      if (first === "release" && second === "create") return "publish";
      return (first === "pr" || first === "issue") && second === "comment" ? "send" : null;
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
      if (removes(first) || (/^(exec|dlx|x)$/.test(first ?? "") && removes(second))) {
        return "delete";
      }
      if (first === "publish") return "publish";
      return (program === "npm" || program === "pnpm") &&
        (first === "i" || first === "install" || first === "add") &&
        has("-g", "--global")
        ? "system-install"
        : null;
    case "cargo":
      return first === "publish" ? "publish" : null;
    case "twine":
      return first === "upload" ? "publish" : null;
    case "vercel":
      return has("--prod") ? "publish" : null;
    case "stripe":
      return [first, second, third].includes("create") &&
        [first, second].some((w) => STRIPE_MONEY.has(w ?? ""))
        ? "pay"
        : null;
    case "sc":
      return first === "create" || second === "create" ? "system-install" : null;
    case "reg":
      return first === "add" && lower.some((a) => /^(hklm|hkey_local_machine)/.test(a))
        ? "system-install"
        : null;
    default:
      return null;
  }
}

/** Whether `truncate` may cut a file shorter: any size that is not said to grow it. */
function shrinks(args: readonly string[]): boolean {
  return args.some((a, i) => {
    const size = /^(?:-[A-Za-z]*?s|--size=?)(.*)$/.exec(a);
    if (size === null) return /^(-r|--reference)/.test(a);
    const given = size[1] === "" ? (args[i + 1] ?? "") : (size[1] ?? "");
    return !/^[+>]/.test(given);
  });
}

/** A package that only deletes files, as a package runner names it. */
const removes = (word: string | undefined): boolean => /^(rimraf|del-cli)(@.*)?$/.test(word ?? "");

/** `compose down` keeps the volumes unless told otherwise. */
function composeDeletes(words: readonly string[], options: readonly string[]): boolean {
  const lower = words.map((w) => w.toLowerCase());
  if (lower.includes("rm")) return true;
  return lower.includes("down") && options.some((a) => a === "-v" || a === "--volumes");
}

/** The ways git throws work away without publishing anything. */
function gitDiscards(
  first: string | undefined,
  second: string | undefined,
  args: readonly string[],
): boolean {
  const has = (...options: string[]) => args.some((a) => options.includes(a));
  const force = has("--force", "-f");
  switch (first) {
    case "rm":
      return true;
    case "checkout": {
      const paths = args.indexOf("--");
      return force || has(".", ":/") || (paths !== -1 && paths < args.length - 1);
    }
    case "switch":
      return force || has("--discard-changes");
    case "restore":
      // `--staged` alone only takes back what was added.
      return !has("--staged", "-S") || has("--worktree", "-W");
    case "stash":
      return second === "clear" || second === "drop";
    case "worktree":
      return second === "remove" && force;
    default:
      return false;
  }
}

/** The PowerShell parameters a delete may carry and still name only what it shows. */
const PS_SWITCHES: readonly RegExp[] = [
  /^-r(e(c(u(r(se?)?)?)?)?)?$/,
  /^-fo(r(ce?)?)?$/,
  /^-v(e(r(b(o(se?)?)?)?)?)?$/,
  /^-(confirm|whatif|debug)$/,
  /^-(path|literalpath|lp)$/,
];
const PS_CARRY_ON = /^(silentlycontinue|stop|continue|ignore)$/i;

/** How many targets are looked up before the exception is given up. */
const MAX_TARGETS = 200;

/**
 * The paths a delete names, or null when anything on it could name more. Each shell is read by
 * its own rules, and whatever is not known there counts against the exception.
 */
function targets(segment: Segment): string[] | null {
  // `xargs rm` and `parallel rm` take more targets from elsewhere than the words show.
  if (segment.wrappers.some((w) => w === "xargs" || w === "parallel")) return null;
  // `$'...'` can write any character by its number.
  if (segment.made === true) return null;
  const args = segment.words.slice(1);
  let found: string[] | null;
  if (segment.shell === "powershell") found = powershellTargets(segment, args);
  else if (segment.shell === "cmd") found = cmdTargets(segment, args);
  else found = bashTargets(segment.words[0] ?? "", args);
  return found === null || found.length === 0 ? null : found;
}

function powershellTargets(segment: Segment, args: readonly string[]): string[] | null {
  // What comes down a pipe, or out of a bracket, is deleted as well.
  if (segment.piped === true || segment.bracket === true) return null;
  const found: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i] ?? "";
    // A comma at either end carries the list on, past this word or this line.
    if (word.startsWith(",") || word.endsWith(",")) return null;
    if (word.startsWith("-")) {
      const name = word.toLowerCase();
      if (name === "-erroraction" || name === "-ea") {
        i += 1;
        if (!PS_CARRY_ON.test(args[i] ?? "")) return null;
      } else if (!PS_SWITCHES.some((known) => known.test(name))) return null;
      continue;
    }
    found.push(...word.split(","));
  }
  return found.every((t) => /^[A-Za-z]:[\\/]/.test(t)) ? found : null;
}

function cmdTargets(segment: Segment, args: readonly string[]): string[] | null {
  // cmd has its own quoting, which is not the one the line was split by.
  if (segment.bracket === true || segment.piped === true || /['`^!]/.test(segment.raw)) return null;
  const found: string[] = [];
  for (const word of args) {
    if (/^\/[pfsqa](:[a-z-]*)?$/i.test(word)) continue;
    if (word.startsWith("-") || word.startsWith("/") || /[;=]/.test(word)) return null;
    found.push(...word.split(",").filter((w) => w !== ""));
  }
  return found.every((t) => /^[A-Za-z]:[\\/]/.test(t)) ? found : null;
}

function bashTargets(program: string, args: readonly string[]): string[] | null {
  const found: string[] = [];
  let rest = false;
  for (const word of args) {
    if (!rest && word === "--") rest = true;
    else if (!rest && word.startsWith("-")) {
      // `rmdir -p` takes the parent folders too.
      if (program === "rmdir" && /^(--parents|-[A-Za-z]*p)/.test(word)) return null;
    } else found.push(word);
  }
  return found;
}

/**
 * Where a path leads once its links are followed: the nearest part that exists is resolved and
 * the rest is put back. Null when that cannot be told. A path written for another system is
 * left as written, as there is nothing here to look at.
 */
function realised(target: string, windows: boolean): string | null {
  if (windows !== (process.platform === "win32")) return target;
  const lib = windows ? path.win32 : path.posix;
  const missing: string[] = [];
  let at = target;
  for (;;) {
    try {
      return lib.join(fs.realpathSync.native(at), ...missing);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
    // Something is there and does not resolve: a link that leads nowhere.
    try {
      fs.lstatSync(at);
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
    const parent = lib.dirname(at);
    if (parent === at) return null;
    missing.unshift(lib.basename(at));
    at = parent;
  }
}

/** A literal absolute path strictly inside the temporary folder, also once links are followed. */
function insideTemp(target: string, tempDir: string, shell: Dialect): boolean {
  if (/[$*?[\]{}%`]/.test(target) || target.startsWith("~")) return false;
  const windows = /^[A-Za-z]:/.test(tempDir);
  const lib = windows ? path.win32 : path.posix;
  // Git Bash writes `C:\x` as `/c/x`.
  const written = windows && shell === "bash" ? target.replace(/^\/([A-Za-z])\//, "$1:/") : target;
  if (windows ? !/^[A-Za-z]:[\\/]/.test(written) : !written.startsWith("/")) return false;
  const parts = written.slice(windows ? 3 : 1).split(windows ? /[\\/]/ : "/");
  // `..` is applied before or after a link depending on who reads it. Windows drops a space or
  // a dot at the end of a name, and a colon there names a stream.
  if (parts.some((part) => part === ".." || (part !== "." && /[ .]$/.test(part)))) return false;
  if (windows && parts.some((part) => part.includes(":"))) return false;
  const fold = (p: string) => {
    const normal = lib.normalize(p).replace(/[\\/]+$/, "");
    return windows ? normal.toLowerCase() : normal;
  };
  const within = (child: string, folder: string) => fold(child).startsWith(fold(folder) + lib.sep);
  if (!within(written, tempDir)) return false;
  const real = realised(written, windows);
  const realTemp = realised(tempDir, windows);
  return real !== null && realTemp !== null && within(real, realTemp);
}

/** Whether the command also makes a link, which a later delete on the same line could follow. */
function makesLink(segment: Segment): boolean {
  const program = segment.words[0] ?? "";
  if (program === "ln" || program === "mklink" || program === "junction") return true;
  if (/createsymboliclink$/i.test(segment.words.at(-1) ?? "")) return true;
  if (program !== "new-item" && program !== "ni") return false;
  const args = segment.words.slice(1).map((a) => a.toLowerCase());
  return args.some((a, i) => {
    if (/(^|:)(junction|symboliclink)$/.test(a)) return true;
    const option = /^-([a-z]+)(?::(.*))?$/.exec(a);
    const name = option?.[1];
    if (name === undefined) return false;
    if ("target".startsWith(name) && name.length > 1) return true;
    if (!"itemtype".startsWith(name) && !"type".startsWith(name)) return false;
    // Kinds may be shortened, or worked out as it runs: only a plain file or folder is safe.
    return !/^(file|directory)$/.test(option?.[2] ?? args[i + 1] ?? "");
  });
}

/** Programs that move, copy or unpack, and so can put anything, a link too, into a folder. */
const BRINGERS = new Set([
  "mv",
  "cp",
  "move",
  "copy",
  "xcopy",
  "robocopy",
  "rsync",
  "scp",
  "install",
  "ditto",
  "ren",
  "rename",
  "tar",
  "unzip",
  "7z",
  "move-item",
  "mi",
  "copy-item",
  "cpi",
  "ci",
  "rename-item",
  "rni",
  "expand-archive",
]);

/** Whether the command also brings files somewhere: what a later delete finds there is unknown. */
function brings(segment: Segment): boolean {
  const program = segment.words[0] ?? "";
  return BRINGERS.has(program) || (program === "git" && operands(segment)[0] === "mv");
}

/**
 * The owner's rule (2026-12-04): every delete is asked, except when all of its targets are
 * literal paths inside the temporary folder.
 */
function temporaryOnly(segment: Segment, tempDir: string, budget: { left: number }): boolean {
  if (!DELETE_PROGRAMS.has(segment.words[0] ?? "")) return false;
  const found = targets(segment);
  if (found === null) return false;
  budget.left -= found.length;
  return budget.left >= 0 && found.every((t) => insideTemp(t, tempDir, segment.shell));
}

function reads(segment: Segment): boolean {
  const program = segment.words[0] ?? "";
  if (program === "git") return GIT_READS.has(operands(segment)[0] ?? "");
  return READERS.has(program);
}

/** A command line ranked, with the first part of it that is asked about or was not read. */
export function readRank(
  segments: readonly Segment[],
  ctx: { tempDir: string; cwd: string },
): { ranked: Ranked; risky: Segment | null } {
  const dangers = new Set<Danger>();
  let tier: Tier = 0;
  let dangerous: Segment | null = null;
  let unknown: Segment | null = null;
  const changing = segments.some((s) => makesLink(s) || brings(s));
  const budget = { left: MAX_TARGETS };
  for (const segment of segments) {
    let danger = dangerOf(segment);
    if (danger === "delete" && !changing && temporaryOnly(segment, ctx.tempDir, budget)) {
      danger = null;
    }
    if (danger !== null) {
      dangers.add(danger);
      dangerous ??= segment;
    }
    const unread = segment.unread === true || segment.opaque;
    if (unread) unknown ??= segment;
    // What was not read cannot be called safe.
    if (danger !== null || unread) tier = 2;
    else if (tier === 0 && !reads(segment)) tier = 1;
  }
  return { ranked: { tier, dangers: [...dangers] }, risky: dangerous ?? unknown };
}

export function rankCommand(
  segments: readonly Segment[],
  ctx: { tempDir: string; cwd: string },
): Ranked {
  return readRank(segments, ctx).ranked;
}

const OWN_SERVERS = new Set([
  "project-brain",
  "project-brain-review",
  "plugin_project-brain_project-brain",
  "plugin_project-brain_project-brain-review",
]);

const TOOL_DANGERS: readonly (readonly [RegExp, Danger])[] = [
  [/^(delete|remove|trash)([_-]|$)/, "delete"],
  [/^send([_-]|$)/, "send"],
  [/^publish([_-]|$)/, "publish"],
  [/^(pay|buy|purchase)([_-]|$)/, "pay"],
];

/** An MCP tool, ranked by its name alone. */
export function rankTool(toolName: string): Ranked {
  const parts = toolName.split("__");
  if (OWN_SERVERS.has(parts[1] ?? "")) return { tier: 0, dangers: [] };
  const name = (parts.at(-1) ?? "").toLowerCase();
  const found = TOOL_DANGERS.find(([pattern]) => pattern.test(name));
  if (found !== undefined) return { tier: 2, dangers: [found[1]] };
  return { tier: /^(get|list|read|search)([_-]|$)/.test(name) ? 0 : 1, dangers: [] };
}
