import fs from "node:fs";
import path from "node:path";
import * as z from "zod/v4";
import { UNPROVEN_RECORD, provesOwnerWords } from "../config/host-trust.js";
import { DAY_MS, type PackLimits } from "../config/limits.js";
import { TUNING } from "../config/tuning.js";
import {
  canonicalJson,
  Id,
  projectOfScope,
  type EntryRecord,
  type EntryType,
  type ProjectRecord,
  type Scope,
} from "../domain/entry.js";
import {
  AGENT_SIGNALS,
  AssessInput,
  GRANT_ROLES,
  MarkInput,
  ProposalInput,
  ProposedEntry,
  SignalInput,
  isSourceClass,
  type AssessRefusal,
  type AssessResult,
  type DecisionResult,
  type EvidenceInput as Evidence,
  type ForgetReport,
  type GrantInfo,
  type GrantRole,
  type IntakeResult,
  type MarkRefusal,
  type MarkRequest,
  type MarkResult,
  type ProposalDefaults,
  type ProposalKind,
  type ProposalOrigin,
  type ProposalPayload,
  type ProposalView,
  type ReviewItemDetail,
  type ReviewItemSummary,
  type ReviewKind,
  type ReviewOutcome,
  type SignalRequest,
  type SignalResult,
  type SourceClass,
  type WhyReport,
} from "../domain/learning.js";
import type { ContextPack } from "../domain/pack.js";
import { addBlock, contentHash, findSimilar } from "../learning/dedup.js";
import {
  AlreadyMarkedError,
  getFeedback,
  marksToday,
  recordFeedback,
} from "../learning/feedback.js";
import {
  GRANT_ENV,
  createGrant,
  grantCovers,
  listGrants,
  resolveGrant,
  revokeGrant,
} from "../learning/grants.js";
import { parseExport } from "../learning/import.js";
import {
  decide,
  getProposal,
  insertProposal,
  pitfallText,
  proposalsToday,
  proposedBy,
  undoApproval,
  type NewProposal,
} from "../learning/proposals.js";
import {
  assess,
  assessmentsToday,
  getItem,
  getItemRow,
  listQueue,
  openItem,
  openItemsOfProposal,
  recordOwnerAssessment,
  retireItemsOfEntry,
  hasOpenFlag,
  isCheckFlag,
  closeItem,
  settleMarkItem,
  type ReviewItemRow,
} from "../learning/review.js";
import type { VerifyReport, VerifyRequest } from "../domain/learning.js";
import type { Notice } from "../domain/pack.js";
import {
  checkVerification,
  noticesFor,
  verifyFinding,
  type Verification,
} from "../learning/board.js";
import { SKILL_OUTCOMES, type SkillReport, type SkillRequest } from "../domain/skill.js";
import { settle } from "../memory/disputes.js";
import {
  recordSkillOutcome,
  setSkillNote,
  skillRecordOf,
  skillRefusal,
  type SkillOutcomeWrite,
  type SkillRecord,
} from "../memory/skills.js";
import { effectiveFor } from "../memory/effective.js";
import {
  addDependency,
  hasSignalled,
  openDispute,
  openDisputesOf,
  recordSignal,
  signalsSince,
} from "../memory/records.js";
import { neverDecays, standingFor, standingOf } from "../learning/standing.js";
import { consumeTicket, issueTicket, type TicketAction } from "../learning/tickets.js";
import { why as whyOf } from "../learning/why.js";
import {
  inline,
  renderDecisionPrompt,
  type DecisionAction,
  type DecisionPromptView,
} from "../render/pack-text.js";
import { capabilityFor } from "../install/hosts.js";
import { packWithoutStore, resolveContext } from "../retrieval/resolve.js";
import { sha256 } from "../safety/hash.js";
import { persistable, scanDeep, type RedactionReport } from "../safety/redact.js";
import { PayloadRefusedError } from "../safety/text.js";
import {
  DAILY_CAP,
  getSessionRecord,
  liveHostSessionCount,
  registerSession,
  sessionIdFor,
  type SessionInfo,
  getSession,
} from "../sessions/ledger.js";
import { examine, line } from "../sessions/validate.js";
import {
  DB_FILENAME,
  checkpoint,
  int as intColumn,
  text as textColumn,
  withTransaction,
  type BrainDb,
} from "../storage/db.js";
import {
  NotFoundError,
  archiveEntry as archiveStored,
  audit,
  getEntry,
  getProject,
  isForgotten,
  privacyDelete,
  projectForPath,
  revisionHistory,
  viaOwner,
  type OwnerAs,
} from "../storage/store.js";
import { batchOfProposal } from "../storage/decision-batch.js";
import { confirmLearnWrites } from "../storage/learn-write.js";
import { boundedItem, itemBlock } from "./review-view.js";
import {
  adoptedSession,
  ownSessionId,
  type SessionOpsContext,
  type SessionWhere,
} from "./session-ops.js";

const STORED_AS_OBSERVED =
  "Stored as observed, not stated: it comes from a host on which Project Brain cannot tell that the owner typed it.";

/** The one host whose own prompt can stand behind a chat decision (its PreToolUse hook). */
const CHAT_APPROVAL_HOST = "claude-code";

/**
 * The learning operations and every access rule that governs them. MCP, CLI and hooks are
 * transport: they call these and hold no rules of their own.
 *
 * Identity. The acting session is always the one the transport itself supplies (the server
 * process's own, or a hook's). A session id an agent types is never used here, or the rules
 * "not your own session's proposal" could be passed by naming another session.
 *
 * Folder. Writes use the host-reported folder only. A folder the agent names that points into a
 * different project makes a write a refused cross-project write.
 */

export interface LearningOpsContext extends SessionOpsContext {
  readonly limits: PackLimits;
  readonly env: Readonly<Record<string, string | undefined>>;
  /**
   * `read` for a context pack: not set up, or a configured store that has gone, gives the empty
   * pack carrying that notice, the same way for get_context and get_constraints.
   */
  readPack(work: (db: BrainDb) => ContextPack, whenMissing: () => ContextPack): ContextPack;
  /** Adds the handle for critical constraints a pack could not fit, as get_context does. */
  withContinuation(
    request: LearningContextRequest,
    pack: ContextPack,
    only?: readonly EntryType[],
  ): ContextPack;
}

export interface LearningContextRequest extends SessionWhere {
  readonly task: string;
  readonly role?: string | undefined;
  readonly area?: string | undefined;
  readonly project?: string | undefined;
}

export interface OwnerQueueItem extends ReviewItemSummary {
  readonly proposal: ProposalView | null;
  /** Set when the proposal belongs to a phase-zero batch the owner can settle together. */
  readonly batch?: { readonly id: string; readonly note: string; readonly waiting: number };
}

export interface ImportResult {
  readonly proposed: number[];
  readonly unchanged: number;
  readonly refused: { id: string; why: string }[];
}

export type ConflictOutcome = "supersede" | "keep-both" | "reject";

export interface LearningOps {
  // --- agent, over MCP ------------------------------------------------------------------------
  /** Any session. Scope derived from the host folder; source rule, redaction, dedup, block list, daily cap. */
  submitProposal(
    request: SessionWhere & { input: unknown; defaults?: ProposalDefaults | undefined },
  ): IntakeResult;
  /** Read. Same rules as getContext, entries of type "constraint" only. */
  getConstraints(request: LearningContextRequest): ContextPack;
  /**
   * Any session. One mark per entry per session; a project or area entry only from its own
   * project, so feedback never crosses projects. A mark never changes the entry itself.
   */
  markEntry(request: SessionWhere & MarkRequest): MarkResult;
  /** A session says it checked another session's waiting finding. */
  verifyFinding(request: SessionWhere & VerifyRequest): VerifyReport;
  /** The owner, at a terminal. */
  ownerVerifyFinding(request: VerifyRequest, via?: OwnerAs): VerifyReport;
  /** Every finding waiting for this folder's project. */
  board(request: SessionWhere): Notice[];
  /** A session says how a use of a skill went. Same refusals as a mark. */
  reportSkillOutcome(request: SessionWhere & SkillRequest): SkillReport;
  /**
   * Any session: what the user did with work an entry shaped. One signal per entry per session,
   * under the same scope and source rules as a mark. It changes effective confidence only.
   */
  reportSignal(request: SessionWhere & SignalRequest): SignalResult;
  /** The originating session only, while the proposal is open. */
  withdrawProposal(request: SessionWhere & { id: number }): DecisionResult;
  /** A person in chat. Needs the hook's unused, unexpired ticket for exactly what was shown. */
  approveProposal(request: SessionWhere & { id: number }): DecisionResult;
  rejectProposal(
    request: SessionWhere & { id: number; reason?: string | undefined },
  ): DecisionResult;
  resolveConflict(
    request: SessionWhere & { id: number; outcome: ConflictOutcome; reason?: string | undefined },
  ): DecisionResult;
  /**
   * An agent holding an approver grant: ordinary project knowledge only, never its own session's
   * proposal. Anything else is refused and flagged for the owner. Reached only through the
   * agent's own MCP server; the command line never uses a grant. A caller whose session cannot
   * be told is refused as `own-session`.
   */
  agentDecide(
    request: SessionWhere & {
      id: number;
      action: "approve" | "reject";
      reasoning?: string | undefined;
    },
  ): DecisionResult;
  /** The live grant this process presents, or null. Never creates a store. */
  currentGrant(): GrantInfo | null;
  /**
   * An agent holding a reviewer or approver grant. The open items it may assess: those of the
   * project the host started it in, and instance and domain items when its grant reaches every
   * project. Text is bounded and shown as data. Throws `GrantRequiredError` without a grant.
   */
  listReviewQueue(
    request: SessionWhere & { kind?: ReviewKind | undefined; limit?: number | undefined },
  ): ReviewItemSummary[];
  /** As above, one item with the entry, its evidence, history, marks and earlier assessments. */
  getReviewItem(request: SessionWhere & { id: number }): ReviewItemDetail;
  /**
   * An agent holding a reviewer or approver grant. Settles a mark or raises a flag; on a
   * proposal it only records advice. Refused for an item its own session raised, a mark it
   * made and an entry it proposed. Never approves, rejects, archives or supersedes anything.
   */
  assessItem(
    request: SessionWhere & { itemId: number; verdict: string; reasoning: string },
  ): AssessResult;

  // --- host hook only. Never throws, never creates a store. Null means "print nothing". --------
  prepareChatDecision(request: {
    host: string;
    hostSessionId: string;
    cwd: string;
    toolName: string;
    toolInput: unknown;
    permissionMode?: string | undefined;
    agentType?: string | undefined;
  }): { decision: "ask" | "deny"; reason: string } | null;

  // --- owner, at an interactive terminal: no folder rule; actor "owner-cli" --------------------
  ownerDecide(
    request: {
      id: number;
      action: "approve" | "reject";
      reason?: string | undefined;
      confidence?: number | undefined;
      entryId?: string | undefined;
      onConflict?: "supersede" | "keep-both" | "dispute" | undefined;
      block?: boolean | undefined;
    },
    via?: OwnerAs,
  ): DecisionResult;
  ownerUndo(id: number, via?: OwnerAs): DecisionResult;
  /**
   * The owner, in the web UI: the text and triggers of one entry as `getEntry` shows them at the
   * terminal, sensitive ones included. Writes one audit row (actor `owner-ui`) naming the id and
   * never the text. A forgotten entry is not found.
   */
  ownerReveal(request: { id: string }): { text: string; triggers: readonly string[] };
  /** The owner's own mark: weighs more than a session's, opens no review item, any project. */
  ownerMark(request: MarkRequest, via?: OwnerAs): MarkResult;
  /** The owner, at a terminal. */
  ownerSkillOutcome(request: SkillRequest): SkillReport;
  ownerSkillNote(request: { entryId: string; note: string }): SkillRecord;
  /** The owner's own confirmation (`brain confirm`) or contradiction (`brain contradict`). */
  ownerSignal(
    request: {
      entryId: string;
      signal: "approved-at-review" | "overridden";
    },
    via?: OwnerAs,
  ): SignalResult;
  /**
   * Settle a review item that a mark raised. `restored` (or `confirmed`) leaves the mark
   * counted and ends its hold on the entry; `rejected` also strikes the mark out. A reason,
   * when given, is kept beside the item as the owner's assessment.
   */
  ownerCloseItem(
    request: {
      id: number;
      outcome: ReviewOutcome;
      reason?: string | undefined;
    },
    via?: OwnerAs,
  ): void;
  /** One review item in full, for the owner. */
  ownerItem(id: number): ReviewItemDetail;
  /**
   * The owner's statement that one entry rests on another: when the other is a bedrock fact and
   * changes, this one is marked to be checked again.
   */
  addDependency(request: { entryId: string; onId: string }): { entryId: string; on: string };
  /** The owner's statement that two entries disagree. Both stay in use, marked as disputed. */
  openDispute(
    request: { first: string; second: string },
    via?: OwnerAs,
  ): { disputed: [string, string] };
  /** The owner's answer to a dispute: the loser is replaced by the winner. */
  settleDispute(
    request: { winner: string; loser: string },
    via?: OwnerAs,
  ): { winner: string; replaced: string };
  /** What the owner is shown about a review item at the terminal: labelled data. */
  describeItem(id: number): string;
  /**
   * Where an entry (or "p<N>", a proposal) came from and what has happened to it. With `from`,
   * the caller is not known to be the owner and a private project's content is refused from
   * outside it, as for any other read.
   */
  why(id: string, from?: { cwd: string }): WhyReport;
  /**
   * Take an active entry out of use. Its open review items close as `retired`; with `block`
   * its text is also remembered so it is not proposed again in the same scope.
   */
  archiveEntry(
    request: { id: string; block?: boolean | undefined },
    via?: OwnerAs,
  ): {
    entryId: string;
    closedItems: number;
    blocked: boolean;
  };
  /**
   * Privacy deletion. The entry's text is removed from the store, including the proposals,
   * marks and assessments that quote it, and blocked everywhere so it is not learned again.
   */
  forgetEntry(request: { id: string; category?: string | undefined }): ForgetReport;
  ownerQueue(filter?: {
    project?: string | undefined;
    kind?: ReviewKind | undefined;
    /** At most this many items; the default is `OWNER_QUEUE_LIMIT`. */
    limit?: number | undefined;
  }): OwnerQueueItem[];
  /** What the owner is shown before confirming a decision at the terminal. */
  describeProposal(id: number, action: "approve" | "reject"): string;
  promoteRecord(request: {
    recordId: string;
    decisionIndex: number;
    triggers: string[];
  }): IntakeResult;
  importMarkdown(file: string): ImportResult;
  createGrant(request: { role: string; name: string; project?: string | undefined }): {
    grant: GrantInfo;
    token: string;
  };
  listGrants(): GrantInfo[];
  revokeGrant(name: string): GrantInfo;
}

/** Permission modes in which the host is known to show a prompt for a hook's "ask". */
const ASK_MODES = new Set(["default", "acceptEdits", "plan"]);

/** Modes Claude Code documents where it does not, or may not, ask the user. */
const NO_ASK_MODES: Readonly<Record<string, string>> = {
  auto: "auto mode, where Claude Code may not ask you",
  bypassPermissions: "bypassPermissions mode, where Claude Code does not ask you",
  dontAsk: "dontAsk mode, where Claude Code does not ask you",
};

/** A value from hook input, made safe to show inside the host's prompt text. */
function shown(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40) || "unnamed";
}

/** The terminal command that does what the chat call tried to. */
function terminalCommand(action: TicketAction, id: number): string {
  if (action === "resolve") return "brain review";
  return `brain ${action} ${String(id)}`;
}

function ticketActionOf(action: DecisionAction): TicketAction {
  if (action.startsWith("resolve:")) return "resolve";
  return action === "approve" ? "approve" : "reject";
}

/**
 * Why a chat decision cannot be tied to this conversation: the server was not started by Claude
 * Code, no Claude Code session is live in the folder, or several are (adoption needs exactly one).
 */
export function noHostText(fromClaudeCode: boolean, live: number, command: string): string {
  const instead = `run "${command}" at a terminal`;
  if (!fromClaudeCode) {
    return `Not done: this Project Brain server was not started by Claude Code, so a confirmation in this chat cannot be checked. Ask the user to ${instead}.`;
  }
  if (live === 0) {
    return `Not done: no live Claude Code session was found in this project folder, so this approval cannot be tied to this conversation. Ask the user to ${instead}.`;
  }
  return `Not done: ${String(live)} Claude Code sessions are open on this project, so this approval cannot be tied to this conversation. Close the others, or ask the user to ${instead}.`;
}

/**
 * Why chat cannot decide this here, naming the case, and what to do instead. Shown by the
 * host's prompt as the hook's deny reason.
 */
export function chatDenyText(
  action: TicketAction,
  id: number,
  agentType: string | undefined,
  permissionMode: string | undefined,
): string {
  const command = `"${terminalCommand(action, id)}"`;
  const verb = action === "approve" ? "approve" : "decide it";
  if (agentType !== undefined) {
    return `Project Brain: this call comes from a subagent (${shown(agentType)}), and Claude Code may not show you its prompts; ${verb} at a terminal with ${command}.`;
  }
  const mode = permissionMode ?? "";
  const known = NO_ASK_MODES[mode];
  if (known !== undefined) {
    return `Project Brain: this session is in ${known}; ${verb} at a terminal with ${command}, or switch to default mode.`;
  }
  if (mode === "") {
    return `Project Brain: Claude Code did not say which permission mode this session is in, so it may not ask you; ${verb} at a terminal with ${command}.`;
  }
  return `Project Brain: this session is in a permission mode Project Brain does not know (${shown(mode)}), so Claude Code may not ask you; ${verb} at a terminal with ${command}, or switch to default mode.`;
}

const TOOL_ACTIONS: readonly { suffix: string; action: TicketAction }[] = [
  { suffix: "__approve_proposal", action: "approve" },
  { suffix: "__reject_proposal", action: "reject" },
  { suffix: "__resolve_conflict", action: "resolve" },
];

/** The fields of a revision that cannot change what a check settles. */
const WORDING: ReadonlySet<string> = new Set(["text", "triggers", "examples", "fits"]);

const Reason = line(300, "The reason");
const Reasoning = line(600, "The reasoning");

/**
 * May a session whose project is `here` touch this entry (mark it, propose a change to it, be
 * shown a review item about it)? Instance entries are everyone's; a domain entry belongs to the
 * projects of that domain; a project or area entry only to its own project.
 */
function entryInReach(
  entry: Pick<EntryRecord, "scope" | "scopeKey" | "projectId">,
  here: ProjectRecord | null,
): boolean {
  return (
    entry.scope === "instance" ||
    (entry.scope === "domain" && (here?.domains.includes(entry.scopeKey) ?? false)) ||
    ((entry.scope === "project" || entry.scope === "area") && entry.projectId === here?.id)
  );
}

/** Who is acting: the host session the server adopted (or its own), and the process itself. */
interface Actor {
  readonly session: SessionInfo;
  /** The MCP server process's own session id. Unchanged when adoption flips. */
  readonly process: string;
}

/** The identities an actor answers to. A match on any of them is "your own". */
function idsOf(actor: Actor): string[] {
  return [...new Set([actor.session.id, actor.process])];
}

/** Whether something stored under `stored` (session or process ids) came from this actor. */
function isOwn(actor: Actor, ...stored: readonly (string | null | undefined)[]): boolean {
  const mine = idsOf(actor);
  return stored.some((id) => id !== null && id !== undefined && mine.includes(id));
}

function refusedIntake(
  why: Extract<IntakeResult, { outcome: "refused" }>["why"],
  note: string,
): IntakeResult {
  return { outcome: "refused", why, note };
}

function refusedMark(why: MarkRefusal, note: string): MarkResult {
  return { outcome: "refused", why, note };
}

/** A call that needs a role the owner has not given this process. */
export class GrantRequiredError extends Error {
  constructor() {
    super(
      "This needs a reviewer or approver grant from the owner (brain grant reviewer <name>), presented in PROJECT_BRAIN_GRANT.",
    );
    this.name = "GrantRequiredError";
  }
}

const FORGET_CATEGORIES = ["privacy", "mistake", "other"] as const;

/** The outcomes an item raised by a mark can be closed with. */
export const MARK_OUTCOMES = ["confirmed", "rejected", "restored", "retired"] as const;

/** The most items `ownerQueue` returns; a queue this long may hold more. */
export const OWNER_QUEUE_LIMIT = 200;

function refusedAssessment(why: AssessRefusal, note: string): AssessResult {
  return { outcome: "refused", state: "open", note, why };
}

function refusedDecision(
  why: Extract<DecisionResult, { outcome: "refused" }>["why"],
  note: string,
): DecisionResult {
  return { outcome: "refused", why, note };
}

/** A path inside a project, in one spelling. Null when it tries to step outside. */
function cleanArea(area: string | undefined): string | null {
  const flat = (area ?? "").replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "").trim();
  if (flat === "" || flat.startsWith("/") || /^[a-zA-Z]:/.test(flat) || flat.includes(":"))
    return null;
  return flat.split("/").some((part) => part === ".." || part === "." || part === "") ? null : flat;
}

interface Prepared {
  readonly kind: ProposalKind;
  readonly payload: ProposalPayload;
  readonly scope: Scope;
  readonly scopeKey: string;
  readonly target: EntryRecord | null;
  readonly targetRevision: number | null;
}

class Refusal extends Error {
  constructor(
    readonly why: Extract<IntakeResult, { outcome: "refused" }>["why"],
    readonly note: string,
  ) {
    super(note);
  }
}

/** How many findings `brain board` lists. */
const BOARD_PAGE = 50;

function promptView(
  db: BrainDb,
  view: ProposalView,
  maskEntry: (entry: EntryRecord) => EntryRecord = (entry) => entry,
): DecisionPromptView {
  const conflict = openItemsOfProposal(db, view.id).find((item) => item.reason === "conflict");
  const owner = projectOfScope(view.scope, view.scopeKey);
  const target = view.targetEntryId === null ? null : getEntry(db, view.targetEntryId);
  const conflictsWith = conflict?.entryId == null ? null : getEntry(db, conflict.entryId);
  return {
    proposal: view,
    target: target === null ? null : maskEntry(target),
    conflictsWith: conflictsWith === null ? null : maskEntry(conflictsWith),
    projectName: owner === null ? null : (getProject(db, owner)?.name ?? null),
  };
}

/** What the owner is shown before confirming a decision, read on the given handle. */
export function describeProposalOn(
  db: BrainDb,
  id: number,
  action: "approve" | "reject",
  /** What a UI changes before rendering; the command line passes none. */
  masks?: {
    readonly view?: ProposalView | null;
    readonly proposal?: (view: ProposalView) => ProposalView;
    readonly entry?: (entry: EntryRecord) => EntryRecord;
  },
): string {
  const view = masks?.view ?? getProposal(db, id);
  if (view === null) throw new NotFoundError(`Proposal ${String(id)}`);
  const shown = masks?.proposal === undefined ? view : masks.proposal(view);
  return renderDecisionPrompt(promptView(db, shown, masks?.entry), action);
}

export function createLearningOps(ctx: LearningOpsContext): LearningOps {
  /** The session the transport says is acting. An id the agent typed is not looked at. */
  function hostActingSession(db: BrainDb, where: SessionWhere): SessionInfo | null {
    if (where.hostSession === undefined) return null;
    // A server process started by a host belongs to that host's session, when exactly one
    // live session of the launching host is registered for this folder.
    const adopted = adoptedSession(db, where);
    if (adopted !== null) return adopted;
    return registerSession(db, {
      host: where.hostSession.host,
      hostSessionId: where.hostSession.id,
      cwd: where.cwd,
    });
  }

  /**
   * Both identities of the caller. Null when the transport did not say which session this is;
   * every rule that depends on "your own" then fails closed.
   */
  function actorOf(db: BrainDb, where: SessionWhere): Actor | null {
    const session = hostActingSession(db, where);
    if (session === null || where.hostSession === undefined) return null;
    return { session, process: sessionIdFor(where.hostSession.host, where.hostSession.id) };
  }

  function fileVerification(db: BrainDb, w: Verification): VerifyReport {
    return withTransaction(db, () => {
      const checked = checkVerification(db, w);
      if (!checked.ok) {
        audit(db, w.source, "finding.refused", `p${String(w.proposalId)}`);
        return { outcome: "refused" as const, note: `Not saved: ${checked.why}` };
      }
      const outcome = verifyFinding(db, w);
      return {
        outcome,
        note: "The finding is marked as checked. It is still not approved knowledge.",
      };
    });
  }

  function refusedSkill(db: BrainDb, actor: string, why: string): SkillReport {
    audit(db, actor, "skill.refused", "-");
    return { outcome: "refused", note: `Not saved: ${why}` };
  }

  /** Store one report on an active skill, and flag the skill when its record has turned poor. */
  function fileOutcome(
    db: BrainDb,
    entry: EntryRecord,
    request: SkillRequest,
    by: Pick<SkillOutcomeWrite, "source" | "sessionId" | "projectId" | "counted">,
  ): SkillReport {
    if (entry.type !== "skill") return refusedSkill(db, by.source, `${entry.id} is not a skill.`);
    if (entry.state !== "active") {
      return refusedSkill(db, by.source, `${entry.id} is ${entry.state}.`);
    }
    const outcome = SKILL_OUTCOMES.find((o) => o === request.outcome);
    if (outcome === undefined) {
      return refusedSkill(db, by.source, `an outcome is one of ${SKILL_OUTCOMES.join(", ")}.`);
    }
    const write = { ...by, entryId: entry.id, outcome, note: request.note ?? "" };
    const why = skillRefusal(db, write);
    if (why !== null || recordSkillOutcome(db, write) === "refused") {
      return refusedSkill(db, by.source, why ?? "it could not be stored.");
    }
    const record = skillRecordOf(db, entry, by.projectId);
    if (record.standing === "poor" && !hasOpenFlag(db, entry.id, "poor-skill")) {
      openItem(db, {
        kind: "flag",
        reason: "poor-skill",
        projectId: entry.projectId,
        entryId: entry.id,
        raisedSessionId: by.sessionId,
      });
    }
    return { outcome: "recorded", record };
  }

  /** May a session whose project is `here` act on or be shown this proposal? */
  function visibleFrom(db: BrainDb, view: ProposalView, here: ProjectRecord | null): boolean {
    if (view.scope === "project" || view.scope === "area") {
      return projectOfScope(view.scope, view.scopeKey) === (here?.id ?? null);
    }
    // An instance or domain proposal raised inside a private project is shown only there.
    if (view.projectId !== null && view.projectId !== here?.id) {
      if (getProject(db, view.projectId)?.visibility === "private") return false;
    }
    return view.scope === "instance" || (here?.domains.includes(view.scopeKey) ?? false);
  }

  function auditRefusal(
    db: BrainDb,
    actor: string,
    why: string,
    report: RedactionReport | null = null,
  ): void {
    audit(db, actor, "proposal.refused", "-", {
      why,
      ...(report === null ? {} : { counts: report.counts, uncertain: report.uncertain }),
    });
  }

  /** The entry a proposal acts on, checked against what a session in `here` may change. */
  function targetEntry(
    db: BrainDb,
    entryId: string,
    here: ProjectRecord | null,
    owner: boolean,
  ): EntryRecord {
    const entry = getEntry(db, entryId);
    if (entry === null) throw new NotFoundError(`Entry ${entryId}`);
    if (!owner) {
      if (!entryInReach(entry, here)) {
        throw new Refusal(
          "scope",
          "That entry belongs to a different project. Nothing is written across projects.",
        );
      }
    }
    if (entry.state !== "active") {
      throw new Refusal("invalid", `Entry ${entry.id} is ${entry.state} and cannot be changed.`);
    }
    return entry;
  }

  /** Where a new entry would live, derived from the host's folder and never typed as a key. */
  function newScope(
    entry: { scope: Scope; area?: string | undefined; domain?: string | undefined },
    here: ProjectRecord | null,
  ): { scope: Scope; scopeKey: string } {
    if (entry.scope === "instance") return { scope: "instance", scopeKey: "" };
    if (here === null) {
      throw new Refusal(
        "scope",
        "This session is not inside a registered project, so only instance knowledge can be proposed from it.",
      );
    }
    if (entry.scope === "project") return { scope: "project", scopeKey: here.id };
    if (entry.scope === "domain") {
      if (entry.domain === undefined || !here.domains.includes(entry.domain)) {
        throw new Refusal("scope", "A domain proposal must name a domain of this project.");
      }
      return { scope: "domain", scopeKey: entry.domain };
    }
    const area = cleanArea(entry.area);
    if (area === null) {
      throw new Refusal(
        "invalid",
        "An area proposal needs `area`: a folder path inside this project.",
      );
    }
    return { scope: "area", scopeKey: `${here.id}:${area}` };
  }

  function prepare(
    db: BrainDb,
    input: ProposalInput,
    here: ProjectRecord | null,
    owner: boolean,
  ): { prepared: Prepared; extraEvidence: Evidence[] } {
    const none: Evidence[] = [];
    switch (input.kind) {
      case "new-entry": {
        if (input.entry.variantOf !== null) targetEntry(db, input.entry.variantOf, here, owner);
        return {
          prepared: {
            kind: "new-entry",
            payload: { entry: input.entry, reason: input.reason },
            ...newScope(input.entry, here),
            target: null,
            targetRevision: null,
          },
          extraEvidence: none,
        };
      }
      case "revision":
      case "import-edit": {
        const target = targetEntry(db, input.entryId, here, owner);
        if (target.revision !== input.expectedRevision) {
          throw new Refusal(
            "invalid",
            `Entry ${target.id} is at revision ${String(target.revision)}, not ${String(input.expectedRevision)}. Read it again and propose against the current revision.`,
          );
        }
        return {
          prepared: {
            kind: input.kind,
            payload: { patch: input.patch, reason: input.reason },
            scope: target.scope,
            scopeKey: target.scopeKey,
            target,
            targetRevision: input.expectedRevision,
          },
          extraEvidence: none,
        };
      }
      case "supersede": {
        const target = targetEntry(db, input.entryId, here, owner);
        return {
          prepared: {
            kind: "supersede",
            // A replacement lives where the entry it replaces lives.
            payload: { entry: { ...input.replacement, scope: target.scope }, reason: input.reason },
            scope: target.scope,
            scopeKey: target.scopeKey,
            target,
            targetRevision: target.revision,
          },
          extraEvidence: none,
        };
      }
      case "pitfall": {
        const target = targetEntry(db, input.entryId, here, owner);
        return {
          prepared: {
            kind: "pitfall",
            payload: { pitfall: input.pitfall, instead: input.instead, reason: input.reason },
            scope: target.scope,
            scopeKey: target.scopeKey,
            target,
            targetRevision: target.revision,
          },
          extraEvidence: none,
        };
      }
      case "promotion": {
        const target = targetEntry(db, input.entryId, here, owner);
        const home = target.projectId === null ? here : getProject(db, target.projectId);
        if (
          target.scope === "instance" ||
          (target.scope === "domain" && input.toScope === "domain")
        ) {
          throw new Refusal("invalid", `Entry ${target.id} is already at ${target.scope} scope.`);
        }
        let scopeKey = "";
        if (input.toScope === "domain") {
          if (input.toDomain === undefined || !(home?.domains.includes(input.toDomain) ?? false)) {
            throw new Refusal(
              "scope",
              "A promotion to a domain must name a domain of the entry's project.",
            );
          }
          scopeKey = input.toDomain;
        }
        return {
          prepared: {
            kind: "promotion",
            payload: { toScope: input.toScope, reason: input.reason },
            scope: input.toScope,
            scopeKey,
            target,
            targetRevision: target.revision,
          },
          extraEvidence: none,
        };
      }
      case "from-session-record": {
        const found = getSessionRecord(db, input.recordId);
        if (found === null) throw new NotFoundError(`Session record ${input.recordId}`);
        if (!owner && found.info.projectId !== (here?.id ?? null)) {
          throw new Refusal("scope", "That session record belongs to a different project.");
        }
        const decision = found.body.decisions[input.decisionIndex];
        if (decision === undefined) {
          throw new Refusal(
            "invalid",
            `Record ${input.recordId} has no decision number ${String(input.decisionIndex)}.`,
          );
        }
        const withWhy =
          decision.why === "" ? decision.decision : `${decision.decision} (${decision.why})`;
        const parsed = ProposedEntry.safeParse({
          type: "decision",
          stability: "decision",
          text: withWhy.length <= 600 ? withWhy : decision.decision,
          // Only what the caller actually gave: an absent field must not blank a default.
          ...Object.fromEntries(
            Object.entries(input.entry as Record<string, unknown>).filter(
              ([, value]) => value !== undefined,
            ),
          ),
        });
        if (!parsed.success) {
          throw new Refusal("invalid", `${parsed.error.issues[0]?.message ?? "invalid"}.`);
        }
        return {
          prepared: {
            kind: "new-entry",
            payload: { entry: parsed.data, reason: input.reason },
            ...newScope(parsed.data, here),
            target: null,
            targetRevision: null,
          },
          extraEvidence: [{ kind: "session-record", pointer: input.recordId }],
        };
      }
    }
  }

  interface IntakeArgs {
    readonly input: ProposalInput;
    readonly session: SessionInfo | null;
    /** The server process's own session id, kept beside the adopted host session. */
    readonly process?: string | null;
    /** The project the write is filed under; for the owner, the entry's own project. */
    readonly here: ProjectRecord | null;
    readonly origin: ProposalOrigin;
    readonly sourceClass: SourceClass;
  }

  /** True when a proposal lifts a decision from a record whose host cannot show who typed. */
  function fromUnprovenRecord(db: BrainDb, input: ProposalInput): boolean {
    if (input.kind !== "from-session-record") return false;
    const marked = db.sqlite
      .prepare("SELECT 1 AS n FROM audit_event WHERE kind = ? AND subject = ?")
      .get(UNPROVEN_RECORD, input.recordId);
    if (marked !== undefined) return true;
    const sessionId = getSessionRecord(db, input.recordId)?.info.sessionId;
    return sessionId !== undefined && !provesOwnerWords(getSession(db, sessionId)?.host);
  }

  /** Scope, daily cap, dedup and block list, then the proposal row and its queue item. */
  function intake(db: BrainDb, args: IntakeArgs): IntakeResult {
    const owner = args.session === null;
    const actor = owner ? "owner-cli" : "agent";
    return withTransaction(db, () => {
      let made: { prepared: Prepared; extraEvidence: Evidence[] };
      try {
        made = prepare(db, args.input, args.here, owner);
      } catch (err) {
        if (!(err instanceof Refusal)) throw err;
        auditRefusal(db, actor, err.why);
        return refusedIntake(err.why, err.note);
      }
      const { prepared, extraEvidence } = made;
      const session = args.session;
      const rule = prepared.payload.entry?.action ?? prepared.payload.patch?.action;
      if (rule && (prepared.payload.entry ?? prepared.target)?.type !== "constraint") {
        auditRefusal(db, actor, "invalid");
        return refusedIntake("invalid", "Only a constraint carries a command rule.");
      }
      const dated = prepared.payload.entry;
      if (dated?.effectiveFrom !== undefined && dated.type !== "decision") {
        auditRefusal(db, actor, "invalid");
        return refusedIntake("invalid", "Only a decision takes effect on a date.");
      }
      if (session !== null && proposalsToday(db, session.id) >= DAILY_CAP.proposal) {
        auditRefusal(db, actor, "cap");
        return refusedIntake(
          "cap",
          `This session has already made ${String(DAILY_CAP.proposal)} proposals in the last day.`,
        );
      }
      const row: NewProposal = {
        projectId: args.here?.id ?? null,
        kind: prepared.kind,
        payload: prepared.payload,
        scope: prepared.scope,
        scopeKey: prepared.scopeKey,
        targetEntryId: prepared.target?.id ?? null,
        targetRevision: prepared.targetRevision,
        sourceClass: args.sourceClass,
        // A decision lifted from a session record keeps that origin whoever lifted it.
        origin: extraEvidence.length > 0 ? "session-record" : args.origin,
        sessionId: session?.id ?? null,
        processSessionId: args.process ?? null,
        evidence: [...args.input.evidence, ...extraEvidence].slice(0, 6),
      };
      const mine = [session?.id ?? "", args.process ?? ""];
      const shown =
        prepared.kind === "pitfall"
          ? pitfallText(prepared.payload.pitfall ?? "", prepared.payload.instead)
          : (prepared.payload.entry?.text ?? prepared.payload.patch?.text ?? null);
      const verdict =
        shown === null
          ? ({ kind: "none", similarTo: null } as const)
          : findSimilar(
              db,
              shown,
              { scope: prepared.scope, scopeKey: prepared.scopeKey, project: args.here },
              prepared.target?.id ?? null,
            );

      if (verdict.kind === "blocked") {
        auditRefusal(db, actor, "blocked");
        return {
          outcome: "blocked",
          note: "This was proposed before and turned down, or removed by the owner. It was not stored again.",
        };
      }
      if (verdict.kind === "open-duplicate") {
        const item = openItemsOfProposal(db, verdict.proposalId)[0];
        return {
          outcome: "queued",
          proposalId: verdict.proposalId,
          reviewItemId: item?.id ?? 0,
          similarTo: null,
          note: "The same text is already waiting for review. Nothing new was stored.",
        };
      }

      let pendingMark: number | null = null;
      if (verdict.kind === "duplicate" && session !== null) {
        if (marksToday(db, session.id) >= DAILY_CAP.mark) {
          auditRefusal(db, actor, "cap");
          return refusedIntake("cap", "This session has reached its daily limit of marks.");
        }
        try {
          // A session cannot raise the standing of an entry it proposed itself.
          const counted = !proposedBy(db, verdict.entryId, mine);
          const known = getEntry(db, verdict.entryId);
          // A restatement is a helpful mark and obeys the same rule as one: praise for an
          // entry that is under a harm report is held for review, never applied silently.
          const contested =
            verdict.sure && counted && known !== null && standingOf(db, known).flagged;
          const event = recordFeedback(db, {
            entryId: verdict.entryId,
            kind: "helpful",
            severity: null,
            reason: "",
            sessionId: session.id,
            processSessionId: args.process ?? null,
            projectId: args.here?.id ?? null,
            source: "agent",
            origin: "restatement",
            status: verdict.sure && !contested ? "applied" : "pending-review",
            counted,
          });
          if (contested) {
            openItem(db, {
              kind: "mark",
              reason: "contested-helpful",
              projectId: known.projectId,
              feedbackId: event.id,
              entryId: known.id,
              raisedSessionId: session.id,
              raisedProcessId: args.process ?? null,
            });
            return {
              outcome: "helpful-mark",
              entryId: verdict.entryId,
              feedbackId: event.id,
              applied: false,
              note: `This is already known as ${verdict.entryId}, which is under review after a harm report. A reviewer decides whether your restatement counts as a confirmation; no proposal was made.`,
            };
          }
          if (verdict.sure) {
            return {
              outcome: "helpful-mark",
              entryId: verdict.entryId,
              feedbackId: event.id,
              applied: true,
              note: counted
                ? `This is already known as ${verdict.entryId}. It was counted as a confirmation of that entry; no proposal was made.`
                : `This is already known as ${verdict.entryId}, which this session proposed. It was recorded but not counted: a session cannot confirm its own entry. No proposal was made.`,
            };
          }
          pendingMark = event.id;
        } catch (err) {
          if (!(err instanceof AlreadyMarkedError)) throw err;
          if (verdict.sure) {
            return {
              outcome: "helpful-mark",
              entryId: verdict.entryId,
              feedbackId: err.feedbackId,
              applied: getFeedback(db, err.feedbackId)?.status === "applied",
              note: `This is already known as ${verdict.entryId}, and this session has already confirmed it once.`,
            };
          }
          // An unsure restatement from a session that has already marked the entry is queued
          // as an ordinary proposal.
        }
      }

      const proposalId = insertProposal(db, row);
      const base = {
        projectId: args.here?.id ?? null,
        proposalId,
        raisedSessionId: session?.id ?? null,
        raisedProcessId: args.process ?? null,
      };
      if (pendingMark !== null && verdict.kind === "duplicate") {
        openItem(db, {
          ...base,
          kind: "mark",
          reason: "unsure-restatement",
          feedbackId: pendingMark,
          entryId: verdict.entryId,
        });
        return {
          outcome: "helpful-mark",
          entryId: verdict.entryId,
          feedbackId: pendingMark,
          applied: false,
          note: `This looks like a restatement of ${verdict.entryId}. A reviewer will decide whether it confirms that entry or is something new (proposal ${String(proposalId)}).`,
        };
      }
      if (verdict.kind === "conflict") {
        const reviewItemId = openItem(db, {
          ...base,
          kind: "flag",
          reason: "conflict",
          entryId: verdict.entryId,
        });
        audit(db, actor, "proposal.conflict", `p${String(proposalId)}`, { with: verdict.entryId });
        return {
          outcome: "conflict",
          proposalId,
          reviewItemId,
          conflictsWith: verdict.entryId,
          note: `This contradicts ${verdict.entryId}. Neither changes until the owner decides which stands.`,
        };
      }
      const reviewItemId = openItem(db, {
        ...base,
        kind: "discovery",
        reason: "proposal",
        entryId: prepared.target?.id ?? null,
      });
      return {
        outcome: "queued",
        proposalId,
        reviewItemId,
        similarTo: verdict.kind === "none" ? verdict.similarTo : verdict.entryId,
        note: "Queued for review. It is not trusted knowledge until it is approved; until then other sessions of this project may see it only as an unapproved finding on the notice board.",
      };
    });
  }

  /** Evidence pointers are replaced, not refused: a pointer with a credential in it loses it. */
  function redactEvidence(db: BrainDb, input: unknown): unknown {
    if (typeof input !== "object" || input === null) return input;
    const evidence = (input as Record<string, unknown>)["evidence"];
    if (!Array.isArray(evidence)) return input;
    const cleaned = persistable(evidence.slice(0, 20) as unknown[], "replace");
    if (cleaned.report.total > 0) {
      audit(db, "system", "redaction", "evidence", { counts: cleaned.report.counts });
    }
    return { ...input, evidence: cleaned.value };
  }

  /** Check an input and its source class. Returns the parsed input or the refusal. */
  function accepted(
    db: BrainDb,
    raw: unknown,
    actor: string,
  ):
    | { ok: true; input: ProposalInput; sourceClass: SourceClass }
    | { ok: false; result: IntakeResult } {
    let prepared: unknown;
    try {
      prepared = redactEvidence(db, raw);
    } catch (err) {
      if (!(err instanceof PayloadRefusedError)) throw err;
      auditRefusal(db, actor, "secret", scanDeep(raw));
      return { ok: false, result: refusedIntake("secret", err.message) };
    }
    const checked = examine(ProposalInput, prepared);
    if (!checked.ok) {
      auditRefusal(db, actor, checked.why, checked.report);
      return { ok: false, result: refusedIntake(checked.why, `Not saved: ${checked.reason}`) };
    }
    const sourceClass = checked.data.sourceClass;
    if (!isSourceClass(sourceClass)) {
      auditRefusal(db, actor, "source");
      return {
        ok: false,
        result: refusedIntake(
          "source",
          `Not saved: "${sourceClass}" content cannot be the source of knowledge. Only what the user stated or what you observed yourself can; attach the rest as evidence.`,
        ),
      };
    }
    return { ok: true, input: checked.data, sourceClass };
  }

  function withDefaults(input: unknown, defaults: ProposalDefaults | undefined): unknown {
    if (defaults === undefined || typeof input !== "object" || input === null) return input;
    const record = { ...(input as Record<string, unknown>) };
    if (record["sourceClass"] === undefined && defaults.sourceClass !== undefined) {
      record["sourceClass"] = defaults.sourceClass;
    }
    for (const key of ["entry", "replacement"]) {
      const entry = record[key];
      if (typeof entry !== "object" || entry === null) continue;
      const filled = { ...(entry as Record<string, unknown>) };
      if (filled["type"] === undefined && defaults.type !== undefined)
        filled["type"] = defaults.type;
      if (filled["stability"] === undefined && defaults.stability !== undefined) {
        filled["stability"] = defaults.stability;
      }
      record[key] = filled;
    }
    return record;
  }

  /**
   * Why a proposal is beyond anyone but the owner at a terminal, or null when it is ordinary
   * project knowledge. Applies to an approver agent and to approval in chat alike.
   *
   * Sensitive text is never shown in a prompt or an item, so whoever answered would be deciding
   * blind: a sensitive payload, a change to an entry whose text is withheld, and any change of
   * the `sensitive` setting are the owner's to decide where the text can be read.
   */
  /** Whether approving would alter or drop the command rule an entry has now. */
  function changesRule(view: ProposalView, target: EntryRecord | null): boolean {
    if (!target?.action) return false;
    const p = view.payload;
    const next =
      view.kind === "supersede"
        ? (p.entry?.action ?? null)
        : view.kind === "revision" || view.kind === "import-edit"
          ? p.patch?.action
          : undefined;
    return next !== undefined && canonicalJson(next) !== canonicalJson(target.action);
  }

  function needsOwner(db: BrainDb, view: ProposalView): string | null {
    const target = view.targetEntryId === null ? null : getEntry(db, view.targetEntryId);
    const p = view.payload;
    if (view.kind === "promotion") return "a promotion up the scope ladder";
    if (changesRule(view, target)) return "a change to a command rule";
    if (view.scope === "instance" || view.scope === "domain") return `${view.scope}-wide knowledge`;
    if (p.entry?.type === "decision" || target?.type === "decision") return "a decision";
    if (p.entry?.critical === true || p.patch?.critical === true || target?.critical === true) {
      return "a critical constraint";
    }
    if (
      p.entry?.sensitive === true ||
      p.patch?.sensitive !== undefined ||
      target?.sensitive === true
    ) {
      return "sensitive knowledge, whose text is not shown here";
    }
    if (openItemsOfProposal(db, view.id).some((item) => item.reason === "conflict")) {
      return "a conflict with an existing entry";
    }
    if (target === null || openDisputesOf(db, [target.id]).length === 0) return null;
    // Replacing or retiring a side would answer the dispute, which is the owner's to answer.
    if (view.kind !== "revision" && view.kind !== "import-edit") {
      return "a change that would end an open dispute";
    }
    // A revision keeps the entry and the dispute, but may still change what a check settles.
    return maySettle(db, target, p.patch ?? {})
      ? "a change that could let a check settle an open dispute"
      : null;
  }

  /**
   * Whether revising a side of a dispute could change what a check settles on its own: it
   * touches more than the wording, or the side is now trusted too little to win, which any
   * revision would undo by confirming it afresh.
   */
  function maySettle(db: BrainDb, side: EntryRecord, patch: object): boolean {
    if (Object.keys(patch).some((field) => !WORDING.has(field))) return true;
    return confidenceNow(db, side) < TUNING.packFloor;
  }

  /** What a person in chat is told when a proposal must be decided at a terminal. */
  function terminalOnly(id: number, beyond: string): string {
    return `Not done in chat: this is ${beyond}. Chat approval is for ordinary knowledge only. Decide it at a terminal with "brain approve ${String(id)}" or "brain reject ${String(id)}" (or "brain review").`;
  }

  function chatDecision(
    where: SessionWhere,
    id: number,
    action: DecisionAction,
    reason: string | undefined,
  ): DecisionResult {
    ctx.requireEnabled();
    let given: string | undefined;
    if (reason !== undefined) {
      const checked = examine(Reason, reason);
      if (!checked.ok) return refusedDecision("invalid", `Not saved: ${checked.reason}`);
      given = checked.data;
    }
    return ctx.write((db) =>
      withTransaction(db, () => {
        const view = getProposal(db, id);
        if (view === null) throw new NotFoundError(`Proposal ${String(id)}`);
        const here = projectForPath(db, where.cwd);
        if (!visibleFrom(db, view, here)) throw new NotFoundError(`Proposal ${String(id)}`);
        if (view.status !== "open") {
          return refusedDecision("not-open", `Proposal ${String(id)} is already ${view.status}.`);
        }
        const conflict = openItemsOfProposal(db, id).some((item) => item.reason === "conflict");
        if (action.startsWith("resolve:") && !conflict) {
          return refusedDecision(
            "invalid",
            `Proposal ${String(id)} is not a conflict. Use approve_proposal or reject_proposal.`,
          );
        }
        // Owner decision of 2026-11-20: chat decides ordinary knowledge only. Decisions,
        // critical constraints, conflicts and sensitive text go to a terminal.
        const beyond = needsOwner(db, view);
        if (beyond !== null) {
          audit(db, "agent", "decision.refused", `p${String(id)}`, { why: "needs-owner" });
          return refusedDecision("needs-owner", terminalOnly(id, beyond));
        }
        // The ticket belongs to the host session whose hook showed the prompt. This server
        // must be attached to that same session; when it cannot tell which one it is attached
        // to (none live in this folder, or several), nothing is decided. Only Claude Code's
        // hook shows that prompt, so only a server Claude Code launched can match a ticket.
        const adopted =
          where.hostSession?.adoptFrom === CHAT_APPROVAL_HOST ? adoptedSession(db, where) : null;
        if (adopted === null) {
          const fromClaudeCode = where.hostSession?.adoptFrom === CHAT_APPROVAL_HOST;
          const live = fromClaudeCode ? liveHostSessionCount(db, where.cwd, CHAT_APPROVAL_HOST) : 0;
          audit(db, "agent", "decision.refused", `p${String(id)}`, {
            why: "no-host-confirmation",
            adoption: !fromClaudeCode ? "not-claude-code" : live === 0 ? "none" : "several",
          });
          return refusedDecision(
            "no-host-confirmation",
            noHostText(fromClaudeCode, live, terminalCommand(ticketActionOf(action), id)),
          );
        }
        const ticketAction: TicketAction = action.startsWith("resolve:")
          ? "resolve"
          : action === "approve"
            ? "approve"
            : "reject";
        // The ticket is bound to the text a person was shown. If the proposal or the entry it
        // touches has changed since, the text differs and the ticket does not fit.
        const ticket = consumeTicket(db, {
          proposalId: id,
          action: ticketAction,
          projectId: here?.id ?? null,
          contentHash: sha256(renderDecisionPrompt(promptView(db, view), action)),
          host: adopted.host,
          hostSessionId: adopted.hostSessionId,
        });
        if (ticket === null) {
          audit(db, "agent", "decision.refused", `p${String(id)}`, { why: "no-host-confirmation" });
          return refusedDecision(
            "no-host-confirmation",
            `Not done: this needs the user's own answer to Claude Code's prompt for this exact proposal and action, and none was recorded (the prompt may not have been shown, it lasts 60 seconds and is used once, or the proposal changed since). Call the tool again so the prompt is shown, or ask the user to run "${terminalCommand(ticketAction, id)}" at a terminal.`,
          );
        }
        const rejecting = action === "reject" || action === "resolve:reject";
        return decide(db, id, rejecting ? "reject" : "approve", {
          // A person answered the host's prompt, as far as this process can tell. The hook
          // input could have been forged by an agent with a shell, hence "unverified".
          decidedBy: "owner-chat-unverified",
          sessionId: ticket.hostSessionId,
          ticketId: ticket.id,
          reason: given,
          onConflict:
            action === "resolve:supersede"
              ? "supersede"
              : action === "resolve:keep-both"
                ? "keep-both"
                : undefined,
        });
      }),
    );
  }

  /** Check a mark's shape, its text and where it claims to come from. */
  function acceptedMark(
    db: BrainDb,
    request: MarkRequest,
    actor: string,
  ): { ok: true; mark: MarkInput } | { ok: false; result: MarkResult } {
    const refuse = (why: MarkRefusal, note: string, report: RedactionReport | null = null) => {
      audit(db, actor, "feedback.refused", "-", {
        why,
        ...(report === null ? {} : { counts: report.counts, uncertain: report.uncertain }),
      });
      return { ok: false as const, result: refusedMark(why, note) };
    };
    const checked = examine(MarkInput, {
      entryId: request.entryId,
      kind: request.kind,
      ...(request.severity === undefined ? {} : { severity: request.severity }),
      ...(request.reason === undefined ? {} : { reason: request.reason }),
      ...(request.sourceClass === undefined ? {} : { sourceClass: request.sourceClass }),
    });
    if (!checked.ok) {
      const why = checked.why === "secret" ? "secret" : "invalid";
      return refuse(why, `Not saved: ${checked.reason}`, checked.report);
    }
    if (!isSourceClass(checked.data.sourceClass)) {
      return refuse(
        "source",
        `Not saved: a mark must come from what you did or saw yourself, or from what the user said. "${checked.data.sourceClass}" content that was only read cannot mark an entry.`,
      );
    }
    return { ok: true, mark: checked.data };
  }

  /** Write one mark and, for an agent's harmful or contested one, the review item it raises. */
  function applyMark(
    db: BrainDb,
    mark: MarkInput,
    entry: EntryRecord,
    by: { actor: Actor | null; projectId: string | null },
  ): MarkResult {
    const session = by.actor?.session ?? null;
    // A session cannot change the standing of an entry it proposed itself.
    const counted = by.actor === null || !proposedBy(db, entry.id, idsOf(by.actor));
    const before = standingOf(db, entry);
    // Praise for an entry that is under a harm report is not applied silently.
    const contested = session !== null && counted && mark.kind === "helpful" && before.flagged;
    let event;
    try {
      event = recordFeedback(db, {
        entryId: entry.id,
        kind: mark.kind,
        severity: mark.kind === "harmful" ? (mark.severity ?? null) : null,
        reason: mark.reason ?? "",
        sessionId: session?.id ?? null,
        processSessionId: by.actor?.process ?? null,
        projectId: by.projectId,
        source: session === null ? "owner" : "agent",
        origin: "mark",
        status: contested ? "pending-review" : "applied",
        counted,
      });
    } catch (err) {
      if (!(err instanceof AlreadyMarkedError)) throw err;
      audit(db, "agent", "feedback.refused", entry.id, { why: "already-marked" });
      return refusedMark(
        "already-marked",
        `This session has already marked ${entry.id}. One mark per entry per session.`,
      );
    }

    let reviewItemId: number | null = null;
    if (session !== null && (mark.kind === "harmful" || contested)) {
      const base = {
        // The item belongs to whoever owns the entry: its project, or nobody for the instance
        // and domain rungs.
        projectId: entry.projectId,
        feedbackId: event.id,
        entryId: entry.id,
        raisedSessionId: session.id,
        raisedProcessId: by.actor?.process ?? null,
      };
      // A critical constraint, a decision and a bedrock fact are never retired by feedback:
      // harm reported against one goes straight to the owner.
      const guarded = entry.critical || neverDecays(entry);
      reviewItemId = contested
        ? openItem(db, { ...base, kind: "mark", reason: "contested-helpful" })
        : guarded
          ? openItem(db, {
              ...base,
              kind: "flag",
              reason: "protected-entry",
              escalation: "born-flag",
            })
          : openItem(db, { ...base, kind: "mark", reason: "harmful-mark" });
    }

    const standing = standingOf(db, entry);
    const outcome = !counted ? "not-counted" : contested ? "pending-review" : "applied";
    const note = !counted
      ? `Recorded, but not counted: this session proposed ${entry.id}, and a session cannot change the standing of its own entry.`
      : contested
        ? `Recorded. ${entry.id} is under review after a harm report, so a reviewer decides whether this counts.`
        : mark.kind === "helpful"
          ? `Counted as a confirmation of ${entry.id}.`
          : session === null
            ? `Recorded against ${entry.id}. To take it out of use, archive it or approve a pitfall.`
            : standing.suppressed
              ? `Recorded. ${entry.id} is out of automatic context packs until the reports against it are reviewed.`
              : `Recorded against ${entry.id} and queued for review. The entry stays in use, marked as reported, until that is settled.`;
    return { outcome, feedbackId: event.id, reviewItemId, standing, note };
  }

  function confidenceNow(db: BrainDb, entry: EntryRecord): number {
    const now = db.now();
    const effective = effectiveFor(db, [entry], standingFor(db, [entry], now), now);
    return effective.get(entry.id)?.confidence ?? 0;
  }

  function refusedSignal(
    db: BrainDb,
    actor: string,
    entryId: string,
    why: string,
    note: string,
    confidence = 0,
  ): SignalResult {
    audit(db, actor, "signal.refused", entryId, { why });
    return { outcome: "refused", confidence, note };
  }

  const BEDROCK_NOTE =
    "Not saved: a bedrock fact is not moved by signals. If it is wrong, tell the user and propose a revision.";

  function presentedGrant(db: BrainDb): GrantInfo | null {
    return resolveGrant(db, ctx.env[GRANT_ENV]);
  }

  /**
   * May a reviewing agent started in `here`, holding `grant`, be shown this item and assess it?
   * Three things must hold: the item is in reach of that folder (its own project, or the
   * instance and domain rungs it reads); nothing in it was written inside a private project
   * other than this one; and the grant covers the project that owns it. Instance and domain
   * items belong to no project, so only a grant for every project reaches them.
   */
  function inReach(
    db: BrainDb,
    item: ReviewItemRow,
    here: ProjectRecord | null,
    grant: GrantInfo,
  ): boolean {
    let owner: string | null = item.projectId;
    if (item.proposalId !== null) {
      const view = getProposal(db, item.proposalId);
      if (view === null || !visibleFrom(db, view, here)) return false;
      owner = projectOfScope(view.scope, view.scopeKey);
    }
    if (item.entryId !== null) {
      const entry = getEntry(db, item.entryId);
      if (entry === null) return false;
      if (!entryInReach(entry, here)) return false;
      if (item.proposalId === null) owner = entry.projectId;
    }
    if (item.proposalId === null && item.entryId === null && item.projectId !== here?.id) {
      return false;
    }
    // A mark carries a reason written in the project it was made from.
    const madeIn =
      item.feedbackId === null ? null : (getFeedback(db, item.feedbackId)?.projectId ?? null);
    if (
      madeIn !== null &&
      madeIn !== here?.id &&
      getProject(db, madeIn)?.visibility === "private"
    ) {
      return false;
    }
    return owner === null ? grant.projectId === null : grantCovers(db, grant, owner);
  }

  return {
    submitProposal(request) {
      ctx.requireEnabled();
      return ctx.write((db) => {
        const check = accepted(db, withDefaults(request.input, request.defaults), "agent");
        if (!check.ok) return check.result;
        if (check.input.kind === "import-edit") {
          auditRefusal(db, "agent", "invalid");
          return refusedIntake(
            "invalid",
            "Not saved: an import edit comes only from `brain import`.",
          );
        }
        return withTransaction(db, () => {
          const actor = actorOf(db, request);
          if (actor === null) {
            return refusedIntake(
              "invalid",
              "Not saved: the host did not say which session this is.",
            );
          }
          const here = projectForPath(db, request.cwd);
          // A folder the agent names is never where a write goes. Naming one inside a different
          // project is an attempt to write across projects, unless the proposal is for the
          // instance, which belongs to no project.
          const claimed = request.claimedCwd?.trim() ?? "";
          const elsewhere = claimed === "" ? null : projectForPath(db, claimed);
          const forInstance =
            check.input.kind === "new-entry" && check.input.entry.scope === "instance";
          if (elsewhere !== null && elsewhere.id !== here?.id && !forInstance) {
            auditRefusal(db, "agent", "scope");
            return refusedIntake(
              "scope",
              "Not saved: this session was started in a different project than the folder named. Nothing is written across projects.",
            );
          }
          // A host that cannot show who typed anything gets nothing stored as stated.
          // The same holds for a decision lifted from such a host's session record.
          const unproven =
            check.sourceClass === "stated" &&
            (!provesOwnerWords(request.channel?.host) || fromUnprovenRecord(db, check.input));
          const result = intake(db, {
            input: check.input,
            session: actor.session,
            process: actor.process,
            here,
            origin: "agent",
            sourceClass: unproven ? "observed" : check.sourceClass,
          });
          return unproven && "note" in result
            ? { ...result, note: `${result.note} ${STORED_AS_OBSERVED}` }
            : result;
        });
      });
    },

    getConstraints(request) {
      ctx.requireEnabled();
      const base = {
        task: request.task,
        role: request.role,
        area: request.area,
        lookup: request.project,
        limits: ctx.limits,
        sessionId: ownSessionId(request),
        only: ["constraint"] as const,
        ...capabilityFor(request.channel),
      };
      return ctx.readPack(
        (db) =>
          ctx.withContinuation(
            request,
            resolveContext(db, { ...base, cwd: ctx.sessionCwd(db, request) }),
            base.only,
          ),
        () => packWithoutStore({ ...base, cwd: request.cwd }),
      );
    },

    markEntry(request) {
      ctx.requireEnabled();
      return ctx.write((db) => {
        const check = acceptedMark(db, request, "agent");
        if (!check.ok) return check.result;
        const mark = check.mark;
        return withTransaction(db, () => {
          const refuse = (why: MarkRefusal, note: string): MarkResult => {
            audit(db, "agent", "feedback.refused", mark.entryId, { why });
            return refusedMark(why, note);
          };
          const actor = actorOf(db, request);
          if (actor === null) {
            return refuse("invalid", "Not saved: the host did not say which session this is.");
          }
          const session = actor.session;
          const entry = getEntry(db, mark.entryId);
          if (entry === null) throw new NotFoundError(`Entry ${mark.entryId}`);
          // Only the host-reported folder says where this session is. A private project's
          // entry is not even acknowledged from outside it.
          ctx.assertReadable(db, request.cwd, entry.projectId);
          const here = projectForPath(db, request.cwd);
          const claimed = request.claimedCwd?.trim() ?? "";
          const elsewhere = claimed === "" ? null : projectForPath(db, claimed);
          const inScope = entryInReach(entry, here);
          const crossClaim =
            elsewhere !== null && elsewhere.id !== here?.id && entry.scope !== "instance";
          if (!inScope || crossClaim) {
            return refuse(
              "scope",
              "Not saved: that entry belongs to a different project than the one this session was started in. Feedback never crosses projects.",
            );
          }
          if (entry.state !== "active") {
            return refuse("invalid", `Not saved: ${entry.id} is ${entry.state}.`);
          }
          if (marksToday(db, session.id) >= DAILY_CAP.mark) {
            return refuse("cap", "This session has reached its daily limit of marks.");
          }
          return applyMark(db, mark, entry, { actor, projectId: here?.id ?? null });
        });
      });
    },

    verifyFinding(request) {
      ctx.requireEnabled();
      return ctx.write((db) => {
        const actor = actorOf(db, request);
        return fileVerification(db, {
          proposalId: request.proposalId,
          evidence: request.evidence,
          source: "agent",
          sessionId: actor?.session.id ?? null,
          ids: actor === null ? [] : idsOf(actor),
          projectId: projectForPath(db, request.cwd)?.id ?? null,
        });
      });
    },

    ownerVerifyFinding(request, via) {
      ctx.requireEnabled();
      return ctx.write((db) =>
        viaOwner(db, via, () =>
          fileVerification(db, {
            proposalId: request.proposalId,
            evidence: request.evidence,
            source: "owner",
            sessionId: null,
          }),
        ),
      );
    },

    board(request) {
      ctx.requireEnabled();
      return ctx.read(
        (db) =>
          noticesFor(db, projectForPath(db, ctx.sessionCwd(db, request)), null, [], BOARD_PAGE),
        () => [],
      );
    },

    reportSkillOutcome(request) {
      ctx.requireEnabled();
      return ctx.write((db) =>
        withTransaction(db, () => {
          const refuse = (note: string): SkillReport => refusedSkill(db, "agent", note);
          if (!isSourceClass(request.sourceClass ?? "observed")) {
            return refuse(
              "a report must come from what you did or saw yourself, or from what the user said.",
            );
          }
          const actor = actorOf(db, request);
          if (actor === null) return refuse("the host did not say which session this is.");
          const entry = getEntry(db, request.entryId);
          if (entry === null) throw new NotFoundError(`Entry ${request.entryId}`);
          ctx.assertReadable(db, request.cwd, entry.projectId);
          const here = projectForPath(db, request.cwd);
          if (!entryInReach(entry, here)) {
            return refuse("that skill belongs to a different project than this session's.");
          }
          return fileOutcome(db, entry, request, {
            source: "agent",
            sessionId: actor.session.id,
            projectId: here?.id ?? null,
            counted: !proposedBy(db, entry.id, idsOf(actor)),
          });
        }),
      );
    },

    ownerSkillOutcome(request) {
      ctx.requireEnabled();
      return ctx.write((db) =>
        withTransaction(db, () => {
          const entry = getEntry(db, request.entryId);
          if (entry === null) throw new NotFoundError(`Entry ${request.entryId}`);
          return fileOutcome(db, entry, request, {
            source: "owner",
            sessionId: null,
            projectId: entry.projectId,
            counted: true,
          });
        }),
      );
    },

    ownerSkillNote(request) {
      ctx.requireEnabled();
      return ctx.write((db) => {
        const entry = getEntry(db, request.entryId);
        if (entry === null || entry.type !== "skill") {
          throw new NotFoundError(`Skill ${request.entryId}`);
        }
        setSkillNote(db, entry.id, request.note);
        return skillRecordOf(db, entry);
      });
    },

    reportSignal(request) {
      ctx.requireEnabled();
      return ctx.write((db) => {
        const checked = SignalInput.safeParse({
          entryId: request.entryId,
          signal: request.signal,
          ...(request.sourceClass === undefined ? {} : { sourceClass: request.sourceClass }),
        });
        if (!checked.success) {
          return refusedSignal(
            db,
            "agent",
            "-",
            "invalid",
            `Not saved: a signal is one of ${AGENT_SIGNALS.join(", ")}, about one entry id.`,
          );
        }
        const { entryId, signal, sourceClass: from } = checked.data;
        return withTransaction(db, () => {
          const refuse = (why: string, note: string, confidence = 0): SignalResult =>
            refusedSignal(db, "agent", entryId, why, note, confidence);
          const actor = actorOf(db, request);
          if (actor === null) {
            return refuse("invalid", "Not saved: the host did not say which session this is.");
          }
          const entry = getEntry(db, entryId);
          if (entry === null) throw new NotFoundError(`Entry ${entryId}`);
          ctx.assertReadable(db, request.cwd, entry.projectId);
          const here = projectForPath(db, request.cwd);
          const claimed = request.claimedCwd?.trim() ?? "";
          const elsewhere = claimed === "" ? null : projectForPath(db, claimed);
          const crossClaim =
            elsewhere !== null && elsewhere.id !== here?.id && entry.scope !== "instance";
          if (!entryInReach(entry, here) || crossClaim) {
            return refuse(
              "scope",
              "Not saved: that entry belongs to a different project than the one this session was started in. Signals never cross projects.",
            );
          }
          const now = confidenceNow(db, entry);
          if (!isSourceClass(from)) {
            return refuse(
              "source",
              `Not saved: a signal must come from what you saw yourself, or from what the user said. "${from}" content that was only read cannot move an entry.`,
              now,
            );
          }
          if (entry.state !== "active") {
            return refuse("invalid", `Not saved: ${entry.id} is ${entry.state}.`, now);
          }
          if (entry.stability === "bedrock") return refuse("bedrock", BEDROCK_NOTE, now);
          if (proposedBy(db, entry.id, idsOf(actor))) {
            return refuse(
              "own-entry",
              `Not saved: this session proposed ${entry.id}, and a session cannot move the trust of its own entry.`,
              now,
            );
          }
          if (hasSignalled(db, entry.id, idsOf(actor))) {
            return refuse(
              "already",
              `Not saved: this session has already sent a signal about ${entry.id}.`,
              now,
            );
          }
          const since = new Date(db.now().getTime() - DAY_MS).toISOString();
          if (signalsSince(db, actor.session.id, since) >= DAILY_CAP.signal) {
            return refuse("cap", "This session has reached its daily limit of signals.", now);
          }
          recordSignal(db, {
            entryId: entry.id,
            signal,
            sessionId: actor.session.id,
            projectId: here?.id ?? null,
          });
          return {
            outcome: "recorded",
            confidence: confidenceNow(db, entry),
            note: `Recorded for ${entry.id}. Its text is unchanged.`,
          };
        });
      });
    },

    ownerSignal(request, via) {
      const entryId = request.entryId.trim();
      return ctx.write((db) =>
        viaOwner(db, via, () =>
          withTransaction(db, () => {
            const entry = getEntry(db, entryId);
            if (entry === null) throw new NotFoundError(`Entry ${entryId}`);
            const now = confidenceNow(db, entry);
            if (entry.state !== "active") {
              const note = `Not saved: ${entry.id} is ${entry.state}.`;
              return refusedSignal(db, "owner", entry.id, "invalid", note, now);
            }
            if (entry.stability === "bedrock") {
              return refusedSignal(db, "owner", entry.id, "bedrock", BEDROCK_NOTE, now);
            }
            recordSignal(db, {
              entryId: entry.id,
              signal: request.signal,
              sessionId: null,
              projectId: null,
            });
            // The owner restating an entry the learning pass wrote, at a terminal, is what makes it
            // confirmed. Nothing an agent sends does.
            if (request.signal === "approved-at-review" && confirmLearnWrites(db, entry.id) > 0) {
              audit(db, "owner", "learn.confirmed", entry.id);
            }
            return {
              outcome: "recorded" as const,
              confidence: confidenceNow(db, entry),
              note: `Recorded for ${entry.id}. Its text is unchanged.`,
            };
          }),
        ),
      );
    },

    withdrawProposal(request) {
      ctx.requireEnabled();
      return ctx.write((db) =>
        withTransaction(db, () => {
          const actor = actorOf(db, request);
          const view = getProposal(db, request.id);
          if (view === null) throw new NotFoundError(`Proposal ${String(request.id)}`);
          if (actor === null || !isOwn(actor, view.sessionId, view.processSessionId)) {
            return refusedDecision(
              "not-yours",
              "Only the session that made a proposal can withdraw it.",
            );
          }
          return decide(db, request.id, "withdraw", {
            decidedBy: "proposer",
            sessionId: actor.session.id,
          });
        }),
      );
    },

    approveProposal(request) {
      return chatDecision(request, request.id, "approve", undefined);
    },

    rejectProposal(request) {
      return chatDecision(request, request.id, "reject", request.reason);
    },

    resolveConflict(request) {
      return chatDecision(request, request.id, `resolve:${request.outcome}`, request.reason);
    },

    agentDecide(request) {
      ctx.requireEnabled();
      const reasoning = examine(Reasoning, request.reasoning ?? "Decided under an approver grant.");
      if (!reasoning.ok) return refusedDecision("invalid", `Not saved: ${reasoning.reason}`);
      return ctx.write((db) =>
        withTransaction(db, () => {
          const subject = `p${String(request.id)}`;
          const grant = presentedGrant(db);
          if (grant?.role !== "approver") {
            audit(db, "agent", "decision.refused", subject, { why: "no-grant" });
            return refusedDecision(
              "no-grant",
              "Not done: deciding a proposal needs an approver grant from the owner, or the owner at a terminal.",
            );
          }
          const view = getProposal(db, request.id);
          if (view === null) throw new NotFoundError(`Proposal ${String(request.id)}`);
          const owner = projectOfScope(view.scope, view.scopeKey);
          if (owner !== null && !grantCovers(db, grant, owner)) {
            audit(db, "agent", "decision.refused", subject, { why: "no-grant", grant: grant.name });
            return refusedDecision(
              "no-grant",
              `Not done: the grant "${grant.name}" does not cover that project.`,
            );
          }
          if (view.status !== "open") {
            return refusedDecision(
              "not-open",
              `Proposal ${String(request.id)} is already ${view.status}.`,
            );
          }
          // Fail closed: a caller whose session cannot be told is treated as the proposer.
          // A match on the adopted host session or on the server process both count, so a
          // change in which host session the server adopted does not open a way round.
          const actor = actorOf(db, request);
          if (actor === null || isOwn(actor, view.sessionId, view.processSessionId)) {
            audit(db, "agent", "decision.refused", subject, {
              why: "own-session",
              grant: grant.name,
            });
            return refusedDecision(
              "own-session",
              actor === null
                ? "Not done: it cannot be told which session is asking, so it is treated as the proposer's own."
                : "Not done: an approver never decides its own session's proposal.",
            );
          }
          const session = actor.session;
          const beyond = needsOwner(db, view);
          if (beyond !== null) {
            const flagged = openItemsOfProposal(db, view.id).some((item) => item.kind === "flag");
            if (!flagged) {
              openItem(db, {
                kind: "flag",
                reason: "needs-owner",
                projectId: view.projectId,
                proposalId: view.id,
                entryId: view.targetEntryId,
                raisedSessionId: session.id,
                raisedProcessId: actor.process,
                escalation: "approver",
              });
            }
            audit(db, "agent", "decision.escalated", subject, { grant: grant.name });
            return refusedDecision(
              "needs-owner",
              `Not done: this is ${beyond}, which only the owner decides. It has been flagged for the owner.`,
            );
          }
          return decide(db, request.id, request.action, {
            decidedBy: "approver-agent",
            sessionId: session.id,
            grant: grant.name,
            reason: reasoning.data,
          });
        }),
      );
    },

    currentGrant() {
      try {
        ctx.requireEnabled();
        return ctx.read(
          (db) => presentedGrant(db),
          () => null,
        );
      } catch {
        return null;
      }
    },

    prepareChatDecision(request) {
      try {
        ctx.requireEnabled();
        const tool = TOOL_ACTIONS.find((t) => request.toolName.endsWith(t.suffix));
        if (tool === undefined) return null;
        const input =
          typeof request.toolInput === "object" && request.toolInput !== null
            ? (request.toolInput as Record<string, unknown>)
            : {};
        const rawId = input["id"];
        const id =
          typeof rawId === "number"
            ? rawId
            : typeof rawId === "string"
              ? Number(rawId)
              : Number.NaN;
        if (!Number.isInteger(id) || id <= 0) return null;
        let action: DecisionAction = tool.action === "approve" ? "approve" : "reject";
        if (tool.action === "resolve") {
          const outcome = input["outcome"];
          if (outcome !== "supersede" && outcome !== "keep-both" && outcome !== "reject")
            return null;
          action = `resolve:${outcome}`;
        }
        return ctx.read(
          (db) => {
            const view = getProposal(db, id);
            const here = projectForPath(db, request.cwd);
            if (view === null || view.status !== "open" || !visibleFrom(db, view, here))
              return null;
            // A prompt is only as good as the person answering it. From a subagent, or in a
            // mode where the host may not ask, the call is sent to the command line instead.
            if (request.agentType !== undefined || !ASK_MODES.has(request.permissionMode ?? "")) {
              return {
                decision: "deny" as const,
                reason: chatDenyText(tool.action, id, request.agentType, request.permissionMode),
              };
            }
            const conflict = openItemsOfProposal(db, id).some((item) => item.reason === "conflict");
            if (tool.action === "resolve" && !conflict) return null;
            // Only ordinary knowledge is decided in chat; the rest is refused before any
            // prompt, so the person is not asked about something the tool would turn down.
            const beyond = needsOwner(db, view);
            if (beyond !== null) {
              return {
                decision: "deny" as const,
                reason: `Project Brain: ${terminalOnly(id, beyond)}`,
              };
            }
            const reason = renderDecisionPrompt(promptView(db, view), action);
            issueTicket(db, {
              proposalId: id,
              action: tool.action,
              projectId: here?.id ?? null,
              contentHash: sha256(reason),
              host: request.host,
              hostSessionId: request.hostSessionId,
            });
            return { decision: "ask" as const, reason };
          },
          () => null,
        );
      } catch {
        return null;
      }
    },

    ownerDecide(request, via) {
      const reason =
        request.reason === undefined ? undefined : persistable(request.reason, "refuse").value;
      if (reason !== undefined) Reason.parse(reason);
      if (request.confidence !== undefined)
        z.number().int().min(1).max(5).parse(request.confidence);
      if (request.entryId !== undefined) Id.parse(request.entryId);
      return ctx.write((db) =>
        viaOwner(db, via, () =>
          decide(db, request.id, request.action, {
            decidedBy: "owner-cli",
            sessionId: null,
            reason,
            confidence: request.confidence,
            entryId: request.entryId,
            onConflict: request.onConflict,
            block: request.block,
          }),
        ),
      );
    },

    ownerUndo(id, via) {
      return ctx.write((db) => viaOwner(db, via, () => undoApproval(db, id, "owner-cli")));
    },

    ownerReveal(request) {
      // Like every owner operation, this works with the kill switch on.
      return ctx.write((db) =>
        withTransaction(db, () => {
          const entry = getEntry(db, request.id);
          if (entry === null || isForgotten(db, request.id, entry)) {
            throw new NotFoundError(`Entry ${request.id}`);
          }
          audit(db, "owner-ui", "entry.revealed", entry.id, { id: entry.id });
          return { text: entry.text, triggers: entry.triggers };
        }),
      );
    },

    ownerMark(request, via) {
      // Like every owner operation, this works with the kill switch on: the switch stops what
      // agents and hooks do, not the owner's own housekeeping.
      return ctx.write((db) =>
        viaOwner(db, via, () => {
          const check = acceptedMark(db, request, "owner-cli");
          if (!check.ok) return check.result;
          return withTransaction(db, () => {
            const entry = getEntry(db, check.mark.entryId);
            if (entry === null) throw new NotFoundError(`Entry ${check.mark.entryId}`);
            if (entry.state !== "active") {
              return refusedMark("invalid", `Not saved: ${entry.id} is ${entry.state}.`);
            }
            return applyMark(db, check.mark, entry, { actor: null, projectId: null });
          });
        }),
      );
    },

    ownerCloseItem(request, via) {
      let reason: string | undefined;
      if (request.reason !== undefined) {
        reason = Reasoning.parse(persistable(request.reason, "refuse").value);
      }
      ctx.write((db) => {
        viaOwner(db, via, () => {
          withTransaction(db, () => {
            const item = getItemRow(db, request.id);
            if (item === null) throw new NotFoundError(`Review item ${String(request.id)}`);
            const checkFlag = isCheckFlag(item);
            if (item.feedbackId === null && !checkFlag) {
              throw new Error(
                `Review item ${String(request.id)} waits on a proposal. Decide it with "brain approve" or "brain reject".`,
              );
            }
            const outcome = MARK_OUTCOMES.find((o) => o === request.outcome);
            if (outcome === undefined) {
              throw new Error(
                `An item a mark raised closes as one of: ${MARK_OUTCOMES.join(", ")}.`,
              );
            }
            if (item.state === "closed") return;
            if (reason !== undefined) {
              recordOwnerAssessment(
                db,
                item.id,
                outcome === "rejected" ? "reject" : "confirm",
                reason,
              );
            }
            // A failed check raised no mark: closing the item is all there is to do.
            if (checkFlag) {
              closeItem(db, item.id, outcome, "owner-cli");
              return;
            }
            // `rejected` strikes the mark out; the others let praise that was held back count,
            // unless the entry was retired. A probable restatement takes its proposal with it.
            settleMarkItem(db, item.id, outcome, "owner-cli");
          });
        });
      });
    },

    ownerItem(id) {
      const missing = (): never => {
        throw new NotFoundError(`Review item ${String(id)}`);
      };
      return ctx.read((db) => getItem(db, id) ?? missing(), missing);
    },

    describeItem(id) {
      const missing = (): never => {
        throw new NotFoundError(`Review item ${String(id)}`);
      };
      return ctx.read((db) => {
        const detail = getItem(db, id) ?? missing();
        const block = itemBlock(detail);
        if (detail.proposal === null) return block;
        const action = detail.reason === "conflict" ? "resolve:supersede" : "approve";
        return `${block}\n${renderDecisionPrompt(promptView(db, detail.proposal), action)}`;
      }, missing);
    },

    listReviewQueue(request) {
      ctx.requireEnabled();
      return ctx.read(
        (db) => {
          const grant = presentedGrant(db);
          if (grant === null) throw new GrantRequiredError();
          // Only the host-reported folder says where a reviewing agent is.
          const here = projectForPath(db, request.cwd);
          return listQueue(db, {
            for: "review-agent",
            ...(request.kind === undefined ? {} : { kind: request.kind }),
            limit: Math.min(20, Math.max(1, Math.trunc(request.limit ?? 20))),
            only: (item) => inReach(db, item, here, grant),
          }).map((summary) => {
            const entry = summary.entryId === null ? null : getEntry(db, summary.entryId);
            return {
              ...summary,
              // Sensitive text is not quoted in a list; everything else is shown as one line.
              headline:
                entry?.sensitive === true
                  ? `${summary.reason} on ${inline(entry.id)}`
                  : inline(summary.headline),
            };
          });
        },
        () => {
          throw new GrantRequiredError();
        },
      );
    },

    getReviewItem(request) {
      ctx.requireEnabled();
      const missing = (): never => {
        throw new NotFoundError(`Review item ${String(request.id)}`);
      };
      return ctx.read((db) => {
        const grant = presentedGrant(db);
        if (grant === null) throw new GrantRequiredError();
        const item = getItemRow(db, request.id);
        // An item out of reach is not acknowledged at all.
        if (item === null || !inReach(db, item, projectForPath(db, request.cwd), grant)) {
          return missing();
        }
        return boundedItem(getItem(db, request.id) ?? missing());
      }, missing);
    },

    assessItem(request) {
      ctx.requireEnabled();
      const checked = examine(AssessInput, {
        itemId: request.itemId,
        verdict: request.verdict,
        reasoning: request.reasoning,
      });
      return ctx.write((db) =>
        withTransaction(db, () => {
          const subject = `r${String(request.itemId)}`;
          const refuse = (why: AssessRefusal, note: string): AssessResult => {
            audit(db, "agent", "review.refused", subject, {
              why,
              ...(checked.ok || checked.report === null
                ? {}
                : { counts: checked.report.counts, uncertain: checked.report.uncertain }),
            });
            return refusedAssessment(why, note);
          };
          const grant = presentedGrant(db);
          if (grant === null) {
            return refuse(
              "no-grant",
              "Not done: assessing a review item needs a reviewer or approver grant from the owner.",
            );
          }
          if (!checked.ok) {
            return refuse(
              checked.why === "secret" ? "secret" : "invalid",
              `Not saved: ${checked.reason}`,
            );
          }
          // Fail closed: a caller whose session cannot be told may have raised the item itself.
          const actor = actorOf(db, request);
          if (actor === null) {
            return refuse(
              "own-session",
              "Not done: it cannot be told which session is asking, so the item may be its own.",
            );
          }
          const session = actor.session;
          const item = getItemRow(db, checked.data.itemId);
          if (item === null || !inReach(db, item, projectForPath(db, request.cwd), grant)) {
            throw new NotFoundError(`Review item ${String(checked.data.itemId)}`);
          }
          // Separation of duties: nobody reviews what they raised, said or proposed themselves.
          const proposal = item.proposalId === null ? null : getProposal(db, item.proposalId);
          const mark = item.feedbackId === null ? null : getFeedback(db, item.feedbackId);
          const entryId = item.entryId ?? proposal?.targetEntryId ?? null;
          // Each identity is checked: the adopted host session and the server process.
          const own =
            isOwn(
              actor,
              item.raisedSessionId,
              item.raisedProcessId,
              proposal?.sessionId,
              proposal?.processSessionId,
              mark?.sessionId,
              mark?.processSessionId,
            ) ||
            (entryId !== null && proposedBy(db, entryId, idsOf(actor)));
          if (own) {
            return refuse(
              "own-session",
              "Not done: this item, its mark or the entry it concerns came from your own session. A different session reviews it.",
            );
          }
          if (assessmentsToday(db, session.id) >= DAILY_CAP.assessment) {
            return refuse("cap", "This session has reached its daily limit of assessments.");
          }
          const result = assess(db, checked.data, {
            assessor: "review-agent",
            sessionId: session.id,
            processId: actor.process,
          });
          if (result.outcome === "refused") {
            audit(db, "agent", "review.refused", subject, { why: result.why ?? "not-assessable" });
          }
          return result;
        }),
      );
    },

    why(id, from) {
      const missing = (): never => {
        throw new NotFoundError(`Entry or proposal ${id}`);
      };
      return ctx.read((db) => {
        const report = whyOf(db, id);
        if (from !== undefined) {
          // Not known to be the owner: a private project's content stays inside it.
          ctx.assertReadable(db, from.cwd, report.entry?.projectId ?? null);
          if (report.proposal !== null) {
            const view = report.proposal;
            ctx.assertReadable(db, from.cwd, view.projectId);
            ctx.assertReadable(db, from.cwd, projectOfScope(view.scope, view.scopeKey));
          }
        }
        return report;
      }, missing);
    },

    addDependency(request) {
      const entryId = request.entryId.trim();
      const onId = request.onId.trim();
      ctx.write((db) => {
        addDependency(db, entryId, onId);
      });
      return { entryId, on: onId };
    },

    openDispute(request, via) {
      const first = request.first.trim();
      const second = request.second.trim();
      ctx.write((db) => {
        viaOwner(db, via, () => openDispute(db, first, second));
      });
      return { disputed: [first, second] };
    },

    settleDispute(request, via) {
      const winner = request.winner.trim();
      const loser = request.loser.trim();
      ctx.write((db) => {
        viaOwner(db, via, () => {
          settle(db, winner, loser, "owner-cli");
        });
      });
      return { winner, replaced: loser };
    },

    archiveEntry(request, via) {
      return ctx.write((db) =>
        viaOwner(db, via, () =>
          withTransaction(db, () => {
            const entry = getEntry(db, request.id.trim());
            if (entry === null) throw new NotFoundError(`Entry ${request.id}`);
            if (entry.state !== "active") {
              throw new Error(
                `Entry ${entry.id} is ${entry.state}. Only an active entry can be archived.`,
              );
            }
            archiveStored(db, entry.id, "owner-cli");
            const closedItems = retireItemsOfEntry(db, entry.id, "owner-cli");
            const blocked = request.block === true;
            if (blocked) {
              addBlock(
                db,
                {
                  text: entry.text,
                  scope: entry.scope,
                  scopeKey: entry.scopeKey,
                  reason: "archived-entry",
                  entryId: entry.id,
                },
                "owner-cli",
              );
            }
            return { entryId: entry.id, closedItems, blocked };
          }),
        ),
      );
    },

    forgetEntry(request) {
      const category = FORGET_CATEGORIES.find((c) => c === (request.category ?? "privacy"));
      if (category === undefined) {
        throw new Error(`The category is one of: ${FORGET_CATEGORIES.join(", ")}.`);
      }
      return ctx.write((db, storeDir) => {
        const report = withTransaction(db, (): ForgetReport => {
          const entry = getEntry(db, request.id.trim());
          if (entry === null) throw new NotFoundError(`Entry ${request.id}`);
          if (entry.state === "deleted") throw new Error(`Entry ${entry.id} is already deleted.`);
          // Every wording the entry ever had, while it can still be read.
          const texts = [
            ...new Set(
              revisionHistory(db, entry.id)
                .map((r) => r.text)
                .filter((t) => t.trim() !== ""),
            ),
          ];
          // The block is written first, from the text, and holds hashes only.
          for (const wording of texts) {
            addBlock(
              db,
              {
                text: wording,
                scope: "everywhere",
                scopeKey: "",
                reason: "forgotten-entry",
                entryId: entry.id,
              },
              "owner-cli",
            );
          }
          const marks = (n: number): string => Array.from({ length: n }, () => "?").join(", ");
          const hashes = texts.map(contentHash);
          const sameWords =
            hashes.length === 0
              ? []
              : db.sqlite
                  .prepare(
                    `SELECT id FROM proposal WHERE content_hash IN (${marks(hashes.length)})`,
                  )
                  .all(...hashes)
                  .map((r) => intColumn(r, "id"));
          const tied = db.sqlite
            .prepare("SELECT id FROM proposal WHERE target_entry_id = ? OR result_entry_id = ?")
            .all(entry.id, entry.id)
            .map((r) => intColumn(r, "id"));
          // A waiting proposal that changes the entry, or says the same thing, has nothing
          // left to decide. It is turned down; the block above already covers its text.
          for (const id of new Set([...tied, ...sameWords])) {
            if (getProposal(db, id)?.status !== "open") continue;
            decide(db, id, "reject", { decidedBy: "owner-cli", sessionId: null, block: false });
          }
          retireItemsOfEntry(db, entry.id, "owner-cli");
          const sameText =
            texts.length === 0
              ? []
              : db.sqlite
                  .prepare(
                    `SELECT DISTINCT entry_id FROM entry_revision
                     WHERE entry_id <> ? AND text IN (${marks(texts.length)}) ORDER BY entry_id`,
                  )
                  .all(entry.id, ...texts)
                  .map((r) => textColumn(r, "entry_id"));
          const names = (body: string): boolean =>
            body.split(/[^A-Za-z0-9._-]+/).includes(entry.id);
          const sessionRecords = db.sqlite
            .prepare("SELECT id, body FROM session_record ORDER BY created_at, id")
            .all()
            .filter((r) => names(textColumn(r, "body")))
            .map((r) => textColumn(r, "id"));
          privacyDelete(db, entry.id, "owner", category, sameWords);
          // Recent-activity notes are short-lived, but one may quote the text or name the
          // entry. Such a note is emptied; the row stays only so the session's count is right.
          const flat = (value: string): string => value.toLowerCase().replace(/\s+/g, " ").trim();
          const wordings = texts.map(flat).filter((t) => t !== "");
          const quotes = (value: string): boolean =>
            names(value) || wordings.some((wording) => flat(value).includes(wording));
          const notes = db.sqlite
            .prepare("SELECT id, topic, asked, result_pointer FROM activity_note")
            .all()
            .filter((r) =>
              ["topic", "asked", "result_pointer"].some((key) => quotes(textColumn(r, key))),
            )
            .map((r) => intColumn(r, "id"));
          for (const id of notes) {
            db.sqlite
              .prepare(
                "UPDATE activity_note SET topic = '', asked = '', result_pointer = '' WHERE id = ?",
              )
              .run(id);
          }
          const backups = fs
            .readdirSync(storeDir)
            .filter((f) => f.startsWith(`${DB_FILENAME}.`) && f.endsWith(".bak"))
            .sort()
            .map((f) => path.join(storeDir, f));
          return {
            entryId: entry.id,
            sessionRecords,
            backups,
            sameText,
            activityNotes: notes.length,
            note: `The text is gone from the live store and blocked from being learned again.${notes.length === 0 ? "" : ` ${String(notes.length)} recent-activity note(s) that quoted it or named the entry were emptied.`} Not reached: the backup files listed, Markdown exports already written (run brain export again), archived copies of tracked documents, the session records listed (remove a session with brain session delete), checkpoints, activity notes that reworded it, and other entries holding the same text.`,
          };
        });
        // Outside the transaction: empty the write-ahead log, which still holds the old pages.
        checkpoint(db);
        return report;
      });
    },

    // backup() lives in brain-service.ts: it must copy without opening the store for writing.

    ownerQueue(filter = {}) {
      return ctx.read(
        (db) => {
          const named = filter.project?.trim() ?? "";
          if (named !== "" && getProject(db, named) === null) {
            throw new NotFoundError(`Project ${named}`);
          }
          return listQueue(db, {
            for: "owner",
            ...(named === "" ? {} : { projectId: named }),
            ...(filter.kind === undefined ? {} : { kind: filter.kind }),
            limit: filter.limit ?? OWNER_QUEUE_LIMIT,
          }).map((item) => {
            const batch = item.proposalId === null ? null : batchOfProposal(db, item.proposalId);
            return {
              ...item,
              proposal: item.proposalId === null ? null : getProposal(db, item.proposalId),
              ...(batch === null ? {} : { batch }),
            };
          });
        },
        () => [],
      );
    },

    describeProposal(id, action) {
      return ctx.read(
        (db) => {
          const view = getProposal(db, id);
          if (view === null) throw new NotFoundError(`Proposal ${String(id)}`);
          return renderDecisionPrompt(promptView(db, view), action);
        },
        () => {
          throw new NotFoundError(`Proposal ${String(id)}`);
        },
      );
    },

    promoteRecord(request) {
      return ctx.write((db) => {
        const check = accepted(
          db,
          {
            kind: "from-session-record",
            recordId: request.recordId,
            decisionIndex: request.decisionIndex,
            entry: { triggers: request.triggers },
            sourceClass: "stated",
            reason: `Promoted from session record ${request.recordId} by the owner`,
          },
          "owner-cli",
        );
        if (!check.ok) return check.result;
        const record = getSessionRecord(db, request.recordId);
        if (record === null) throw new NotFoundError(`Session record ${request.recordId}`);
        return intake(db, {
          input: check.input,
          session: null,
          here: record.info.projectId === null ? null : getProject(db, record.info.projectId),
          origin: "owner",
          sourceClass: check.sourceClass,
        });
      });
    },

    importMarkdown(file) {
      const blocks = parseExport(fs.readFileSync(file, "utf8"));
      return ctx.write((db) => {
        const result: ImportResult = { proposed: [], unchanged: 0, refused: [] };
        let unchanged = 0;
        for (const block of blocks) {
          const entry = getEntry(db, block.id);
          if (entry === null) {
            result.refused.push({
              id: block.id,
              why: "No entry has this id. An import only edits existing entries.",
            });
            continue;
          }
          // Text the export withheld cannot have been edited.
          if (block.text === null || entry.state !== "active") {
            unchanged += 1;
            continue;
          }
          const patch: Record<string, unknown> = {};
          if (block.text !== entry.text.trim()) patch["text"] = block.text;
          if (
            block.triggers !== null &&
            block.triggers.join(" | ") !== entry.triggers.join(" | ")
          ) {
            patch["triggers"] = block.triggers;
          }
          if ((block.verify ?? null) !== (entry.verify ?? null)) patch["verify"] = block.verify;
          if (Object.keys(patch).length === 0) {
            unchanged += 1;
            continue;
          }
          if (block.revision !== entry.revision) {
            result.refused.push({
              id: block.id,
              why: `The entry is at revision ${String(entry.revision)}; the file was exported at revision ${String(block.revision ?? 0)}. Export again and redo the edit.`,
            });
            continue;
          }
          const check = accepted(
            db,
            {
              kind: "import-edit",
              entryId: entry.id,
              expectedRevision: entry.revision,
              patch,
              sourceClass: "stated",
              reason: "Edited in the Markdown export by the owner",
            },
            "owner-cli",
          );
          if (!check.ok) {
            result.refused.push({
              id: block.id,
              why: check.result.outcome === "refused" ? check.result.note : "refused",
            });
            continue;
          }
          const outcome = intake(db, {
            input: check.input,
            session: null,
            here: entry.projectId === null ? null : getProject(db, entry.projectId),
            origin: "import",
            sourceClass: check.sourceClass,
          });
          if (outcome.outcome === "queued" || outcome.outcome === "conflict") {
            result.proposed.push(outcome.proposalId);
            audit(db, "owner-cli", "import.proposed", entry.id, { proposal: outcome.proposalId });
          } else {
            result.refused.push({ id: block.id, why: outcome.note });
          }
        }
        return { ...result, unchanged };
      });
    },

    createGrant(request) {
      const role = (GRANT_ROLES as readonly string[]).includes(request.role)
        ? (request.role as GrantRole)
        : null;
      if (role === null) throw new Error(`A grant's role is one of: ${GRANT_ROLES.join(", ")}.`);
      return ctx.write((db) => {
        const named = request.project?.trim() ?? "";
        const project = named === "" ? null : getProject(db, named);
        if (named !== "" && project === null) throw new NotFoundError(`Project ${named}`);
        return createGrant(db, { role, name: request.name.trim(), projectId: project?.id ?? null });
      });
    },

    listGrants() {
      return ctx.read(
        (db) => listGrants(db),
        () => [],
      );
    },

    revokeGrant(name) {
      return ctx.write((db) => revokeGrant(db, name.trim()));
    },
  };
}
