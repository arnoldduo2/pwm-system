import { int, withTransaction, type BrainDb } from "../storage/db.js";

/**
 * The end-of-task capture ask keeps its place in the session (`capture_offset`) and one row per
 * ask (`task_capture`). Nothing here reads a transcript or decides whether to ask.
 */

/** Where the last ask ended in the session's transcript; 0 before the first ask. */
export function getCaptureOffset(db: BrainDb, sessionId: string): number {
  const r = db.sqlite.prepare("SELECT capture_offset FROM session WHERE id = ?").get(sessionId);
  return r === undefined ? 0 : int(r, "capture_offset");
}

/** Store one ask and move the session's capture offset to the end of its span, together. */
export function recordAsk(
  db: BrainDb,
  a: {
    sessionId: string;
    projectId: string | null;
    spanFrom: number;
    spanTo: number;
    hints: number;
  },
): void {
  withTransaction(db, () => {
    db.sqlite
      .prepare(
        `INSERT INTO task_capture (session_id, project_id, asked_at, span_from, span_to, hints)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(a.sessionId, a.projectId, db.now().toISOString(), a.spanFrom, a.spanTo, a.hints);
    db.sqlite
      .prepare("UPDATE session SET capture_offset = ? WHERE id = ?")
      .run(a.spanTo, a.sessionId);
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
