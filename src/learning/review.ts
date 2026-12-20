import type {
  AssessInput,
  AssessResult,
  AssessmentView,
  Escalation,
  EvidenceClass,
  EvidenceView,
  NewReviewItem,
  ReviewItemDetail,
  ReviewItemSummary,
  ReviewKind,
  ReviewOutcome,
  ReviewReason,
  ReviewState,
  SettledBy,
  Verdict,
} from "../domain/learning.js";
import { DAY_MS } from "../config/limits.js";
import type { EntryRecord } from "../domain/entry.js";
import {
  hasTable,
  int,
  text,
  textOrNull,
  withTransaction,
  type BrainDb,
  type Row,
} from "../storage/db.js";
import { NotFoundError, audit, getEntry, revisionHistory } from "../storage/store.js";
import { feedbackOf, getFeedback, reinstateFeedback, setFeedbackStatus } from "./feedback.js";
import { decide, getProposal } from "./proposals.js";
import { neverDecays, standingFor, standingOf } from "./standing.js";

/**
 * The one review queue: discoveries (proposals), marks, and flags that need the owner.
 *
 * This module is the state machine: opening, assessing, escalating and closing an item, and what
 * each of those does to the mark behind it. It holds no access rule: who may assess what is
 * decided in `service/learning-ops.ts`.
 *
 * Nothing here can make a proposal trusted or take an entry away. A reviewer's verdict settles a
 * mark or records advice on a proposal; the strongest thing it does to a proposal is withdraw
 * one that turned out to restate an entry.
 */

function intOrNull(r: Row, key: string): number | null {
  const value = r[key];
  return typeof value === "number" ? value : typeof value === "bigint" ? Number(value) : null;
}

export interface ReviewItemRow {
  readonly id: number;
  readonly kind: ReviewKind;
  readonly reason: ReviewReason;
  readonly state: ReviewState;
  readonly escalation: Escalation | null;
  readonly projectId: string | null;
  readonly entryId: string | null;
  readonly proposalId: number | null;
  readonly feedbackId: number | null;
  readonly raisedSessionId: string | null;
  readonly raisedProcessId: string | null;
  readonly outcome: ReviewOutcome | null;
  readonly settledBy: SettledBy | null;
  readonly createdAt: string;
  readonly settledAt: string | null;
}

function fromRow(r: Row): ReviewItemRow {
  return {
    id: int(r, "id"),
    kind: text(r, "kind") as ReviewKind,
    reason: text(r, "reason") as ReviewReason,
    state: text(r, "state") as ReviewState,
    escalation: textOrNull(r, "escalation") as Escalation | null,
    projectId: textOrNull(r, "project_id"),
    entryId: textOrNull(r, "entry_id"),
    proposalId: intOrNull(r, "proposal_id"),
    feedbackId: intOrNull(r, "feedback_id"),
    raisedSessionId: textOrNull(r, "raised_session_id"),
    raisedProcessId: textOrNull(r, "raised_process_id"),
    outcome: textOrNull(r, "outcome") as ReviewOutcome | null,
    settledBy: textOrNull(r, "settled_by") as SettledBy | null,
    createdAt: text(r, "created_at"),
    settledAt: textOrNull(r, "settled_at"),
  };
}

/** Open a queue item. A flag, or any item given an escalation, is born needing the owner. */
export function openItem(db: BrainDb, item: NewReviewItem): number {
  return withTransaction(db, () => {
    const escalation = item.escalation ?? (item.kind === "flag" ? "born-flag" : null);
    const result = db.sqlite
      .prepare(
        `INSERT INTO review_item (kind, reason, project_id, proposal_id, feedback_id, entry_id,
           raised_session_id, raised_process_id, state, escalation, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        item.kind,
        item.reason,
        item.projectId,
        item.proposalId ?? null,
        item.feedbackId ?? null,
        item.entryId ?? null,
        item.raisedSessionId ?? null,
        item.raisedProcessId ?? null,
        escalation === null ? "open" : "escalated",
        escalation,
        db.now().toISOString(),
      );
    const id = Number(result.lastInsertRowid);
    audit(
      db,
      "system",
      escalation === null ? "review.opened" : "review.escalated",
      `r${String(id)}`,
      {
        kind: item.kind,
        reason: item.reason,
        ...(escalation === null ? {} : { escalation }),
      },
    );
    return id;
  });
}

export function getItemRow(db: BrainDb, id: number): ReviewItemRow | null {
  const r = db.sqlite.prepare("SELECT * FROM review_item WHERE id = ?").get(id);
  return r === undefined ? null : fromRow(r);
}

/** Settle an item. Closing a closed item changes nothing. */
export function closeItem(db: BrainDb, id: number, outcome: ReviewOutcome, by: SettledBy): void {
  withTransaction(db, () => {
    const item = getItemRow(db, id);
    if (item === null || item.state === "closed") return;
    db.sqlite
      .prepare(
        "UPDATE review_item SET state = 'closed', outcome = ?, settled_by = ?, settled_at = ? WHERE id = ?",
      )
      .run(outcome, by, db.now().toISOString(), id);
    audit(db, by, "review.settled", `r${String(id)}`, { outcome });
  });
}

/** Items of one proposal that are not closed yet. */
export function openItemsOfProposal(db: BrainDb, proposalId: number): ReviewItemRow[] {
  return db.sqlite
    .prepare("SELECT * FROM review_item WHERE proposal_id = ? AND state <> 'closed' ORDER BY id")
    .all(proposalId)
    .map(fromRow);
}

function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const FLAG_HEADLINES: Partial<Record<ReviewReason, string>> = {
  "constraint-passed": "let its command through: the environment may have changed",
  "poor-skill": "has a poor record: check, revise or archive the skill",
};

function headline(db: BrainDb, item: ReviewItemRow): string {
  if (item.proposalId !== null) {
    const p = db.sqlite
      .prepare("SELECT kind, payload FROM proposal WHERE id = ?")
      .get(item.proposalId);
    if (p !== undefined) {
      const shown = ((): string => {
        try {
          const payload = JSON.parse(text(p, "payload")) as {
            entry?: { text?: string };
            patch?: { text?: string };
            pitfall?: string;
          };
          return payload.entry?.text ?? payload.patch?.text ?? payload.pitfall ?? "";
        } catch {
          return "";
        }
      })();
      return clip(`${text(p, "kind")} proposal ${String(item.proposalId)}: ${shown}`, 160);
    }
  }
  const flagged = item.entryId === null ? undefined : FLAG_HEADLINES[item.reason];
  if (flagged !== undefined) return clip(`${item.entryId ?? ""} ${flagged}`, 160);
  return clip(`${item.reason}${item.entryId === null ? "" : ` on ${item.entryId}`}`, 160);
}

/**
 * How much an item holds up: 2 when the entry concerned is out of automatic packs until its
 * harmful marks are reviewed, 1 when it is a critical constraint or an entry feedback cannot
 * retire (a decision, a bedrock fact), else 0.
 */
function blocks(db: BrainDb, item: ReviewItemRow, known?: EntryFacts): 0 | 1 | 2 {
  if (item.entryId === null) return 0;
  const entry = known === undefined ? getEntry(db, item.entryId) : known.entry(item.entryId);
  if (entry === null) return 0;
  const suppressed =
    known === undefined ? standingOf(db, entry).suppressed : known.suppressed(entry.id);
  if (entry.state === "active" && suppressed) return 2;
  // A protected entry counts once harm is reported against it, not for every proposal on it.
  const reported = item.feedbackId !== null && item.reason !== "contested-helpful";
  return entry.critical || (reported && neverDecays(entry)) ? 1 : 0;
}

/** Items raised by a mark on this entry that are not closed yet. */
export function openItemsOfEntry(db: BrainDb, entryId: string): ReviewItemRow[] {
  return db.sqlite
    .prepare(
      "SELECT * FROM review_item WHERE entry_id = ? AND feedback_id IS NOT NULL AND state <> 'closed' ORDER BY id",
    )
    .all(entryId)
    .map(fromRow);
}

function countAssessments(db: BrainDb, itemId: number): number {
  return int(
    db.sqlite
      .prepare("SELECT COUNT(*) AS n FROM review_assessment WHERE item_id = ?")
      .get(itemId) ?? {},
    "n",
  );
}

/** The entries a list of items concerns, each read once, with their standing worked out once. */
interface EntryFacts {
  entry(id: string): EntryRecord | null;
  suppressed(id: string): boolean;
}

function entryFacts(db: BrainDb, items: readonly ReviewItemRow[]): EntryFacts {
  const entries = new Map<string, EntryRecord | null>();
  for (const item of items) {
    if (item.entryId !== null && !entries.has(item.entryId)) {
      entries.set(item.entryId, getEntry(db, item.entryId));
    }
  }
  const active = [...entries.values()].filter(
    (e): e is EntryRecord => e !== null && e.state === "active",
  );
  const standing = standingFor(db, active, db.now());
  return {
    entry: (id) => entries.get(id) ?? null,
    suppressed: (id) => standing.get(id)?.suppressed === true,
  };
}

/** The headline, with the evidence someone else checked a waiting finding against. */
function checkedHeadline(
  db: BrainDb,
  item: ReviewItemRow,
): Pick<ReviewItemSummary, "headline" | "verification"> {
  const shown = headline(db, item);
  if (item.proposalId === null || !hasTable(db, "finding_verification")) return { headline: shown };
  const checks = db.sqlite
    .prepare(
      "SELECT source, kind, pointer FROM finding_verification WHERE proposal_id = ? ORDER BY id",
    )
    .all(item.proposalId);
  if (checks.length === 0) return { headline: shown };
  const verification = checks
    .map((c) => `${text(c, "source")}, ${text(c, "kind")}: ${text(c, "pointer")}`)
    .join("; ");
  return { headline: `${shown} [checked with evidence]`, verification };
}

function summarise(db: BrainDb, item: ReviewItemRow, known?: EntryFacts): ReviewItemSummary {
  return {
    id: item.id,
    kind: item.kind,
    reason: item.reason,
    state: item.state,
    escalation: item.escalation,
    projectId: item.projectId,
    entryId: item.entryId,
    proposalId: item.proposalId,
    feedbackId: item.feedbackId,
    ...checkedHeadline(db, item),
    blocks: blocks(db, item, known),
    assessments: countAssessments(db, item.id),
    createdAt: item.createdAt,
  };
}

/** The severity of the harmful mark behind an item, or 0 when there is none. */
function severityOf(db: BrainDb, feedbackId: number | null): number {
  if (feedbackId === null) return 0;
  const event = getFeedback(db, feedbackId);
  return event?.kind === "harmful" ? (event.severity ?? 0) : 0;
}

/**
 * What is waiting, in the order "what holds up most": an entry kept out of packs, then a
 * critical or protected entry, then anything escalated, then harmful marks by severity, then
 * the rest oldest first. The review agent sees open items only (marks and discoveries); the
 * owner sees everything that is not closed, so the two lists agree on every open item and on
 * their order. `projectId: null` asks for items of no project; leaving it out asks for all.
 * `only` narrows the list further, before the limit is applied.
 */
export function listQueue(
  db: BrainDb,
  filter: {
    for: "review-agent" | "owner";
    projectId?: string | null;
    kind?: ReviewKind;
    limit?: number;
    only?: (item: ReviewItemRow) => boolean;
  },
): ReviewItemSummary[] {
  const states = filter.for === "owner" ? "state <> 'closed'" : "state = 'open'";
  const items = db.sqlite
    .prepare(`SELECT * FROM review_item WHERE ${states} ORDER BY id`)
    .all()
    .map(fromRow)
    .filter((item) => filter.projectId === undefined || item.projectId === filter.projectId)
    .filter((item) => filter.kind === undefined || item.kind === filter.kind)
    .filter((item) => filter.only === undefined || filter.only(item));
  // Standing once for all the entries concerned, not once per item.
  const known = entryFacts(db, items);
  const found = items.map((item) => ({
    summary: summarise(db, item, known),
    severity: severityOf(db, item.feedbackId),
  }));
  const group = (s: ReviewItemSummary) => (s.state === "escalated" ? 0 : 1);
  return found
    .sort(
      (a, b) =>
        b.summary.blocks - a.summary.blocks ||
        group(a.summary) - group(b.summary) ||
        b.severity - a.severity ||
        a.summary.id - b.summary.id,
    )
    .slice(0, filter.limit ?? 50)
    .map((x) => x.summary);
}

export function countOpenItems(db: BrainDb): number {
  return int(
    db.sqlite.prepare("SELECT COUNT(*) AS n FROM review_item WHERE state <> 'closed'").get() ?? {},
    "n",
  );
}

// ---------------------------------------------------------------------------------------------
// One item in full
// ---------------------------------------------------------------------------------------------

function assessmentFromRow(r: Row): AssessmentView {
  return {
    id: int(r, "id"),
    itemId: int(r, "item_id"),
    verdict: text(r, "verdict") as Verdict,
    reasoning: text(r, "reasoning"),
    assessor: text(r, "assessor") === "owner" ? "owner" : "review-agent",
    sessionId: textOrNull(r, "session_id"),
    processSessionId: textOrNull(r, "process_session_id"),
    createdAt: text(r, "created_at"),
  };
}

export function assessmentsOf(db: BrainDb, itemId: number): AssessmentView[] {
  return db.sqlite
    .prepare("SELECT * FROM review_assessment WHERE item_id = ? ORDER BY id")
    .all(itemId)
    .map(assessmentFromRow);
}

/** How many assessments a session has made in the last day, for the daily cap. */
export function assessmentsToday(db: BrainDb, sessionId: string): number {
  const since = new Date(db.now().getTime() - DAY_MS).toISOString();
  return int(
    db.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM review_assessment WHERE session_id = ? AND created_at >= ?",
      )
      .get(sessionId, since) ?? {},
    "n",
  );
}

export function evidenceOfEntry(db: BrainDb, entryId: string): EvidenceView[] {
  return db.sqlite
    .prepare("SELECT * FROM evidence_reference WHERE entry_id = ? ORDER BY id")
    .all(entryId)
    .map((r) => ({
      id: int(r, "id"),
      kind: text(r, "kind") as EvidenceClass,
      pointer: text(r, "pointer"),
      digest: textOrNull(r, "digest"),
      createdAt: text(r, "created_at"),
    }));
}

/** Whether a harmful mark's item is one of those holding its entry out of automatic packs. */
function keepsSuppressed(db: BrainDb, item: ReviewItemRow): boolean {
  if (item.entryId === null || item.feedbackId === null) return false;
  const event = getFeedback(db, item.feedbackId);
  if (event?.kind !== "harmful" || event.status !== "applied" || !(event.weight > 0)) return false;
  const entry = getEntry(db, item.entryId);
  if (entry === null || entry.state !== "active" || !standingOf(db, entry).suppressed) return false;
  // Only when this report is what holds the entry out: without it, it would be back in packs.
  return !standingOf(db, entry, db.now(), event.id).suppressed;
}

function noteFor(db: BrainDb, item: ReviewItemRow): string {
  if (item.state === "closed") {
    return `Settled as ${item.outcome ?? "closed"}. A reviewer from a different session who disagrees can say so; the item then goes to the owner.`;
  }
  if (item.kind === "flag" || item.state === "escalated") {
    return "This waits for the owner. A reviewing agent cannot settle it.";
  }
  switch (item.reason) {
    case "harmful-mark":
      return keepsSuppressed(db, item)
        ? "A harm report that keeps the entry out of automatic context. reject: the report is struck out. confirm: it goes to the owner, who alone retires or restores an entry. escalate: when unsure."
        : "A harm report. confirm: the report stands and is counted. reject: it is struck out. escalate: when unsure.";
    case "unsure-restatement":
      return "A proposal that looks like a restatement of the entry. confirm: it is one, so it counts as a confirmation and the proposal is withdrawn. reject: it is something new, so it waits as a proposal. escalate: when unsure.";
    case "contested-helpful":
      return "Praise for an entry that is under a harm report. confirm: it counts. reject: it does not. escalate: when unsure.";
    default:
      return "A proposal. Your verdict is advice for whoever decides it; the proposal stays open and is not trusted knowledge.";
  }
}

export function getItem(db: BrainDb, id: number): ReviewItemDetail | null {
  const item = getItemRow(db, id);
  if (item === null) return null;
  const proposal = item.proposalId === null ? null : getProposal(db, item.proposalId);
  const entryId = item.entryId ?? proposal?.targetEntryId ?? null;
  const entry = entryId === null ? null : getEntry(db, entryId);
  return {
    ...summarise(db, item),
    proposal,
    mark: item.feedbackId === null ? null : getFeedback(db, item.feedbackId),
    entry,
    standing: entry !== null && entry.state === "active" ? standingOf(db, entry) : null,
    evidence: [
      ...(proposal?.evidence ?? []),
      ...(entry === null ? [] : evidenceOfEntry(db, entry.id)),
    ],
    history: entry === null ? [] : revisionHistory(db, entry.id),
    feedback: entry === null ? [] : feedbackOf(db, entry.id),
    assessments: assessmentsOf(db, id),
    note: noteFor(db, item),
  };
}

// ---------------------------------------------------------------------------------------------
// Settling, escalating, assessing
// ---------------------------------------------------------------------------------------------

function proposalIsOpen(db: BrainDb, proposalId: number | null): boolean {
  if (proposalId === null) return false;
  const r = db.sqlite.prepare("SELECT status FROM proposal WHERE id = ?").get(proposalId);
  return r !== undefined && text(r, "status") === "open";
}

/** A proposal whose flag or restatement item went away still has to be decided on its merits. */
function requeueProposal(db: BrainDb, item: ReviewItemRow): void {
  if (!proposalIsOpen(db, item.proposalId) || item.proposalId === null) return;
  if (openItemsOfProposal(db, item.proposalId).length > 0) return;
  const target = db.sqlite
    .prepare("SELECT target_entry_id FROM proposal WHERE id = ?")
    .get(item.proposalId);
  openItem(db, {
    kind: "discovery",
    reason: "proposal",
    projectId: item.projectId,
    proposalId: item.proposalId,
    entryId: target === undefined ? null : textOrNull(target, "target_entry_id"),
    raisedSessionId: item.raisedSessionId,
  });
}

/**
 * Close an item that a mark raised, and do to the mark what the outcome means:
 * `rejected` strikes the mark out; `confirmed` and `restored` let a held-back mark count;
 * `retired` (the entry is gone) drops a held-back mark and leaves a counted one as history.
 * For a probable restatement the proposal follows: withdrawn when it was one, queued as an
 * ordinary proposal when it was not.
 */
export function settleMarkItem(
  db: BrainDb,
  id: number,
  outcome: "confirmed" | "rejected" | "restored" | "retired",
  by: SettledBy,
): void {
  withTransaction(db, () => {
    const item = getItemRow(db, id);
    if (item === null || item.state === "closed" || item.feedbackId === null) return;
    const event = getFeedback(db, item.feedbackId);
    if (event !== null) {
      if (outcome === "rejected") {
        if (event.status !== "rejected") setFeedbackStatus(db, event.id, "rejected", by);
      } else if (event.status === "pending-review") {
        setFeedbackStatus(db, event.id, outcome === "retired" ? "rejected" : "applied", by);
      }
    }
    closeItem(db, id, outcome, by);
    if (item.reason !== "unsure-restatement") return;
    // A restatement a reviewer took for a confirmation, then another disputed: when the final
    // word is that it was something new, the proposal it withdrew comes back to be decided.
    if (outcome === "rejected" && item.proposalId !== null) {
      reopenWithdrawnRestatement(db, item.proposalId, by);
    }
    if (!proposalIsOpen(db, item.proposalId)) return;
    if (item.proposalId !== null && (outcome === "confirmed" || outcome === "restored")) {
      decide(db, item.proposalId, "withdraw", {
        decidedBy: "system",
        sessionId: null,
        reason: `${RESTATEMENT_REASON}${item.entryId ?? "an existing entry"} instead.`,
      });
    } else {
      requeueProposal(db, item);
    }
  });
}

const RESTATEMENT_REASON = "Counted as a confirmation of ";

/** Re-open a proposal the system withdrew as a restatement. Nothing else is ever re-opened. */
function reopenWithdrawnRestatement(db: BrainDb, proposalId: number, by: SettledBy): void {
  const r = db.sqlite
    .prepare("SELECT status, decided_by, decision_reason FROM proposal WHERE id = ?")
    .get(proposalId);
  if (
    r === undefined ||
    text(r, "status") !== "withdrawn" ||
    text(r, "decided_by") !== "system" ||
    !text(r, "decision_reason").startsWith(RESTATEMENT_REASON)
  ) {
    return;
  }
  db.sqlite
    .prepare(
      `UPDATE proposal SET status = 'open', decided_by = NULL, decided_at = NULL,
         decided_session_id = NULL, decision_reason = NULL WHERE id = ?`,
    )
    .run(proposalId);
  audit(db, by, "proposal.reopened", `p${String(proposalId)}`, {
    why: "the restatement was found to be something new",
  });
}

/**
 * Undo of an approval that replaced an entry: the harm reports that approval closed as
 * `retired` on the entry now restored are live again, as escalated `demotion` items for the
 * owner. Only reports that still count are re-opened; praise that was dropped stays dropped.
 */
export function reopenRetiredItems(
  db: BrainDb,
  entryId: string,
  since: string,
  actor: string,
): number {
  return withTransaction(db, () => {
    const items = db.sqlite
      .prepare(
        `SELECT r.* FROM review_item r JOIN feedback_event f ON f.id = r.feedback_id
         WHERE r.entry_id = ? AND r.state = 'closed' AND r.outcome = 'retired'
           AND r.settled_at >= ? AND f.kind = 'harmful' AND f.status = 'applied'
         ORDER BY r.id`,
      )
      .all(entryId, since)
      .map(fromRow);
    for (const item of items) {
      db.sqlite
        .prepare(
          `UPDATE review_item SET state = 'escalated', escalation = 'demotion', outcome = NULL,
             settled_by = NULL, settled_at = NULL WHERE id = ?`,
        )
        .run(item.id);
      audit(db, actor, "review.escalated", `r${String(item.id)}`, {
        escalation: "demotion",
        why: "the approval that retired the entry was undone",
      });
    }
    return items.length;
  });
}

/** What raises a flag about an entry itself. */
const ENTRY_FLAGS: ReadonlySet<ReviewReason> = new Set([
  "needs-owner",
  "constraint-passed",
  "poor-skill",
]);

/**
 * A flag about the entry as it stands (a failed check, a rule that let its command through, a
 * poor skill): no mark and no proposal stands behind it.
 */
export function isCheckFlag(
  item: Pick<ReviewItemRow, "reason" | "proposalId" | "feedbackId">,
): boolean {
  return ENTRY_FLAGS.has(item.reason) && item.proposalId === null && item.feedbackId === null;
}

/** Whether an entry already has an open flag of this reason. */
export function hasOpenFlag(db: BrainDb, entryId: string, reason: ReviewReason): boolean {
  return (
    db.sqlite
      .prepare(
        "SELECT 1 AS x FROM review_item WHERE entry_id = ? AND reason = ? AND state <> 'closed'",
      )
      .get(entryId, reason) !== undefined
  );
}

/** The entry was changed or taken out: what a check of its old version flagged is answered. */
export function closeCheckFlags(db: BrainDb, entryId: string, by: SettledBy): number {
  return withTransaction(db, () => {
    const flags = db.sqlite
      .prepare("SELECT * FROM review_item WHERE entry_id = ? AND state <> 'closed' ORDER BY id")
      .all(entryId)
      .map(fromRow)
      .filter(isCheckFlag);
    for (const flag of flags) closeItem(db, flag.id, "retired", by);
    return flags.length;
  });
}

/**
 * An entry was archived, superseded or deleted: nothing is left for its open items to decide.
 * Items a mark raised close as `retired`. A conflict or restatement item naming the entry
 * closes too, and its proposal goes back to the queue as an ordinary one.
 */
export function retireItemsOfEntry(db: BrainDb, entryId: string, by: SettledBy): number {
  return withTransaction(db, () => {
    const items = db.sqlite
      .prepare("SELECT * FROM review_item WHERE entry_id = ? AND state <> 'closed' ORDER BY id")
      .all(entryId)
      .map(fromRow);
    let closed = closeCheckFlags(db, entryId, by);
    for (const item of items.filter((i) => !isCheckFlag(i))) {
      if (item.feedbackId !== null) {
        settleMarkItem(db, item.id, "retired", by);
      } else if (item.reason === "conflict") {
        closeItem(db, item.id, "retired", by);
        requeueProposal(db, item);
      } else {
        // A proposal to change the entry: it stays for whoever decides it, and can only be
        // turned down now.
        continue;
      }
      closed += 1;
    }
    return closed;
  });
}

function escalate(db: BrainDb, id: number, escalation: Escalation, actor: string): void {
  db.sqlite
    .prepare(
      "UPDATE review_item SET state = 'escalated', escalation = ? WHERE id = ? AND state = 'open'",
    )
    .run(escalation, id);
  audit(db, actor, "review.escalated", `r${String(id)}`, { escalation });
}

/** Who is assessing: the host session the server adopted, and the server process itself. */
export interface Assessor {
  readonly assessor: "review-agent" | "owner";
  readonly sessionId: string | null;
  readonly processId?: string | null | undefined;
}

function record(db: BrainDb, input: AssessInput, by: Assessor): void {
  db.sqlite
    .prepare(
      `INSERT INTO review_assessment (item_id, verdict, reasoning, assessor, session_id,
         process_session_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.itemId,
      input.verdict,
      input.reasoning,
      by.assessor,
      by.sessionId,
      by.processId ?? null,
      db.now().toISOString(),
    );
  audit(db, by.assessor, "review.assessed", `r${String(input.itemId)}`, {
    verdict: input.verdict,
    session: by.sessionId ?? "",
  });
}

/** Write down the owner's reasoning beside an item they settle, for `brain why`. */
export function recordOwnerAssessment(
  db: BrainDb,
  itemId: number,
  verdict: Verdict,
  reasoning: string,
): void {
  record(db, { itemId, verdict, reasoning }, { assessor: "owner", sessionId: null });
}

/**
 * A closed item, assessed again. Only one thing can come of it: when a reviewing agent settled
 * it and a reviewer from a different session now says otherwise, the item re-opens for the
 * owner as a disagreement, and a harm report that had been struck out counts again meanwhile.
 */
function reassess(
  db: BrainDb,
  item: ReviewItemRow,
  input: AssessInput,
  by: Assessor,
): AssessResult {
  const refused = (note: string): AssessResult => ({
    outcome: "refused",
    state: "closed",
    note,
    why: "not-assessable",
  });
  if (item.settledBy !== "review-agent" || item.feedbackId === null) {
    return refused(`Item ${String(item.id)} is already settled.`);
  }
  const settling = assessmentsOf(db, item.id)
    .filter((a) => a.assessor === "review-agent")
    .at(-1);
  // The same reviewer, under either of its identities, does not get a second say.
  const mine = new Set([by.sessionId, by.processId ?? null].filter((x) => x !== null));
  if (
    settling === undefined ||
    (settling.sessionId !== null && mine.has(settling.sessionId)) ||
    (settling.processSessionId !== null && mine.has(settling.processSessionId))
  ) {
    return refused(`Item ${String(item.id)} is already settled.`);
  }
  if (settling.verdict === input.verdict) {
    return refused(`Item ${String(item.id)} is already settled that way.`);
  }
  record(db, input, by);
  db.sqlite
    .prepare(
      `UPDATE review_item SET state = 'escalated', escalation = 'disagreement', outcome = NULL,
         settled_by = NULL, settled_at = NULL WHERE id = ?`,
    )
    .run(item.id);
  audit(db, by.assessor, "review.escalated", `r${String(item.id)}`, {
    escalation: "disagreement",
    was: item.outcome ?? "",
  });
  const event = getFeedback(db, item.feedbackId);
  if (event?.kind === "harmful") reinstateFeedback(db, event.id, by.assessor);
  return {
    outcome: "escalated",
    state: "escalated",
    note: "Two reviewers disagree, so this now waits for the owner. Nothing else was changed.",
  };
}

/**
 * Record a verdict and do what it means (design note of 2026-11-20, C5):
 *
 * | Item                                   | confirm                 | reject                 |
 * | Harmful mark                           | stands; closed          | struck out; closed     |
 * | Harmful mark keeping an entry out      | to the owner (demotion) | struck out; closed     |
 * | Probable restatement                   | counts; proposal withdrawn | new: queued as a proposal |
 * | Praise for an entry under a harm report| counts; closed          | does not count; closed |
 * | A proposal (discovery)                 | advice only; stays open | advice only; stays open |
 *
 * `escalate` sends any open mark to the owner. A flag or an escalated item is the owner's and
 * is refused here. Throws NotFoundError for an unknown item.
 */
export function assess(db: BrainDb, input: AssessInput, by: Assessor): AssessResult {
  return withTransaction(db, () => {
    const item = getItemRow(db, input.itemId);
    if (item === null) throw new NotFoundError(`Review item ${String(input.itemId)}`);
    if (item.state === "closed") return reassess(db, item, input, by);
    if (item.kind === "flag" || item.state === "escalated") {
      return {
        outcome: "refused",
        state: item.state,
        note: `Item ${String(item.id)} waits for the owner. A reviewing agent cannot settle a flag or an escalated item.`,
        why: "not-assessable",
      };
    }
    record(db, input, by);
    const settler: SettledBy = by.assessor === "owner" ? "owner-cli" : "review-agent";

    if (item.kind === "discovery" || item.feedbackId === null) {
      if (item.proposalId !== null) {
        db.sqlite
          .prepare("UPDATE proposal SET assessment = ? WHERE id = ? AND status = 'open'")
          .run(input.verdict, item.proposalId);
      }
      return {
        outcome: "recorded",
        state: "open",
        note: "Recorded as advice. The proposal stays open: only the owner, or an agent the owner gave an approver grant, makes it trusted.",
      };
    }
    if (input.verdict === "escalate") {
      escalate(db, item.id, "reviewer", by.assessor);
      return { outcome: "escalated", state: "escalated", note: "Sent to the owner." };
    }
    if (
      input.verdict === "confirm" &&
      item.reason === "harmful-mark" &&
      keepsSuppressed(db, item)
    ) {
      escalate(db, item.id, "demotion", by.assessor);
      return {
        outcome: "escalated",
        state: "escalated",
        note: "This report keeps the entry out of automatic context. Only the owner retires or restores an entry, so it now waits for them; the entry stays out meanwhile.",
      };
    }
    settleMarkItem(db, item.id, input.verdict === "confirm" ? "confirmed" : "rejected", settler);
    return {
      outcome: "settled",
      state: "closed",
      note:
        input.verdict === "confirm"
          ? "Settled: the mark stands."
          : "Settled: the mark was struck out and no longer counts.",
    };
  });
}
