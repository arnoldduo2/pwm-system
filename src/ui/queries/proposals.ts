import type { ProposalKind, ProposalPayload } from "../../domain/learning.js";
import { undoRefusal } from "../../learning/proposals.js";
import { NotFoundError, getProject } from "../../storage/store.js";
import type { BrainDb } from "../../storage/db.js";
import { BadRequest } from "../types.js";
import type { ProposalRow, Ref, Route } from "../types.js";
import { hostLabel, newestRecordTitles, sessionTitle } from "../session-title.js";
import { everSensitiveIds, refFor, viewOf } from "../visible.js";
import { PAGE_SIZE, pageOf } from "./entries.js";
import { proposalSensitiveWith } from "./review.js";

type Register = (method: "GET" | "POST", pattern: string, route: Route) => void;

const STATUSES = ["open", "approved", "rejected", "withdrawn"] as const;
type Status = (typeof STATUSES)[number];

const asText = (value: unknown): string => (typeof value === "string" ? value : "");
const asNullable = (value: unknown): string | null => (typeof value === "string" ? value : null);

function payloadOf(raw: unknown): ProposalPayload {
  try {
    const parsed: unknown = JSON.parse(asText(raw));
    if (typeof parsed === "object" && parsed !== null) return parsed as ProposalPayload;
  } catch {
    // an unreadable payload shows no words
  }
  return { reason: "" };
}

/** The entry kind a proposal is about: its new entry's type, else its target's. */
function kindOf(
  proposalKind: string,
  payload: ProposalPayload,
  target: EntryFacts | undefined,
): string | null {
  if (proposalKind === "new-entry") return payload.entry?.type ?? null;
  return target?.type ?? payload.entry?.type ?? null;
}

/** The words a proposal carries, as a list row shows them. */
function wordsOf(payload: ProposalPayload): string | null {
  if (payload.pitfall !== undefined) {
    return `Avoid: ${payload.pitfall}${payload.instead === undefined ? "" : ` Instead: ${payload.instead}`}`;
  }
  return payload.entry?.text ?? payload.patch?.text ?? null;
}

interface EntryFacts {
  readonly type: string;
  readonly sensitive: boolean;
}

/** The kind and sensitivity of each entry the page touches: one query, current revision. */
function entryFacts(db: BrainDb, ids: readonly string[]): ReadonlyMap<string, EntryFacts> {
  const found = new Map<string, EntryFacts>();
  if (ids.length === 0) return found;
  const marks = ids.map(() => "?").join(",");
  const rows = db.sqlite
    .prepare(
      `SELECT e.id AS id, e.type AS type, r.sensitive AS sensitive FROM entry e
       JOIN entry_revision r ON r.entry_id = e.id AND r.revision = e.current_revision
       WHERE e.id IN (${marks})`,
    )
    .all(...ids);
  for (const r of rows) {
    found.set(asText(r["id"]), { type: asText(r["type"]), sensitive: r["sensitive"] === 1 });
  }
  return found;
}

export function registerProposalRoutes(add: Register): void {
  add("GET", "/api/proposals", ({ db, url }) => {
    const project = url.searchParams.get("project") ?? "";
    const named = url.searchParams.get("status");
    const status = STATUSES.find((s) => s === named);
    if (named !== null && status === undefined) throw new BadRequest("bad status");
    const view = viewOf(db);
    if (project !== "" && getProject(view, project) === null) {
      throw new NotFoundError(`Project ${project}`);
    }
    const page = pageOf(url);

    const counts: Record<Status, number> = { open: 0, approved: 0, rejected: 0, withdrawn: 0 };
    for (const r of db.sqlite
      .prepare(
        `SELECT status, COUNT(*) AS n FROM proposal
         WHERE (? = '' OR project_id = ?) GROUP BY status`,
      )
      .all(project, project)) {
      const s = STATUSES.find((x) => x === r["status"]);
      if (s !== undefined) counts[s] = Number(r["n"]);
    }
    const total =
      status === undefined ? STATUSES.reduce((n, s) => n + counts[s], 0) : counts[status];

    const found = db.sqlite
      .prepare(
        `SELECT p.id, p.kind, p.payload, p.status, p.project_id, p.session_id, p.target_entry_id,
                p.result_entry_id, p.result_revision, p.created_at, p.decided_at, p.undone_at,
                s.host AS host, s.started_at AS started_at, pr.visibility AS visibility
         FROM proposal p
         LEFT JOIN session s ON s.id = p.session_id
         LEFT JOIN project pr ON pr.id = p.project_id
         WHERE (? = '' OR p.project_id = ?) AND (? = '' OR p.status = ?)
         ORDER BY p.created_at DESC, p.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(project, project, status ?? "", status ?? "", PAGE_SIZE, (page - 1) * PAGE_SIZE);

    const touched = new Set<string>();
    for (const r of found) {
      for (const key of ["target_entry_id", "result_entry_id"]) {
        const id = asNullable(r[key]);
        if (id !== null) touched.add(id);
      }
    }
    const facts = entryFacts(view, [...touched]);
    const ever = everSensitiveIds(view, [...touched]);
    const titles = newestRecordTitles(view);

    const rows = found.map((r): ProposalRow => {
      const payload = payloadOf(r["payload"]);
      const targetId = asNullable(r["target_entry_id"]);
      const resultId = asNullable(r["result_entry_id"]);
      const sensitive = proposalSensitiveWith(payload, [targetId, resultId], (id) => ever.has(id));
      const subject = resultId ?? targetId;
      const sessionId = asNullable(r["session_id"]);
      const host = asNullable(r["host"]);
      const proposalStatus = STATUSES.find((s) => s === r["status"]) ?? "open";
      // Only a rejected proposal, or an approved one not yet undone, can be undone: the status
      // alone settles every other row. The rest is asked of the owner method's own rule, from
      // the row already read.
      const undoable =
        proposalStatus === "rejected" || (proposalStatus === "approved" && r["undone_at"] === null);
      // A session whose row is gone has no host and no title to show: no link.
      const session: Ref | null =
        sessionId === null || host === null
          ? null
          : {
              id: sessionId,
              kind: "session",
              label: sessionTitle(
                { host, startedAt: asText(r["started_at"]) },
                titles.get(sessionId),
              ),
            };
      return {
        id: Number(r["id"]),
        kind: asText(r["kind"]),
        status: proposalStatus,
        sensitive,
        private: r["visibility"] === "private",
        // A sensitive entry's placeholder keeps its type, so the kind stays.
        entryKind: kindOf(
          asText(r["kind"]),
          payload,
          targetId === null ? undefined : facts.get(targetId),
        ),
        text: sensitive ? null : wordsOf(payload),
        target: subject === null ? null : refFor(view, subject),
        session,
        host: host === null ? null : hostLabel(host),
        projectId: asNullable(r["project_id"]),
        createdAt: asText(r["created_at"]),
        decidedAt: asNullable(r["decided_at"]),
        undone: r["undone_at"] !== null,
        canUndo:
          undoable &&
          undoRefusal(view, {
            id: Number(r["id"]),
            kind: asText(r["kind"]) as ProposalKind,
            status: proposalStatus,
            undoneAt: asNullable(r["undone_at"]),
            resultEntryId: resultId,
            resultRevision: typeof r["result_revision"] === "number" ? r["result_revision"] : null,
          }) === null,
      };
    });
    return { rows, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), total, counts };
  });
}
