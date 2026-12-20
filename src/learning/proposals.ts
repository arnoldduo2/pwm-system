import { forgetDecision, recordEffective } from "../memory/decisions.js";
import { noteSkillOrigin } from "../memory/skills.js";
import { DAY_MS } from "../config/limits.js";
import { canonicalJson, type EntryInput, type EntryRecord, type Scope } from "../domain/entry.js";
import type {
  DecidedBy,
  DecisionResult,
  EvidenceClass,
  EvidenceInput,
  EvidenceView,
  ProposalKind,
  ProposalOrigin,
  ProposalPayload,
  ProposalStatus,
  ProposalView,
  ProposedEntry,
  SettledBy,
  SourceClass,
} from "../domain/learning.js";
import { openDispute } from "../memory/records.js";
import { int, text, textOrNull, withTransaction, type BrainDb, type Row } from "../storage/db.js";
import { undoLearnWrites } from "../storage/learn-write.js";
import {
  NotFoundError,
  archiveEntry,
  audit,
  createEntry,
  getProject,
  entryAtRevision,
  getEntry,
  restoreSuperseded,
  reviseEntry,
  supersedeEntry,
  type EntryPatch,
} from "../storage/store.js";
import { tokenize } from "../text/tokens.js";
import { addBlock, contentHash, hasBlockToLift, liftBlock, tokenHash } from "./dedup.js";
import { getFeedback, setFeedbackStatus } from "./feedback.js";
import {
  closeItem,
  openItemsOfProposal,
  reopenRetiredItems,
  retireItemsOfEntry,
} from "./review.js";

/**
 * Proposal and evidence rows, and the immutable transitions of a proposal: approved, rejected,
 * withdrawn, and an approval undone. No access rules here; `learning-ops.ts` decides who may
 * call what. Every transition is one transaction and writes an audit event.
 */

function intOrNull(r: Row, key: string): number | null {
  const value = r[key];
  return typeof value === "number" ? value : typeof value === "bigint" ? Number(value) : null;
}

export interface NewProposal {
  readonly projectId: string | null;
  readonly kind: ProposalKind;
  readonly payload: ProposalPayload;
  readonly scope: Scope;
  readonly scopeKey: string;
  readonly targetEntryId: string | null;
  readonly targetRevision: number | null;
  readonly sourceClass: SourceClass;
  readonly origin: ProposalOrigin;
  readonly sessionId: string | null;
  /** The MCP server process that proposed it, beside the host session it adopted. */
  readonly processSessionId?: string | null | undefined;
  readonly evidence: readonly EvidenceInput[];
}

/** The pitfall constraint that replaces an entry: what to avoid and what to do instead. */
export function pitfallText(pitfall: string, instead: string | undefined): string {
  const avoid = `Avoid: ${pitfall.replace(/[.\s]+$/, "")}.`;
  return instead === undefined ? avoid : `${avoid} Instead: ${instead.replace(/[.\s]+$/, "")}.`;
}

/** The text a proposal would put into the store, if it carries one. Used for dedup and blocks. */
export function proposalText(kind: ProposalKind, payload: ProposalPayload): string | null {
  if (kind === "pitfall" && payload.pitfall !== undefined) {
    return pitfallText(payload.pitfall, payload.instead);
  }
  return payload.entry?.text ?? payload.patch?.text ?? null;
}

export function insertProposal(db: BrainDb, row: NewProposal): number {
  return withTransaction(db, () => {
    const payload = canonicalJson(row.payload);
    const shown = proposalText(row.kind, row.payload);
    const now = db.now().toISOString();
    const result = db.sqlite
      .prepare(
        `INSERT INTO proposal (project_id, kind, payload, scope, scope_key, target_entry_id,
           target_revision, source_class, origin, session_id, process_session_id, content_hash,
           token_hash, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      )
      .run(
        row.projectId,
        row.kind,
        payload,
        row.scope,
        row.scopeKey,
        row.targetEntryId,
        row.targetRevision,
        row.sourceClass,
        row.origin,
        row.sessionId,
        row.processSessionId ?? null,
        // A proposal without text of its own (a promotion) is told apart by its whole payload.
        shown === null ? contentHash(`${row.kind} ${payload}`) : contentHash(shown),
        shown === null ? "" : tokenHash(shown),
        now,
      );
    const id = Number(result.lastInsertRowid);
    const add = db.sqlite.prepare(
      "INSERT INTO evidence_reference (proposal_id, kind, pointer, digest, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    for (const e of row.evidence) add.run(id, e.kind, e.pointer, e.digest ?? null, now);
    audit(
      db,
      row.origin === "agent" ? "agent" : row.origin,
      "proposal.submitted",
      `p${String(id)}`,
      {
        kind: row.kind,
        scope: row.scope,
        evidence: row.evidence.length,
      },
    );
    return id;
  });
}

function evidenceOf(db: BrainDb, proposalId: number): EvidenceView[] {
  return db.sqlite
    .prepare("SELECT * FROM evidence_reference WHERE proposal_id = ? ORDER BY id")
    .all(proposalId)
    .map((r) => ({
      id: int(r, "id"),
      kind: text(r, "kind") as EvidenceClass,
      pointer: text(r, "pointer"),
      digest: textOrNull(r, "digest"),
      createdAt: text(r, "created_at"),
    }));
}

function parsePayload(raw: string): ProposalPayload {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "object" && value !== null) {
      const { instead, ...record } = value as Partial<ProposalPayload>;
      return {
        ...record,
        // Stored as null when the proposal left it out; readers expect it to be absent.
        ...(typeof instead === "string" ? { instead } : {}),
        reason: typeof record.reason === "string" ? record.reason : "",
      };
    }
  } catch {
    // A payload from before schema 5 that is not JSON: shown as empty, never applied.
  }
  return { reason: "" };
}

export function getProposal(db: BrainDb, id: number): ProposalView | null {
  const r = db.sqlite.prepare("SELECT * FROM proposal WHERE id = ?").get(id);
  if (r === undefined) return null;
  return {
    id: int(r, "id"),
    projectId: textOrNull(r, "project_id"),
    kind: text(r, "kind") as ProposalKind,
    payload: parsePayload(text(r, "payload")),
    scope: text(r, "scope") as Scope,
    scopeKey: text(r, "scope_key"),
    targetEntryId: textOrNull(r, "target_entry_id"),
    targetRevision: intOrNull(r, "target_revision"),
    sourceClass: text(r, "source_class") as SourceClass,
    origin: text(r, "origin") as ProposalOrigin,
    sessionId: textOrNull(r, "session_id"),
    processSessionId: textOrNull(r, "process_session_id"),
    contentHash: text(r, "content_hash"),
    status: text(r, "status") as ProposalStatus,
    assessment: textOrNull(r, "assessment") as ProposalView["assessment"],
    decidedBy: textOrNull(r, "decided_by") as DecidedBy | null,
    decidedGrant: textOrNull(r, "decided_grant"),
    decidedSessionId: textOrNull(r, "decided_session_id"),
    decidedAt: textOrNull(r, "decided_at"),
    decisionReason: textOrNull(r, "decision_reason"),
    resultEntryId: textOrNull(r, "result_entry_id"),
    resultRevision: intOrNull(r, "result_revision"),
    undoneAt: textOrNull(r, "undone_at"),
    createdAt: text(r, "created_at"),
    evidence: evidenceOf(db, id),
  };
}

function mustProposal(db: BrainDb, id: number): ProposalView {
  const view = getProposal(db, id);
  if (view === null) throw new NotFoundError(`Proposal ${String(id)}`);
  return view;
}

export function proposalsToday(db: BrainDb, sessionId: string): number {
  const since = new Date(db.now().getTime() - DAY_MS).toISOString();
  return int(
    db.sqlite
      .prepare("SELECT COUNT(*) AS n FROM proposal WHERE session_id = ? AND created_at >= ?")
      .get(sessionId, since) ?? {},
    "n",
  );
}

export function countOpenProposals(db: BrainDb): number {
  return int(
    db.sqlite.prepare("SELECT COUNT(*) AS n FROM proposal WHERE status = 'open'").get() ?? {},
    "n",
  );
}

/**
 * Whether one of these identities (a host session, a server process) proposed the approved
 * proposal that produced the entry. Its marks on it do not count, and it does not review it.
 * A match on either the stored session or the stored process counts.
 */
export function proposedBy(db: BrainDb, entryId: string, ids: readonly string[]): boolean {
  const known = ids.filter((id) => id !== "");
  if (known.length === 0) return false;
  const list = known.map(() => "?").join(", ");
  return (
    db.sqlite
      .prepare(
        `SELECT 1 AS x FROM proposal WHERE result_entry_id = ? AND status = 'approved'
           AND (session_id IN (${list}) OR process_session_id IN (${list})) LIMIT 1`,
      )
      .get(entryId, ...known, ...known) !== undefined
  );
}

/** A readable id for an entry made from a proposal that did not name one. Never reuses an id. */
export function generateEntryId(
  db: BrainDb,
  scope: Scope,
  scopeKey: string,
  shown: string,
): string {
  const owner =
    scope === "instance"
      ? "inst"
      : scope === "area"
        ? (scopeKey.split(":")[0] ?? "area")
        : scopeKey;
  const prefix =
    owner
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, "-")
      .replace(/^[^a-z0-9]+/, "") || "entry";
  const slug = [...new Set(tokenize(shown))].slice(0, 4).join("-") || "note";
  const base = `${prefix}-${slug}`.slice(0, 70);
  const taken = (id: string): boolean =>
    db.sqlite.prepare("SELECT 1 AS x FROM entry WHERE id = ?").get(id) !== undefined ||
    db.sqlite.prepare("SELECT 1 AS x FROM tombstone WHERE entry_id = ?").get(id) !== undefined;
  if (!taken(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${String(n)}`;
    if (!taken(candidate)) return candidate;
  }
}

export interface ApplyOptions {
  readonly actor: string;
  /** Owner only: confidence 1 to 5 instead of the default for the source class. */
  readonly confidence?: number | undefined;
  /** Owner only: the id to give a new entry. */
  readonly entryId?: string | undefined;
  /** The learning pass only: the entry's source when it is "inferred", which a proposal cannot be. */
  readonly source?: "inferred" | undefined;
  /** How a conflict with an existing entry was answered. */
  readonly conflict?:
    { readonly mode: "supersede" | "keep-both" | "dispute"; readonly entryId: string } | undefined;
}

function entryInput(
  db: BrainDb,
  view: ProposalView,
  entry: ProposedEntry,
  options: ApplyOptions,
): EntryInput {
  return {
    id: options.entryId ?? entry.id ?? generateEntryId(db, view.scope, view.scopeKey, entry.text),
    type: entry.type,
    scope: view.scope,
    scopeKey: view.scopeKey,
    text: entry.text,
    triggers: [...entry.triggers],
    examples: [...entry.examples],
    stability: entry.stability ?? (entry.type === "fact" ? "drift" : "decision"),
    source: options.source ?? view.sourceClass,
    confidence: options.confidence ?? (view.sourceClass === "stated" ? 4 : 3),
    critical: entry.critical,
    sensitive: entry.sensitive,
    verify: entry.verify,
    fits: entry.fits,
    variantOf: entry.variantOf,
    ...(entry.action === undefined ? {} : { action: entry.action }),
  };
}

function definedPatch(patch: NonNullable<ProposalPayload["patch"]>): EntryPatch {
  return { ...patch };
}

function activeTarget(db: BrainDb, view: ProposalView): EntryRecord {
  const target = view.targetEntryId === null ? null : getEntry(db, view.targetEntryId);
  if (target === null) throw new NotFoundError(`Entry ${view.targetEntryId ?? ""}`);
  return target;
}

/** Make the change a proposal asks for, through the same store calls the owner's tools use. */
export function applyProposal(db: BrainDb, view: ProposalView, options: ApplyOptions): EntryRecord {
  const entry = applyChange(db, view, options);
  const from = view.payload.entry?.effectiveFrom;
  if (entry.type === "decision" && from !== undefined) {
    if (view.kind === "new-entry" || view.kind === "supersede") recordEffective(db, entry.id, from);
  }
  if (entry.type === "skill" && (view.kind === "new-entry" || view.kind === "supersede")) {
    const given = view.payload.entry?.origin;
    const where = view.projectId === null ? null : (getProject(db, view.projectId)?.name ?? null);
    const built = `built ${where === null ? "outside any project" : `in ${where}`}, ${view.createdAt.slice(0, 7)}`;
    noteSkillOrigin(db, entry.id, given ?? built);
  }
  return entry;
}

function applyChange(db: BrainDb, view: ProposalView, options: ApplyOptions): EntryRecord {
  const p = view.payload;
  const actor = options.actor;
  switch (view.kind) {
    case "new-entry": {
      if (p.entry === undefined) throw new Error("This proposal has no entry to create.");
      const input = entryInput(db, view, p.entry, options);
      if (options.conflict?.mode === "supersede") {
        return supersedeEntry(db, options.conflict.entryId, input, p.reason, actor);
      }
      if (options.conflict?.mode === "keep-both") {
        return createEntry(
          db,
          {
            ...input,
            variantOf: options.conflict.entryId,
            fits:
              input.fits ?? `Kept beside ${options.conflict.entryId}: ${p.reason}`.slice(0, 200),
          },
          { actor },
        );
      }
      if (options.conflict?.mode === "dispute") {
        // Both stay, neither as a variant of the other, until the disagreement is settled.
        const added = createEntry(db, input, { actor });
        openDispute(db, added.id, options.conflict.entryId, actor);
        return added;
      }
      return createEntry(db, input, { actor });
    }
    case "revision":
    case "import-edit": {
      if (p.patch === undefined || view.targetRevision === null) {
        throw new Error("This proposal has no change to apply.");
      }
      return reviseEntry(
        db,
        activeTarget(db, view).id,
        view.targetRevision,
        definedPatch(p.patch),
        p.reason,
        actor,
      );
    }
    case "supersede": {
      if (p.entry === undefined) throw new Error("This proposal has no replacement.");
      return supersedeEntry(
        db,
        activeTarget(db, view).id,
        entryInput(db, view, p.entry, options),
        p.reason,
        actor,
      );
    }
    case "pitfall": {
      const old = activeTarget(db, view);
      const shown = pitfallText(p.pitfall ?? "", p.instead);
      return supersedeEntry(
        db,
        old.id,
        {
          id: options.entryId ?? generateEntryId(db, old.scope, old.scopeKey, shown),
          type: "constraint",
          scope: old.scope,
          scopeKey: old.scopeKey,
          text: shown,
          triggers: [...old.triggers],
          examples: [],
          stability: "decision",
          source: view.sourceClass,
          confidence: options.confidence ?? (view.sourceClass === "stated" ? 4 : 3),
          critical: old.critical,
          sensitive: old.sensitive,
          // A pitfall says nothing about the command rule: it stays.
          ...(old.action === null ? {} : { action: old.action }),
        },
        p.reason,
        actor,
      );
    }
    case "promotion": {
      const old = activeTarget(db, view);
      return supersedeEntry(
        db,
        old.id,
        {
          id: options.entryId ?? generateEntryId(db, view.scope, view.scopeKey, old.text),
          type: old.type,
          scope: view.scope,
          scopeKey: view.scopeKey,
          text: old.text,
          triggers: [...old.triggers],
          examples: [...old.examples],
          stability: old.stability,
          source: old.source,
          confidence: old.confidence,
          critical: old.critical,
          sensitive: old.sensitive,
          verify: old.verify,
          fits: old.fits,
          ...(old.action === null ? {} : { action: old.action }),
        },
        p.reason,
        actor,
      );
    }
  }
}

export interface DecideBy {
  readonly decidedBy: DecidedBy;
  /** The deciding session: the hook's host session for chat, the agent's session for a grant. */
  readonly sessionId: string | null;
  readonly grant?: string | null | undefined;
  readonly reason?: string | undefined;
  readonly ticketId?: number | undefined;
  readonly confidence?: number | undefined;
  readonly entryId?: string | undefined;
  readonly source?: "inferred" | undefined;
  readonly onConflict?: "supersede" | "keep-both" | "dispute" | undefined;
  /** False: a rejection is not remembered in the block list. */
  readonly block?: boolean | undefined;
}

const SETTLER: Readonly<Record<DecidedBy, SettledBy>> = {
  "owner-cli": "owner-cli",
  "owner-chat": "owner-chat",
  "owner-chat-unverified": "owner-chat",
  "approver-agent": "approver-agent",
  proposer: "system",
  system: "system",
};

function refused(
  why: Extract<DecisionResult, { outcome: "refused" }>["why"],
  note: string,
): DecisionResult {
  return { outcome: "refused", why, note };
}

/** Why an approval cannot go ahead as things stand, or null when it can. */
function staleness(db: BrainDb, view: ProposalView): string | null {
  if (view.targetEntryId === null) return null;
  const target = getEntry(db, view.targetEntryId);
  if (target === null) return `Entry ${view.targetEntryId} no longer exists.`;
  if (target.state !== "active") {
    return `Entry ${target.id} is ${target.state} now. The proposal stays open; reject it or propose again.`;
  }
  if (
    (view.kind === "revision" || view.kind === "import-edit") &&
    target.revision !== view.targetRevision
  ) {
    return `Entry ${target.id} is at revision ${String(target.revision)}, not ${String(view.targetRevision ?? 0)}. The proposal stays open; it was written against an older revision.`;
  }
  return null;
}

/**
 * Settle an open proposal. Approval is one transaction: the store call, the status change, the
 * queue items closed and the audit event land together or not at all.
 */
export function decide(
  db: BrainDb,
  id: number,
  action: "approve" | "reject" | "withdraw",
  by: DecideBy,
): DecisionResult {
  return withTransaction(db, () => {
    const view = mustProposal(db, id);
    if (view.status !== "open") {
      return refused("not-open", `Proposal ${String(id)} is already ${view.status}.`);
    }
    const items = openItemsOfProposal(db, id);
    const now = db.now().toISOString();
    const settle = (status: ProposalStatus, entry: EntryRecord | null): void => {
      db.sqlite
        .prepare(
          `UPDATE proposal SET status = ?, decided_by = ?, decided_grant = ?, decided_session_id = ?,
             decided_at = ?, decision_reason = ?, result_entry_id = ?, result_revision = ?
           WHERE id = ?`,
        )
        .run(
          status,
          by.decidedBy,
          by.decidedBy === "approver-agent" ? (by.grant ?? null) : null,
          by.sessionId,
          now,
          by.reason ?? null,
          entry?.id ?? null,
          entry?.revision ?? null,
          id,
        );
      const outcome =
        status === "approved" ? "approved" : status === "rejected" ? "rejected" : "withdrawn";
      for (const item of items) {
        // A restatement mark that was waiting on this proposal no longer applies either way:
        // the proposal was settled on its own merits.
        if (
          item.feedbackId !== null &&
          getFeedback(db, item.feedbackId)?.status === "pending-review"
        ) {
          setFeedbackStatus(db, item.feedbackId, "rejected", by.decidedBy);
        }
        closeItem(db, item.id, outcome, SETTLER[by.decidedBy]);
      }
      audit(db, by.decidedBy, `proposal.${status}`, `p${String(id)}`, {
        session: by.sessionId ?? "",
        ...(by.grant ? { grant: by.grant } : {}),
        ...(by.ticketId === undefined ? {} : { ticket: by.ticketId }),
        ...(entry === null ? {} : { entry: entry.id, revision: entry.revision }),
      });
    };

    if (action === "withdraw") {
      settle("withdrawn", null);
      return { outcome: "withdrawn", proposalId: id, note: "Withdrawn. Nothing was changed." };
    }
    if (action === "reject") {
      settle("rejected", null);
      const shown = proposalText(view.kind, view.payload);
      const blocked = by.block !== false && shown !== null;
      if (blocked) {
        addBlock(
          db,
          {
            text: shown,
            scope: view.scope,
            scopeKey: view.scopeKey,
            reason: "rejected-proposal",
            proposalId: id,
          },
          by.decidedBy,
        );
      }
      return {
        outcome: "rejected",
        proposalId: id,
        note: blocked
          ? "Rejected. The same text will not be proposed again in this scope."
          : "Rejected.",
      };
    }

    const stale = staleness(db, view);
    if (stale !== null) return refused("stale", stale);
    const conflict = items.find((item) => item.reason === "conflict" && item.entryId !== null);
    if (conflict !== undefined && by.onConflict === undefined) {
      return refused(
        "conflict-needs-resolution",
        `Proposal ${String(id)} conflicts with entry ${conflict.entryId ?? ""}. Say whether the new one replaces it (supersede) or both are kept (keep-both).`,
      );
    }
    if (by.onConflict === "dispute" && (view.kind !== "new-entry" || conflict === undefined)) {
      return refused(
        "invalid",
        `Proposal ${String(id)} is not a new entry in conflict with another, so there is nothing to dispute.`,
      );
    }
    const entry = applyProposal(db, view, {
      actor: by.decidedBy,
      confidence: by.confidence,
      entryId: by.entryId,
      source: by.source,
      conflict:
        conflict?.entryId == null || by.onConflict === undefined
          ? undefined
          : { mode: by.onConflict, entryId: conflict.entryId },
    });
    settle("approved", entry);
    // An entry this approval replaced has nothing left for its open review items to decide.
    for (const r of db.sqlite
      .prepare("SELECT id FROM entry WHERE superseded_by = ? AND state = 'superseded'")
      .all(entry.id)) {
      retireItemsOfEntry(db, text(r, "id"), SETTLER[by.decidedBy]);
    }
    const copy = db.sqlite.prepare(
      "INSERT INTO evidence_reference (entry_id, kind, pointer, digest, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    for (const e of view.evidence) copy.run(entry.id, e.kind, e.pointer, e.digest, now);
    return { outcome: "approved", proposalId: id, entry };
  });
}

/** What the undo rule reads of a proposal: a list row can supply it without a second read. */
export type UndoFacts = Pick<
  ProposalView,
  "id" | "kind" | "status" | "undoneAt" | "resultEntryId" | "resultRevision"
>;

/**
 * Why an undo would be refused now, or null when it would be accepted. Reads only: the one rule
 * `undoApproval` applies and the UI's `canUndo` shows.
 */
export function undoRefusal(db: BrainDb, view: UndoFacts): string | null {
  if (view.status === "rejected") {
    return hasBlockToLift(db, view.id)
      ? null
      : `Proposal ${String(view.id)} left no block to lift.`;
  }
  if (view.status !== "approved" || view.undoneAt !== null || view.resultEntryId === null) {
    return view.undoneAt === null
      ? `Proposal ${String(view.id)} is ${view.status}; there is nothing to undo.`
      : `Proposal ${String(view.id)} was already undone.`;
  }
  const result = getEntry(db, view.resultEntryId);
  if (result === null || result.state !== "active" || result.revision !== view.resultRevision) {
    return result === null
      ? "The entry no longer exists."
      : `Entry ${result.id} has moved on (${result.state}, revision ${String(result.revision)}). Revise it forward instead.`;
  }
  if (
    (view.kind === "revision" || view.kind === "import-edit") &&
    entryAtRevision(db, result.id, result.revision - 1) === null
  ) {
    return "The earlier revision is gone.";
  }
  return null;
}

/**
 * Reverse an approval, or lift the block a rejection left. A proposal is never re-opened.
 * Refused when the entry has changed since: the owner then revises forward.
 */
export function undoApproval(db: BrainDb, id: number, actor: string): DecisionResult {
  return withTransaction(db, () => {
    const view = mustProposal(db, id);
    const why = undoRefusal(db, view);
    if (why !== null) return refused("not-undoable", why);
    if (view.status === "rejected") {
      liftBlock(db, id, actor);
      return {
        outcome: "undone",
        proposalId: id,
        note: "The block is lifted. The proposal stays rejected.",
      };
    }
    // `undoRefusal` found the entry: approved, not undone, and unchanged since.
    const result = getEntry(db, view.resultEntryId ?? "");
    if (result === null) return refused("not-undoable", "The entry no longer exists.");
    const reason = `Undo of proposal ${String(id)}`;
    if (view.kind === "revision" || view.kind === "import-edit") {
      const before = entryAtRevision(db, result.id, result.revision - 1);
      if (before === null) return refused("not-undoable", "The earlier revision is gone.");
      reviseEntry(db, result.id, result.revision, before, reason, actor);
    } else {
      archiveEntry(db, result.id, actor);
      forgetDecision(db, result.id);
      retireItemsOfEntry(db, result.id, actor === "owner-cli" ? "owner-cli" : "system");
      const replaced = db.sqlite
        .prepare("SELECT id FROM entry WHERE superseded_by = ? AND state = 'superseded'")
        .all(result.id);
      for (const r of replaced) {
        const restored = text(r, "id");
        restoreSuperseded(db, restored, actor);
        // The harm reports that this approval closed as retired are live again, for the owner.
        reopenRetiredItems(db, restored, view.decidedAt ?? view.createdAt, actor);
      }
    }
    db.sqlite
      .prepare("UPDATE proposal SET undone_at = ? WHERE id = ?")
      .run(db.now().toISOString(), id);
    undoLearnWrites(db, id);
    audit(db, actor, "proposal.undone", `p${String(id)}`, { entry: result.id });
    return {
      outcome: "undone",
      proposalId: id,
      note: `Undone. ${reason} is recorded in the entry's history.`,
    };
  });
}
