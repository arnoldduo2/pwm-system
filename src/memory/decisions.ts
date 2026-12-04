/**
 * The life of a decision: proposed, accepted, in force, replaced or reversed. Everything is
 * derived from what is stored. Only the owner reverses a decision; nothing else ever does.
 */
import type { DecisionState, DecisionView } from "../domain/decision.js";
import type { EntryRecord, ProjectRecord } from "../domain/entry.js";
import { projectOfScope } from "../domain/entry.js";
import { retireItemsOfEntry } from "../learning/review.js";
import { persistable } from "../safety/redact.js";
import { plain } from "../safety/text.js";
import { hasTable, text, textOrNull, withTransaction, type BrainDb } from "../storage/db.js";
import { archiveEntry, audit, getEntry, NotFoundError } from "../storage/store.js";

export type { DecisionState, DecisionView } from "../domain/decision.js";

const MAX_REASON = 300;

interface Stored {
  readonly effectiveAt: string | null;
  readonly reversedAt: string | null;
}

function storedOf(db: BrainDb, entryId: string): Stored {
  const row = hasTable(db, "decision_record")
    ? db.sqlite
        .prepare("SELECT effective_at, reversed_at FROM decision_record WHERE entry_id = ?")
        .get(entryId)
    : undefined;
  return row === undefined
    ? { effectiveAt: null, reversedAt: null }
    : {
        effectiveAt: textOrNull(row, "effective_at"),
        reversedAt: textOrNull(row, "reversed_at"),
      };
}

/** The date a decision is still waiting for, or null when it is already in force. */
export function pendingFrom(db: BrainDb, entryId: string, now: Date): string | null {
  const { effectiveAt } = storedOf(db, entryId);
  return effectiveAt !== null && Date.parse(effectiveAt) > now.getTime() ? effectiveAt : null;
}

function reasonOf(db: BrainDb, entry: EntryRecord): string {
  const revision = db.sqlite
    .prepare("SELECT reason FROM entry_revision WHERE entry_id = ? AND revision = ?")
    .get(entry.id, entry.revision);
  const own = revision === undefined ? null : textOrNull(revision, "reason");
  if (own !== null && own !== "") return own;
  const approved = db.sqlite
    .prepare(
      `SELECT payload FROM proposal WHERE result_entry_id = ? AND status = 'approved'
       ORDER BY id DESC LIMIT 1`,
    )
    .get(entry.id);
  return approved === undefined ? "" : (payloadOf(text(approved, "payload")).reason ?? "");
}

interface Payload {
  reason?: string;
  entry?: { type?: string; text?: string; sensitive?: boolean; effectiveFrom?: string };
}

function payloadOf(stored: string): Payload {
  try {
    return JSON.parse(stored) as Payload;
  } catch {
    return {};
  }
}

const startOfDay = (date: string): string => new Date(`${date}T00:00:00Z`).toISOString();

export function decisionOf(db: BrainDb, entry: EntryRecord, now: Date): DecisionView {
  const stored = storedOf(db, entry.id);
  const dated = db.sqlite
    .prepare("SELECT created_at FROM entry_revision WHERE entry_id = ? AND revision = ?")
    .get(entry.id, entry.revision);
  const effectiveAt =
    stored.effectiveAt ?? (dated === undefined ? null : text(dated, "created_at"));
  const state = ((): DecisionState => {
    if (stored.reversedAt !== null) return "reversed";
    if (entry.state !== "active") return "superseded";
    return pendingFrom(db, entry.id, now) === null ? "active" : "approved";
  })();
  return { ref: entry.id, state, rationale: reasonOf(db, entry), effectiveAt, text: entry.text };
}

/** Every decision of a project, then those only proposed or turned down. Newest first. */
export function listDecisions(db: BrainDb, project: ProjectRecord, now: Date): DecisionView[] {
  const entries = db.sqlite
    .prepare(
      "SELECT id FROM entry WHERE type = 'decision' AND project_id = ? ORDER BY created_at DESC, id",
    )
    .all(project.id)
    .flatMap((row) => {
      const entry = getEntry(db, text(row, "id"));
      if (entry === null || entry.sensitive || entry.state === "deleted") return [];
      return [decisionOf(db, entry, now)];
    });
  const proposals = db.sqlite
    .prepare(
      `SELECT id, status, scope, scope_key, payload FROM proposal
       WHERE kind IN ('new-entry', 'supersede') AND status IN ('open', 'rejected')
         AND scope IN ('project', 'area') ORDER BY id DESC`,
    )
    .all()
    .flatMap((row): DecisionView[] => {
      const scope = text(row, "scope") === "area" ? "area" : "project";
      if (projectOfScope(scope, text(row, "scope_key")) !== project.id) return [];
      const { entry, reason } = payloadOf(text(row, "payload"));
      if (entry?.type !== "decision" || entry.sensitive === true) return [];
      return [
        {
          ref: `p${String(row["id"])}`,
          state: text(row, "status") === "open" ? "proposed" : "rejected",
          rationale: reason ?? "",
          effectiveAt: entry.effectiveFrom === undefined ? null : startOfDay(entry.effectiveFrom),
          text: entry.text ?? "",
        },
      ];
    });
  return [...entries, ...proposals];
}

/** Keep the date an approved decision takes effect on. */
export function recordEffective(db: BrainDb, entryId: string, date: string): void {
  db.sqlite
    .prepare("INSERT OR REPLACE INTO decision_record (entry_id, effective_at) VALUES (?, ?)")
    .run(entryId, startOfDay(date));
}

export function forgetDecision(db: BrainDb, entryId: string): void {
  db.sqlite.prepare("DELETE FROM decision_record WHERE entry_id = ?").run(entryId);
}

/** The owner takes a decision back: it leaves use, and the reason stays with it. */
export function reverseDecision(
  db: BrainDb,
  entryId: string,
  reason: string,
  actor = "owner-cli",
): void {
  const why = persistable(plain(reason).trim(), "refuse").value;
  if (why === "" || why.length > MAX_REASON) {
    throw new Error("Not saved: say in one short line why the decision is reversed.");
  }
  withTransaction(db, () => {
    const entry = getEntry(db, entryId);
    if (entry === null) throw new NotFoundError(`Entry ${entryId}`);
    if (entry.type !== "decision" || entry.state !== "active") {
      throw new Error(`Only a decision in use can be reversed; ${entryId} is not one.`);
    }
    db.sqlite
      .prepare(
        `INSERT INTO decision_record (entry_id, reversed_at, reversal_reason) VALUES (?, ?, ?)
         ON CONFLICT (entry_id) DO UPDATE SET
           reversed_at = excluded.reversed_at, reversal_reason = excluded.reversal_reason`,
      )
      .run(entryId, db.now().toISOString(), why);
    archiveEntry(db, entryId, actor);
    retireItemsOfEntry(db, entryId, "owner-cli");
    audit(db, actor, "decision.reversed", entryId);
  });
}
