import fs from "node:fs";
import path from "node:path";
import { addBlock } from "../learning/dedup.js";
import { forgetMemoryRecords } from "../memory/records.js";
import { checkpoint, int, text, withTransaction, type BrainDb, type Row } from "./db.js";
import { audit, NotFoundError } from "./store.js";
import { deleteProjectTraces } from "./trace.js";

/** What `removeProject` took out of the store, and what it could not reach. */
export interface RemoveProjectReport {
  readonly projectId: string;
  /** Entries of the project, now gone and tombstoned. */
  readonly entries: readonly string[];
  /** Wordings of those entries now on the block list (hashes only). */
  readonly blocked: number;
  readonly proposals: number;
  readonly marks: number;
  readonly reviewItems: number;
  readonly sessions: number;
  readonly sessionRecords: number;
  readonly activityNotes: number;
  readonly artifacts: number;
  readonly traces: number;
  /** Role grants that were limited to the project; they no longer work. */
  readonly grants: readonly string[];
  /** Entries outside the project that a proposal from it created. They stay, without that proposal. */
  readonly keptEntries: readonly string[];
}

export class ProjectInUseError extends Error {
  constructor(projectId: string, links: readonly string[]) {
    super(
      `Project ${projectId} cannot be removed: entries outside it point at its entries (${links.join(", ")}). Archive or change those first.`,
    );
    this.name = "ProjectInUseError";
  }
}

/**
 * The error for a project id that is not registered. When the store's log shows it was removed,
 * it says so and when, so a second run does not look like a typo.
 */
export function missingProject(db: BrainDb, id: string): Error {
  const removed = db.sqlite
    .prepare(
      "SELECT at FROM audit_event WHERE kind = 'project.removed' AND subject = ? ORDER BY id DESC LIMIT 1",
    )
    .get(id);
  if (removed === undefined) return new NotFoundError(`Project ${id}`);
  return new Error(
    `Project ${id} was already removed on ${text(removed, "at")}. Nothing was changed; the backup made then still holds it.`,
  );
}

/** Carries a dry run's report out of the transaction it rolls back. */
class Preview extends Error {
  constructor(readonly report: RemoveProjectReport) {
    super("preview");
  }
}

function rows(db: BrainDb, sql: string, ...params: (string | number | null)[]): Row[] {
  return db.sqlite.prepare(sql).all(...params);
}

function run(db: BrainDb, sql: string, ...params: (string | number | null)[]): number {
  return Number(db.sqlite.prepare(sql).run(...params).changes);
}

/** `?, ?, ?` for an IN list of `n` values. */
function marks(n: number): string {
  return Array.from({ length: n }, () => "?").join(", ");
}

/** Delete `WHERE column IN (values)`, in chunks so a large project stays under SQLite's limit. */
function deleteIn(
  db: BrainDb,
  table: string,
  column: string,
  values: readonly (string | number)[],
) {
  let changed = 0;
  for (let i = 0; i < values.length; i += 500) {
    const chunk = values.slice(i, i + 500);
    changed += run(
      db,
      `DELETE FROM ${table} WHERE ${column} IN (${marks(chunk.length)})`,
      ...chunk,
    );
  }
  return changed;
}

/**
 * Owner only: remove a registered project and everything that belongs to it. Its entries are
 * deleted outright (each leaves a tombstone, and every wording it had is blocked from being
 * learned again), with their revisions, phrases and evidence; the proposals, marks, review items
 * and approval tickets raised in the project or about its entries; its sessions and all they
 * wrote; its tracked documents and their archived copies; its retrieval traces; and grants
 * limited to it. Audit rows about removed things keep their kind and time, but their detail is
 * emptied, since it may quote removed content.
 *
 * It refuses, changing nothing, when an entry outside the project supersedes or is a variant of
 * one inside it. Entries outside the project that one of its proposals created are kept.
 * All of it is one transaction. The archived copies on disk are removed after it commits.
 *
 * With `dryRun`, the same work runs and is rolled back: the report says what would go, and
 * nothing changes.
 */
export function removeProject(
  db: BrainDb,
  storeDir: string,
  id: string,
  options: { dryRun?: boolean } = {},
): RemoveProjectReport {
  const projectId = id.trim();
  let report: RemoveProjectReport;
  try {
    report = removeInTransaction(db, projectId, options.dryRun === true);
  } catch (err) {
    if (err instanceof Preview) return err.report;
    throw err;
  }
  // Outside the transaction: empty the write-ahead log, which still holds the old pages.
  checkpoint(db);
  const root = path.resolve(storeDir, "artifacts");
  const copies = path.resolve(root, projectId);
  if (path.dirname(copies) === root) fs.rmSync(copies, { recursive: true, force: true });
  return report;
}

function removeInTransaction(db: BrainDb, projectId: string, dryRun: boolean): RemoveProjectReport {
  return withTransaction(db, (): RemoveProjectReport => {
    if (rows(db, "SELECT id FROM project WHERE id = ?", projectId).length === 0) {
      throw missingProject(db, projectId);
    }
    const entries = rows(
      db,
      "SELECT id FROM entry WHERE project_id = ? ORDER BY id",
      projectId,
    ).map((r) => text(r, "id"));
    const inside = new Set(entries);
    if (entries.length > 0) {
      const links = rows(
        db,
        `SELECT id FROM entry WHERE (project_id IS NULL OR project_id <> ?)
           AND (superseded_by IN (${marks(entries.length)}) OR variant_of IN (${marks(entries.length)}))
         ORDER BY id`,
        projectId,
        ...entries,
        ...entries,
      ).map((r) => text(r, "id"));
      if (links.length > 0) throw new ProjectInUseError(projectId, links);
    }

    // The block is written first, from the text, while it can still be read. Hashes only.
    let blocked = 0;
    for (const entryId of entries) {
      const wordings = new Set(
        rows(db, "SELECT text FROM entry_revision WHERE entry_id = ?", entryId)
          .map((r) => text(r, "text"))
          .filter((t) => t.trim() !== ""),
      );
      for (const wording of wordings) {
        addBlock(
          db,
          { text: wording, scope: "everywhere", scopeKey: "", reason: "forgotten-entry", entryId },
          "owner-cli",
        );
        blocked += 1;
      }
    }

    const about = (column: string): string =>
      entries.length === 0 ? "0" : `${column} IN (${marks(entries.length)})`;
    const proposalRows = rows(
      db,
      `SELECT id, result_entry_id FROM proposal
       WHERE project_id = ? OR ${about("target_entry_id")} OR ${about("result_entry_id")}`,
      projectId,
      ...entries,
      ...entries,
    );
    const proposals = proposalRows.map((r) => int(r, "id"));
    const keptEntries = [
      ...new Set(
        proposalRows
          .map((r) => text(r, "result_entry_id"))
          .filter((e) => e !== "" && !inside.has(e)),
      ),
    ].sort();
    const feedback = rows(
      db,
      `SELECT id FROM feedback_event WHERE project_id = ? OR ${about("entry_id")}`,
      projectId,
      ...entries,
    ).map((r) => int(r, "id"));
    const items = rows(
      db,
      `SELECT id FROM review_item
       WHERE project_id = ? OR ${about("entry_id")}
          OR proposal_id IN (${proposals.length === 0 ? "NULL" : marks(proposals.length)})
          OR feedback_id IN (${feedback.length === 0 ? "NULL" : marks(feedback.length)})`,
      projectId,
      ...entries,
      ...proposals,
      ...feedback,
    ).map((r) => int(r, "id"));

    // Children before parents: foreign keys are enforced.
    deleteIn(db, "review_assessment", "item_id", items);
    deleteIn(db, "review_item", "id", items);
    run(db, "DELETE FROM approval_ticket WHERE project_id = ?", projectId);
    deleteIn(db, "approval_ticket", "proposal_id", proposals);
    deleteIn(db, "evidence_reference", "proposal_id", proposals);
    deleteIn(db, "finding_verification", "proposal_id", proposals);
    // Wave 4: batches and learning rows point at proposals and entries, so they go first.
    deleteIn(db, "decision_batch_item", "proposal_id", proposals);
    run(
      db,
      `DELETE FROM decision_batch_item WHERE batch_id IN
         (SELECT id FROM decision_batch WHERE project_id = ?)`,
      projectId,
    );
    run(db, "DELETE FROM decision_batch WHERE project_id = ?", projectId);
    deleteIn(db, "learn_write", "proposal_id", proposals);
    run(db, "DELETE FROM learn_write WHERE project_id = ?", projectId);
    run(db, "DELETE FROM shell_capture WHERE project_id = ?", projectId);
    deleteIn(db, "evidence_reference", "entry_id", entries);
    deleteIn(db, "feedback_event", "id", feedback);
    deleteIn(db, "proposal", "id", proposals);

    forgetMemoryRecords(db, entries);
    // Hand-offs, stack and events of this project, including those about entries that stay.
    run(db, "DELETE FROM handoff WHERE project_id = ?", projectId);
    run(db, "DELETE FROM project_stack WHERE project_id = ?", projectId);
    run(db, "DELETE FROM constraint_event WHERE project_id = ?", projectId);
    run(db, "DELETE FROM skill_outcome WHERE project_id = ?", projectId);
    // Signals sent from this project about entries that stay.
    run(db, "DELETE FROM entry_signal WHERE project_id = ?", projectId);
    deleteIn(db, "entry_fts", "entry_id", entries);
    deleteIn(db, "entry_phrase", "entry_id", entries);
    deleteIn(db, "entry_revision", "entry_id", entries);
    deleteIn(db, "entry", "id", entries);
    const at = db.now().toISOString();
    for (const entryId of entries) {
      run(
        db,
        "INSERT OR REPLACE INTO tombstone (entry_id, deleted_at, actor_type, category) VALUES (?, ?, ?, ?)",
        entryId,
        at,
        "owner",
        "project-removed",
      );
    }

    const sessions = rows(db, "SELECT id FROM session WHERE project_id = ?", projectId).map((r) =>
      text(r, "id"),
    );
    const recordIds = rows(
      db,
      `SELECT id FROM session_record WHERE project_id = ?
         OR session_id IN (${sessions.length === 0 ? "NULL" : marks(sessions.length)})`,
      projectId,
      ...sessions,
    ).map((r) => text(r, "id"));
    deleteIn(db, "session_record_fts", "record_id", recordIds);
    deleteIn(db, "session_record", "id", recordIds);
    const activityNotes =
      run(db, "DELETE FROM activity_note WHERE project_id = ?", projectId) +
      deleteIn(db, "activity_note", "session_id", sessions);
    deleteIn(db, "checkpoint", "session_id", sessions);
    deleteIn(db, "entry_signal", "session_id", sessions);
    deleteIn(db, "handoff", "session_id", sessions);
    deleteIn(db, "constraint_event", "session_id", sessions);
    deleteIn(db, "skill_outcome", "session_id", sessions);
    deleteIn(db, "finding_verification", "session_id", sessions);
    run(db, "DELETE FROM session_file_event WHERE project_id = ?", projectId);
    deleteIn(db, "session_file_event", "session_id", sessions);
    run(db, "DELETE FROM task_outcome WHERE project_id = ?", projectId);
    deleteIn(db, "task_outcome", "session_id", sessions);
    run(db, "DELETE FROM task_capture WHERE project_id = ?", projectId);
    deleteIn(db, "task_capture", "session_id", sessions);
    // Before the rows they point at go, so no event is left pointing at nothing.
    deleteProjectTraces(db, projectId, sessions);
    const traces = run(
      db,
      "DELETE FROM retrieval_trace WHERE project_id = ? OR lookup_project_id = ?",
      projectId,
      projectId,
    );
    if (sessions.length > 0) {
      run(
        db,
        `UPDATE retrieval_trace SET session_id = NULL WHERE session_id IN (${marks(sessions.length)})`,
        ...sessions,
      );
    }
    deleteIn(db, "session", "id", sessions);

    const artifacts = rows(db, "SELECT id FROM artifact WHERE project_id = ?", projectId).map((r) =>
      text(r, "id"),
    );
    run(db, "DELETE FROM memory_file WHERE project_id = ?", projectId);
    deleteIn(db, "artifact_fts", "artifact_id", artifacts);
    deleteIn(db, "artifact_version", "artifact_id", artifacts);
    deleteIn(db, "artifact", "id", artifacts);

    const grants = rows(
      db,
      "SELECT name FROM role_grant WHERE project_id = ? ORDER BY name",
      projectId,
    ).map((r) => text(r, "name"));
    run(db, "DELETE FROM role_grant WHERE project_id = ?", projectId);

    run(db, "DELETE FROM project_alias WHERE project_id = ?", projectId);
    run(db, "DELETE FROM project_domain WHERE project_id = ?", projectId);
    run(db, "DELETE FROM project_root WHERE project_id = ?", projectId);
    run(db, "DELETE FROM project WHERE id = ?", projectId);

    // Earlier audit rows about removed things may quote their content.
    const subjects = [
      projectId,
      ...entries,
      ...proposals.map((p) => `p${String(p)}`),
      ...sessions,
      ...artifacts,
    ];
    for (let i = 0; i < subjects.length; i += 500) {
      const chunk = subjects.slice(i, i + 500);
      run(
        db,
        `UPDATE audit_event SET detail = '{}' WHERE subject IN (${marks(chunk.length)})`,
        ...chunk,
      );
    }
    audit(db, "owner", "project.removed", projectId, {
      entries: entries.length,
      proposals: proposals.length,
      sessions: sessions.length,
      artifacts: artifacts.length,
    });

    const result: RemoveProjectReport = {
      projectId,
      entries,
      blocked,
      proposals: proposals.length,
      marks: feedback.length,
      reviewItems: items.length,
      sessions: sessions.length,
      sessionRecords: recordIds.length,
      activityNotes,
      artifacts: artifacts.length,
      traces,
      grants,
      keptEntries,
    };
    if (dryRun) throw new Preview(result);
    return result;
  });
}
