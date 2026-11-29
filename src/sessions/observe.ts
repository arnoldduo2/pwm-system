import fs from "node:fs";
import path from "node:path";
import { redact } from "../safety/redact.js";
import { looksSecret } from "../safety/secrets.js";
import { plain } from "../safety/text.js";
import { DAY_MS } from "../config/limits.js";
import { int, withTransaction, type BrainDb } from "../storage/db.js";
import { audit, isInside, normalisePath } from "../storage/store.js";
import { getObserveMark, setObserveMark } from "./capture-store.js";
import { addSessionRecord, getSession, type SessionRecordInfo } from "./ledger.js";
import { sliceAfterMark } from "./lines.js";
import {
  LIMITS,
  SessionRecordInput,
  examine,
  looksLikeTranscript,
  type ParsedSessionRecord,
} from "./validate.js";

/**
 * Project Brain records what a session did, from the session's own transcript (Phase 5, stage
 * 5.4): plain extraction on this PC, no AI. Each reading starts where the last one stopped, takes
 * complete lines only, and turns them into one observed session record: what the owner asked,
 * decisions taken in dialogs, files changed, commits, commands and tests run, and task ids
 * mentioned. Everything stored is plain, secret-checked, redacted and within the record limits;
 * anything doubtful is left out, never trimmed into something misleading.
 */

/** The most read in one go; the rest is read next time. */
export const MAX_READ_BYTES = 4 * 1024 * 1024;
/** The most readings one hook takes when it reads a transcript to its end. */
export const DRAIN_READINGS = 16;
/** How far before a reading the tool call behind one of its results is looked for. */
const LOOK_BACK_BYTES = 1024 * 1024;

const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const TEST_COMMAND =
  /\b(test|tests|vitest|jest|pytest|mocha|playwright|ctest|phpunit|rspec)\b|\bgo test\b|\bcargo test\b/;
const TASK_ID = /\b(P\d{1,2}(?:\.\d{1,2}){0,2}(?:-[A-Z0-9]{1,3})?)\b/g;

/** Shapes of secrets the general check does not know: such a line is left out. */
const MORE_SECRETS = [
  /(^|\s)-u\s+\S+:\S+/, // curl -u user:password
  /\bBasic\s+[A-Za-z0-9+/=]{8,}/i,
  /\b(mysql|mariadb|psql|sshpass)\b.*\s-p\S{2,}/i,
  /\b(password|passwd|pwd|passphrase|secret|token|api[ -]?key|pin)(\s+is\s+|\s*[=:]\s*)\S+/i,
];

/**
 * Cut a long text to `max` characters. The mark is three plain dots: the one-character ellipsis
 * grows to three when the text is made plain again during validation, past the limit.
 */
function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

/** One clean line for a record, or null when it is empty, secret-like or doubtful. */
export function cleanLine(value: string, max: number): string | null {
  const first =
    plain(value)
      .replace(/\r/g, "")
      .split("\n")
      .find((l) => l.trim() !== "") ?? "";
  const flat = first.replace(/\s+/g, " ").trim();
  if (flat === "" || looksSecret(flat) || looksLikeTranscript(flat)) return null;
  if (MORE_SECRETS.some((re) => re.test(flat))) return null;
  let safe: string;
  try {
    safe = redact(flat).text;
  } catch {
    return null;
  }
  return cut(safe, max);
}

/** True when a transcript path is one Claude Code itself keeps, so it may be read. */
export function isHostTranscript(file: string, home: string): boolean {
  if (path.extname(file).toLowerCase() !== ".jsonl") return false;
  let real: string;
  try {
    real = fs.realpathSync(file);
  } catch {
    return false;
  }
  return isInside(real, path.join(home, ".claude", "projects"));
}

type Json = Record<string, unknown>;
const asRecord = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/**
 * A command as kept: its program and subcommand only ("pnpm test", "pnpm exec vitest"), never its
 * arguments, which is where hosts, paths and secrets sit.
 */
export function commandName(command: string): string {
  const words = command.trim().split(/\s+/);
  const kept: string[] = [];
  for (const w of words) {
    if (kept.length >= 3) break;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) && kept.length === 0) continue; // VAR=value prefix
    if (w.startsWith("-") || /[=/:\\"'`$|&;<>]/.test(w)) break;
    kept.push(w);
  }
  return kept.join(" ");
}

/** Text of a tool result, however the host shaped it. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => str(asRecord(c)["text"]) ?? "")
      .filter((t) => t !== "")
      .join("\n");
  }
  return "";
}

export interface Observation {
  readonly asked: readonly string[];
  readonly choices: readonly { question: string; options: string[]; chosen: string }[];
  readonly filesChanged: readonly string[];
  readonly commits: readonly string[];
  readonly tests: readonly { command: string; passed: boolean }[];
  readonly commandsRun: number;
  readonly commandsFailed: number;
  readonly tasks: readonly string[];
}

/** The text typed in a user event, or "": not hook or subagent text, not a tool result. */
function typedText(event: Json): string {
  if (str(event["type"]) !== "user") return "";
  const content = asRecord(event["message"])["content"];
  if (
    event["isSidechain"] === true ||
    event["isMeta"] === true ||
    event["isCompactSummary"] === true ||
    event["isVisibleInTranscriptOnly"] === true ||
    (Array.isArray(content) && content.some((c) => asRecord(c)["type"] === "tool_result"))
  ) {
    return "";
  }
  const typed =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .map(asRecord)
            .filter((c) => c["type"] === "text")
            .map((c) => str(c["text"]) ?? "")
            .join("\n")
        : "";
  return /^\s*\[Request interrupted/.test(typed) ? "" : typed;
}

function parseLine(raw: string): Json {
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** True for a line where the owner began something: a typed prompt or a slash command. */
function isPrompt(raw: string): boolean {
  const typed = typedText(parseLine(raw));
  return typed.trim() !== "" && (!/^\s*</.test(typed) || /^\s*<command-/.test(typed));
}

/** What the host records for a dialog question the owner never answered: not a choice. */
// Two notice forms, matched whole: the bracketed one is what Claude Code transcripts hold; the
// bare one is kept as a variant that was not found there. Anything shorter, longer or worded
// otherwise is the owner's own answer. An answer typed word for word as a notice reads as one.
const UNANSWERED =
  /^(?:\[User did not answer this question — they sent a message instead\. Treat that message as their response; do not re-ask\.\]|User did not answer this question — they sent a message instead\. Treat that message as their response\.)$/;

/**
 * Pull the facts out of transcript lines. `projectRoot` decides which changed files are named
 * (files elsewhere are counted only as commands are, never named). `earlier` is what came just
 * before these lines: it only tells which tool call a result here answers.
 */
export function extract(
  lines: readonly string[],
  projectRoot: string,
  earlier: readonly string[] = [],
): Observation {
  const asked: string[] = [];
  const choices: { question: string; options: string[]; chosen: string }[] = [];
  const edits: { id: string | undefined; file: string }[] = [];
  const failedUses = new Set<string>();
  const commits: string[] = [];
  const tests: { command: string; passed: boolean }[] = [];
  const tasks = new Set<string>();
  const uses = new Map<string, { name: string; input: Json }>();
  let commandsRun = 0;
  let commandsFailed = 0;
  const noteTasks = (t: string) => {
    for (const m of t.matchAll(TASK_ID)) if (m[1] !== undefined) tasks.add(m[1]);
  };

  for (const raw of earlier) {
    const content = asRecord(parseLine(raw)["message"])["content"];
    if (!Array.isArray(content)) continue;
    for (const c of content.map(asRecord)) {
      const id = str(c["id"]);
      if (c["type"] !== "tool_use" || id === undefined) continue;
      uses.set(id, { name: str(c["name"]) ?? "", input: asRecord(c["input"]) });
    }
  }

  for (const raw of lines) {
    const event = parseLine(raw);
    const type = str(event["type"]);
    const message = asRecord(event["message"]);
    const content = message["content"];
    const sidechain = event["isSidechain"] === true;

    if (type === "user") {
      // What the owner typed: not hook or system text, not a subagent's prompt, not a tool result.
      const typed = typedText(event);
      const ownerTyped = typed.trim() !== "" && !/^\s*</.test(typed);
      if (ownerTyped) {
        noteTasks(typed);
        const line = cleanLine(typed, LIMITS.item - 8);
        if (line !== null) asked.push(line);
      }
      if (Array.isArray(content)) {
        for (const c of content.map(asRecord)) {
          if (c["type"] !== "tool_result") continue;
          // A failed or denied call changed nothing.
          if (c["is_error"] === true) failedUses.add(str(c["tool_use_id"]) ?? "");
          const use = uses.get(str(c["tool_use_id"]) ?? "");
          if (use === undefined) continue;
          const output = resultText(c["content"]);
          const failed = c["is_error"] === true || /^Exit code [1-9]\d*\s*$/m.test(output);
          if (use.name === "Bash") {
            const command = str(use.input["command"]) ?? "";
            commandsRun += 1;
            if (failed) commandsFailed += 1;
            const name = commandName(command);
            const shown = name === "" ? null : cleanLine(name, LIMITS.item - 20);
            if (shown !== null && TEST_COMMAND.test(name)) {
              tests.push({ command: shown, passed: !failed });
            }
            if (/\bgit\b[^\n]*\bcommit\b/.test(command) && !failed) {
              const made = /\[[^\]\s]+(?: \([^)]*\))? ([0-9a-f]{7,40})\] ([^\n]+)/.exec(output);
              const commit =
                made === null
                  ? null
                  : cleanLine(`${made[1] ?? ""} ${made[2] ?? ""}`, LIMITS.item - 10);
              if (commit !== null) commits.push(commit);
            }
          } else if (use.name === "AskUserQuestion" && !sidechain) {
            // The owner's answers, as the host records them: "question"="answer". A subagent's
            // dialog is not the owner's decision.
            const questions = Array.isArray(use.input["questions"])
              ? use.input["questions"].map(asRecord)
              : [];
            for (const m of output.matchAll(/"([^"]{1,600})"="([^"]{0,600})"/g)) {
              const asked_ = m[1] ?? "";
              const answer = m[2] ?? "";
              if (UNANSWERED.test(answer.trim())) continue;
              const q = questions.find((x) => (str(x["question"]) ?? "") === asked_);
              const options = (Array.isArray(q?.["options"]) ? q["options"] : [])
                .map((o) => cleanLine(str(asRecord(o)["label"]) ?? "", LIMITS.shortItem))
                .filter((o): o is string => o !== null)
                .slice(0, LIMITS.options);
              const question = cleanLine(asked_, LIMITS.item);
              const chosen = cleanLine(answer, LIMITS.shortItem);
              if (question !== null && chosen !== null) {
                noteTasks(`${asked_} ${answer}`);
                choices.push({ question, options, chosen });
              }
            }
          }
        }
      }
    }

    if (type === "assistant" && Array.isArray(content)) {
      for (const c of content.map(asRecord)) {
        if (c["type"] !== "tool_use") continue;
        const name = str(c["name"]) ?? "";
        const input = asRecord(c["input"]);
        const id = str(c["id"]);
        if (id !== undefined) uses.set(id, { name, input });
        if (EDIT_TOOLS.has(name)) {
          const file = str(input["file_path"]) ?? str(input["notebook_path"]);
          if (file !== undefined) {
            const rel = path.relative(path.resolve(projectRoot), path.resolve(file));
            if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) {
              const shown = cleanLine(rel.split(path.sep).join("/"), LIMITS.shortItem);
              if (shown !== null) edits.push({ id, file: shown });
            }
          }
        }
      }
    }
  }
  return {
    asked,
    choices,
    filesChanged: [
      ...new Set(
        edits.filter((e) => e.id === undefined || !failedUses.has(e.id)).map((e) => e.file),
      ),
    ],
    commits,
    tests,
    commandsRun,
    commandsFailed,
    tasks: [...tasks].sort(),
  };
}

/** Nothing worth a record: no prompt, no change, no decision, no command. */
function isEmpty(o: Observation): boolean {
  return (
    o.asked.length === 0 &&
    o.choices.length === 0 &&
    o.filesChanged.length === 0 &&
    o.commits.length === 0 &&
    o.commandsRun === 0
  );
}

/** The observed record for one reading, inside the record limits. */
export function recordOf(o: Observation): SessionRecordInput {
  const testsPassed = o.tests.filter((t) => t.passed).length;
  const testsFailed = o.tests.length - testsPassed;
  const parts = [
    o.tasks.length === 0 ? "" : `tasks ${o.tasks.slice(0, 6).join(", ")}`,
    o.filesChanged.length === 0 ? "" : `${String(o.filesChanged.length)} files changed`,
    o.commits.length === 0 ? "" : `${String(o.commits.length)} commits`,
    o.tests.length === 0
      ? ""
      : `tests ${String(testsPassed)} passed${testsFailed > 0 ? `, ${String(testsFailed)} failed` : ""}`,
    o.choices.length === 0 ? "" : `${String(o.choices.length)} decisions`,
  ].filter((p) => p !== "");
  const title = cut(
    `Observed: ${parts.length === 0 ? `${String(o.asked.length)} prompts` : parts.join("; ")}`,
    LIMITS.title,
  );
  const files =
    o.filesChanged.length === 0
      ? []
      : [
          cut(
            `Files changed: ${o.filesChanged.slice(0, 12).join(", ")}${o.filesChanged.length > 12 ? ` and ${String(o.filesChanged.length - 12)} more` : ""}`,
            LIMITS.item,
          ),
        ];
  const achieved = [
    ...o.commits.slice(-4).map((c) => cut(`Commit ${c}`, LIMITS.item)),
    ...files,
    ...o.tests
      .slice(-3)
      .map((t) => cut(`Test ${t.passed ? "passed" : "FAILED"}: ${t.command}`, LIMITS.item)),
    ...(o.commandsRun === 0
      ? []
      : [`Commands run: ${String(o.commandsRun)}, failed: ${String(o.commandsFailed)}`]),
  ].slice(0, LIMITS.itemsPerList);
  return {
    trigger: "manual",
    status: "in-progress",
    title,
    span: cut(o.tasks.slice(0, 8).join(", "), LIMITS.span),
    achieved,
    decisions: [],
    questions: [],
    choices: o.choices.slice(-LIMITS.itemsPerList),
    // What the owner asked for, latest last: carried as the open items of this stretch.
    openItems: o.asked.slice(-6).map((a) => cut(`Asked: ${a}`, LIMITS.item)),
    artifacts: [],
    entries: [],
  };
}

export interface ObserveResult {
  readonly record: SessionRecordInfo | null;
  readonly bytesRead: number;
  /** True when the transcript has more to read than this reading took. */
  readonly more: boolean;
}

/** Observed records one session may get in a day; readings beyond wait for the next day. */
export const OBSERVED_PER_DAY = 48;

function sameFile(a: string, b: string): boolean {
  try {
    const ra = path.normalize(fs.realpathSync(a));
    const rb = path.normalize(fs.realpathSync(b));
    return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
  } catch {
    return false;
  }
}

/**
 * The transcript this session may be read from: the one the host named when the session started.
 * A path given later is used only when it is that same file, or when its file name is the host's
 * own session id (Claude Code names transcripts that way, so a moved one keeps it). The name that
 * counts is that of the real file, so a link cannot lend another transcript this one's name.
 * Anything else is refused, so one session cannot have another session's transcript recorded under it.
 */
export function transcriptFor(
  stored: string | null,
  given: string | undefined,
  hostSessionId: string,
  home: string,
): string | null {
  const known = given === undefined || (stored !== null && sameFile(given, stored));
  const candidate = known ? stored : given;
  if (candidate === null) return null;
  if (!isHostTranscript(candidate, home)) return null;
  const real = fs.realpathSync(candidate);
  if (!known && path.basename(real, path.extname(real)) !== hostSessionId) return null;
  return real;
}

/**
 * `transcriptFor` for a hook of this session: when the transcript it names is accepted at a new
 * place (the host moved it), the session's pointer follows.
 */
export function adoptTranscript(
  db: BrainDb,
  sessionId: string,
  given: string | undefined,
  hostSessionId: string,
  home: string,
): string | null {
  const stored = getSession(db, sessionId)?.transcriptPointer ?? null;
  const file = transcriptFor(stored, given, hostSessionId, home);
  if (file === null || given === undefined || given.length > 1024) return file;
  if (stored === null || !sameFile(given, stored)) {
    db.sqlite
      .prepare("UPDATE session SET transcript_pointer = ? WHERE id = ?")
      .run(normalisePath(given), sessionId);
  }
  return file;
}

/**
 * The part of a record that may be stored: items are added one by one and a refused one (a
 * choice first loses its options) is left out, so nothing refused can hold the reading back.
 * Null when not even the bare record is acceptable.
 */
function acceptable(record: SessionRecordInput): ParsedSessionRecord | null {
  const whole = examine(SessionRecordInput, record);
  if (whole.ok) return whole.data;
  let kept: SessionRecordInput = { ...record, achieved: [], choices: [], openItems: [] };
  const bare = examine(SessionRecordInput, kept);
  if (!bare.ok) return null;
  let data = bare.data;
  const add = (next: SessionRecordInput): boolean => {
    const result = examine(SessionRecordInput, next);
    if (!result.ok) return false;
    kept = next;
    data = result.data;
    return true;
  };
  for (const item of record.achieved ?? []) {
    add({ ...kept, achieved: [...(kept.achieved ?? []), item] });
  }
  for (const choice of record.choices ?? []) {
    const choices = kept.choices ?? [];
    if (!add({ ...kept, choices: [...choices, choice] })) {
      add({ ...kept, choices: [...choices, { ...choice, options: [] }] });
    }
  }
  for (const item of record.openItems ?? []) {
    add({ ...kept, openItems: [...(kept.openItems ?? []), item] });
  }
  return data;
}

/**
 * Read the session's transcript from where the last reading stopped and record what it shows.
 * Returns a null record when nothing new was worth recording. All of it runs in one transaction,
 * so two hooks firing together cannot record the same lines twice.
 */
export function observeSession(
  db: BrainDb,
  sessionId: string,
  options: { home: string; projectRoot: string; hostSessionId: string; transcript?: string },
): ObserveResult {
  const none = { record: null, bytesRead: 0, more: false };
  const session = getSession(db, sessionId);
  if (session === null || session.projectId === null) return none;
  const file = adoptTranscript(
    db,
    sessionId,
    options.transcript,
    options.hostSessionId,
    options.home,
  );
  if (file === null) return none;
  return withTransaction(db, (): ObserveResult => {
    if (observedToday(db, sessionId) >= OBSERVED_PER_DAY) return none;
    const offsetRow = db.sqlite
      .prepare("SELECT transcript_offset FROM session WHERE id = ?")
      .get(sessionId);
    const offset = offsetRow === undefined ? 0 : int(offsetRow, "transcript_offset");
    const chunk = readNewLines(file, offset);
    if (chunk === null) return none;
    if (chunk.skipped) {
      db.sqlite
        .prepare("UPDATE session SET transcript_offset = ? WHERE id = ?")
        .run(chunk.next, sessionId);
      return { record: null, bytesRead: chunk.next - chunk.from, more: chunk.more };
    }
    if (chunk.next === chunk.from) return { record: null, bytesRead: 0, more: true };
    const nextOffset = chunk.next;
    const earlier = linesBefore(file, chunk.from);
    const observation = extract(chunk.lines, options.projectRoot, earlier);
    const input = isEmpty(observation) ? null : acceptable(recordOf(observation));
    const record =
      input === null ? null : addSessionRecord(db, sessionId, input, { observed: true });
    db.sqlite
      .prepare("UPDATE session SET transcript_offset = ? WHERE id = ?")
      .run(nextOffset, sessionId);
    return { record, bytesRead: nextOffset - chunk.from, more: chunk.more };
  });
}

/**
 * `observeSession` for a host that reports its context as lines (OpenCode): record what is new
 * since the observe mark, then move the mark to `mark`, in one transaction.
 */
export function observeLines(
  db: BrainDb,
  sessionId: string,
  options: {
    projectRoot: string;
    lines: readonly string[];
    mark: string;
    fork?: boolean | undefined;
  },
): SessionRecordInfo | null {
  return withTransaction(db, () => {
    const stored = getObserveMark(db, sessionId);
    if (stored === options.mark || observedToday(db, sessionId) >= OBSERVED_PER_DAY) return null;
    const slice = sliceAfterMark(options.lines, stored, { fork: options.fork });
    if (slice.lost === "mark-lost") audit(db, "system", "capture.observe_mark_lost", sessionId);
    const observation = extract(slice.lines, options.projectRoot);
    const input = isEmpty(observation) ? null : acceptable(recordOf(observation));
    const record =
      input === null ? null : addSessionRecord(db, sessionId, input, { observed: true });
    setObserveMark(db, sessionId, options.mark);
    return record;
  });
}

/** Observed records the session was given in the last day. */
function observedToday(db: BrainDb, sessionId: string): number {
  const since = new Date(db.now().getTime() - DAY_MS).toISOString();
  const found = db.sqlite
    .prepare(
      `SELECT COUNT(*) AS n FROM session_record
       WHERE session_id = ? AND trigger = 'observed' AND created_at >= ?`,
    )
    .get(sessionId, since);
  return int(found ?? {}, "n");
}

/**
 * The complete lines in the transcript after `offset`, at most one reading's worth. `next` is the
 * offset just after them. A file smaller than `offset` was replaced, so reading starts again at
 * 0 (`from`). Null when there is nothing new. With no complete line yet (one still being written)
 * `next` stays at `from`; a single line longer than a whole reading (a pasted image, a huge tool
 * result) is skipped, so it cannot stall the reader: `skipped` is true and `next` is past it.
 */
export function readNewLines(
  file: string,
  offset: number,
): { lines: string[]; from: number; next: number; more: boolean; skipped: boolean } | null {
  const size = fs.statSync(file).size;
  const from = size < offset ? 0 : offset;
  if (size === from) return null;
  const fd = fs.openSync(file, "r");
  try {
    const length = Math.min(size - from, MAX_READ_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, from);
    const lastNewline = buffer.lastIndexOf(0x0a);
    if (lastNewline === -1) {
      if (length < MAX_READ_BYTES) {
        return { lines: [], from, next: from, more: true, skipped: false };
      }
      const end = nextNewline(fd, from + length, size);
      const next = end === -1 ? from : end + 1;
      return { lines: [], from, next, more: next < size, skipped: true };
    }
    const next = from + lastNewline + 1;
    const lines = buffer
      .subarray(0, lastNewline + 1)
      .toString("utf8")
      .split("\n")
      .filter((l) => l.trim() !== "");
    return { lines, from, next, more: next < size, skipped: false };
  } finally {
    fs.closeSync(fd);
  }
}

/** The complete lines in the last stretch of the transcript before `offset`. */
export function linesBefore(file: string, offset: number): string[] {
  const start = Math.max(0, offset - LOOK_BACK_BYTES);
  if (offset <= start) return [];
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(offset - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8").split("\n");
    // The first piece is the tail of a line unless the stretch begins the file.
    return start === 0 ? lines : lines.slice(1);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The lines where the owner last began something (a typed prompt or a slash command), newest
 * first, at most `count`, looking back from the transcript's end. A line too long for one piece
 * is passed over.
 */
export function latestPrompts(file: string, count: number): { at: number; line: string }[] {
  const found: { at: number; line: string }[] = [];
  const fd = fs.openSync(file, "r");
  try {
    let end = fs.fstatSync(fd).size;
    while (end > 0 && found.length < count) {
      const start = Math.max(0, end - MAX_READ_BYTES);
      const buffer = Buffer.alloc(end - start);
      fs.readSync(fd, buffer, 0, buffer.length, start);
      // Where the first whole line of this piece begins.
      const first = start === 0 ? 0 : buffer.indexOf(0x0a) + 1;
      const here: { at: number; line: string }[] = [];
      for (let at = first; at < buffer.length;) {
        const newline = buffer.indexOf(0x0a, at);
        const stop = newline === -1 ? buffer.length : newline;
        const line = buffer.toString("utf8", at, stop);
        if (isPrompt(line)) here.push({ at: start + at, line });
        at = stop + 1;
      }
      found.push(...here.reverse());
      // The next piece ends where this one's first whole line began, or further back.
      end = first > 0 && start + first < end ? start + first : start;
    }
    return found.slice(0, count);
  } finally {
    fs.closeSync(fd);
  }
}

/** Where the next line break after `from` is, reading in 1 MB pieces; -1 when there is none. */
function nextNewline(fd: number, from: number, size: number): number {
  const piece = Buffer.alloc(1024 * 1024);
  for (let at = from; at < size; at += piece.length) {
    const n = fs.readSync(fd, piece, 0, Math.min(piece.length, size - at), at);
    const i = piece.subarray(0, n).indexOf(0x0a);
    if (i !== -1) return at + i;
  }
  return -1;
}
