import { TUNING } from "../config/tuning.js";
import type { ProjectRecord } from "../domain/entry.js";
import type { LearnItem, LearnItemResult } from "../domain/learning.js";
import { openDispute, openDisputesOf } from "../memory/records.js";
import { redact } from "../safety/redact.js";
import { looksSecret } from "../safety/secrets.js";
import type { SessionInfo } from "../sessions/ledger.js";
import { getSessionRecord } from "../sessions/ledger.js";
import { withTransaction, type BrainDb } from "../storage/db.js";
import {
  addLearnWrite,
  bumpedInSession,
  bumpsInSession,
  isUnconfirmed,
  listLearnWrites,
  newInSession,
  newSince,
  queuedInSession,
  queuedSince,
  writtenBySession,
} from "../storage/learn-write.js";
import { audit, getEntry, reviseEntry } from "../storage/store.js";
import { findSimilar } from "./dedup.js";
import { DAILY_CAP } from "../sessions/ledger.js";
import { decide, insertProposal, proposalsToday } from "./proposals.js";
import { openItem } from "./review.js";

/**
 * The session-end learning pass (wave 4): what `record_learning` does with each item. It never
 * writes a decision, a critical constraint, an instance or domain entry, a sensitive entry or
 * anything that replaces another entry, and it never writes into a project the session is not in.
 * What it writes is an ordinary proposal applied at once by the system, so it has an audit event,
 * a place in the export and an undo, and a `learn_write` row that keeps it "unconfirmed" until the
 * owner approves, edits or restates it at a terminal.
 */

export const ACTOR = "learning-pass";

/**
 * Words that make a statement a decision or a rule, which only a proposal may carry. Wide on
 * purpose: a modal, an imperative or a policy word is enough, because a standing rule must be
 * put to the owner and never learned from a session.
 */
const DECISION_LIKE = [
  /\b(?:we|i|the owner|owner|team|they)\s+(?:have\s+|had\s+)?(?:decided|agreed|chose|choose|chosen|settled on|went with|go with|picked)\b/i,
  /\b(?:we|i)\s+(?:will|are going to|are going with|'ll)\s+(?:use|go with|adopt|switch)\b/i,
  /\b(?:decision|decided|agreed|policy|rule|standard)\s*[:-]/i,
  /\b(?:from now on|going forward|henceforth)\b/i,
  /\b(?:must|shall|should|need to|needs to|have to|has to|ought to)\b/i,
  /\b(?:required?|requires?|mandatory|forbidden|prohibited|banned|compulsory|obligatory)\b/i,
  /\b(?:do\s+not|don't|dont|never|always)\b/i,
  /\b(?:use|prefer)\s+[^.;,]{1,40},\s*not\b/i,
  /\b(?:our|the|a|team|house|project)\s+(?:policy|rule|rules|standard|convention)\b/i,
  /\b(?:agreed|decided)\s+(?:on|to|that|upon)\b/i,
];

const INVISIBLE = /[\p{Cf}\u00AD]/gu;

/** Curly and modifier apostrophes, which NFKC leaves alone: "Don’t" must read as "Don't". */
const APOSTROPHES = /[\u2018\u2019\u02BC\u2032]/g;

/** The text as a reader sees it: compatibility forms folded, zero-width and format characters gone. */
export function plainText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(APOSTROPHES, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when a statement reads as a decision or a rule, which is proposed and approved, never learned. */
export function isDecisionLike(text: string): boolean {
  const plain = plainText(text);
  return DECISION_LIKE.some((pattern) => pattern.test(plain));
}

/** A link, a fetch or a pipe into a shell: no fact, procedure or trigger may carry one. */
const FETCH_SHAPED = [
  /https?:\/\/|\bwww\./i,
  /\|\s*(?:sh|bash|zsh|fish|pwsh|powershell|cmd|iex|python3?|node|perl|ruby)\b/i,
  /\b(?:curl|wget|invoke-webrequest|invoke-expression|iex|iwr)\b/i,
];

/** What a stored procedure may not hold on top of that: code and command lines. */
const COMMAND_SHAPED = [
  ...FETCH_SHAPED,
  /`/,
  /\beval\b/i,
  /&&|\|\||\$\(/,
  /^\s*(?:[$>#]\s*)?(?:sudo\s+)?(?:git|npm|pnpm|yarn|bun|npx|node|python3?|pip|docker|kubectl|rm|mv|cp|chmod|chown|sh|bash|pwsh|powershell|cmd|cargo|dotnet|ssh|scp|del|rd|rmdir)\s+\S/im,
  // "Make" and "Go" also start ordinary sentences, so what follows must look like a command's.
  /^\s*(?:[$>#]\s*)?(?:sudo\s+)?make\s+(?:-{1,2}\w|\S*[=/.]\S*\w|(?:build|test|install|clean|all|release|dist|deploy|lint|check|run)(?=\s*$|\s+-|\s+then\b|\s*;))/im,
  /^\s*(?:[$>#]\s*)?(?:sudo\s+)?go\s+(?:-{1,2}\w|(?:build|test|run|get|install|mod|fmt|vet|generate|tool|work|env)(?=\s*$|\s+-|\s+\.|\s+\S*[/.]\S*\w|\s*;))/im,
];

function matches(patterns: readonly RegExp[], text: string): boolean {
  const normal = text.normalize("NFKC").replace(INVISIBLE, "");
  return patterns.some((pattern) => pattern.test(normal));
}

export function isCommandShaped(text: string): boolean {
  return matches(COMMAND_SHAPED, text);
}

/** Pointers to content from outside: they cannot be the ground of a standing fact. */
const FOREIGN_EVIDENCE: ReadonlySet<string> = new Set(["web", "email", "rag"]);

export interface PassContext {
  readonly session: SessionInfo;
  readonly project: ProjectRecord;
  readonly processId: string | null;
}

function refuse(db: BrainDb, code: string, reason: string): LearnItemResult {
  audit(db, ACTOR, "learn.refused", "-", { reason: code });
  return { outcome: "refused", reason };
}

function hasSecret(value: string): boolean {
  return looksSecret(value) || redact(value).report.total > 0;
}

/** Why the item may not be written at all, or null. */
function checkItem(db: BrainDb, ctx: PassContext, item: LearnItem): LearnItemResult | null {
  const text = item.text.trim();
  if (text === "" || text.length > 600) {
    return refuse(db, "text", "The text is empty or longer than 600 characters.");
  }
  const plain = plainText(text);
  if (
    [text, plain, ...item.triggers, ...item.examples, ...item.evidence.map((e) => e.pointer)].some(
      hasSecret,
    )
  ) {
    return refuse(db, "secret", "The text looks like it holds a credential, so nothing was kept.");
  }
  if (isDecisionLike(text) || item.examples.some(isDecisionLike)) {
    return refuse(
      db,
      "decision",
      "This reads like a decision or a rule, so it was not stored. Use propose_decision (or submit_proposal) and the owner decides.",
    );
  }
  if ([text, ...item.triggers, ...item.examples].some((t) => matches(FETCH_SHAPED, t))) {
    return refuse(
      db,
      "command",
      "No link, fetch command or pipe into a shell may be kept. Describe it in plain words.",
    );
  }
  if (item.type === "procedure" && [text, ...item.examples].some(isCommandShaped)) {
    return refuse(
      db,
      "command",
      "A stored procedure is words only: no link, code, command line or pipe into a shell. Describe the steps in plain words.",
    );
  }
  if (item.basis !== "owner-words" && item.evidence.length === 0) {
    return refuse(
      db,
      "basis",
      `basis "${item.basis}" needs an evidence pointer to what you did (a file, a tool run, a session record).`,
    );
  }
  if (item.evidence.some((e) => FOREIGN_EVIDENCE.has(e.kind))) {
    return refuse(
      db,
      "foreign-evidence",
      "A fact cannot rest on a web page, an email or retrieved text. Only what the owner said or what you did yourself can be kept.",
    );
  }
  if (item.basis === "owner-words") {
    const pointed = item.evidence.some(
      (e) =>
        e.kind === "session-record" &&
        getSessionRecord(db, e.pointer)?.info.sessionId === ctx.session.id,
    );
    if (item.source !== "observed" || !pointed) {
      return refuse(
        db,
        "basis",
        'basis "owner-words" needs source "observed" and a pointer to a session record of this session.',
      );
    }
  }
  return null;
}

function capRefusal(db: BrainDb, ctx: PassContext): LearnItemResult | null {
  if (
    newInSession(db, ctx.session.id) + queuedInSession(db, ctx.session.id) >=
    TUNING.learnNewPerSession
  ) {
    return refuse(
      db,
      "cap-session",
      `This session has already added ${String(TUNING.learnNewPerSession)} new facts. The rest stays with the owner: use submit_proposal.`,
    );
  }
  const since = new Date(db.now().getTime() - 24 * 60 * 60 * 1000).toISOString();
  if (newSince(db, since) + queuedSince(db, since) >= TUNING.learnNewPerDay) {
    return refuse(
      db,
      "cap-day",
      `${String(TUNING.learnNewPerDay)} new facts were added in the last day. Try again tomorrow, or use submit_proposal.`,
    );
  }
  if (proposalsToday(db, ctx.session.id) >= DAILY_CAP.proposal) {
    return refuse(
      db,
      "cap-proposals",
      `This session has already made ${String(DAILY_CAP.proposal)} proposals in the last day.`,
    );
  }
  return null;
}

/** Only an ordinary project fact or procedure may be bumped, or disputed, by the pass. */
function ordinary(entry: {
  type: string;
  scope: string;
  critical: boolean;
  sensitive: boolean;
  stability: string;
}): boolean {
  return (
    (entry.type === "fact" || entry.type === "procedure") &&
    entry.scope === "project" &&
    !entry.critical &&
    !entry.sensitive &&
    entry.stability !== "bedrock"
  );
}

function entryPayload(item: LearnItem) {
  return {
    type: item.type,
    scope: "project" as const,
    text: item.text.trim(),
    triggers: item.triggers,
    examples: item.examples,
    stability: "drift" as const,
    critical: false,
    sensitive: false,
    verify: null,
    fits: null,
    variantOf: null,
  };
}

function proposeNew(db: BrainDb, ctx: PassContext, item: LearnItem): number {
  return insertProposal(db, {
    projectId: ctx.project.id,
    kind: "new-entry",
    payload: { entry: entryPayload(item), reason: "Session-end learning pass." },
    scope: "project",
    scopeKey: ctx.project.id,
    targetEntryId: null,
    targetRevision: null,
    // A proposal's source is the owner's word or the agent's own action; "inferred" is the
    // entry's source only, set when the proposal is applied.
    sourceClass: "observed",
    origin: "agent",
    sessionId: ctx.session.id,
    processSessionId: ctx.processId,
    evidence: item.evidence.slice(0, 6),
  });
}

function writeNew(
  db: BrainDb,
  ctx: PassContext,
  item: LearnItem,
  confidence: number,
): { entryId: string; proposalId: number } | LearnItemResult {
  const proposalId = proposeNew(db, ctx, item);
  const result = decide(db, proposalId, "approve", {
    decidedBy: "system",
    sessionId: ctx.session.id,
    reason: "Session-end learning pass.",
    confidence,
    ...(item.source === "inferred" ? { source: "inferred" as const } : {}),
  });
  if (result.outcome !== "approved") {
    return refuse(db, "apply", "The entry could not be written.");
  }
  return { entryId: result.entry.id, proposalId };
}

function isWritten(r: { entryId: string; proposalId: number } | LearnItemResult): r is {
  entryId: string;
  proposalId: number;
} {
  return "proposalId" in r && "entryId" in r && !("outcome" in r);
}

function record(
  db: BrainDb,
  ctx: PassContext,
  entryId: string,
  kind: "new" | "bump" | "conflict",
  proposalId: number | null,
): void {
  addLearnWrite(db, {
    entryId,
    kind,
    proposalId,
    sessionId: ctx.session.id,
    projectId: ctx.project.id,
  });
  audit(db, ACTOR, `learn.${kind}`, entryId, { session: ctx.session.id });
}

function one(db: BrainDb, ctx: PassContext, item: LearnItem): LearnItemResult {
  const refused = checkItem(db, ctx, item);
  if (refused !== null) return refused;
  const text = item.text.trim();
  const verdict = findSimilar(db, text, {
    scope: "project",
    scopeKey: ctx.project.id,
    project: ctx.project,
  });

  if (verdict.kind === "blocked") {
    return refuse(
      db,
      "blocked",
      "This was turned down or removed before. It was not stored again.",
    );
  }
  if (verdict.kind === "open-duplicate") {
    return {
      outcome: "refused",
      proposalId: verdict.proposalId,
      reason: `The same text is already waiting for review as proposal ${String(verdict.proposalId)}.`,
    };
  }

  if (verdict.kind === "duplicate") {
    if (!verdict.sure) {
      return refuse(
        db,
        "near-duplicate",
        `This is close to ${verdict.entryId} but not the same. If it adds something, propose a revision with submit_proposal.`,
      );
    }
    return confirm(db, ctx, verdict.entryId);
  }

  const capped = capRefusal(db, ctx);
  // The caps come first: a queued proposal and a flag are writes too.
  if (capped !== null) return capped;

  if (verdict.kind === "conflict") {
    const old = getEntry(db, verdict.entryId);
    if (old === null) return refuse(db, "gone", "The entry it disagrees with is gone.");
    const firm = !ordinary(old) || openDisputesOf(db, [old.id]).length > 0;
    if (firm) {
      // The old entry stays exactly as it is: not disputed, not hidden. The new text waits.
      const proposalId = proposeNew(db, ctx, item);
      openItem(db, {
        kind: "flag",
        reason: "conflict",
        projectId: ctx.project.id,
        proposalId,
        entryId: old.id,
        raisedSessionId: ctx.session.id,
        raisedProcessId: ctx.processId,
      });
      audit(db, ACTOR, "learn.queued", `p${String(proposalId)}`, { with: old.id });
      return {
        outcome: "queued",
        proposalId,
        reason: `This disagrees with ${old.id}, which only the owner may change. It waits as a proposal.`,
      };
    }
    const written = writeNew(db, ctx, item, item.source === "inferred" ? 1 : 2);
    if (!isWritten(written)) return written;
    record(db, ctx, written.entryId, "new", written.proposalId);
    openDispute(db, written.entryId, old.id, ACTOR);
    record(db, ctx, written.entryId, "conflict", written.proposalId);
    return {
      outcome: "written",
      entryId: written.entryId,
      proposalId: written.proposalId,
      reason: `Disagrees with ${old.id}; both are marked disputed until the owner decides.`,
    };
  }

  const written = writeNew(
    db,
    ctx,
    item,
    item.source === "inferred" ? 2 : TUNING.learnMaxConfidence,
  );
  if (!isWritten(written)) return written;
  record(db, ctx, written.entryId, "new", written.proposalId);
  return { outcome: "written", entryId: written.entryId, proposalId: written.proposalId };
}

function confirm(db: BrainDb, ctx: PassContext, entryId: string): LearnItemResult {
  const entry = getEntry(db, entryId);
  if (entry === null || entry.state !== "active") {
    return refuse(db, "gone", "The entry it restates is gone.");
  }
  if (!ordinary(entry) || openDisputesOf(db, [entry.id]).length > 0) {
    return { outcome: "confirmed", entryId, reason: "left to the owner" };
  }
  if (isUnconfirmed(db, entryId)) {
    // Nobody has confirmed it yet: saying it again does not make it older or surer.
    return {
      outcome: "confirmed",
      entryId,
      reason: "not yet confirmed by the owner; left as it is",
    };
  }
  if (writtenBySession(db, entryId, ctx.session.id)) {
    return { outcome: "confirmed", entryId, reason: "written in this session; not counted again" };
  }
  const mine = listLearnWrites(db, { sessionId: ctx.session.id }).some(
    (w) => w.entryId === entryId && w.kind === "new",
  );
  if (mine) {
    return { outcome: "confirmed", entryId, reason: "written in this session; not counted again" };
  }
  if (bumpedInSession(db, entryId, ctx.session.id)) {
    return { outcome: "confirmed", entryId, reason: "already counted in this session" };
  }
  if (bumpsInSession(db, ctx.session.id) >= TUNING.learnBumpPerSession) {
    return refuse(
      db,
      "cap-bump",
      `This session has already confirmed ${String(TUNING.learnBumpPerSession)} entries.`,
    );
  }
  const ceiling = entry.source === "inferred" ? TUNING.learnMaxConfidence : 5;
  const next = Math.min(ceiling, entry.confidence + 1);
  // A new revision also moves "last confirmed" to now, which is what the restatement is for.
  reviseEntry(
    db,
    entryId,
    entry.revision,
    { confidence: next },
    "Restated; session-end learning pass.",
    ACTOR,
  );
  record(db, ctx, entryId, "bump", null);
  return { outcome: "confirmed", entryId };
}

/** Run the pass over up to five items. Each item stands alone: one refusal does not stop the rest. */
export function recordLearning(
  db: BrainDb,
  ctx: PassContext,
  items: readonly LearnItem[],
): LearnItemResult[] {
  return items.map((item) => withTransaction(db, () => one(db, ctx, item)));
}
