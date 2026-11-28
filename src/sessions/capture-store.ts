import { int, withTransaction, type BrainDb } from "../storage/db.js";

/**
 * The end-of-task capture ask keeps its place in the session (`capture_offset`) and one row per
 * substantive task (`task_capture`: asked, or saved for without an ask). Nothing here reads a
 * transcript or decides whether to ask. `capture_moved_at` only says that the session has a place
 * (set when it was given one, and when the place moved); when it was stamped decides nothing.
 */

/** Where the last ask ended in the session's transcript; 0 before the first ask. */
export function getCaptureOffset(db: BrainDb, sessionId: string): number {
  const r = db.sqlite.prepare("SELECT capture_offset FROM session WHERE id = ?").get(sessionId);
  return r === undefined ? 0 : int(r, "capture_offset");
}

/** Set once the session has a capture place; null for a row that never had one. */
export function captureMovedAt(db: BrainDb, sessionId: string): string | null {
  const r = db.sqlite
    .prepare("SELECT capture_moved_at AS at FROM session WHERE id = ?")
    .get(sessionId);
  const at = r?.["at"];
  return typeof at === "string" ? at : null;
}

/** The owner's latest prompt to the session, or null when none was noted. */
function lastPromptAt(db: BrainDb, sessionId: string): string | null {
  const r = db.sqlite
    .prepare("SELECT last_prompt_at AS at FROM session WHERE id = ?")
    .get(sessionId);
  const at = r?.["at"];
  return typeof at === "string" ? at : null;
}

/**
 * Where "the agent saved something for this task" starts looking: the later of the owner's latest
 * prompt and the last task stored (asked, or saved for), else the session's start. A task begins
 * at the owner's prompt, so a save made in reply to an ask (always before the next prompt) never
 * counts for the next task. A Stop that stores nothing leaves the window alone.
 */
export function saveWindowStart(db: BrainDb, sessionId: string, startedAt: string): string {
  const r = db.sqlite
    .prepare("SELECT MAX(asked_at) AS at FROM task_capture WHERE session_id = ?")
    .get(sessionId);
  const task = r?.["at"];
  const marks = [lastPromptAt(db, sessionId), typeof task === "string" ? task : null].filter(
    (m): m is string => m !== null,
  );
  return marks.length === 0 ? startedAt : marks.reduce((a, b) => (a >= b ? a : b));
}

/** True when an ask was made since the owner's latest prompt (or at all, when none was noted). */
export function askedSincePrompt(db: BrainDb, sessionId: string): boolean {
  return (
    db.sqlite
      .prepare(
        `SELECT 1 AS n FROM task_capture
         WHERE session_id = ? AND outcome = 'asked' AND asked_at >= ? LIMIT 1`,
      )
      .get(sessionId, lastPromptAt(db, sessionId) ?? "") !== undefined
  );
}

/** True when a stored task's span reaches past `offset`. */
export function coveredByTask(db: BrainDb, sessionId: string, offset: number): boolean {
  return (
    db.sqlite
      .prepare("SELECT 1 AS n FROM task_capture WHERE session_id = ? AND span_to > ? LIMIT 1")
      .get(sessionId, offset) !== undefined
  );
}

/** Give a session its capture place: what its transcript holds up to `offset` is not a task. */
export function placeCapture(db: BrainDb, sessionId: string, offset: number): void {
  db.sqlite
    .prepare("UPDATE session SET capture_offset = ?, capture_moved_at = ? WHERE id = ?")
    .run(offset, db.now().toISOString(), sessionId);
}

/**
 * Move the offset forward and stamp the moment, only when it really moves: it never goes back (a
 * replaced, smaller transcript is reset first) and the stamp stays when it does not.
 */
function moveOffset(db: BrainDb, sessionId: string, offset: number): void {
  db.sqlite
    .prepare(
      `UPDATE session
       SET capture_moved_at = CASE WHEN ? > capture_offset THEN ? ELSE capture_moved_at END,
           capture_offset = MAX(capture_offset, ?)
       WHERE id = ?`,
    )
    .run(offset, db.now().toISOString(), offset, sessionId);
}

/** Move the capture offset forward without asking. */
export function setCaptureOffset(db: BrainDb, sessionId: string, offset: number): void {
  moveOffset(db, sessionId, offset);
}

/** Forget the place in a transcript that was replaced by a smaller one. */
export function resetCaptureOffset(db: BrainDb, sessionId: string): void {
  db.sqlite
    .prepare("UPDATE session SET capture_offset = 0, capture_moved_at = NULL WHERE id = ?")
    .run(sessionId);
}

/** The opaque host-reported mark (e.g. the last message id); null before first use. */
export function getCaptureMark(db: BrainDb, sessionId: string): string | null {
  const r = db.sqlite.prepare("SELECT capture_mark AS m FROM session WHERE id = ?").get(sessionId);
  const m = r?.["m"];
  return typeof m === "string" ? m : null;
}

/** Store the opaque host-reported mark; never throws. */
export function setCaptureMark(db: BrainDb, sessionId: string, mark: string): void {
  db.sqlite.prepare("UPDATE session SET capture_mark = ? WHERE id = ?").run(mark, sessionId);
}

/** The last message observed in a host-reported context; null before first use. */
export function getObserveMark(db: BrainDb, sessionId: string): string | null {
  const r = db.sqlite.prepare("SELECT observe_mark AS m FROM session WHERE id = ?").get(sessionId);
  const m = r?.["m"];
  return typeof m === "string" ? m : null;
}

export function setObserveMark(db: BrainDb, sessionId: string, mark: string): void {
  db.sqlite.prepare("UPDATE session SET observe_mark = ? WHERE id = ?").run(mark, sessionId);
}

/**
 * Store one task and move the session's capture offset to the end of its span (never back),
 * together. The outcome is 'asked' unless told 'saved': the agent had already saved for the task,
 * so no ask was made.
 */
export function recordAsk(
  db: BrainDb,
  a: {
    sessionId: string;
    projectId: string | null;
    spanFrom: number;
    spanTo: number;
    hints: number;
    outcome?: "asked" | "saved";
  },
): void {
  withTransaction(db, () => {
    db.sqlite
      .prepare(
        `INSERT INTO task_capture (session_id, project_id, asked_at, span_from, span_to, hints, outcome)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        a.sessionId,
        a.projectId,
        db.now().toISOString(),
        a.spanFrom,
        a.spanTo,
        a.hints,
        a.outcome ?? "asked",
      );
    moveOffset(db, a.sessionId, a.spanTo);
  });
}

/**
 * True when the agent has saved something for this session since `sinceIso`: a record it wrote
 * (not an observed one) or a proposal it raised. `proposal.session_id` is the brain's own session
 * id (the other column, `process_session_id`, is the MCP server process).
 */
export function savedSince(db: BrainDb, sessionId: string, sinceIso: string): boolean {
  const record = db.sqlite
    .prepare(
      `SELECT 1 AS n FROM session_record
       WHERE session_id = ? AND trigger <> 'observed' AND created_at >= ? LIMIT 1`,
    )
    .get(sessionId, sinceIso);
  if (record !== undefined) return true;
  const proposal = db.sqlite
    .prepare("SELECT 1 AS n FROM proposal WHERE session_id = ? AND created_at >= ? LIMIT 1")
    .get(sessionId, sinceIso);
  return proposal !== undefined;
}
