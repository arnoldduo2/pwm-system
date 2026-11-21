import type {
  AssessmentView,
  Escalation,
  ProposalView,
  ReviewKind,
  ReviewOutcome,
  ReviewReason,
  ReviewState,
  SettledBy,
  WhyAudit,
  WhyItem,
  WhyProposal,
  WhyReport,
} from "../domain/learning.js";
import { int, text, textOrNull, type BrainDb, type Row } from "../storage/db.js";
import { NotFoundError, getEntry, revisionHistory } from "../storage/store.js";
import { blocksOf } from "./dedup.js";
import { feedbackOf } from "./feedback.js";
import { getProposal } from "./proposals.js";
import { assessmentsOf, evidenceOfEntry } from "./review.js";
import { standingOf } from "./standing.js";

/**
 * Provenance for `brain why`: where an entry came from, what it rests on, how it changed, what
 * was said about it and who made it trusted. Reads only; who may ask is the service's business.
 */

const MAX_AUDIT = 100;

/** Who made a proposal trusted, in words. Null when it was not approved. */
export function approvedBy(view: ProposalView): string | null {
  if (view.status !== "approved") return null;
  const session = view.decidedSessionId === null ? "" : `, session ${view.decidedSessionId}`;
  switch (view.decidedBy) {
    case "owner-cli":
      return "the owner, at the command line";
    case "owner-chat":
      return `the owner, answering the host's own prompt in chat${session}`;
    case "owner-chat-unverified":
      return `a person answering the host's prompt in chat (unverified: the hook input cannot be proven to come from the host)${session}`;
    case "approver-agent":
      return `an agent holding the approver grant "${view.decidedGrant ?? "unknown"}"${session}`;
    default:
      return view.decidedBy;
  }
}

function summary(view: ProposalView, role: WhyProposal["role"]): WhyProposal {
  return {
    id: view.id,
    kind: view.kind,
    role,
    origin: view.origin,
    sourceClass: view.sourceClass,
    sessionId: view.sessionId,
    status: view.status,
    createdAt: view.createdAt,
    decidedBy: view.decidedBy,
    decidedGrant: view.decidedGrant,
    decidedSessionId: view.decidedSessionId,
    decidedAt: view.decidedAt,
    decisionReason: view.decisionReason,
    undoneAt: view.undoneAt,
    approvedBy: approvedBy(view),
    reviewerAdvice: view.assessment,
  };
}

function itemFromRow(r: Row): WhyItem {
  return {
    id: int(r, "id"),
    kind: text(r, "kind") as ReviewKind,
    reason: text(r, "reason") as ReviewReason,
    state: text(r, "state") as ReviewState,
    escalation: textOrNull(r, "escalation") as Escalation | null,
    outcome: textOrNull(r, "outcome") as ReviewOutcome | null,
    settledBy: textOrNull(r, "settled_by") as SettledBy | null,
    createdAt: text(r, "created_at"),
    settledAt: textOrNull(r, "settled_at"),
  };
}

function auditOf(db: BrainDb, subjects: readonly string[]): WhyAudit[] {
  if (subjects.length === 0) return [];
  return db.sqlite
    .prepare(
      `SELECT at, actor, kind, detail FROM audit_event
       WHERE subject IN (${subjects.map(() => "?").join(", ")}) ORDER BY id LIMIT ?`,
    )
    .all(...subjects, MAX_AUDIT)
    .map((r) => ({
      at: text(r, "at"),
      actor: text(r, "actor"),
      kind: text(r, "kind"),
      detail: text(r, "detail"),
    }));
}

function assessmentsOfItems(db: BrainDb, items: readonly WhyItem[]): AssessmentView[] {
  return items.flatMap((item) => assessmentsOf(db, item.id));
}

function whyProposal(db: BrainDb, id: number): WhyReport {
  const view = getProposal(db, id);
  if (view === null) throw new NotFoundError(`Proposal ${String(id)}`);
  const items = db.sqlite
    .prepare("SELECT * FROM review_item WHERE proposal_id = ? ORDER BY id")
    .all(id)
    .map(itemFromRow);
  const who = approvedBy(view);
  const from =
    view.sessionId === null ? `the ${view.origin}` : `${view.origin} session ${view.sessionId}`;
  const origin =
    who !== null
      ? `Proposed by ${from} on ${view.createdAt}; approved by ${who}${view.resultEntryId === null ? "" : `, giving ${view.resultEntryId}`}${view.undoneAt === null ? "" : ` (undone on ${view.undoneAt})`}.`
      : `Proposed by ${from} on ${view.createdAt}; ${view.status === "open" ? "still waiting, and not trusted knowledge" : `${view.status} by ${view.decidedBy ?? "nobody"}`}.`;
  return {
    subject: `p${String(id)}`,
    kind: "proposal",
    origin,
    entry: view.resultEntryId === null ? null : getEntry(db, view.resultEntryId),
    proposal: view,
    proposals: [summary(view, "subject")],
    evidence: view.evidence,
    revisions: [],
    marks: [],
    standing: null,
    reviewItems: items,
    assessments: assessmentsOfItems(db, items),
    audit: auditOf(db, [`p${String(id)}`, ...items.map((i) => `r${String(i.id)}`)]),
    blockedIn: [],
  };
}

function whyEntry(db: BrainDb, id: string): WhyReport {
  const entry = getEntry(db, id);
  if (entry === null) throw new NotFoundError(`Entry ${id}`);
  const related = db.sqlite
    .prepare(
      "SELECT id, result_entry_id, result_revision FROM proposal WHERE result_entry_id = ? OR target_entry_id = ? ORDER BY id",
    )
    .all(id, id);
  const proposals: WhyProposal[] = [];
  for (const r of related) {
    const view = getProposal(db, int(r, "id"));
    if (view === null) continue;
    const made = textOrNull(r, "result_entry_id") === id;
    proposals.push(
      summary(view, !made ? "targets" : int(r, "result_revision") === 1 ? "created" : "changed"),
    );
  }
  const items = db.sqlite
    .prepare(
      `SELECT * FROM review_item WHERE entry_id = ?
         OR proposal_id IN (SELECT id FROM proposal WHERE result_entry_id = ? OR target_entry_id = ?)
       ORDER BY id`,
    )
    .all(id, id, id)
    .map(itemFromRow);
  const creator = proposals.find((p) => p.role === "created");
  const created = db.sqlite
    .prepare(
      "SELECT actor, at FROM audit_event WHERE subject = ? AND kind = 'entry.created' ORDER BY id LIMIT 1",
    )
    .get(id);
  const origin =
    creator !== undefined
      ? `Created from proposal ${String(creator.id)} (${creator.origin}, ${creator.sourceClass}${creator.sessionId === null ? "" : `, session ${creator.sessionId}`}), approved by ${creator.approvedBy ?? "nobody on record"} on ${creator.decidedAt ?? "an unknown date"}.`
      : `Entered directly by ${created === undefined ? "the owner" : text(created, "actor")}${created === undefined ? "" : ` on ${text(created, "at")}`} (seeded or created at the command line), not through a proposal.`;
  return {
    subject: id,
    kind: "entry",
    origin,
    entry,
    proposal: null,
    proposals,
    evidence: evidenceOfEntry(db, id),
    revisions: revisionHistory(db, id),
    marks: feedbackOf(db, id),
    standing: entry.state === "active" ? standingOf(db, entry) : null,
    reviewItems: items,
    assessments: assessmentsOfItems(db, items),
    audit: auditOf(db, [
      id,
      ...proposals.map((p) => `p${String(p.id)}`),
      ...items.map((i) => `r${String(i.id)}`),
    ]),
    blockedIn: [
      ...new Set([
        ...(entry.text === "" ? [] : blocksOf(db, entry.text)),
        ...db.sqlite
          .prepare("SELECT scope FROM blocked_content WHERE entry_id = ? ORDER BY id")
          .all(id)
          .map((r) => text(r, "scope")),
      ]),
    ],
  };
}

/** `id` is an entry id, or "p<N>" for a proposal. */
export function why(db: BrainDb, id: string): WhyReport {
  const wanted = id.trim();
  const proposal = /^p([1-9][0-9]{0,8})$/.exec(wanted);
  // An entry may itself be named like "p12"; an entry of that name wins.
  if (proposal !== null && getEntry(db, wanted) === null) {
    return whyProposal(db, Number(proposal[1]));
  }
  return whyEntry(db, wanted);
}
