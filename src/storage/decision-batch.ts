import { int, text, textOrNull, type BrainDb } from "./db.js";

/**
 * Decision batches (wave 4): decision proposals the owner is shown together. A batch only groups
 * ordinary proposals; approving or rejecting one is still the proposal's own decision, with its
 * own revision and audit event.
 */

export interface BatchRecord {
  readonly id: string;
  readonly projectId: string;
  readonly sessionId: string | null;
  readonly note: string;
  readonly createdAt: string;
  /** Proposal numbers, in the order they were submitted. */
  readonly proposalIds: readonly number[];
}

function hasTable(db: BrainDb): boolean {
  return (
    db.sqlite
      .prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'decision_batch'")
      .get() !== undefined
  );
}

export function createBatch(
  db: BrainDb,
  batch: {
    id: string;
    projectId: string;
    sessionId: string | null;
    note: string;
    proposalIds: readonly number[];
  },
): void {
  db.sqlite
    .prepare(
      "INSERT INTO decision_batch (id, project_id, session_id, note, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run(batch.id, batch.projectId, batch.sessionId, batch.note, db.now().toISOString());
  const link = db.sqlite.prepare(
    "INSERT INTO decision_batch_item (batch_id, proposal_id) VALUES (?, ?)",
  );
  for (const id of batch.proposalIds) link.run(batch.id, id);
}

export function getBatch(db: BrainDb, id: string): BatchRecord | null {
  if (!hasTable(db)) return null;
  const row = db.sqlite.prepare("SELECT * FROM decision_batch WHERE id = ?").get(id);
  if (row === undefined) return null;
  const items = db.sqlite
    .prepare("SELECT proposal_id FROM decision_batch_item WHERE batch_id = ? ORDER BY proposal_id")
    .all(id);
  return {
    id: text(row, "id"),
    projectId: text(row, "project_id"),
    sessionId: textOrNull(row, "session_id"),
    note: text(row, "note"),
    createdAt: text(row, "created_at"),
    proposalIds: items.map((r) => int(r, "proposal_id")),
  };
}

/** The batch a proposal belongs to, with how many of its proposals are still waiting. */
export function batchOfProposal(
  db: BrainDb,
  proposalId: number,
): { id: string; note: string; waiting: number } | null {
  if (!hasTable(db)) return null;
  const row = db.sqlite
    .prepare(
      `SELECT b.id AS id, b.note AS note FROM decision_batch_item i
         JOIN decision_batch b ON b.id = i.batch_id WHERE i.proposal_id = ?`,
    )
    .get(proposalId);
  if (row === undefined) return null;
  const waiting = db.sqlite
    .prepare(
      `SELECT COUNT(*) AS n FROM decision_batch_item i JOIN proposal p ON p.id = i.proposal_id
        WHERE i.batch_id = ? AND p.status = 'open'`,
    )
    .get(text(row, "id"));
  return {
    id: text(row, "id"),
    note: text(row, "note"),
    waiting: waiting === undefined ? 0 : int(waiting, "n"),
  };
}
