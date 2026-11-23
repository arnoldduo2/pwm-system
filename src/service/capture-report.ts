import { int, text, type BrainDb } from "../storage/db.js";

/**
 * The capture report: how often the end-of-task ask led to proposals, and how many of those the
 * owner kept. Read-only, and counts and ratios only: no proposal text, hint or transcript is read.
 *
 * A proposal belongs to an ask when it has the ask's session (`proposal.session_id` is the brain's
 * own session id) and was created at or after the ask and before the same session's next ask, or
 * within a day when there is no next ask. A proposal outside every window is not counted. A
 * withdrawn proposal is not counted either: it was taken back, and there is no decision to judge.
 * An approval counts as approved even if it was later undone; the status is all the store keeps.
 * A proposal is never edited before it is approved, so there is no edited-then-approved to count.
 */

export interface CaptureReport {
  readonly asks: number;
  /** Asks followed by at least one proposal. */
  readonly withProposal: number;
  readonly proposalsPerAsk: number;
  readonly proposals: {
    readonly open: number;
    readonly approved: number;
    readonly rejected: number;
  };
  readonly verdict: {
    readonly enough: boolean;
    readonly proposalsPerAskOk: boolean;
    readonly approvalOk: boolean;
  };
}

/** The owner's pass marks: how many asks make a judgement, and the two ratios. */
export const CAPTURE_ASKS_NEEDED = 15;
export const CAPTURE_PROPOSALS_PER_ASK = 1 / 3;
const WINDOW_MS = 24 * 3_600_000;

export const EMPTY_CAPTURE_REPORT: CaptureReport = {
  asks: 0,
  withProposal: 0,
  proposalsPerAsk: 0,
  proposals: { open: 0, approved: 0, rejected: 0 },
  verdict: { enough: false, proposalsPerAskOk: false, approvalOk: false },
};

export function captureReport(db: BrainDb, projectId?: string): CaptureReport {
  const asks = db.sqlite
    .prepare(
      `SELECT id, session_id, asked_at FROM task_capture
       WHERE ? IS NULL OR project_id = ? ORDER BY session_id, asked_at, id`,
    )
    .all(projectId ?? null, projectId ?? null);
  const inWindow = db.sqlite.prepare(
    `SELECT status FROM proposal
     WHERE session_id = ? AND created_at >= ? AND created_at < ? AND status <> 'withdrawn'`,
  );
  // The next ask is the next of the same session, whatever its project: it ends this window.
  const nextAsk = db.sqlite.prepare(
    `SELECT asked_at FROM task_capture WHERE session_id = ? AND (asked_at > ? OR (asked_at = ? AND id > ?))
     ORDER BY asked_at, id LIMIT 1`,
  );

  const count = { open: 0, approved: 0, rejected: 0 };
  let withProposal = 0;
  let proposals = 0;
  for (const ask of asks) {
    const session = text(ask, "session_id");
    const from = text(ask, "asked_at");
    const next = nextAsk.get(session, from, from, int(ask, "id"));
    const until =
      next === undefined
        ? new Date(Date.parse(from) + WINDOW_MS).toISOString()
        : text(next, "asked_at");
    const rows = inWindow.all(session, from, until);
    if (rows.length > 0) withProposal += 1;
    for (const row of rows) {
      const status = text(row, "status");
      if (status === "open" || status === "approved" || status === "rejected") {
        count[status] += 1;
        proposals += 1;
      }
    }
  }

  const total = asks.length;
  const decided = count.approved + count.rejected;
  const perAsk = total === 0 ? 0 : proposals / total;
  return {
    asks: total,
    withProposal,
    proposalsPerAsk: perAsk,
    proposals: count,
    verdict: {
      enough: total >= CAPTURE_ASKS_NEEDED,
      proposalsPerAskOk: total > 0 && perAsk >= CAPTURE_PROPOSALS_PER_ASK,
      approvalOk: decided > 0 && count.approved * 2 >= decided,
    },
  };
}

function mark(ok: boolean): string {
  return ok ? "met" : "NOT met";
}

/** The table `brain capture report` prints. `scope` names the project, or "all projects". */
export function renderCaptureReport(r: CaptureReport, scope: string): string[] {
  if (r.asks === 0) return [`Capture report: ${scope}`, "no asks recorded yet"];
  const judged = r.verdict.enough;
  const decided = r.proposals.approved + r.proposals.rejected;
  const note = (ok: boolean) => (judged ? `: ${mark(ok)}` : "");
  return [
    `Capture report: ${scope}`,
    `asks ${String(r.asks)}`,
    `asks with a proposal ${String(r.withProposal)} of ${String(r.asks)}`,
    `proposals per ask ${r.proposalsPerAsk.toFixed(2)} (pass mark 0.33 or more)${note(r.verdict.proposalsPerAskOk)}`,
    `proposals: open ${String(r.proposals.open)}, approved ${String(r.proposals.approved)}, rejected ${String(r.proposals.rejected)}`,
    decided === 0
      ? "approved of decided: nothing decided yet"
      : `approved ${String(r.proposals.approved)} of ${String(decided)} decided (pass mark half or more)${note(r.verdict.approvalOk)}`,
    judged
      ? `verdict: ${r.verdict.proposalsPerAskOk && r.verdict.approvalOk ? "both pass marks met" : "a pass mark is NOT met"} (${String(r.asks)} asks)`
      : `verdict: too few asks to judge (${String(r.asks)} of ${String(CAPTURE_ASKS_NEEDED)})`,
  ];
}
