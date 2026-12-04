/**
 * The notice board: findings other sessions have queued, shown while they wait for the owner.
 * A notice is not knowledge. It is never indexed, matched against, or carried to another
 * project, and verifying one changes neither its status nor anyone's confidence.
 */
import { DAY_MS } from "../config/limits.js";
import { EvidenceInput, type ProposalView } from "../domain/learning.js";
import { projectOfScope, type ProjectRecord } from "../domain/entry.js";
import type { Notice } from "../domain/pack.js";
import { examine } from "../sessions/validate.js";
import { hasTable, int, text, withTransaction, type BrainDb } from "../storage/db.js";
import { audit, getEntry } from "../storage/store.js";
import { tokenize, topicTokens } from "../text/tokens.js";
import { getProposal, pitfallText } from "./proposals.js";
import { openItemsOfProposal } from "./review.js";

const SHOWN_DAYS = 14;
const SHARED_WORDS = 2;
const EVIDENCE_KINDS: ReadonlySet<string> = new Set(["file", "tool"]);
/** A finding resting on content that was read may be an instruction planted there. */
const READ_CONTENT: ReadonlySet<string> = new Set([
  "file",
  "web",
  "email",
  "transcript",
  "rag",
  "artifact",
]);

interface Finding {
  readonly view: ProposalView;
  readonly type: Notice["type"];
  readonly text: string;
  readonly triggers: readonly string[];
}

/** What a proposal has to say on the board, or null when it may never be on one. */
function findingOf(db: BrainDb, view: ProposalView): Finding | null {
  if (view.status !== "open") return null;
  // Until the owner has read it, only the owner sees a finding drawn from read content.
  if (view.evidence.some((e) => READ_CONTENT.has(e.kind))) return null;
  if (view.scope !== "project" && view.scope !== "area") return null;
  const entry = view.payload.entry;
  if (view.kind === "new-entry") {
    if (entry === undefined || entry.sensitive) return null;
    return { view, type: entry.type, text: entry.text, triggers: entry.triggers };
  }
  if (view.kind !== "pitfall" || view.targetEntryId === null) return null;
  const target = getEntry(db, view.targetEntryId);
  if (target === null || target.sensitive || target.state !== "active") return null;
  return {
    view,
    type: "constraint",
    text: pitfallText(view.payload.pitfall ?? "", view.payload.instead),
    triggers: target.triggers,
  };
}

function aboutTask(found: Finding, task: ReadonlySet<string>): boolean {
  const whole = found.triggers.some((phrase) => {
    const words = tokenize(phrase);
    return words.length > 0 && words.every((w) => task.has(w));
  });
  if (whole) return true;
  const said = new Set([found.text, ...found.triggers].flatMap((t) => topicTokens(tokenize(t))));
  return topicTokens([...task]).filter((w) => said.has(w)).length >= SHARED_WORDS;
}

function verified(db: BrainDb, proposalId: number): boolean {
  return (
    hasTable(db, "finding_verification") &&
    db.sqlite
      .prepare("SELECT 1 AS x FROM finding_verification WHERE proposal_id = ? LIMIT 1")
      .get(proposalId) !== undefined
  );
}

function noticeOf(db: BrainDb, found: Finding): Notice {
  const { view } = found;
  const session =
    view.sessionId === null
      ? undefined
      : db.sqlite.prepare("SELECT host FROM session WHERE id = ?").get(view.sessionId);
  const conflict = openItemsOfProposal(db, view.id).find((item) => item.reason === "conflict");
  return {
    proposalId: view.id,
    type: found.type,
    text: found.text,
    host: session === undefined ? view.origin : text(session, "host"),
    when: view.createdAt,
    verified: verified(db, view.id),
    contradicts: conflict?.entryId ?? null,
  };
}

/**
 * The findings of this project's waiting proposals, newest first. With task words, only those
 * about the task, and only for a caller whose session is known: a session is never shown its own,
 * and one that cannot be told apart from the poster is shown none.
 */
export function noticesFor(
  db: BrainDb,
  project: ProjectRecord | null,
  taskTokens: readonly string[] | null,
  ownSessionIds: readonly string[],
  limit: number,
): Notice[] {
  if (project === null) return [];
  const since = new Date(db.now().getTime() - SHOWN_DAYS * DAY_MS).toISOString();
  const task = taskTokens === null ? null : new Set(taskTokens);
  const mine = new Set(ownSessionIds.filter((id) => id !== ""));
  if (task !== null && mine.size === 0) return [];
  const rows = db.sqlite
    .prepare(
      `SELECT id, scope, scope_key FROM proposal
       WHERE status = 'open' AND kind IN ('new-entry', 'pitfall')
         AND scope IN ('project', 'area') AND created_at >= ? ORDER BY id DESC`,
    )
    .all(since);
  const notices: Notice[] = [];
  for (const row of rows) {
    if (notices.length >= limit) break;
    const scope = text(row, "scope") === "area" ? "area" : "project";
    if (projectOfScope(scope, text(row, "scope_key")) !== project.id) continue;
    const view = getProposal(db, int(row, "id"));
    if (view === null) continue;
    if (mine.has(view.sessionId ?? "") || mine.has(view.processSessionId ?? "")) continue;
    const found = findingOf(db, view);
    if (found === null || (task !== null && !aboutTask(found, task))) continue;
    notices.push(noticeOf(db, found));
  }
  return notices;
}

export interface Verification {
  readonly proposalId: number;
  readonly sessionId: string | null;
  /** Every identity of the caller: none of them may be the poster's. */
  readonly ids?: readonly string[];
  /** The project the caller is in; for an agent, the finding must be of it. */
  readonly projectId?: string | null;
  readonly source: "owner" | "agent";
  readonly evidence: unknown;
}

type Checked =
  | { readonly ok: true; readonly evidence: EvidenceInput }
  | { readonly ok: false; readonly why: string };

/** Whether a verification may be stored, and the evidence as it would be. */
export function checkVerification(db: BrainDb, w: Verification): Checked {
  const no = (why: string): Checked => ({ ok: false, why });
  const view = getProposal(db, w.proposalId);
  const found = view === null ? null : findingOf(db, view);
  const elsewhere =
    w.source === "agent" &&
    view !== null &&
    (w.projectId ?? null) !==
      projectOfScope(view.scope === "area" ? "area" : "project", view.scopeKey);
  if (found === null || elsewhere) return no("no finding of that number is waiting here.");
  const ids = new Set([w.sessionId ?? "", ...(w.ids ?? [])].filter((id) => id !== ""));
  if (w.source === "agent") {
    if (ids.size === 0) return no("the host did not say which session this is.");
    const posters = [found.view.sessionId ?? "", found.view.processSessionId ?? ""];
    if (posters.some((id) => ids.has(id))) return no("a session cannot verify its own finding.");
  }
  const checked = examine(EvidenceInput, w.evidence ?? {});
  if (!checked.ok) return no(checked.reason);
  if (!EVIDENCE_KINDS.has(checked.data.kind)) {
    return no("verification needs a file or a command or test result (kind file or tool).");
  }
  return { ok: true, evidence: checked.data };
}

export function verifyFinding(db: BrainDb, w: Verification): "verified" | "already" | "refused" {
  return withTransaction(db, () => {
    const checked = checkVerification(db, w);
    if (!checked.ok) return "refused";
    const done = db.sqlite
      .prepare(
        "SELECT 1 AS x FROM finding_verification WHERE proposal_id = ? AND source = ? AND session_id IS ?",
      )
      .get(w.proposalId, w.source, w.sessionId);
    if (done !== undefined) return "already";
    const { kind, pointer, digest } = checked.evidence;
    db.sqlite
      .prepare(
        `INSERT INTO finding_verification
           (proposal_id, session_id, source, kind, pointer, digest, at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        w.proposalId,
        w.sessionId,
        w.source,
        kind,
        pointer,
        digest ?? null,
        db.now().toISOString(),
      );
    audit(db, w.source, "finding.verified", `p${String(w.proposalId)}`, { kind });
    return "verified";
  });
}
