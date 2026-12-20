import type {
  ProposalPayload,
  ProposalView,
  ReviewKind,
  WhyReport,
} from "../../domain/learning.js";
import type { EntryPatchInput, ProposedEntry } from "../../domain/learning.js";
import { noticesFor } from "../../learning/board.js";
import { NotFoundError, getEntry, getProject } from "../../storage/store.js";
import type { OwnerQueueItem } from "../../service/learning-ops.js";
import type { CommandRule } from "../../domain/action.js";
import type { BrainDb } from "../../storage/db.js";
import { BadRequest, FINDINGS_LIMIT, REVIEW_QUEUE_LIMIT } from "../types.js";
import type {
  DisputeRow,
  FindingRow,
  FindingsReply,
  PageReply,
  ReviewDetailReply,
  ReviewListReply,
  ReviewListRow,
  Route,
} from "../types.js";
import { allowedActions } from "../allowed.js";
import { PAGE_SIZE, pageOf } from "./entries.js";
import {
  PLACEHOLDER_KEPT,
  SENSITIVE_LABEL,
  bareFields,
  everSensitiveIds,
  maskRule,
  pairIsTerminalOnly,
  placeholder,
  refFor,
  sensitiveRevisions,
  viewOf,
} from "../visible.js";

type Register = (method: "GET" | "POST", pattern: string, route: Route) => void;

const KINDS: readonly ReviewKind[] = ["discovery", "mark", "flag"];

/**
 * Does this proposal hold a sensitive entry's words? The one rule, for every caller. A proposal
 * is sensitive when its payload sets the sensitive flag (a patch that names it at all counts, as
 * the service's owner rule does), or when an entry it touches (its target or its result) has or
 * ever had a sensitive revision. The result revision is one of that entry's, so it is covered.
 * `everSensitive` says whether an entry is, or ever was, sensitive.
 */
export function proposalSensitiveWith(
  payload: ProposalPayload,
  entryIds: readonly (string | null)[],
  everSensitive: (id: string) => boolean,
): boolean {
  if (payload.entry?.sensitive === true || payload.patch?.sensitive !== undefined) return true;
  return entryIds.some((id) => id !== null && everSensitive(id));
}

/** Does this proposal's text or target hold a sensitive entry's words? */
export function proposalSensitive(db: BrainDb, view: ProposalView): boolean {
  const touched = [view.targetEntryId, view.resultEntryId].filter(
    (id): id is string => id !== null,
  );
  const ever = everSensitiveIds(db, touched);
  return proposalSensitiveWith(view.payload, touched, (id) => ever.has(id));
}

const entryRule = (rule: CommandRule | undefined, word: string | null) =>
  rule === undefined ? {} : { action: maskRule(rule, word) };

const patchRule = (rule: CommandRule | null | undefined, word: string | null) =>
  rule === undefined ? {} : { action: rule === null ? null : maskRule(rule, word) };

/**
 * A proposal's entry or patch payload without its words: the shared field lists decide, so a
 * field no list names (and every free-text one) comes out blank, and a command rule keeps only
 * its action.
 */
function bareEntry(entry: ProposedEntry): ProposedEntry {
  return {
    ...bareFields(entry, null),
    text: "",
    triggers: [],
    examples: [],
  } as unknown as ProposedEntry;
}

/**
 * A patch says only what it changes, so the blind form names only the keys the patch really has.
 * A hidden value is the label itself (a list holds the label once), never an empty text, an empty
 * list or null: those read as "cleared". A command rule keeps its action; its null (the rule is
 * taken away) is a fact about the patch, not words, and stays.
 */
function barePatch(patch: EntryPatchInput): EntryPatchInput {
  const bare = bareFields(patch, null);
  const out: Record<string, unknown> = {};
  const given: [string, unknown][] = Object.entries(patch);
  for (const [key, value] of given) {
    if (value === undefined) continue;
    if (PLACEHOLDER_KEPT.has(key) || key === "action") out[key] = bare[key];
    else out[key] = Array.isArray(value) ? [SENSITIVE_LABEL] : SENSITIVE_LABEL;
  }
  return out;
}

/**
 * A proposal without the words it carries. Every field of the view is named here, so one added
 * later must be placed before this compiles: the payload is rebuilt from the shared lists, the
 * reason and the evidence pointers are blank, and the content hash (an unsalted hash of what a
 * short secret might be) is dropped.
 */
export function bareProposal(view: ProposalView): ProposalView {
  const { entry, patch } = view.payload;
  const payload: ProposalPayload = {
    reason: "",
    ...(entry === undefined ? {} : { entry: bareEntry(entry) }),
    ...(patch === undefined ? {} : { patch: barePatch(patch) }),
  };
  return {
    id: view.id,
    projectId: view.projectId,
    kind: view.kind,
    payload,
    scope: view.scope,
    scopeKey: view.scopeKey,
    targetEntryId: view.targetEntryId,
    targetRevision: view.targetRevision,
    sourceClass: view.sourceClass,
    origin: view.origin,
    sessionId: view.sessionId,
    processSessionId: view.processSessionId,
    contentHash: "",
    status: view.status,
    assessment: view.assessment,
    decidedBy: view.decidedBy,
    decidedGrant: view.decidedGrant,
    decidedSessionId: view.decidedSessionId,
    decidedAt: view.decidedAt,
    decisionReason: null,
    resultEntryId: view.resultEntryId,
    resultRevision: view.resultRevision,
    undoneAt: view.undoneAt,
    createdAt: view.createdAt,
    evidence: view.evidence.map((e) => ({
      id: e.id,
      kind: e.kind,
      pointer: "",
      digest: null,
      createdAt: e.createdAt,
    })),
  };
}

/**
 * A sensitive proposal as a confirm text may show it: the text, triggers, reason and evidence
 * pointers are each the sensitive label, so the words never leave except by the entry reveal.
 */
export function labelledProposal(view: ProposalView): ProposalView {
  const bare = bareProposal(view);
  const { entry, patch } = bare.payload;
  const payload: ProposalPayload = {
    reason: SENSITIVE_LABEL,
    ...(entry === undefined
      ? {}
      : {
          entry: {
            ...entry,
            text: SENSITIVE_LABEL,
            triggers: [SENSITIVE_LABEL],
            ...entryRule(view.payload.entry?.action, SENSITIVE_LABEL),
          },
        }),
    ...(patch === undefined
      ? {}
      : {
          // The blind patch already holds only its own keys, each as the label: add none.
          patch: {
            ...patch,
            ...patchRule(view.payload.patch?.action, SENSITIVE_LABEL),
          },
        }),
    ...(view.payload.pitfall === undefined ? {} : { pitfall: SENSITIVE_LABEL }),
    ...(view.payload.instead === undefined ? {} : { instead: SENSITIVE_LABEL }),
  };
  return {
    ...bare,
    payload,
    evidence: bare.evidence.map((e) => ({ ...e, pointer: SENSITIVE_LABEL })),
  };
}

function proposalOf(db: BrainDb, view: ProposalView | null): ProposalView | null {
  if (view === null) return null;
  return proposalSensitive(db, view) ? bareProposal(view) : view;
}

function itemOf(db: BrainDb, item: OwnerQueueItem): ReviewListRow {
  const entrySensitive = item.entryId !== null && getEntry(db, item.entryId)?.sensitive === true;
  const proposalHidden = item.proposal !== null && proposalSensitive(db, item.proposal);
  const sensitive = entrySensitive || proposalHidden;
  if (!sensitive) return { ...item, sensitive };
  const headline =
    item.proposal === null
      ? `${item.reason}${item.entryId === null ? "" : ` on ${item.entryId}`}`
      : `${item.proposal.kind} proposal ${String(item.proposal.id)}: ${SENSITIVE_LABEL}`;
  // Every field of the item is named: the verification and a batch's note are free text.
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
    headline,
    blocks: item.blocks,
    assessments: item.assessments,
    createdAt: item.createdAt,
    sensitive,
    proposal: item.proposal === null ? null : bareProposal(item.proposal),
    ...(item.batch === undefined
      ? {}
      : { batch: { id: item.batch.id, note: "", waiting: item.batch.waiting } }),
  };
}

const HASH_BLANK = "";

/**
 * The `why` reply, built from named fields. Where a sensitive entry or proposal is concerned, or
 * the entry had a sensitive revision at any time, no revision text, reason or content hash, no
 * reason a person gave (a decision, a mark, an assessment) and no audit detail travels: those
 * fields can quote the words. Left as they are because they hold no words: `origin` (a sentence
 * of ids, dates and the names of the session, host and grant), `standing` (numbers and flags),
 * `reviewItems` (ids, kinds, states, dates) and `blockedIn` (scope names).
 */
export function bareWhy(db: BrainDb, report: WhyReport): WhyReport {
  const proposalHidden = report.proposal !== null && proposalSensitive(db, report.proposal);
  const entryHidden = report.entry?.sensitive === true;
  const flagged =
    report.entry === null ? new Set<number>() : sensitiveRevisions(db, report.entry.id);
  const hidden = entryHidden || proposalHidden;
  const tainted = hidden || flagged.size > 0;
  return {
    subject: report.subject,
    kind: report.kind,
    origin: report.origin,
    entry: report.entry === null ? null : placeholder(report.entry),
    proposal:
      report.proposal === null
        ? null
        : proposalHidden
          ? bareProposal(report.proposal)
          : report.proposal,
    proposals: report.proposals.map((p) => ({
      id: p.id,
      kind: p.kind,
      role: p.role,
      origin: p.origin,
      sourceClass: p.sourceClass,
      sessionId: p.sessionId,
      status: p.status,
      createdAt: p.createdAt,
      decidedBy: p.decidedBy,
      decidedGrant: p.decidedGrant,
      decidedSessionId: p.decidedSessionId,
      decidedAt: p.decidedAt,
      decisionReason: tainted ? null : p.decisionReason,
      undoneAt: p.undoneAt,
      approvedBy: p.approvedBy,
      reviewerAdvice: p.reviewerAdvice,
    })),
    evidence: report.evidence.map((e) => ({
      id: e.id,
      kind: e.kind,
      pointer: tainted ? "" : e.pointer,
      digest: tainted ? null : e.digest,
      createdAt: e.createdAt,
    })),
    revisions: report.revisions.map((r) => {
      const secret = hidden || flagged.has(r.revision);
      return {
        entryId: r.entryId,
        revision: r.revision,
        text: secret ? "" : r.text,
        status: r.status,
        reason: secret ? null : r.reason,
        contentHash: secret ? HASH_BLANK : r.contentHash,
        createdAt: r.createdAt,
      };
    }),
    marks: report.marks.map((m) => ({
      id: m.id,
      entryId: m.entryId,
      kind: m.kind,
      severity: m.severity,
      weight: m.weight,
      reason: tainted ? "" : m.reason,
      sessionId: m.sessionId,
      processSessionId: m.processSessionId,
      projectId: m.projectId,
      source: m.source,
      origin: m.origin,
      status: m.status,
      createdAt: m.createdAt,
    })),
    standing: report.standing,
    reviewItems: report.reviewItems.map((i) => ({
      id: i.id,
      kind: i.kind,
      reason: i.reason,
      state: i.state,
      escalation: i.escalation,
      outcome: i.outcome,
      settledBy: i.settledBy,
      createdAt: i.createdAt,
      settledAt: i.settledAt,
    })),
    assessments: report.assessments.map((a) => ({
      id: a.id,
      itemId: a.itemId,
      verdict: a.verdict,
      reasoning: tainted ? "" : a.reasoning,
      assessor: a.assessor,
      sessionId: a.sessionId,
      processSessionId: a.processSessionId,
      createdAt: a.createdAt,
    })),
    audit: report.audit.map((a) => ({
      at: a.at,
      actor: a.actor,
      kind: a.kind,
      detail: tainted ? "{}" : a.detail,
    })),
    blockedIn: [...report.blockedIn],
  };
}

/** One page of a list, in the shape every other list uses. */
function paged<T, R>(all: readonly T[], url: URL, shape: (row: T) => R): PageReply<R> {
  const page = pageOf(url);
  return {
    rows: all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(shape),
    page,
    pages: Math.max(1, Math.ceil(all.length / PAGE_SIZE)),
    total: all.length,
  };
}

export function registerReviewRoutes(add: Register): void {
  add("GET", "/api/review", ({ service, db, url }): ReviewListReply => {
    const project = url.searchParams.get("project") ?? undefined;
    const kind = url.searchParams.get("kind") ?? undefined;
    if (kind !== undefined && !KINDS.some((k) => k === kind)) throw new BadRequest("bad kind");
    const view = viewOf(db);
    const queue = service.ownerQueue({
      ...(project === undefined || project === "" ? {} : { project }),
      ...(kind === undefined ? {} : { kind: kind as ReviewKind }),
      // One more than is listed, to know whether there is more.
      limit: REVIEW_QUEUE_LIMIT + 1,
    });
    const truncated = queue.length > REVIEW_QUEUE_LIMIT;
    if (truncated) queue.length = REVIEW_QUEUE_LIMIT;
    return { ...paged(queue, url, (item) => itemOf(view, item)), truncated };
  });

  add("GET", "/api/review/:id", ({ service, db, params }): ReviewDetailReply => {
    const id = Number(params["id"]);
    if (!Number.isInteger(id) || id < 1) throw new BadRequest("bad id");
    const view = viewOf(db);
    const detail = service.ownerItem(id);
    const subject =
      detail.proposalId !== null ? `p${String(detail.proposalId)}` : (detail.entryId ?? null);
    const hidden =
      (detail.entryId !== null && getEntry(view, detail.entryId)?.sensitive === true) ||
      (detail.proposal !== null && proposalSensitive(view, detail.proposal));
    const item: ReviewDetailReply["item"] = {
      id: detail.id,
      kind: detail.kind,
      reason: detail.reason,
      state: detail.state,
      escalation: detail.escalation,
      projectId: detail.projectId,
      entryId: detail.entryId,
      proposalId: detail.proposalId,
      feedbackId: detail.feedbackId,
      headline: hidden ? `${detail.reason} ${SENSITIVE_LABEL}` : detail.headline,
      blocks: detail.blocks,
      createdAt: detail.createdAt,
      sensitive: hidden,
      assessments: detail.assessments.map((a) =>
        hidden || (detail.entryId !== null && sensitiveRevisions(view, detail.entryId).size > 0)
          ? {
              id: a.id,
              itemId: a.itemId,
              verdict: a.verdict,
              reasoning: "",
              assessor: a.assessor,
              sessionId: a.sessionId,
              processSessionId: a.processSessionId,
              createdAt: a.createdAt,
            }
          : a,
      ),
    };
    return {
      item,
      why: subject === null ? null : bareWhy(view, service.why(subject)),
      proposal: proposalOf(view, detail.proposal),
      allowed: detail.entry === null ? null : allowedActions(view, detail.entry),
    };
  });

  add("GET", "/api/disputes", ({ db, url }): PageReply<DisputeRow> => {
    const project = url.searchParams.get("project") ?? "";
    const view = viewOf(db);
    if (project !== "" && getProject(view, project) === null) {
      throw new NotFoundError(`Project ${project}`);
    }
    const rows = db.sqlite
      .prepare(
        `SELECT d.id AS id, d.a_id AS a, d.b_id AS b, d.opened_at AS opened_at
         FROM dispute d
         JOIN entry ea ON ea.id = d.a_id JOIN entry eb ON eb.id = d.b_id
         WHERE d.closed_at IS NULL
           AND (? = '' OR ea.project_id = ? OR eb.project_id = ?)
         ORDER BY d.id`,
      )
      .all(project, project, project);
    return paged(rows, url, (r): DisputeRow => {
      const a = refFor(view, String(r["a"]));
      const b = refFor(view, String(r["b"]));
      return {
        id: Number(r["id"]),
        a: { ...a, sensitive: a.sensitive === true },
        b: { ...b, sensitive: b.sensitive === true },
        openedAt: String(r["opened_at"]),
        terminalOnly: pairIsTerminalOnly(a.sensitive === true, b.sensitive === true),
      };
    });
  });

  add("GET", "/api/findings", ({ db, url }): FindingsReply => {
    const view = viewOf(db);
    const named = url.searchParams.get("project") ?? "";
    const ids =
      named === ""
        ? db.sqlite
            .prepare("SELECT id FROM project ORDER BY id")
            .all()
            .map((r) => String(r["id"]))
        : [named];
    // 50 findings in all, not per project.
    const found: FindingRow[] = [];
    let truncated = false;
    for (const id of ids) {
      const project = getProject(view, id);
      if (project === null) throw new NotFoundError(`Project ${id}`);
      const room = Math.max(0, FINDINGS_LIMIT - found.length);
      // One more than there is room for, to know whether anything was left out.
      const notices = noticesFor(view, project, null, [], room + 1);
      if (notices.length > room) truncated = true;
      for (const n of notices.slice(0, room)) found.push({ ...n, projectId: project.id });
    }
    return { rows: found, page: 1, pages: 1, total: found.length, truncated };
  });
}
