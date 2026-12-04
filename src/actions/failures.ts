/**
 * Which failures say something about this machine: a command refused for lack of rights, or one
 * that needs a person. Pure text work. The error text is only looked at, never kept: what is
 * learned comes from the fixed table here, or from the program and subcommand alone.
 */
import { operands, type Segment } from "./command.js";

export type FailureKind = "permission" | "interactive";

/** Bare EPERM or EACCES are not here: they are usually about one file, not about rights. */
const PHRASES: readonly (readonly [FailureKind, RegExp])[] = [
  ["permission", /access is denied/i],
  ["permission", /system error 5\b/i],
  ["permission", /requires elevation/i],
  ["permission", /run as administrator/i],
  ["permission", /UnauthorizedAccessException/i],
  ["permission", /a password is required/i],
  ["permission", /operation not permitted/i],
  ["interactive", /is not a TTY/i],
  ["interactive", /NonInteractive mode/i],
  ["interactive", /requires an interactive/i],
  ["interactive", /needs the owner at an interactive terminal/i],
  ["interactive", /stdin is not interactive/i],
];

/** Programs whose output quotes other things: their failure says nothing about themselves. */
const READERS = new Set([
  "cat",
  "type",
  "grep",
  "rg",
  "findstr",
  "echo",
  "get-content",
  "get-childitem",
  "select-string",
  "write-output",
  "write-host",
  "head",
  "tail",
  "ls",
  "dir",
  "cd",
]);
const GIT_READS = new Set(["log", "show", "diff", "status", "grep", "blame"]);
const TEST_PROGRAMS = new Set([
  "vitest",
  "jest",
  "pytest",
  "phpunit",
  "pest",
  "playwright",
  "cypress",
]);

function runsTests(segment: Segment): boolean {
  const program = segment.words[0] ?? "";
  if (TEST_PROGRAMS.has(program)) return true;
  const words = operands(segment).map((w) => w.toLowerCase());
  const named = (w: string | undefined) => w !== undefined && TEST_PROGRAMS.has(w);
  const testScript = (w: string | undefined) => w !== undefined && /^test($|[:_-])/.test(w);
  const [first, second] = words;
  if (["npm", "pnpm", "yarn", "bun"].includes(program)) {
    if (testScript(first) || named(first)) return true;
    return (first === "run" || first === "exec") && (testScript(second) || named(second));
  }
  if (program === "npx") return named(first);
  if (["cargo", "go", "dotnet", "mvn", "gradle"].includes(program)) return first === "test";
  if (program === "php") return first === "artisan" && second === "test";
  return program === "node" && segment.words.includes("--test");
}

/** Whether a failure of this segment could be about the command itself. */
function teaches(segment: Segment): boolean {
  const program = segment.words[0] ?? "";
  if (program === "" || segment.opaque || segment.unread === true) return false;
  if (READERS.has(program)) return false;
  if (program === "git" && GIT_READS.has(operands(segment)[0] ?? "")) return false;
  return !runsTests(segment);
}

export interface CommandClass {
  readonly id: string;
  readonly commands: readonly string[];
  readonly text: string;
  readonly instead: string;
}

const HAND_OVER = "Give the user the exact command with request_handoff; they run it.";

const CLASSES: readonly (CommandClass & { readonly kind: FailureKind })[] = [
  {
    id: "windows-admin",
    kind: "permission",
    commands: ["netsh", "sc", "reg add", "new-service", "bcdedit", "dism"],
    text: "Commands that change Windows system settings fail here without an administrator.",
    instead: HAND_OVER,
  },
  {
    id: "unix-root",
    kind: "permission",
    commands: ["sudo", "apt", "apt-get", "systemctl"],
    text: "Commands that need root fail here: no password can be given to them.",
    instead: HAND_OVER,
  },
  {
    id: "interactive-login",
    kind: "interactive",
    commands: ["gh auth login", "gcloud auth login", "npm login", "ssh-keygen", "docker login"],
    text: "Sign-in and key commands need a person at a terminal and fail when an agent runs them.",
    instead: HAND_OVER,
  },
];

function matches(segment: Segment, command: string): boolean {
  const [program, ...sub] = command.split(" ");
  if (sub.length === 0 && program === "sudo") {
    return segment.wrappers.includes("sudo") || segment.words[0] === "sudo";
  }
  const given = operands(segment).map((w) => w.toLowerCase());
  return segment.words[0] === program && sub.every((w, i) => given[i] === w);
}

/** The fixed class a command belongs to, for this kind of failure. */
export function classOf(segment: Segment, kind: FailureKind): CommandClass | null {
  const found = CLASSES.find(
    (c) => c.kind === kind && c.commands.some((command) => matches(segment, command)),
  );
  if (found === undefined) return null;
  const { id, commands, text, instead } = found;
  return { id, commands, text, instead };
}

/**
 * The part of a command line a failure is blamed on. Of several parts only one with a fixed
 * class can be blamed: nothing says which of the others failed.
 */
export function blamedSegment(segments: readonly Segment[], kind: FailureKind): Segment | null {
  const able = segments.filter(teaches);
  if (segments.length === 1) return able[0] ?? null;
  return able.find((s) => classOf(s, kind) !== null) ?? null;
}

/** What kind of lesson a failed command holds, or null when it holds none. */
export function failureKind(segments: readonly Segment[], error: string): FailureKind | null {
  const found = PHRASES.find(([, phrase]) => phrase.test(error));
  if (found === undefined) return null;
  return blamedSegment(segments, found[0]) === null ? null : found[0];
}
