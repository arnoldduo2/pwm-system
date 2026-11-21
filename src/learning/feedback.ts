import { DAY_MS } from "../config/limits.js";
import { TUNING } from "../config/tuning.js";
import type { FeedbackEvent, FeedbackStatus, FeedbackWrite } from "../domain/learning.js";
import { int, text, textOrNull, withTransaction, type BrainDb, type Row } from "../storage/db.js";
import { audit } from "../storage/store.js";

/**
 * Feedback events: dated, append-only marks on an entry. A mark never changes the entry and
 * never adds a revision. What the marks add up to is worked out in `standing.ts` each time it is
 * asked for; who may mark what is decided in `service/learning-ops.ts`.
 */

/** This session has already marked this entry. One mark per entry per session. */
export class AlreadyMarkedError extends Error {
  constructor(
    readonly entryId: string,
    readonly feedbackId: number,
  ) {
    super(`This session has already marked ${entryId}.`);
    this.name = "AlreadyMarkedError";
  }
}

function fromRow(r: Row): FeedbackEvent {
  const severity = r["severity"];
  const weight = r["weight"];
  return {
    id: int(r, "id"),
    entryId: text(r, "entry_id"),
    kind: text(r, "kind") as FeedbackEvent["kind"],
    severity: typeof severity === "number" ? severity : null,
    weight: typeof weight === "number" ? weight : 0,
    reason: text(r, "reason"),
    sessionId: textOrNull(r, "session_id"),
    processSessionId: textOrNull(r, "process_session_id"),
    projectId: textOrNull(r, "project_id"),
    source: text(r, "source") as FeedbackEvent["source"],
    origin: text(r, "origin") as FeedbackEvent["origin"],
    status: text(r, "status") as FeedbackStatus,
    createdAt: text(r, "created_at"),
  };
}

export function getFeedback(db: BrainDb, id: number): FeedbackEvent | null {
  const r = db.sqlite.prepare("SELECT * FROM feedback_event WHERE id = ?").get(id);
  return r === undefined ? null : fromRow(r);
}

export function recordFeedback(db: BrainDb, write: FeedbackWrite): FeedbackEvent {
  return withTransaction(db, () => {
    if (write.sessionId !== null) {
      // One mark per entry per session, where the session is either identity this caller has:
      // the host session its server adopted, or the server process itself.
      const ids = [write.sessionId, write.processSessionId ?? write.sessionId];
      const existing = db.sqlite
        .prepare(
          `SELECT id FROM feedback_event WHERE entry_id = ?
             AND (session_id IN (?, ?) OR process_session_id IN (?, ?)) ORDER BY id LIMIT 1`,
        )
        .get(write.entryId, ...ids, ...ids);
      if (existing !== undefined) throw new AlreadyMarkedError(write.entryId, int(existing, "id"));
    }
    const weight = write.counted ? TUNING.markWeight[write.source] : 0;
    const result = db.sqlite
      .prepare(
        `INSERT INTO feedback_event (entry_id, kind, severity, weight, reason, session_id,
           process_session_id, project_id, source, origin, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        write.entryId,
        write.kind,
        write.severity,
        weight,
        write.reason,
        write.sessionId,
        write.processSessionId ?? null,
        write.projectId,
        write.source,
        write.origin,
        write.status,
        db.now().toISOString(),
      );
    const id = Number(result.lastInsertRowid);
    audit(db, write.source, "feedback.recorded", write.entryId, {
      feedback: id,
      kind: write.kind,
      origin: write.origin,
      status: write.status,
      counted: write.counted,
    });
    return getFeedback(db, id) as FeedbackEvent;
  });
}

/** Moves only `pending-review -> applied | rejected` and `applied -> rejected`. */
export function setFeedbackStatus(
  db: BrainDb,
  id: number,
  status: FeedbackStatus,
  actor: string,
): void {
  withTransaction(db, () => {
    const current = getFeedback(db, id);
    if (current === null || current.status === status) return;
    const allowed =
      (current.status === "pending-review" && status !== "pending-review") ||
      (current.status === "applied" && status === "rejected");
    if (!allowed)
      throw new Error(`Feedback ${String(id)} cannot go from ${current.status} to ${status}.`);
    db.sqlite.prepare("UPDATE feedback_event SET status = ? WHERE id = ?").run(status, id);
    audit(db, actor, "feedback.status", current.entryId, { feedback: id, status });
  });
}

/**
 * The one move back: a mark a reviewer struck out counts again while a second reviewer's
 * disagreement waits for the owner. Anything that is not `rejected` is left alone.
 */
export function reinstateFeedback(db: BrainDb, id: number, actor: string): void {
  withTransaction(db, () => {
    const current = getFeedback(db, id);
    if (current?.status !== "rejected") return;
    db.sqlite.prepare("UPDATE feedback_event SET status = 'applied' WHERE id = ?").run(id);
    audit(db, actor, "feedback.status", current.entryId, {
      feedback: id,
      status: "applied",
      why: "disagreement",
    });
  });
}

export function feedbackOf(db: BrainDb, entryId: string): FeedbackEvent[] {
  return db.sqlite
    .prepare("SELECT * FROM feedback_event WHERE entry_id = ? ORDER BY id")
    .all(entryId)
    .map(fromRow);
}

/** How many marks a session has made in the last day, for the daily cap. */
export function marksToday(db: BrainDb, sessionId: string): number {
  const since = new Date(db.now().getTime() - DAY_MS).toISOString();
  return int(
    db.sqlite
      .prepare("SELECT COUNT(*) AS n FROM feedback_event WHERE session_id = ? AND created_at >= ?")
      .get(sessionId, since) ?? {},
    "n",
  );
}
