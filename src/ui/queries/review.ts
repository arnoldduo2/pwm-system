import type {
  ProposalPayload,
  ProposalView,
  ReviewKind,
  WhyReport,
} from "../../domain/learning.js";
import { noticesFor } from "../../learning/board.js";
import { NotFoundError, getEntry, getProject } from "../../storage/store.js";
import type { OwnerQueueItem } from "../../service/learning-ops.js";
import type { BrainDb } from "../../storage/db.js";
import type { Notice } from "../../domain/pack.js";
import { BadRequest } from "../types.js";
import type { Ref, Route } from "../types.js";
import { PAGE_SIZE, pageOf } from "./entries.js";
import { SENSITIVE_LABEL, placeholder, refFor, viewOf } from "../visible.js";

type Register = (method: "GET" | "POST", pattern: string, route: Route) => void;

const KINDS: readonly ReviewKind[] = ["discovery", "mark", "flag"];

/** Does this proposal's text or target hold a sensitive entry's words? */
function proposalSensitive(db: BrainDb, view: ProposalView): boolean {
  if (view.payload.entry?.sensitive === true || view.payload.patch?.sensitive === true) return true;
  return [view.targetEntryId, view.resultEntryId].some(
    (id) => id !== null && getEntry(db, id)?.sensitive === true,
  );
}

/** A proposal without the words it carries. */
function bareProposal(view: ProposalView): ProposalView {
  const { entry, patch } = view.payload;
  const payload: ProposalPayload = {
    reason: "",
    ...(entry === undefined ? {} : { entry: { ...entry, text: "", triggers: [], examples: [] } }),
    ...(patch === undefined ? {} : { patch: { ...patch, text: "", triggers: [] } }),
  };
  return {
    ...view,
    payload,
    decisionReason: null,
    evidence: view.evidence.map((e) => ({ ...e, pointer: "" })),
  };
}

function proposalOf(db: BrainDb, view: ProposalView | null): ProposalView | null {
  if (view === null) return null;
  return proposalSensitive(db, view) ? bareProposal(view) : view;
}

function itemOf(db: BrainDb, item: OwnerQueueItem): OwnerQueueItem & { sensitive: boolean } {
  const entrySensitive = item.entryId !== null && getEntry(db, item.entryId)?.sensitive === true;
  const proposalHidden = item.proposal !== null && proposalSensitive(db, item.proposal);
  const sensitive = entrySensitive || proposalHidden;
  if (!sensitive) return { ...item, sensitive };
  const rest = { ...item, verification: undefined };
  const headline =
    item.proposal === null
      ? `${item.reason}${item.entryId === null ? "" : ` on ${item.entryId}`}`
      : `${item.proposal.kind} proposal ${String(item.proposal.id)}: ${SENSITIVE_LABEL}`;
  return {
    ...rest,
    headline,
    sensitive,
    proposal: item.proposal === null ? null : bareProposal(item.proposal),
  };
}

/** A why report without the words of a sensitive entry or proposal. */
function bareWhy(db: BrainDb, report: WhyReport): WhyReport {
  const hidden =
    report.entry?.sensitive === true ||
    (report.proposal !== null && proposalSensitive(db, report.proposal));
  if (!hidden) return report;
  return {
    ...report,
    entry: report.entry === null ? null : placeholder(report.entry),
    proposal: report.proposal === null ? null : bareProposal(report.proposal),
    proposals: report.proposals.map((p) => ({ ...p, decisionReason: null })),
    evidence: report.evidence.map((e) => ({ ...e, pointer: "" })),
    revisions: report.revisions.map((r) => ({ ...r, text: "", reason: null })),
    marks: report.marks.map((m) => ({ ...m, reason: "" })),
    assessments: report.assessments.map((a) => ({ ...a, reasoning: "" })),
    audit: report.audit.map((a) => ({ ...a, detail: "{}" })),
  };
}

interface DisputeRow {
  readonly id: number;
  readonly a: Ref;
  readonly b: Ref;
  readonly openedAt: string;
}

/** One page of a list, in the shape every other list uses. */
function paged<T, R>(all: readonly T[], url: URL, shape: (row: T) => R) {
  const page = pageOf(url);
  return {
    rows: all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(shape),
    page,
    pages: Math.max(1, Math.ceil(all.length / PAGE_SIZE)),
    total: all.length,
  };
}

export function registerReviewRoutes(add: Register): void {
  add("GET", "/api/review", ({ service, db, url }) => {
    const project = url.searchParams.get("project") ?? undefined;
    const kind = url.searchParams.get("kind") ?? undefined;
    if (kind !== undefined && !KINDS.some((k) => k === kind)) throw new BadRequest("bad kind");
    const view = viewOf(db);
    const queue = service.ownerQueue({
      ...(project === undefined || project === "" ? {} : { project }),
      ...(kind === undefined ? {} : { kind: kind as ReviewKind }),
    });
    return paged(queue, url, (item) => itemOf(view, item));
  });

  add("GET", "/api/review/:id", ({ service, db, params }) => {
    const id = Number(params["id"]);
    if (!Number.isInteger(id) || id < 1) throw new BadRequest("bad id");
    const view = viewOf(db);
    const detail = service.ownerItem(id);
    const subject =
      detail.proposalId !== null ? `p${String(detail.proposalId)}` : (detail.entryId ?? null);
    const hidden =
      (detail.entryId !== null && getEntry(view, detail.entryId)?.sensitive === true) ||
      (detail.proposal !== null && proposalSensitive(view, detail.proposal));
    const item = {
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
      assessments: detail.assessments.map((a) => (hidden ? { ...a, reasoning: "" } : a)),
    };
    return {
      item,
      why: subject === null ? null : bareWhy(view, service.why(subject)),
      proposal: proposalOf(view, detail.proposal),
    };
  });

  add("GET", "/api/disputes", ({ db, url }) => {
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
    return paged(rows, url, (r): DisputeRow => ({
      id: Number(r["id"]),
      a: refFor(view, String(r["a"])),
      b: refFor(view, String(r["b"])),
      openedAt: String(r["opened_at"]),
    }));
  });

  add("GET", "/api/findings", ({ db, url }) => {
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
    const found: (Notice & { projectId: string })[] = [];
    for (const id of ids) {
      const project = getProject(view, id);
      if (project === null) throw new NotFoundError(`Project ${id}`);
      const room = PAGE_SIZE - found.length;
      if (room <= 0) continue;
      for (const n of noticesFor(view, project, null, [], room)) {
        found.push({ ...n, projectId: project.id });
      }
    }
    return { rows: found, page: 1, pages: 1, total: found.length };
  });
}
