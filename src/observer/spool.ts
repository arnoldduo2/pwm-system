import fs from "node:fs";
import path from "node:path";
import { insideAllowlist, type Allowlist } from "../config/allowlist.js";
import { TUNING } from "../config/tuning.js";
import { redact } from "../safety/redact.js";
import { looksSecret } from "../safety/secrets.js";
import { commandName } from "../sessions/observe.js";
import { withTransaction, type BrainDb } from "../storage/db.js";
import { pruneShellCapture, shellCaptureWriter } from "../storage/shell-capture.js";
import { projectForPath } from "../storage/store.js";
import {
  DROPPED_PROGRAMS,
  PROGRAM_PATTERN,
  SPOOL_VERSION,
  SUBCOMMAND_PATTERN,
  SUBCOMMAND_PROGRAMS,
} from "./shell-snippets.js";
import { replaceFile, ROOTS_FILENAME, syncRootsFile } from "./spool-files.js";

export * from "./spool-files.js";

/**
 * Bringing the shell spool into the store (wave 4). The shell block appends one reduced line per
 * command; nothing there is trusted. Every line is read again here: its shape, its folder against
 * the allowlist (links followed), a secret check and the reduction rule, and a line that fails any
 * of it is dropped whole. A spool nobody may read (no allowlist, shell capture off, an unreadable
 * allowlist) is deleted unread.
 */

const LOCK_STALE_MS = 60_000;
const LINE_MAX_CHARS = 1200;
const FOLDER_MAX_CHARS = 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const EARLIEST_SECONDS = Date.UTC(2020, 0, 1) / 1000;

export interface IngestResult {
  readonly read: number;
  readonly kept: number;
  readonly dropped: number;
}

/** A folder as a shell wrote it, as a native path; null for a form that cannot be one. */
function nativeFolder(folder: string): string | null {
  if (process.platform === "win32") {
    const drive = /^\/(?:cygdrive\/|mnt\/)?([a-zA-Z])(?:\/(.*))?$/.exec(folder);
    if (drive !== null) {
      return `${(drive[1] ?? "").toUpperCase()}:\\${(drive[2] ?? "").replaceAll("/", "\\")}`;
    }
    return /^[a-zA-Z]:[\\/]/.test(folder) ? path.win32.normalize(folder) : null;
  }
  return path.isAbsolute(folder) ? folder : null;
}

interface Line {
  readonly shell: "powershell" | "bash";
  readonly seconds: number;
  readonly exitCode: number;
  readonly program: string;
  readonly subcommand: string | null;
  readonly folder: string;
}

/** Anything but tab, printable ASCII and printable characters above the C1 controls. */
const UNPRINTABLE = new RegExp(
  "[^" +
    String.fromCharCode(9) +
    String.fromCharCode(0x20) +
    "-" +
    String.fromCharCode(0x7e) +
    String.fromCharCode(0xa0) +
    "-" +
    String.fromCharCode(0xffff) +
    "]",
);

const lower = (word: string): string => word.toLowerCase();

export interface KeptCommand {
  readonly program: string;
  readonly subcommand: string | null;
}

/**
 * The reduction rule: a program and at most one subcommand word, nothing a secret could hide in.
 * Null when nothing of the command may be kept. `checked` remembers the secret checks, which
 * depend on the words alone.
 */
function keptCommand(
  program: string,
  sub: string,
  checked?: Map<string, boolean>,
): KeptCommand | null {
  if (!PROGRAM_PATTERN.test(program)) return null;
  if (DROPPED_PROGRAMS.includes(lower(program))) return null;
  if (sub !== "" && !SUBCOMMAND_PATTERN.test(sub)) return null;
  // Only a listed program keeps a word after its name; an older block may have written one more.
  const word = sub !== "" && SUBCOMMAND_PROGRAMS.includes(lower(program)) ? sub : "";
  const kept = word === "" ? program : `${program} ${word}`;
  let clean = checked?.get(kept);
  if (clean === undefined) {
    try {
      clean = commandName(kept) === kept && !looksSecret(kept) && redact(kept).text === kept;
    } catch {
      // A word the redactor cannot vouch for is not kept.
      clean = false;
    }
    checked?.set(kept, clean);
  }
  return clean ? { program, subcommand: word === "" ? null : word } : null;
}

/**
 * A whole command line reduced as a shell block reduces it: the first line's first word without
 * its folder and extension, and the next word only when it is plainly a subcommand. A line that
 * opens with an assignment, a quote or an operator keeps nothing.
 */
export function keptFromCommand(command: string): KeptCommand | null {
  const [first = "", second = ""] = (command.trim().split("\n")[0] ?? "").trim().split(/\s+/);
  if (!/^[A-Za-z.\\/][^=]*$/.test(first)) return null;
  const base = first.slice(Math.max(first.lastIndexOf("/"), first.lastIndexOf("\\")) + 1);
  const program = base.replace(/\.[^.]*$/, "");
  return keptCommand(program, SUBCOMMAND_PATTERN.test(second) ? second : "");
}

/** The shape of a line, or null when anything about it is not what a shell block writes. */
function parseLine(raw: string, checked: Map<string, boolean>): Line | null {
  if (raw.length === 0 || raw.length > LINE_MAX_CHARS) return null;
  // Plain printable text and the tab between fields: nothing else, whatever the encoding.
  if (UNPRINTABLE.test(raw) || raw.includes(String.fromCharCode(0xfffd))) return null;
  const fields = raw.split("\t");
  if (fields.length !== 7) return null;
  const [version, shell, time, code, program, sub, folder] = fields as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  if (version !== SPOOL_VERSION) return null;
  if (shell !== "powershell" && shell !== "bash") return null;
  if (!/^[0-9]{9,11}$/.test(time)) return null;
  if (!/^-?[0-9]{1,10}$/.test(code)) return null;
  const exitCode = Number(code);
  if (exitCode < -2147483648 || exitCode > 2147483647) return null;
  if (folder === "" || folder.length > FOLDER_MAX_CHARS) return null;
  // The reduction rule, once more. A spool repeats a few commands thousands of times.
  const kept = keptCommand(program, sub, checked);
  if (kept === null) return null;
  return { shell, seconds: Number(time), exitCode, ...kept, folder };
}

function acquireLock(lock: string): boolean {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.closeSync(fs.openSync(lock, "wx"));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") return false;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs < LOCK_STALE_MS) return false;
        fs.rmSync(lock, { force: true });
      } catch {
        return false;
      }
    }
  }
  return false;
}

/** Copy `file` from `from` to the end into `to`, a block at a time. */
function copyTail(file: string, from: number, size: number, to: string): void {
  const source = fs.openSync(file, "r");
  const target = fs.openSync(to, "w");
  try {
    const block = Buffer.alloc(65_536);
    let at = from;
    while (at < size) {
      const n = fs.readSync(source, block, 0, Math.min(block.length, size - at), at);
      if (n <= 0) break;
      fs.writeSync(target, block, 0, n);
      at += n;
    }
  } finally {
    fs.closeSync(source);
    fs.closeSync(target);
  }
}

export interface IngestOptions {
  /** Most bytes read in one step. Default: `shellSpoolMaxBytes`. */
  readonly maxBytes?: number;
  /** The roots copy to keep in step. Default: `roots.txt` beside the spool. */
  readonly rootsFile?: string;
}

/**
 * Read the spool, keep what passes every check, and delete what was read. At most one reading's
 * worth is taken; the rest stays for the next call. A second ingest that finds one running does
 * nothing, so no line is lost or taken twice.
 */
export function ingestSpool(
  db: BrainDb,
  allowlist: Allowlist,
  spoolFile: string,
  now: Date,
  options: IngestOptions = {},
): IngestResult {
  const none: IngestResult = { read: 0, kept: 0, dropped: 0 };
  const dir = path.dirname(spoolFile);
  const rootsFile = options.rootsFile ?? path.join(dir, ROOTS_FILENAME);
  const maxBytes = options.maxBytes ?? TUNING.shellSpoolMaxBytes;
  syncRootsFile(allowlist, rootsFile);
  const reading = `${spoolFile}.reading`;
  if (!fs.existsSync(spoolFile) && !fs.existsSync(reading)) return none;
  const lock = `${spoolFile}.lock`;
  if (!acquireLock(lock)) return none;
  try {
    const mayRead = allowlist.state === "ok" && allowlist.shell;
    if (!mayRead) {
      // Nobody may read it, so nobody does: it is deleted, whole.
      let dropped = 0;
      for (const file of [spoolFile, reading]) {
        try {
          const size = fs.statSync(file).size;
          dropped += size > 0 ? Math.max(1, Math.ceil(size / 100)) : 0;
          fs.rmSync(file, { force: true });
        } catch {
          // Not there.
        }
      }
      return { read: dropped, kept: 0, dropped };
    }
    if (!fs.existsSync(reading)) {
      try {
        fs.renameSync(spoolFile, reading);
      } catch {
        // A shell has the file open at this instant (Windows refuses the move); the next call
        // takes it.
        return none;
      }
    }
    const size = fs.statSync(reading).size;
    const take = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(take);
    const fd = fs.openSync(reading, "r");
    try {
      fs.readSync(fd, buffer, 0, take, 0);
    } finally {
      fs.closeSync(fd);
    }
    let end = take;
    if (size > take) {
      const newline = buffer.lastIndexOf(10);
      if (newline >= 0) end = newline + 1;
    }
    const texts = buffer.subarray(0, end).toString("utf8").split("\n");
    const roots = allowlist.roots;
    const verdicts = new Map<string, { root: string; projectId: string | null } | null>();
    const lowest = Math.max(
      EARLIEST_SECONDS,
      (now.getTime() - TUNING.shellRetentionDays * DAY_MS) / 1000,
    );
    const highest = (now.getTime() + DAY_MS) / 1000;
    let read = 0;
    let kept = 0;
    const checked = new Map<string, boolean>();
    const insert = shellCaptureWriter(db);
    withTransaction(db, () => {
      for (const text of texts) {
        const raw = text.endsWith("\r") ? text.slice(0, -1) : text;
        if (raw === "") continue;
        read += 1;
        const line = parseLine(raw, checked);
        if (line === null || line.seconds < lowest || line.seconds > highest) continue;
        let verdict = verdicts.get(line.folder);
        if (verdict === undefined) {
          const native = nativeFolder(line.folder);
          const root = native === null ? null : insideAllowlist(roots, native);
          verdict =
            native === null || root === null
              ? null
              : { root, projectId: projectForPath(db, native)?.id ?? null };
          verdicts.set(line.folder, verdict);
        }
        if (verdict === null) continue;
        insert({
          projectId: verdict.projectId,
          root: verdict.root,
          folder: nativeFolder(line.folder) ?? line.folder,
          program: line.program,
          subcommand: line.subcommand,
          exitCode: line.exitCode,
          shell: line.shell,
          at: new Date(line.seconds * 1000).toISOString(),
        });
        kept += 1;
      }
      pruneShellCapture(db, now);
    });
    // The rest of a large spool stays for the next call; a finished one is deleted.
    if (end < size) {
      const rest = `${reading}.rest-${String(process.pid)}`;
      copyTail(reading, end, size, rest);
      fs.renameSync(rest, reading);
    } else {
      fs.rmSync(reading, { force: true });
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
      replaceFile(
        path.join(dir, "last-ingest.txt"),
        `${now.toISOString()} read ${String(read)} kept ${String(kept)}\n`,
      );
    } catch {
      // The note is a convenience.
    }
    return { read, kept, dropped: read - kept };
  } finally {
    try {
      fs.rmSync(lock, { force: true });
    } catch {
      // A stale lock is cleared after a minute.
    }
  }
}
