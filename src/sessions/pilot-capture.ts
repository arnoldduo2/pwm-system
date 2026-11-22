import path from "node:path";
import { DAY_MS } from "../config/limits.js";
import { sha256 } from "../safety/hash.js";
import { int, text, textOrNull, withTransaction, type BrainDb } from "../storage/db.js";
import { audit } from "../storage/store.js";
import {
  PayloadRefusedError,
  TASK_OUTCOMES,
  TaskOutcomeInput,
  type ParsedTaskOutcome,
  type TaskOutcomeKind,
} from "./validate.js";

export { TASK_OUTCOMES, TaskOutcomeInput, type ParsedTaskOutcome, type TaskOutcomeKind };

/**
 * What the pilot measures by itself (Phase 5, slice 5.2.2): what a session read before its first
 * edit of each task, and the owner's verdict at the end of the task. For files, a hash of the path
 * and a size only; the verdict is the owner's own words, relayed by the session.
 *
 * A task is everything a session did after its previous task outcome (or since it started) up to
 * the outcome that closes it. Each file event carries the id of the outcome before it, so it
 * belongs to exactly one task. Reads are recorded only until the task's first edit, which is all
 * the "read at start" figure needs, and at most READS_PER_TASK of them.
 */

/** Reads recorded for one task at most. Reads beyond this are not recorded or counted. */
export const READS_PER_TASK = 500;
/** Task outcomes one session may record in a day. */
export const OUTCOMES_PER_DAY = 15;

export interface TaskOutcomeInfo {
  readonly id: number;
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly task: string;
  readonly outcome: TaskOutcomeKind;
  readonly missing: string;
  readonly ruleMissed: boolean;
  readonly otherSessionHelped: boolean;
  readonly createdAt: string;
}

function iso(db: BrainDb): string {
  return db.now().toISOString();
}

/** The id of the session's last task outcome, or 0 before the first. */
export function lastOutcomeId(db: BrainDb, sessionId: string): number {
  return int(
    db.sqlite
      .prepare("SELECT MAX(id) AS n FROM task_outcome WHERE session_id = ?")
      .get(sessionId) ?? {},
    "n",
  );
}

/** When the session's current task started: its last outcome, or the session's start. */
export function currentTaskStart(db: BrainDb, sessionId: string): string {
  const last = db.sqlite
    .prepare("SELECT created_at FROM task_outcome WHERE session_id = ? ORDER BY id DESC LIMIT 1")
    .get(sessionId);
  if (last !== undefined) return text(last, "created_at");
  const started = db.sqlite.prepare("SELECT started_at FROM session WHERE id = ?").get(sessionId);
  return started === undefined ? "" : text(started, "started_at");
}

/**
 * What is stored in place of a path: a short hash of the project and the path inside it, enough
 * to count a file once, and nothing that names it. Null for a file outside the project.
 */
export function pathKey(projectId: string, file: string, roots: readonly string[]): string | null {
  const rel = relativeInside(file, roots);
  return rel === null ? null : sha256(`${projectId}\n${rel.toLowerCase()}`).slice(0, 16);
}

/**
 * Record that a session read or edited a file. Reads after the task's first edit, and beyond
 * READS_PER_TASK, are not recorded; only the first edit of a task is.
 */
export function recordFileEvent(
  db: BrainDb,
  event: {
    sessionId: string;
    projectId: string;
    roots: readonly string[];
    kind: "read" | "edit";
    file: string;
    bytes: number;
  },
): boolean {
  return withTransaction(db, () => {
    const task = lastOutcomeId(db, event.sessionId);
    const counts = db.sqlite
      .prepare(
        `SELECT SUM(kind = 'edit') AS edits, SUM(kind = 'read') AS reads FROM session_file_event
         WHERE session_id = ? AND after_outcome = ?`,
      )
      .get(event.sessionId, task);
    if (int(counts ?? {}, "edits") > 0) return false;
    if (event.kind === "read" && int(counts ?? {}, "reads") >= READS_PER_TASK) return false;
    db.sqlite
      .prepare(
        `INSERT INTO session_file_event
           (session_id, project_id, kind, path, bytes, at, after_outcome)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.sessionId,
        event.projectId,
        event.kind,
        pathKey(event.projectId, event.file, event.roots),
        Math.max(0, Math.round(event.bytes)),
        iso(db),
        task,
      );
    return true;
  });
}

/** The file's path relative to the project root that holds it, or null when none does. */
export function relativeInside(file: string, roots: readonly string[]): string | null {
  const target = path.resolve(file);
  for (const root of roots) {
    const rel = path.relative(path.resolve(root), target);
    if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join("/");
    }
  }
  return null;
}

/**
 * Store the owner's verdict on the task just finished, which closes the task. Refused unless the
 * owner has sent the session a prompt since its previous outcome (or since it started): a verdict
 * is the answer to a question, and an answer needs a prompt.
 */
export function addTaskOutcome(
  db: BrainDb,
  session: { id: string; projectId: string | null },
  input: ParsedTaskOutcome,
): TaskOutcomeInfo {
  if (session.projectId === null) {
    throw new PayloadRefusedError(
      "task outcomes are recorded only in a registered project; this session is in none.",
    );
  }
  const projectId = session.projectId;
  return withTransaction(db, () => {
    const since = new Date(db.now().getTime() - DAY_MS).toISOString();
    const today = int(
      db.sqlite
        .prepare("SELECT COUNT(*) AS n FROM task_outcome WHERE session_id = ? AND created_at >= ?")
        .get(session.id, since) ?? {},
      "n",
    );
    if (today >= OUTCOMES_PER_DAY) {
      throw new PayloadRefusedError(
        `this session has already recorded ${String(OUTCOMES_PER_DAY)} task outcomes in the last day.`,
      );
    }
    const prompt = db.sqlite
      .prepare("SELECT last_prompt_at FROM session WHERE id = ?")
      .get(session.id);
    const lastPrompt = prompt === undefined ? null : textOrNull(prompt, "last_prompt_at");
    const previous = db.sqlite
      .prepare("SELECT created_at FROM task_outcome WHERE session_id = ? ORDER BY id DESC LIMIT 1")
      .get(session.id);
    if (
      lastPrompt === null ||
      (previous !== undefined && lastPrompt < text(previous, "created_at"))
    ) {
      throw new PayloadRefusedError(
        "no prompt from the user has reached this session since its last task outcome. Ask the user the question and record their answer after they reply.",
      );
    }
    const createdAt = iso(db);
    const result = db.sqlite
      .prepare(
        `INSERT INTO task_outcome (session_id, project_id, task, outcome, missing, rule_missed,
           other_session_helped, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        projectId,
        input.task,
        input.outcome,
        input.missing,
        input.ruleMissed ? 1 : 0,
        input.otherSessionHelped ? 1 : 0,
        createdAt,
      );
    audit(db, "agent", "task.outcome", session.id, { outcome: input.outcome });
    return {
      id: Number(result.lastInsertRowid),
      sessionId: session.id,
      projectId,
      task: input.task,
      outcome: input.outcome,
      missing: input.missing,
      ruleMissed: input.ruleMissed,
      otherSessionHelped: input.otherSessionHelped,
      createdAt,
    };
  });
}
