import { int, withTransaction, type BrainDb } from "../storage/db.js";

/**
 * The end-of-task capture ask keeps its place in the session (`capture_offset`) and one row per
 * substantive task (`task_capture`: asked, or saved for without an ask). Nothing here reads a
 * transcript or decides whether to ask.
 */

/** Where the last ask ended in the session's transcript; 0 before the first ask. */
export function getCaptureOffset(db: BrainDb, sessionId: string): number {
  const r = db.sqlite.prepare("SELECT capture_offset FROM session WHERE id = ?").get(sessionId);
  return r === undefined ? 0 : int(r, "capture_offset");
}

/** When the offset last moved forward, or null if it never has. */
export function captureMovedAt(db: BrainDb, sessionId: string): string | null {
  const r = db.sqlite
    .prepare("SELECT capture_moved_at AS at FROM session WHERE id = ?")
    .get(sessionId);
  const at = r?.["at"];
  return typeof at === "string" ? at : null;
}

/**
 * Where "the agent saved something for this task" starts looking: the later of the owner's latest
 * prompt and the last offset move, else the session's start. A task begins at the owner's
 * prompt, so a save made in reply to an ask (always before the next prompt) never counts for the
 * next task, and a save in an earlier task is behind the move that closed it.
 */
export function saveWindowStart(db: BrainDb, sessionId: string, startedAt: string): string {
  const r = db.sqlite
    .prepare("SELECT last_prompt_at AS at FROM session WHERE id = ?")
    .get(sessionId);
  const prompt = r?.["at"];
  const marks = [captureMovedAt(db, sessionId), typeof prompt === "string" ? prompt : null].filter(
    (m): m is string => m !== null,
  );
  return marks.length === 0 ? startedAt : marks.reduce((a, b) => (a >= b ? a : b));
}

/**
 * Move the offset forward and stamp the moment, only when it really moves: it never goes back (a
 * replaced, smaller transcript leaves it) and the stamp stays when it does not.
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
