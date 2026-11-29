import fs from "node:fs";
import path from "node:path";
import type { ProjectRecord } from "../domain/entry.js";
import type { ProjectPosition } from "../domain/pack.js";
import { decodeText } from "../safety/secrets.js";
import type { BrainDb } from "../storage/db.js";
import { isInside, projectForPath } from "../storage/store.js";
import { listMemoryFiles, secretLikeName } from "./memory-files.js";

/**
 * Where a project stands (owner decision 2026-11-29): how many items of its task list have which
 * status, in a fixed set of words. Nothing from any file is repeated: no title, id, note, status
 * as written, or log text. That is why a task list kept as a pointer only can still be counted.
 */

/** A longer task list is not counted. */
export const MAX_TASK_BYTES = 1024 * 1024;
const MAX_DEPTH = 32;
const MAX_VALUES = 100_000;
/** Longer than every word below, so a longer status is "other" without being looked at. */
const MAX_STATUS_LENGTH = 20;
const MAX_TASK_FILES = 3;
const JOURNAL_LIST = ".claude/project-journal/tasks.json";
const NOT_COUNTED = "the task list could not be counted";
const NONE_FOUND = "no task list with statuses was found";
/** The reasons a memory file is skipped for although it is still the project's task list. */
const UNREADABLE: readonly string[] = ["larger than 2 MB", "not readable as text"];

/** The only words a position can hold, in the order they are given, with what counts as each. */
const VOCABULARY = [
  [
    "done",
    ["done", "complete", "completed", "closed", "finished", "shipped", "merged", "resolved"],
  ],
  ["in progress", ["in progress", "doing", "active", "started", "wip", "current"]],
  ["blocked", ["blocked", "on hold", "waiting", "stalled"]],
  [
    "not started",
    [
      "not started",
      "todo",
      "to do",
      "pending",
      "open",
      "planned",
      "backlog",
      "queued",
      "new",
      "ready",
    ],
  ],
  ["cancelled", ["cancelled", "canceled", "dropped", "wont do"]],
  ["other", []],
] as const;
type StatusWord = (typeof VOCABULARY)[number][0];

const WORD_FOR = new Map<string, StatusWord>(
  VOCABULARY.flatMap(([word, written]) => written.map((w) => [w, word] as const)),
);

function wordFor(status: unknown): StatusWord {
  if (typeof status !== "string" || status.length > MAX_STATUS_LENGTH) return "other";
  return WORD_FOR.get(status.trim().toLowerCase().replace(/[-_]/g, " ")) ?? "other";
}

/**
 * The number of objects with a "status" field, by fixed word; words with none are left out. Null
 * when the text is not JSON, or is too long, too deep or holds too many values to be counted.
 */
export function countTaskStatuses(raw: string): Record<string, number> | null {
  if (Buffer.byteLength(raw) > MAX_TASK_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch {
    return null;
  }
  const counts: Record<string, number> = {};
  // Walked with its own stack, so nesting cannot overflow the call stack.
  const stack: { value: unknown; depth: number }[] = [{ value: parsed, depth: 0 }];
  let values = 1;
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const { value, depth } = next;
    if (value === null || typeof value !== "object") continue;
    if (depth >= MAX_DEPTH) return null;
    const isTask = !Array.isArray(value) && Object.hasOwn(value, "status");
    if (isTask) {
      const word = wordFor((value as { status: unknown }).status);
      counts[word] = (counts[word] ?? 0) + 1;
    }
    for (const [key, child] of Object.entries(value)) {
      values += 1;
      if (values > MAX_VALUES) return null;
      if (!(isTask && key === "status")) stack.push({ value: child, depth: depth + 1 });
    }
  }
  return counts;
}

function sentence(counts: Record<string, number>): string | null {
  const parts = VOCABULARY.flatMap(([word]) => {
    const n = counts[word] ?? 0;
    return n === 0 ? [] : [{ word, n }];
  });
  const total = parts.reduce((sum, p) => sum + p.n, 0);
  if (total === 0) return null;
  const items = total === 1 ? "item" : "items";
  const listed = parts.map((p) => `${String(p.n)} ${p.word}`).join(", ");
  return `${String(total)} ${items} with a status: ${listed}`;
}

/** A project's file as it is on disk now; null when it is gone or is not this project's. */
function liveFile(
  db: BrainDb,
  project: ProjectRecord,
  rel: string,
): { file: string; stat: fs.Stats } | null {
  const root = project.roots[0];
  if (root === undefined) return null;
  try {
    const realRoot = fs.realpathSync(root);
    const file = fs.realpathSync(path.join(root, ...rel.split("/")));
    if (!isInside(file, realRoot)) return null;
    const owner = projectForPath(db, path.join(root, path.relative(realRoot, file)));
    if (owner?.id !== project.id) return null;
    const stat = fs.statSync(file);
    return stat.isFile() ? { file, stat } : null;
  } catch {
    return null;
  }
}

/**
 * The project's position from its tasks.json as it is now: the journal's list first, otherwise the
 * most recently changed. Null when the project's memory files say nothing about where it stands.
 */
export function projectPosition(db: BrainDb, project: ProjectRecord): ProjectPosition | null {
  const rows = listMemoryFiles(db, project.id).filter(
    (r) => !r.missing && r.override !== "exclude" && !secretLikeName(r.path),
  );
  const journalFirst = (rel: string) => (rel.toLowerCase() === JOURNAL_LIST ? 0 : 1);
  const lists = rows
    .filter((r) => path.posix.basename(r.path).toLowerCase() === "tasks.json")
    .filter((r) => !r.path.toLowerCase().split("/").includes(".vscode"))
    .filter((r) => r.role !== "skipped" || UNREADABLE.includes(r.reason))
    .sort(
      (a, b) =>
        journalFirst(a.path) - journalFirst(b.path) ||
        (b.changedAt ?? "").localeCompare(a.changedAt ?? "") ||
        a.path.localeCompare(b.path),
    )
    .slice(0, MAX_TASK_FILES);
  for (const list of lists) {
    const live = liveFile(db, project, list.path);
    if (live === null) continue;
    let raw: string | null = null;
    try {
      if (live.stat.size <= MAX_TASK_BYTES) raw = decodeText(fs.readFileSync(live.file));
    } catch {
      continue;
    }
    const counts = raw === null ? null : countTaskStatuses(raw);
    const text = counts === null ? NOT_COUNTED : sentence(counts);
    if (text === null) continue;
    return { artifactId: list.artifactId, changedAt: live.stat.mtime.toISOString(), text };
  }
  const somethingThere = rows.some(
    (r) => (r.role === "status" || r.role === "tasks") && liveFile(db, project, r.path) !== null,
  );
  return somethingThere ? { artifactId: null, changedAt: null, text: NONE_FOUND } : null;
}
