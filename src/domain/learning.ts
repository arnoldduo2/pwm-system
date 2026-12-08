import * as z from "zod/v4";
import { TUNING } from "../config/tuning.js";
import { CommandRule } from "./action.js";
import { line } from "../sessions/validate.js";
import {
  ENTRY_TYPES,
  Id,
  SCOPES,
  STABILITIES,
  type EntryRecord,
  type RevisionRecord,
  type Scope,
} from "./entry.js";

/**
 * Shapes of the learning layer: what an agent may propose, and what comes back. No storage and
 * no rules here; the rules live in `src/service/learning-ops.ts`.
 */

export const PROPOSAL_KINDS = [
  "new-entry",
  "revision",
  "supersede",
  "pitfall",
  "promotion",
  "import-edit",
] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

/** What a proposal may be sourced from: the user's own statement, or the agent's own action. */
export const SOURCE_CLASSES = ["stated", "observed"] as const;
export type SourceClass = (typeof SOURCE_CLASSES)[number];

/** What may only ever be attached as evidence. */
export const EVIDENCE_CLASSES = [
  "file",
  "web",
  "email",
  "transcript",
  "tool",
  "rag",
  "session-record",
  "artifact",
  "entry",
] as const;
export type EvidenceClass = (typeof EVIDENCE_CLASSES)[number];

/** Everything a caller may claim as the class of its content. */
export const CONTENT_CLASSES = [...SOURCE_CLASSES, ...EVIDENCE_CLASSES, "inferred"] as const;

export function isSourceClass(value: string): value is SourceClass {
  return (SOURCE_CLASSES as readonly string[]).includes(value);
}

/** A pointer and a digest only, never content. */
export const EvidenceInput = z.object({
  kind: z.enum(EVIDENCE_CLASSES),
  pointer: line(300, "A pointer"),
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type EvidenceInput = z.output<typeof EvidenceInput>;

const Triggers = z.array(line(120, "A trigger")).min(1).max(8);

/**
 * The session-end learning pass (wave 4). Deliberately narrow: no scope, critical, sensitive,
 * stability, project id or entry id. A strict object, so a field that is not here is refused
 * instead of dropped.
 */
export const LEARN_BASES = ["owner-words", "own-action", "repeated-action"] as const;
export type LearnBasis = (typeof LEARN_BASES)[number];
export const LEARN_MAX_ITEMS = 5;

export const LearnItem = z.strictObject({
  type: z.enum(["fact", "procedure"]),
  text: line(600, "The text"),
  triggers: Triggers,
  examples: z.array(line(160, "An example")).max(6).default([]),
  source: z.enum(["observed", "inferred"]),
  basis: z.enum(LEARN_BASES),
  evidence: z.array(EvidenceInput).max(6).default([]),
});
export type LearnItem = z.output<typeof LearnItem>;

export const LearnInput = z.strictObject({
  items: z.array(LearnItem).min(1).max(LEARN_MAX_ITEMS),
});
export type LearnInput = z.output<typeof LearnInput>;

/**
 * A phase-zero batch (wave 4): decisions the owner stated at the start of a project, put to the
 * owner together. Each one becomes an ordinary decision proposal; the batch only groups them.
 */
export const DECISION_BATCH_MAX = TUNING.batchMax;
export const DecisionBatchInput = z.strictObject({
  note: line(300, "The note").optional(),
  decisions: z
    .array(
      z.strictObject({
        text: line(600, "The text"),
        rationale: line(300, "The rationale"),
        effectiveFrom: z.iso.date().optional(),
        triggers: Triggers,
        examples: z.array(line(160, "An example")).max(6).optional(),
      }),
    )
    .min(1)
    .max(DECISION_BATCH_MAX),
});
export type DecisionBatchInput = z.output<typeof DecisionBatchInput>;

export interface BatchItemResult {
  readonly outcome: "queued" | "refused";
  readonly proposalId?: number;
  readonly reason?: string;
}

export interface BatchReport {
  readonly batchId: string | null;
  readonly results: readonly BatchItemResult[];
  readonly note: string;
}

export interface LearnItemResult {
  readonly outcome: "written" | "confirmed" | "queued" | "refused";
  readonly entryId?: string;
  readonly proposalId?: number;
  readonly reason?: string;
}

/** No scopeKey, source or confidence: the service derives them. */
export const ProposedEntry = z.object({
  /** Generated at approval when absent. */
  id: Id.optional(),
  type: z.enum(ENTRY_TYPES),
  scope: z.enum(SCOPES).default("project"),
  /** Scope "area": a path inside the project. */
  area: z.string().trim().max(200).optional(),
  /** Scope "domain": must be a domain of the session's project. */
  domain: Id.optional(),
  text: line(600, "The text"),
  triggers: Triggers,
  examples: z.array(line(160, "An example")).max(6).default([]),
  /** Default "drift" for a fact, else "decision". */
  stability: z.enum(STABILITIES).optional(),
  critical: z.boolean().default(false),
  sensitive: z.boolean().default(false),
  verify: line(200, "verify").nullable().default(null),
  fits: line(200, "fits").nullable().default(null),
  variantOf: Id.nullable().default(null),
  /** Only a constraint: what to do when a command it names is about to run. */
  action: CommandRule.optional(),
  /** Only a decision: the date it takes effect on, when that is not the day it is approved. */
  effectiveFrom: z.iso.date().optional(),
  /** Only a skill: where it was built. Left out, approval records the project and month. */
  origin: line(120, "origin").optional(),
});
export type ProposedEntry = z.output<typeof ProposedEntry>;

export const EntryPatchInput = z
  .object({
    text: line(600, "The text"),
    triggers: Triggers,
    examples: z.array(line(160, "An example")).max(6),
    verify: line(200, "verify").nullable(),
    fits: line(200, "fits").nullable(),
    critical: z.boolean(),
    sensitive: z.boolean(),
    /** Null removes the rule. */
    action: CommandRule.nullable(),
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0, "nothing to change");
export type EntryPatchInput = z.output<typeof EntryPatchInput>;

const Common = {
  sourceClass: z.enum(CONTENT_CLASSES),
  reason: line(300, "The reason"),
  evidence: z.array(EvidenceInput).max(5).default([]),
};
const Rev = z.number().int().positive();

export const ProposalInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("new-entry"), entry: ProposedEntry, ...Common }),
  z.object({
    kind: z.literal("revision"),
    entryId: Id,
    expectedRevision: Rev,
    patch: EntryPatchInput,
    ...Common,
  }),
  z.object({ kind: z.literal("supersede"), entryId: Id, replacement: ProposedEntry, ...Common }),
  z.object({
    kind: z.literal("pitfall"),
    entryId: Id,
    pitfall: line(400, "The pitfall"),
    instead: line(300, "instead").optional(),
    ...Common,
  }),
  z.object({
    kind: z.literal("promotion"),
    entryId: Id,
    toScope: z.enum(["domain", "instance"]),
    toDomain: Id.optional(),
    ...Common,
  }),
  z.object({
    kind: z.literal("import-edit"),
    entryId: Id,
    expectedRevision: Rev,
    patch: EntryPatchInput,
    ...Common,
  }),
  z.object({
    kind: z.literal("from-session-record"),
    recordId: z.string().regex(/^rec-[0-9a-z-]{1,60}$/),
    decisionIndex: z.number().int().min(0),
    entry: ProposedEntry.partial().extend({ triggers: Triggers }),
    ...Common,
  }),
]);
export type ProposalInput = z.output<typeof ProposalInput>;

/** What an alias tool fills in when the caller left the field out. */
export interface ProposalDefaults {
  readonly type?: (typeof ENTRY_TYPES)[number];
  readonly stability?: (typeof STABILITIES)[number];
  readonly sourceClass?: SourceClass;
}

/**
 * What is stored as a proposal's payload: the validated input with everything the service
 * derived. `entry` is the new or replacing entry; `patch` the fields a revision changes.
 */
export interface ProposalPayload {
  readonly entry?: ProposedEntry | undefined;
  readonly patch?: EntryPatchInput | undefined;
  readonly pitfall?: string | undefined;
  readonly instead?: string | undefined;
  readonly toScope?: "domain" | "instance" | undefined;
  readonly reason: string;
}

export type ProposalStatus = "open" | "approved" | "rejected" | "withdrawn";
export type ProposalOrigin = "agent" | "owner" | "session-record" | "import";
/**
 * Who settled a proposal. `owner-chat-unverified`: a person answered the host's own prompt in
 * chat. "Unverified" because that path rests on the host's hook input, which an agent with a
 * shell could forge; it is limited to ordinary knowledge for that reason.
 */
export type DecidedBy =
  "owner-cli" | "owner-chat" | "owner-chat-unverified" | "approver-agent" | "proposer" | "system";

export interface EvidenceView {
  readonly id: number;
  readonly kind: EvidenceClass;
  readonly pointer: string;
  readonly digest: string | null;
  readonly createdAt: string;
}

/** The `proposal` row in camelCase, with its payload parsed and its evidence attached. */
export interface ProposalView {
  readonly id: number;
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
  readonly processSessionId: string | null;
  readonly contentHash: string;
  readonly status: ProposalStatus;
  readonly assessment: "confirm" | "reject" | "escalate" | null;
  readonly decidedBy: DecidedBy | null;
  readonly decidedGrant: string | null;
  readonly decidedSessionId: string | null;
  readonly decidedAt: string | null;
  readonly decisionReason: string | null;
  readonly resultEntryId: string | null;
  readonly resultRevision: number | null;
  readonly undoneAt: string | null;
  readonly createdAt: string;
  readonly evidence: readonly EvidenceView[];
}

export type IntakeResult =
  | {
      readonly outcome: "queued";
      readonly proposalId: number;
      readonly reviewItemId: number;
      readonly similarTo: string | null;
      readonly note: string;
    }
  | {
      readonly outcome: "helpful-mark";
      readonly entryId: string;
      readonly feedbackId: number;
      readonly applied: boolean;
      readonly note: string;
    }
  | {
      readonly outcome: "conflict";
      readonly proposalId: number;
      readonly reviewItemId: number;
      readonly conflictsWith: string;
      readonly note: string;
    }
  /** Nothing stored. */
  | { readonly outcome: "blocked"; readonly note: string }
  | {
      readonly outcome: "refused";
      readonly why: "source" | "secret" | "transcript" | "scope" | "invalid" | "cap";
      readonly note: string;
    };

export type DecisionRefusal =
  | "not-open"
  | "stale"
  | "no-host-confirmation"
  | "conflict-needs-resolution"
  | "not-yours"
  | "not-undoable"
  | "no-grant"
  | "own-session"
  | "needs-owner"
  | "invalid";

export type DecisionResult =
  | { readonly outcome: "approved"; readonly proposalId: number; readonly entry: EntryRecord }
  | {
      readonly outcome: "rejected" | "withdrawn" | "undone";
      readonly proposalId: number;
      readonly note: string;
    }
  | { readonly outcome: "refused"; readonly why: DecisionRefusal; readonly note: string };

// --- Feedback (the calculation of standing arrives with hand-off 2) ---------------------------

export type FeedbackStatus = "applied" | "pending-review" | "rejected";

export interface FeedbackEvent {
  readonly id: number;
  readonly entryId: string;
  readonly kind: "helpful" | "harmful";
  readonly severity: number | null;
  readonly weight: number;
  readonly reason: string;
  readonly sessionId: string | null;
  /** The MCP server process that marked, beside the host session it adopted. */
  readonly processSessionId: string | null;
  readonly projectId: string | null;
  readonly source: "owner" | "agent" | "review-agent";
  readonly origin: "mark" | "restatement";
  readonly status: FeedbackStatus;
  readonly createdAt: string;
}

export interface FeedbackWrite {
  readonly entryId: string;
  readonly kind: "helpful" | "harmful";
  readonly severity: number | null;
  readonly reason: string;
  readonly sessionId: string | null;
  readonly processSessionId?: string | null | undefined;
  readonly projectId: string | null;
  readonly source: "owner" | "agent" | "review-agent";
  readonly origin: "mark" | "restatement";
  readonly status: FeedbackStatus;
  /** False: recorded with weight 0. */
  readonly counted: boolean;
}

/** What an agent or the owner says about an entry it used. */
export const MarkInput = z
  .object({
    entryId: Id,
    kind: z.enum(["helpful", "harmful"]),
    /** Required for harmful, refused for helpful. 1 is a nudge; 5 takes the entry out of packs. */
    severity: z.number().int().min(1).max(5).optional(),
    /** Required for harmful. */
    reason: line(300, "The reason").optional(),
    /** A mark sourced from content that was only read is refused. */
    sourceClass: z.enum(CONTENT_CLASSES).default("observed"),
  })
  .refine((m) => m.kind !== "harmful" || m.severity !== undefined, {
    path: ["severity"],
    message: "a harmful mark needs a severity from 1 to 5",
  })
  .refine((m) => m.kind !== "harmful" || m.reason !== undefined, {
    path: ["reason"],
    message: "a harmful mark needs a reason",
  })
  .refine((m) => m.kind !== "helpful" || m.severity === undefined, {
    path: ["severity"],
    message: "only a harmful mark has a severity",
  });
export type MarkInput = z.output<typeof MarkInput>;

/** The loose shape a transport passes in; `MarkInput` checks it. */
export interface VerifyRequest {
  readonly proposalId: number;
  /** One item: what was checked, of kind "file" or "tool". */
  readonly evidence?: { readonly kind: string; readonly pointer: string } | undefined;
}

export interface VerifyReport {
  readonly outcome: "verified" | "already" | "refused";
  readonly note: string;
}

export interface MarkRequest {
  readonly entryId: string;
  readonly kind: string;
  readonly severity?: number | undefined;
  readonly reason?: string | undefined;
  readonly sourceClass?: string | undefined;
}

export type Maturity = "candidate" | "established" | "proven" | "flagged";

/**
 * How an entry stands, computed from its feedback events every time it is asked for. Never
 * stored: no column of an entry changes when a mark arrives.
 */
export interface Standing {
  /** Decayed sums of the applied marks. */
  readonly helpful: number;
  readonly harmful: number;
  readonly score: number;
  /** How many applied marks count (weight above zero). */
  readonly events: number;
  readonly maturity: Maturity;
  /** The ranking tiebreak: -1 flagged, 0 candidate, 1 established, 2 proven. */
  readonly tier: -1 | 0 | 1 | 2;
  /** Out of automatic packs until its harmful marks are reviewed. */
  readonly suppressed: boolean;
  readonly flagged: boolean;
  /** The later of the revision's own confirmation and the newest counted helpful mark. */
  readonly lastConfirmed: string;
}

export type MarkRefusal = "already-marked" | "source" | "scope" | "secret" | "cap" | "invalid";

export type MarkResult =
  | {
      /** `not-counted`: recorded with weight 0, because this session proposed the entry. */
      readonly outcome: "applied" | "pending-review" | "not-counted";
      readonly feedbackId: number;
      readonly reviewItemId: number | null;
      readonly standing: Standing;
      readonly note: string;
    }
  | { readonly outcome: "refused"; readonly why: MarkRefusal; readonly note: string };

// --- Signals ----------------------------------------------------------------------------------

/** What a session may report. `approved-at-review` is the owner's alone. */
export const AGENT_SIGNALS = [
  "accepted-unedited",
  "restated",
  "edited-back",
  "overridden",
  "rejected-proposal",
  "unhelpful",
] as const;

export const SignalInput = z.object({
  entryId: z.string().trim().min(1).max(128),
  signal: z.enum(AGENT_SIGNALS),
  sourceClass: z.string().trim().min(1).max(40).default("observed"),
});

export interface SignalRequest {
  readonly entryId: string;
  readonly signal: string;
  readonly sourceClass?: string | undefined;
}

export interface SignalResult {
  readonly outcome: "recorded" | "refused";
  /** The effective confidence now. 0 when the entry is not this session's to know about. */
  readonly confidence: number;
  readonly note: string;
}

// --- Review queue -----------------------------------------------------------------------------

export type ReviewKind = "discovery" | "mark" | "flag";
export type ReviewState = "open" | "escalated" | "closed";
export type ReviewReason =
  | "proposal"
  | "harmful-mark"
  | "unsure-restatement"
  | "contested-helpful"
  | "conflict"
  | "protected-entry"
  | "needs-owner"
  | "poor-skill"
  | "constraint-passed";
export type Escalation = "born-flag" | "reviewer" | "disagreement" | "demotion" | "approver";
export type ReviewOutcome =
  "confirmed" | "rejected" | "approved" | "withdrawn" | "restored" | "retired";
export type SettledBy = "review-agent" | "approver-agent" | "owner-cli" | "owner-chat" | "system";

export interface NewReviewItem {
  readonly kind: ReviewKind;
  readonly reason: ReviewReason;
  readonly projectId: string | null;
  readonly proposalId?: number | null;
  readonly feedbackId?: number | null;
  readonly entryId?: string | null;
  readonly raisedSessionId?: string | null;
  /** The MCP server process that raised it, beside the host session it adopted. */
  readonly raisedProcessId?: string | null;
  /** Set for an item that is born needing the owner; the item is then "escalated". */
  readonly escalation?: Escalation | null;
}

export interface ReviewItemSummary {
  readonly id: number;
  readonly kind: ReviewKind;
  readonly reason: ReviewReason;
  readonly state: ReviewState;
  readonly escalation: Escalation | null;
  readonly projectId: string | null;
  readonly entryId: string | null;
  readonly proposalId: number | null;
  readonly feedbackId: number | null;
  readonly headline: string;
  /** For a waiting finding someone else checked: what they checked it against. */
  readonly verification?: string;
  readonly blocks: 0 | 1 | 2;
  readonly assessments: number;
  readonly createdAt: string;
}

export type Verdict = "confirm" | "reject" | "escalate";

/** One assessment of a review item, by a reviewing agent or the owner. */
export interface AssessmentView {
  readonly id: number;
  readonly itemId: number;
  readonly verdict: Verdict;
  readonly reasoning: string;
  readonly assessor: "review-agent" | "owner";
  readonly sessionId: string | null;
  readonly processSessionId: string | null;
  readonly createdAt: string;
}

/**
 * Everything a reviewer needs to judge one item: what was said, about what, and its history.
 * Where the summary counts the assessments, the detail lists them.
 */
export interface ReviewItemDetail extends Omit<ReviewItemSummary, "assessments"> {
  readonly proposal: ProposalView | null;
  readonly mark: FeedbackEvent | null;
  readonly entry: EntryRecord | null;
  readonly standing: Standing | null;
  readonly evidence: readonly EvidenceView[];
  readonly history: readonly RevisionRecord[];
  readonly feedback: readonly FeedbackEvent[];
  readonly assessments: readonly AssessmentView[];
  readonly note: string;
}

export const AssessInput = z.object({
  itemId: z.number().int().positive(),
  verdict: z.enum(["confirm", "reject", "escalate"]),
  reasoning: line(600, "The reasoning"),
});
export type AssessInput = z.output<typeof AssessInput>;

export type AssessRefusal =
  "no-grant" | "own-session" | "not-assessable" | "secret" | "invalid" | "cap";

export interface AssessResult {
  /** `recorded`: advice on a proposal, which stays open. `settled`: the mark's item is closed. */
  readonly outcome: "settled" | "recorded" | "escalated" | "refused";
  readonly state: ReviewState;
  readonly note: string;
  readonly why?: AssessRefusal;
}

// --- Provenance (`brain why`) -----------------------------------------------------------------

export interface WhyProposal {
  readonly id: number;
  readonly kind: ProposalKind;
  /** What the proposal is to the entry asked about. */
  readonly role: "created" | "changed" | "targets" | "subject";
  readonly origin: ProposalOrigin;
  readonly sourceClass: SourceClass;
  readonly sessionId: string | null;
  readonly status: ProposalStatus;
  readonly createdAt: string;
  readonly decidedBy: DecidedBy | null;
  readonly decidedGrant: string | null;
  readonly decidedSessionId: string | null;
  readonly decidedAt: string | null;
  readonly decisionReason: string | null;
  readonly undoneAt: string | null;
  /** Who made it trusted, in words: the owner, or the agent grant by name. Null if not approved. */
  readonly approvedBy: string | null;
  readonly reviewerAdvice: Verdict | null;
}

export interface WhyItem {
  readonly id: number;
  readonly kind: ReviewKind;
  readonly reason: ReviewReason;
  readonly state: ReviewState;
  readonly escalation: Escalation | null;
  readonly outcome: ReviewOutcome | null;
  readonly settledBy: SettledBy | null;
  readonly createdAt: string;
  readonly settledAt: string | null;
}

export interface WhyAudit {
  readonly at: string;
  readonly actor: string;
  readonly kind: string;
  readonly detail: string;
}

/** Where an entry (or a proposal) came from and everything that has happened to it. */
export interface WhyReport {
  readonly subject: string;
  readonly kind: "entry" | "proposal";
  /** One sentence: how it came to be trusted, or that it is not. */
  readonly origin: string;
  readonly entry: EntryRecord | null;
  readonly proposal: ProposalView | null;
  readonly proposals: readonly WhyProposal[];
  readonly evidence: readonly EvidenceView[];
  readonly revisions: readonly RevisionRecord[];
  readonly marks: readonly FeedbackEvent[];
  readonly standing: Standing | null;
  readonly reviewItems: readonly WhyItem[];
  readonly assessments: readonly AssessmentView[];
  readonly audit: readonly WhyAudit[];
  /** Scopes in which the entry's text is on the block list. */
  readonly blockedIn: readonly string[];
}

/** What the owner is told after a privacy deletion: what else may still hold the text. */
export interface ForgetReport {
  readonly entryId: string;
  /** Session records that name the entry. They are the session's notes and were not changed. */
  readonly sessionRecords: readonly string[];
  /** Earlier copies of the store beside it. The deletion does not reach them. */
  readonly backups: readonly string[];
  /** Other entries that hold the same text. They were not deleted. */
  readonly sameText: readonly string[];
  /** Recent-activity notes that quoted the entry or named it, now emptied. */
  readonly activityNotes: number;
  readonly note: string;
}

// --- Roles ------------------------------------------------------------------------------------

export const GRANT_ROLES = ["reviewer", "approver"] as const;
export type GrantRole = (typeof GRANT_ROLES)[number];

export interface GrantInfo {
  readonly name: string;
  readonly role: GrantRole;
  /** Null: every project that is not private. */
  readonly projectId: string | null;
  readonly createdAt: string;
  readonly revokedAt: string | null;
}

/** The flat fields the proposal tools accept; `foldProposal` turns them into a `ProposalInput`. */
export type FlatProposal = Readonly<Record<string, unknown>>;

const ENTRY_FIELDS = [
  "type",
  "scope",
  "area",
  "domain",
  "text",
  "triggers",
  "examples",
  "stability",
  "critical",
  "sensitive",
  "verify",
  "fits",
  "variantOf",
  "action",
] as const;
const PATCH_FIELDS = [
  "text",
  "triggers",
  "examples",
  "verify",
  "fits",
  "critical",
  "sensitive",
  "action",
] as const;

function pick(flat: FlatProposal, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (flat[key] !== undefined) out[key] = flat[key];
  return out;
}

/**
 * Fold the flat tool arguments into the nested input. Nothing is checked or filled in here:
 * `ProposalInput` checks, and the service applies an alias tool's defaults.
 */
export function foldProposal(flat: FlatProposal): unknown {
  const kind =
    flat["kind"] ?? (typeof flat["recordId"] === "string" ? "from-session-record" : "new-entry");
  const common = {
    kind,
    sourceClass: flat["sourceClass"],
    reason: flat["reason"],
    evidence: flat["evidence"],
  };
  const entry = (): Record<string, unknown> => pick(flat, ENTRY_FIELDS);
  switch (kind) {
    case "new-entry":
      return { ...common, entry: entry() };
    case "revision":
    case "import-edit":
      return {
        ...common,
        entryId: flat["entryId"],
        expectedRevision: flat["expectedRevision"],
        patch: pick(flat, PATCH_FIELDS),
      };
    case "supersede":
      return { ...common, entryId: flat["entryId"], replacement: entry() };
    case "pitfall":
      return {
        ...common,
        entryId: flat["entryId"],
        pitfall: flat["pitfall"],
        instead: flat["instead"],
      };
    case "promotion":
      return {
        ...common,
        entryId: flat["entryId"],
        toScope: flat["toScope"],
        toDomain: flat["toDomain"],
      };
    case "from-session-record":
      return {
        ...common,
        recordId: flat["recordId"],
        decisionIndex: flat["decisionIndex"],
        entry: entry(),
      };
    default:
      return common;
  }
}
