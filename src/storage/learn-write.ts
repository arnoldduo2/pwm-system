import { int, text, textOrNull, type BrainDb } from "./db.js";

/**
 * What the session-end learning pass wrote (wave 4). One row per write. An entry is "unconfirmed"
 * for as long as its `new` row has neither been confirmed by the owner nor undone. Only an owner
 * action at a terminal sets `confirmed_at`; nothing an agent sends does.
 */

export type LearnKind = "new" | "bump" | "conflict";

export interface LearnWrite {
  readonly id: number;
  readonly entryId: string;
  readonly kind: LearnKind;
  readonly proposalId: number | null;
  readonly sessionId: string | null;
  readonly projectId: string | null;
  readonly confirmedAt: string | null;
  readonly undoneAt: string | null;
  readonly at: string;
}

const CHUNK = 400;

function hasTable(db: BrainDb): boolean {
  return (
    db.sqlite
      .prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'learn_write'")
      .get() !== undefined
  );
}

export function addLearnWrite(
  db: BrainDb,
  w: {
    entryId: string;
    kind: LearnKind;
    proposalId: number | null;
    sessionId: string | null;
    projectId: string | null;
  },
): number {
  const result = db.sqlite
    .prepare(
      `INSERT INTO learn_write (entry_id, kind, proposal_id, session_id, project_id, at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(w.entryId, w.kind, w.proposalId, w.sessionId, w.projectId, db.now().toISOString());
  return Number(result.lastInsertRowid);
}

/** Which of these entries are still unconfirmed. Quiet on a store from before schema 19. */
export function unconfirmedIds(db: BrainDb, ids: readonly string[]): Set<string> {
  const out = new Set<string>();
  if (ids.length === 0 || !hasTable(db)) return out;
  for (let start = 0; start < ids.length; start += CHUNK) {
    const chunk = ids.slice(start, start + CHUNK);
    const list = chunk.map(() => "?").join(", ");
    for (const r of db.sqlite
      .prepare(
        `SELECT DISTINCT entry_id FROM learn_write
         WHERE kind = 'new' AND confirmed_at IS NULL AND undone_at IS NULL AND entry_id IN (${list})`,
      )
      .all(...chunk)) {
      out.add(text(r, "entry_id"));
    }
  }
  return out;
}

export function isUnconfirmed(db: BrainDb, entryId: string): boolean {
  return unconfirmedIds(db, [entryId]).has(entryId);
}

/** The owner approved, edited or restated the entry at a terminal: it is no longer unconfirmed. */
export function confirmLearnWrites(db: BrainDb, entryId: string): number {
  if (!hasTable(db)) return 0;
  const result = db.sqlite
    .prepare(
      `UPDATE learn_write SET confirmed_at = ?
       WHERE entry_id = ? AND kind = 'new' AND confirmed_at IS NULL AND undone_at IS NULL`,
    )
    .run(db.now().toISOString(), entryId);
  return Number(result.changes);
}

/** A proposal's approval was undone: its writes are undone with it. */
export function undoLearnWrites(db: BrainDb, proposalId: number): number {
  if (!hasTable(db)) return 0;
  const result = db.sqlite
    .prepare("UPDATE learn_write SET undone_at = ? WHERE proposal_id = ? AND undone_at IS NULL")
    .run(db.now().toISOString(), proposalId);
  return Number(result.changes);
}

/** New entries written by one session (undone ones still count: the cap is on what was tried). */
export function newInSession(db: BrainDb, sessionId: string): number {
  return int(
    db.sqlite
      .prepare("SELECT COUNT(*) AS n FROM learn_write WHERE session_id = ? AND kind = 'new'")
      .get(sessionId) ?? {},
    "n",
  );
}

/** New entries written by any session since the given time. */
export function newSince(db: BrainDb, since: string): number {
  return int(
    db.sqlite
      .prepare("SELECT COUNT(*) AS n FROM learn_write WHERE kind = 'new' AND at >= ?")
      .get(since) ?? {},
    "n",
  );
}

/**
 * Proposals the learning pass queued for the owner (a disagreement with a firm entry) that did
 * not become a learn_write row. They count against the same caps as written entries.
 */
export function queuedInSession(db: BrainDb, sessionId: string): number {
  return int(
    db.sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM proposal
         WHERE session_id = ? AND origin = 'agent' AND payload LIKE '%Session-end learning pass.%'
           AND id NOT IN (SELECT proposal_id FROM learn_write WHERE proposal_id IS NOT NULL)`,
      )
      .get(sessionId) ?? {},
    "n",
  );
}

export function queuedSince(db: BrainDb, since: string): number {
  return int(
    db.sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM proposal
         WHERE origin = 'agent' AND created_at >= ? AND payload LIKE '%Session-end learning pass.%'
           AND id NOT IN (SELECT proposal_id FROM learn_write WHERE proposal_id IS NOT NULL)`,
      )
      .get(since) ?? {},
    "n",
  );
}

/** True when a proposal this session made was applied to the entry. */
export function writtenBySession(db: BrainDb, entryId: string, sessionId: string): boolean {
  return (
    db.sqlite
      .prepare("SELECT 1 AS x FROM proposal WHERE result_entry_id = ? AND session_id = ? LIMIT 1")
      .get(entryId, sessionId) !== undefined
  );
}

export function bumpsInSession(db: BrainDb, sessionId: string): number {
  return int(
    db.sqlite
      .prepare("SELECT COUNT(*) AS n FROM learn_write WHERE session_id = ? AND kind = 'bump'")
      .get(sessionId) ?? {},
    "n",
  );
}

export function bumpedInSession(db: BrainDb, entryId: string, sessionId: string): boolean {
  return (
    db.sqlite
      .prepare(
        "SELECT 1 AS x FROM learn_write WHERE entry_id = ? AND session_id = ? AND kind = 'bump'",
      )
      .get(entryId, sessionId) !== undefined
  );
}

function fromRow(r: Record<string, unknown>): LearnWrite {
  return {
    id: int(r, "id"),
    entryId: text(r, "entry_id"),
    kind: text(r, "kind") as LearnKind,
    proposalId: r["proposal_id"] === null ? null : int(r, "proposal_id"),
    sessionId: textOrNull(r, "session_id"),
    projectId: textOrNull(r, "project_id"),
    confirmedAt: textOrNull(r, "confirmed_at"),
    undoneAt: textOrNull(r, "undone_at"),
    at: text(r, "at"),
  };
}

export function listLearnWrites(
  db: BrainDb,
  filter: { sessionId?: string; since?: string } = {},
): LearnWrite[] {
  if (!hasTable(db)) return [];
  const where: string[] = [];
  const params: string[] = [];
  if (filter.sessionId !== undefined) {
    where.push("session_id = ?");
    params.push(filter.sessionId);
  }
  if (filter.since !== undefined) {
    where.push("at >= ?");
    params.push(filter.since);
  }
  const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
  return db.sqlite
    .prepare(`SELECT * FROM learn_write ${clause} ORDER BY id`)
    .all(...params)
    .map((r) => fromRow(r));
}
