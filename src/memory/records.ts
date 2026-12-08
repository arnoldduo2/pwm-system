/**
 * The memory records: checks, signals, declared dependencies and disputes, kept beside the
 * entries' revisions. Nothing here changes an entry. How much an entry is trusted is worked out
 * from these rows when it is read (`effective.ts`). Every write is audited.
 */
import { int, text, textOrNull, withTransaction, type BrainDb, type Row } from "../storage/db.js";
import { audit, getEntry, NotFoundError } from "../storage/store.js";
import type { EntryRecord } from "../domain/entry.js";

export type CheckOutcome = "passed" | "failed" | "recheck";
export type Signal =
  | "accepted-unedited"
  | "approved-at-review"
  | "restated"
  | "edited-back"
  | "overridden"
  | "rejected-proposal"
  | "unhelpful";

export interface SignalFact {
  signal: Signal;
  source: "owner" | "agent";
  sessionId: string | null;
  at: string;
}

export interface Dispute {
  id: number;
  a: string;
  b: string;
  openedAt: string;
  closedAt: string | null;
  winner: string | null;
}

/** How long a write made while reading waits for another writer. */
const BEST_EFFORT_WAIT_MS = 100;

/**
 * Run a write that must never cost a read its answer: it waits only briefly for another writer,
 * and reports false instead of throwing when the store is locked or read-only.
 */
export function bestEffort(db: BrainDb, write: () => void): boolean {
  const before = Number(db.sqlite.prepare("PRAGMA busy_timeout").get()?.["timeout"] ?? 0);
  try {
    db.sqlite.exec(`PRAGMA busy_timeout = ${String(BEST_EFFORT_WAIT_MS)}`);
    withTransaction(db, write);
    return true;
  } catch {
    return false;
  } finally {
    try {
      db.sqlite.exec(`PRAGMA busy_timeout = ${String(before)}`);
    } catch {
      // The connection is about to be closed anyway.
    }
  }
}

/** At most one identical row per entry, revision and day; the newest outcome is always last. */
export function recordCheck(
  db: BrainDb,
  entryId: string,
  revision: number,
  outcome: CheckOutcome,
  /** Checks made for one read share one time, so recording them cannot order the entries. */
  when: Date = db.now(),
): void {
  withTransaction(db, () => {
    const at = when.toISOString();
    const latest = db.sqlite
      .prepare(
        "SELECT outcome, at FROM entry_check WHERE entry_id = ? AND revision = ? ORDER BY at DESC, id DESC LIMIT 1",
      )
      .get(entryId, revision);
    const day = at.slice(0, 10);
    if (
      latest !== undefined &&
      text(latest, "outcome") === outcome &&
      text(latest, "at").slice(0, 10) === day
    ) {
      return;
    }
    // An identical row from earlier today, since overtaken, is replaced rather than repeated.
    db.sqlite
      .prepare(
        "DELETE FROM entry_check WHERE entry_id = ? AND revision = ? AND outcome = ? AND substr(at, 1, 10) = ?",
      )
      .run(entryId, revision, outcome, day);
    db.sqlite
      .prepare("INSERT INTO entry_check (entry_id, revision, outcome, at) VALUES (?, ?, ?, ?)")
      .run(entryId, revision, outcome, at);
    audit(db, "system", "memory.check", entryId, { revision, outcome });
  });
}

/** One signal per entry per session. The owner (no session) may send any number. */
export function recordSignal(
  db: BrainDb,
  w: { entryId: string; signal: Signal; sessionId: string | null; projectId: string | null },
): "recorded" | "already" {
  return withTransaction(db, () => {
    if (
      w.sessionId !== null &&
      db.sqlite
        .prepare("SELECT 1 AS x FROM entry_signal WHERE entry_id = ? AND session_id = ?")
        .get(w.entryId, w.sessionId) !== undefined
    ) {
      return "already";
    }
    const source = w.sessionId === null ? "owner" : "agent";
    db.sqlite
      .prepare(
        "INSERT INTO entry_signal (entry_id, signal, session_id, source, project_id, at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(w.entryId, w.signal, w.sessionId, source, w.projectId, db.now().toISOString());
    audit(db, source, "memory.signal", w.entryId, { signal: w.signal });
    return "recorded";
  });
}

/** Whether any of these sessions has already sent a signal about the entry. */
export function hasSignalled(db: BrainDb, entryId: string, sessionIds: readonly string[]): boolean {
  const found = db.sqlite.prepare(
    "SELECT 1 AS x FROM entry_signal WHERE entry_id = ? AND session_id = ?",
  );
  return sessionIds.some((id) => found.get(entryId, id) !== undefined);
}

/** How many signals one session sent in the day before now. */
export function signalsSince(db: BrainDb, sessionId: string, since: string): number {
  return int(
    db.sqlite
      .prepare("SELECT COUNT(*) AS n FROM entry_signal WHERE session_id = ? AND at >= ?")
      .get(sessionId, since) ?? {},
    "n",
  );
}

function mustBeActive(db: BrainDb, id: string): EntryRecord {
  const found = getEntry(db, id);
  if (found === null) throw new NotFoundError(`Entry ${id}`);
  if (found.state !== "active") {
    throw new Error(`Entry ${id} is ${found.state}; only an active entry can be used here.`);
  }
  return found;
}

/** Two entries that may be linked: both active, different, and not of two different projects. */
function linkable(db: BrainDb, a: string, b: string): void {
  if (a === b) throw new Error("An entry cannot be linked to itself.");
  const first = mustBeActive(db, a);
  const second = mustBeActive(db, b);
  if (
    first.projectId !== null &&
    second.projectId !== null &&
    first.projectId !== second.projectId
  ) {
    throw new Error(
      `${a} and ${b} belong to different projects. Knowledge is never linked across projects.`,
    );
  }
}

/** The owner's statement that `entryId` rests on `onId`. */
export function addDependency(db: BrainDb, entryId: string, onId: string): void {
  withTransaction(db, () => {
    linkable(db, entryId, onId);
    const added = db.sqlite
      .prepare("INSERT OR IGNORE INTO entry_depends (entry_id, on_entry_id) VALUES (?, ?)")
      .run(entryId, onId);
    if (Number(added.changes) > 0) audit(db, "owner", "memory.depends", entryId, { on: onId });
  });
}

export function dependentsOf(db: BrainDb, onId: string): string[] {
  return db.sqlite
    .prepare("SELECT entry_id FROM entry_depends WHERE on_entry_id = ? ORDER BY entry_id")
    .all(onId)
    .map((r) => text(r, "entry_id"));
}

function disputeFrom(r: Row): Dispute {
  return {
    id: int(r, "id"),
    a: text(r, "a_id"),
    b: text(r, "b_id"),
    openedAt: text(r, "opened_at"),
    closedAt: textOrNull(r, "closed_at"),
    winner: textOrNull(r, "winner_id"),
  };
}

/** Record that two entries disagree. An open dispute of the same pair is returned as it is. */
export function openDispute(db: BrainDb, a: string, b: string, actor = "owner"): Dispute {
  return withTransaction(db, () => {
    linkable(db, a, b);
    const open = db.sqlite.prepare(
      `SELECT * FROM dispute WHERE closed_at IS NULL
         AND ((a_id = ? AND b_id = ?) OR (a_id = ? AND b_id = ?))`,
    );
    const existing = open.get(a, b, b, a);
    if (existing !== undefined) return disputeFrom(existing);
    db.sqlite
      .prepare("INSERT INTO dispute (a_id, b_id, opened_at) VALUES (?, ?, ?)")
      .run(a, b, db.now().toISOString());
    audit(db, actor, "memory.dispute.opened", a, { with: b });
    return disputeFrom(open.get(a, b, b, a) ?? {});
  });
}

const CHUNK = 400;

/** The open disputes that name any of these entries, oldest first. */
export function openDisputesOf(db: BrainDb, ids: readonly string[]): Dispute[] {
  const found = new Map<number, Dispute>();
  for (let start = 0; start < ids.length; start += CHUNK) {
    const chunk = ids.slice(start, start + CHUNK);
    const list = chunk.map(() => "?").join(", ");
    for (const r of db.sqlite
      .prepare(
        `SELECT * FROM dispute WHERE closed_at IS NULL AND (a_id IN (${list}) OR b_id IN (${list}))`,
      )
      .all(...chunk, ...chunk)) {
      const dispute = disputeFrom(r);
      found.set(dispute.id, dispute);
    }
  }
  return [...found.values()].sort((x, y) => x.id - y.id);
}

export function closeDispute(
  db: BrainDb,
  id: number,
  winner: string | null,
  by: "owner" | "check" | "retired",
): void {
  withTransaction(db, () => {
    const r = db.sqlite.prepare("SELECT * FROM dispute WHERE id = ?").get(id);
    if (r === undefined) throw new NotFoundError(`Dispute ${String(id)}`);
    const dispute = disputeFrom(r);
    if (dispute.closedAt !== null) return;
    if (winner !== null && winner !== dispute.a && winner !== dispute.b) {
      throw new Error(`${winner} is not a side of dispute ${String(id)}.`);
    }
    db.sqlite
      .prepare("UPDATE dispute SET closed_at = ?, winner_id = ?, closed_by = ? WHERE id = ?")
      .run(db.now().toISOString(), winner, by, id);
    audit(db, by, "memory.dispute.closed", dispute.a, {
      with: dispute.b,
      ...(winner === null ? {} : { winner }),
    });
  });
}

/** A side was archived or replaced: its open disputes have nothing left to decide. */
export function retireDisputes(db: BrainDb, entryId: string): void {
  for (const open of openDisputesOf(db, [entryId])) closeDispute(db, open.id, null, "retired");
}

/** Remove every memory record about these entries: for privacy deletion and project removal. */
export function forgetMemoryRecords(db: BrainDb, entryIds: readonly string[]): void {
  withTransaction(db, () => {
    for (let start = 0; start < entryIds.length; start += CHUNK) {
      const chunk = entryIds.slice(start, start + CHUNK);
      const list = chunk.map(() => "?").join(", ");
      const drop = (sql: string, times: number) => {
        const params: string[] = [];
        for (let n = 0; n < times; n += 1) params.push(...chunk);
        db.sqlite.prepare(sql).run(...params);
      };
      // Wave 3: what is recorded beside an entry goes with it. A hand-off that names it keeps
      // its place in the queue's history but loses every word.
      drop(`DELETE FROM entry_action WHERE entry_id IN (${list})`, 1);
      drop(`DELETE FROM constraint_event WHERE entry_id IN (${list})`, 1);
      drop(`DELETE FROM skill_record WHERE entry_id IN (${list})`, 1);
      drop(`DELETE FROM skill_outcome WHERE entry_id IN (${list})`, 1);
      drop(`DELETE FROM decision_record WHERE entry_id IN (${list})`, 1);
      drop(
        `UPDATE handoff SET command = '', reason = '', note = '', entry_id = NULL,
           state = CASE WHEN state = 'done' THEN state ELSE 'cancelled' END
         WHERE entry_id IN (${list})`,
        1,
      );
      drop(`DELETE FROM learn_write WHERE entry_id IN (${list})`, 1);
      drop(`DELETE FROM entry_check WHERE entry_id IN (${list})`, 1);
      drop(`DELETE FROM entry_signal WHERE entry_id IN (${list})`, 1);
      drop(`DELETE FROM entry_depends WHERE entry_id IN (${list}) OR on_entry_id IN (${list})`, 2);
      drop(
        `DELETE FROM dispute WHERE a_id IN (${list}) OR b_id IN (${list}) OR winner_id IN (${list})`,
        3,
      );
    }
  });
}
