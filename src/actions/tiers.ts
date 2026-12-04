/**
 * Which commands and tools are asked about (tier 2). The tables here are data: a list of what is
 * known to be hard to take back, not of everything that is dangerous.
 */
import path from "node:path";
import type { Danger, Ranked, Tier } from "../domain/action.js";
import { operands, type Segment } from "./command.js";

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

/** The paths a delete names, or null when they cannot all be known. */
function targets(segment: Segment): string[] | null {
  // `xargs rm` takes more targets from its input than the line shows.
  if (segment.wrappers.includes("xargs")) return null;
  const program = segment.words[0] ?? "";
  const cmdStyle = segment.wrappers.includes("cmd") && /^(del|erase|rd|rmdir)$/.test(program);
  const windows =
    cmdStyle || program === "remove-item" || program === "ri" || /^(del|erase|rd)$/.test(program);
  const found: string[] = [];
  let rest = false;
  for (let i = 1; i < segment.words.length; i += 1) {
    const word = segment.words[i] ?? "";
    if (!rest && word === "--") rest = true;
    else if (!rest && /^-(include|exclude|filter|erroraction|ea|stream)$/i.test(word)) i += 1;
    else if (!rest && word.startsWith("-")) continue;
    else if (windows && /^\/[a-z](:.*)?$/i.test(word)) continue;
    else found.push(...(windows ? word.split(",") : [word]).filter((w) => w !== ""));
  }
  return found.length === 0 ? null : found;
}

/** A literal absolute path strictly inside the temporary folder. Links are not followed. */
function insideTemp(target: string, tempDir: string): boolean {
  if (/[$*?[\]{}%`]/.test(target) || target.startsWith("~")) return false;
  const windows = /^[A-Za-z]:/.test(tempDir);
  const lib = windows ? path.win32 : path.posix;
  // Git Bash writes `C:\x` as `/c/x`.
  const written = windows ? target.replace(/^\/([A-Za-z])\//, "$1:/") : target;
  if (windows ? !/^[A-Za-z]:[\\/]/.test(written) : !written.startsWith("/")) return false;
  const fold = (p: string) => {
    const normal = lib.normalize(p).replace(/[\\/]+$/, "");
    return windows ? normal.toLowerCase() : normal;
  };
  return fold(written).startsWith(fold(tempDir) + lib.sep);
}

/** The owner's rule (2026-12-04): every delete is asked, except of files in the temp folder. */
function temporaryOnly(segment: Segment, tempDir: string): boolean {
  if (!DELETE_PROGRAMS.has(segment.words[0] ?? "")) return false;
  const found = targets(segment);
  return found !== null && found.every((t) => insideTemp(t, tempDir));
}

function reads(segment: Segment): boolean {
  const program = segment.words[0] ?? "";
  if (program === "git") return GIT_READS.has(operands(segment)[0] ?? "");
  return READERS.has(program);
}

/** Whether this segment alone is one of the actions asked about, and which. */
export function segmentDanger(segment: Segment, tempDir: string): Danger | null {
  const danger = dangerOf(segment);
  return danger === "delete" && temporaryOnly(segment, tempDir) ? null : danger;
}

export function rankCommand(
  segments: readonly Segment[],
  ctx: { tempDir: string; cwd: string },
): Ranked {
  const dangers = new Set<Danger>();
  let tier: Tier = 0;
  for (const segment of segments) {
    const danger = segmentDanger(segment, ctx.tempDir);
    if (danger !== null) dangers.add(danger);
    // What was not read cannot be called safe.
    if (danger !== null || segment.unread === true || segment.opaque) tier = 2;
    else if (tier === 0 && !reads(segment)) tier = 1;
  }
  return { tier, dangers: [...dangers] };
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
