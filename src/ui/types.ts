import type {
  AssessmentView,
  DecisionResult,
  Escalation,
  MarkResult,
  ProposalView,
  ReviewKind,
  ReviewOutcome,
  ReviewReason,
  ReviewState,
  SignalResult,
  WhyReport,
} from "../domain/learning.js";
import type { Notice } from "../domain/pack.js";
import type { BrainService } from "../service/brain-service.js";
import type { OwnerQueueItem } from "../service/learning-ops.js";
import type { ChangeAction } from "./changes.js";
import type { ReadDb } from "./read-db.js";

// What the pages import from here. Types come from the server's own definitions, so they cannot
// drift; the two constants are values the pages need at run time, and a test holds them equal to
// the server's own lists.
export type { ChangeAction, ReviewKind };

/** What the owner is shown in place of a sensitive entry's words; also a sensitive `Ref`'s label. */
export const SENSITIVE_LABEL = "sensitive entry";

/** The outcomes `close` takes: how a review item that a mark or a failed check raised can end. */
export const MARK_OUTCOMES = ["confirmed", "rejected", "restored", "retired"] as const;
export type MarkOutcome = (typeof MARK_OUTCOMES)[number];

/** What a route is given. `db` is a read-only connection opened for this one request. */
export interface RouteContext {
  readonly db: ReadDb;
  readonly service: BrainService;
  readonly url: URL;
  /** The parsed JSON body of a POST; undefined for a GET. */
  readonly body: unknown;
  /** The `:name` segments of the route pattern. */
  readonly params: Readonly<Record<string, string>>;
  /** Whether the caller's secret still stands: false once the owner has cut connections off. */
  readonly authorised: () => boolean;
}

/** A route returns what is sent back as JSON, or throws. */
export type Route = (ctx: RouteContext) => unknown;

/** What the server tells the terminal about connections. Never carries a code or a secret. */
export type UiEvent =
  | {
      readonly kind: "connected";
      readonly number: number;
      /** Unused links that this connection made dead. */
      readonly cancelled: number;
    }
  | { readonly kind: "refused" };

export interface UiServerOptions {
  readonly service: BrainService;
  /** 0 or absent: any free port. */
  readonly port?: number | undefined;
  /** Where the built front end lives (plugin/ui, beside plugin/server). */
  readonly staticDir: string;
  readonly now: () => Date;
  /** Told of each browser that connects and each refused attempt, for the terminal. */
  readonly onEvent?: ((event: UiEvent) => void) | undefined;
}

export interface UiServer {
  readonly port: number;
  /** A link carrying a fresh one-time code: the owner asking, at the terminal. */
  link(): string;
  /** Cuts every connection off: all secrets and all codes stop working. */
  revoke(): void;
  close(): Promise<void>;
}

/** What `brain ui` asks the host process to start. */
export interface StartUiOptions {
  readonly port: number | undefined;
  readonly open: boolean;
}

/** A pointer to something else in the store, as the UI shows and follows it. */
export interface Ref {
  readonly id: string;
  readonly kind: "entry" | "session" | "record" | "document" | "proposal" | "project";
  /** What to call it. `"sensitive entry"` for a sensitive item: its words never travel here. */
  readonly label: string;
  /** The row is gone or was forgotten: a dangling link. */
  readonly missing?: true;
  /** It belongs to a private project. */
  readonly private?: true;
  /** An entry Ref only: the entry is sensitive, which is why `label` is `"sensitive entry"`. */
  readonly sensitive?: true;
}

/** One page of a list, as every list route answers. */
export interface PageReply<Row> {
  readonly rows: Row[];
  readonly page: number;
  readonly pages: number;
  /** Rows over all pages. */
  readonly total: number;
}

/** A request the server cannot read: answered 400 `bad-request`. */
export class BadRequest extends Error {}

/** A node of the vault tree. A `lazy` node's children are fetched by its `key`. */
export interface TreeNode {
  /** Opaque to the front end: it is handed back as `node` and parsed only by the server. */
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly ref?: Ref;
  readonly children?: TreeNode[];
  readonly lazy?: true;
}

/** A project as the UI lists it. Private ones are shown, and marked. */
export interface ProjectRow {
  readonly id: string;
  readonly name: string;
  readonly private: boolean;
  readonly entries: number;
  readonly sessions: number;
  readonly documents: number;
}

/** A session as the UI lists it: never its host session id, folder or transcript location. */
export interface SessionRow {
  readonly id: string;
  /** The newest record's title; a session without a record gets its host and start date. */
  readonly title: string;
  readonly host: string;
  readonly projectId: string | null;
  readonly role: string;
  readonly startedAt: string;
  readonly lastSeenAt: string;
  readonly endedAt: string | null;
  readonly state: string;
  readonly records: number;
  readonly latest: { readonly kind: string; readonly summary: string } | null;
}

export interface RecordRow {
  readonly id: string;
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly trigger: string;
  readonly status: string;
  readonly title: string;
  readonly createdAt: string;
}

export interface RecordPage {
  readonly record: RecordRow;
  readonly body: {
    readonly achieved: readonly string[];
    readonly decisions: readonly { decision: string; why: string }[];
    readonly questions: readonly { question: string; answer: string }[];
    readonly choices: readonly { question: string; options: readonly string[]; chosen: string }[];
    readonly openItems: readonly string[];
    readonly entries: Ref[];
    readonly documents: Ref[];
  };
}

export interface DocumentRow {
  readonly id: string;
  readonly projectId: string;
  readonly kind: string;
  readonly title: string;
  readonly path: string;
  readonly changedAt: string;
  readonly versions: number;
}

export type EntryRowState = "active" | "archived" | "superseded" | "disputed";

export interface EntryRow {
  readonly id: string;
  readonly type: string;
  readonly scope: string;
  readonly projectId: string | null;
  readonly state: EntryRowState;
  readonly critical: boolean;
  readonly unconfirmed: boolean;
  readonly sensitive: boolean;
  readonly private: boolean;
  /** Null when the entry is sensitive: the text leaves only through the reveal route. */
  readonly text: string | null;
  readonly confidence: number;
  readonly updatedAt: string;
  readonly source: { readonly host: string | null; readonly sessionId: string | null };
}

/**
 * The change actions that act on one entry. The route's `ChangeAction` also names the proposal and
 * review-item actions (approve, reject, undo, verify, close).
 */
export type EntryChangeAction = Extract<
  ChangeAction,
  "mark" | "confirm" | "contradict" | "archive" | "dispute" | "settle" | "reinstate"
>;

export interface EntryPage extends EntryRow {
  /**
   * The change actions the change route would not certainly refuse for this entry in its current
   * state: a hint for which buttons to show. The preview route remains the authority. Present
   * (and the same) for a sensitive entry: it names no words.
   */
  readonly allowed: EntryChangeAction[];
  readonly triggers: string[];
  readonly revisions: { revision: number; at: string; reason: string | null }[];
  readonly evidence: { kind: string; pointer: string | null; ref?: Ref }[];
  readonly replaces: Ref[];
  readonly replacedBy: Ref | null;
  readonly variantOf: Ref | null;
  readonly dependsOn: Ref[];
  readonly disputes: Ref[];
  readonly linkedFrom: Ref[];
  readonly decision: unknown;
  readonly skill: unknown;
}

/** An owner method declined the change (not open, not active, ...): answered 422 `refused`. */
export class Refused extends Error {}

/** The text the owner confirmed is not what the store holds now: answered 409 `shown-mismatch`. */
export class ShownMismatch extends Error {}

/** The caller's secret was revoked while its request was in flight: answered 401 `no-secret`. */
export class Revoked extends Error {}

export type ProposalStatusName = "open" | "approved" | "rejected" | "withdrawn";

/** A proposal as the UI lists it. Its words, triggers and reason never travel when sensitive. */
export interface ProposalRow {
  readonly id: number;
  /** The proposal's type as the store names it: new-entry, revision, supersede, ... */
  readonly kind: string;
  readonly status: ProposalStatusName;
  /** The kind of entry it is about (decision, fact, ...): the new entry's, else the target's. */
  readonly entryKind: string | null;
  readonly sensitive: boolean;
  readonly private: boolean;
  /** Null when the proposal is sensitive. */
  readonly text: string | null;
  /** The entry the proposal created, or would replace or change. */
  readonly target: Ref | null;
  readonly session: Ref | null;
  readonly host: string | null;
  readonly projectId: string | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  readonly undone: boolean;
  /**
   * True exactly when the owner's undo would be accepted now: an approved proposal whose entry
   * has not moved on, or a rejected one that left a block to lift. Said by the same check the
   * owner method uses.
   */
  readonly canUndo: boolean;
}

/** The kinds of thing the memory graph draws. A node's `id` is `<kind>:<id of the row>`. */
export type GraphNodeKind = "project" | "entry" | "session" | "record" | "document" | "proposal";

export interface GraphNode {
  readonly id: string;
  readonly kind: GraphNodeKind;
  /** What to call it. `"sensitive entry"` for a sensitive entry: its words never travel here. */
  readonly label: string;
  /** A short second line for a tooltip: kinds and states, never an entry's words. */
  readonly sub?: string;
  /** Something links to it, but the row is gone or was forgotten. Drawn dashed, not clickable. */
  readonly missing?: true;
  /** It is, or belongs to, a private project. */
  readonly private?: true;
  /**
   * A proposal node: always present, true when the proposal holds a sensitive entry's words (the
   * same rule as the list). An entry node: `true` when the entry is sensitive, absent otherwise.
   */
  readonly sensitive?: boolean;
  /** An entry node that is not sensitive: its type (fact, decision, ...), as `sub` shows it. */
  readonly entryType?: string;
  /** An entry node that is not sensitive: its state, as `sub` shows it. */
  readonly state?: EntryRowState;
}

export type GraphEdgeKind =
  | "replaced-by"
  | "variant-of"
  | "depends-on"
  | "disputes"
  | "evidence"
  | "belongs-to"
  | "record-of"
  | "mentions"
  | "proposes"
  | "produced-in";

export interface GraphEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: GraphEdgeKind;
}

/** `GET /api/graph`: one project, or the neighbourhood of one node. */
export interface GraphReply {
  readonly nodes: GraphNode[];
  readonly edges: GraphEdge[];
  /** Nodes or edges were cut: `total` says how many there really were. */
  readonly truncated: boolean;
  /** What matched the filters before the cut. */
  readonly total: { readonly nodes: number; readonly edges: number };
  /** The caps this server applies. */
  readonly limit: { readonly nodes: number; readonly edges: number };
}

export type SystemHostId = "claude-code" | "codex" | "opencode" | "antigravity" | "mcp";

/** `GET /api/system`: the numbers the flow picture shows. */
export interface SystemReply {
  readonly hosts: {
    readonly id: SystemHostId;
    readonly label: string;
    /**
     * True when this store has recorded a session from the host. The store holds no install
     * state (`brain hosts` lists what each host can do, not which are set up), so false means
     * "never seen here", not "not installed".
     */
    readonly seen: boolean;
    /** When the newest session of the host was last active; null when `seen` is false. */
    readonly lastSeenAt: string | null;
    readonly sessions7d: number;
  }[];
  readonly store: {
    readonly entriesByState: Record<EntryRowState, number>;
    readonly documents: number;
    readonly sessionRecords: number;
    readonly openReviewItems: number;
    readonly openProposals: number;
    readonly traces7d: number;
  };
  readonly out: {
    readonly openHandoffs: number;
    /**
     * A ceiling, not the notice board's count: open proposals of kind new-entry or pitfall in
     * project or area scope, which is what could stand on the board. The board also hides one
     * that rests on content a session read, or on a sensitive entry, or is outside the task, and
     * that test needs the proposal's evidence and text, so this number may be higher than what
     * the board shows.
     */
    readonly findingsMax: number;
  };
  /** The window `sessions7d` and `traces7d` count over. */
  readonly windowDays: 7;
}

// --- Review, disputes, findings ------------------------------------------------------------------

/** A row of `GET /api/review`: the queue item, whose proposal carries no words when sensitive. */
export type ReviewListRow = OwnerQueueItem & {
  /** Its entry or proposal holds a sensitive entry's words; the row then names none. */
  readonly sensitive: boolean;
};

/** The `item` of `GET /api/review/:id`. */
export interface ReviewDetailItem {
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
  readonly blocks: 0 | 1 | 2;
  readonly createdAt: string;
  /** Its entry or proposal holds a sensitive entry's words. */
  readonly sensitive: boolean;
  /** The reasoning of each is empty when `sensitive`. */
  readonly assessments: readonly AssessmentView[];
}

/**
 * `GET /api/review/:id`. A closed item is still served (state `"closed"`); only an id that never
 * existed is 404.
 */
export interface ReviewDetailReply {
  readonly item: ReviewDetailItem;
  /** Where the entry or proposal came from; its `origin` is the store's sentence. */
  readonly why: WhyReport | null;
  /** The proposal waiting on this item, without its words when sensitive. */
  readonly proposal: ProposalView | null;
  /**
   * What the change route would not certainly refuse for the entry this item shows (its own, or
   * its proposal's target); null when the item shows no entry. Same rule as `EntryPage.allowed`.
   */
  readonly allowed: EntryChangeAction[] | null;
}

/** One side of a dispute: a `Ref` that always says whether the entry is sensitive. */
export type DisputeSide = Omit<Ref, "sensitive"> & { readonly sensitive: boolean };

/** A row of `GET /api/disputes`. */
export interface DisputeRow {
  readonly id: number;
  readonly a: DisputeSide;
  readonly b: DisputeSide;
  readonly openedAt: string;
  /**
   * True when either side is sensitive: no reveal covers two entries, so the UI cannot confirm
   * a dispute change on this pair and it is left to the terminal.
   */
  readonly terminalOnly: boolean;
}

/** A row of `GET /api/findings`: a notice on the board, and the project it is for. */
export type FindingRow = Notice & { readonly projectId: string };

/**
 * `GET /api/review`: the queue the service lists holds at most 200 items; `truncated` is true when
 * it holds `REVIEW_QUEUE_LIMIT` items and there is at least one more.
 */
export type ReviewListReply = PageReply<ReviewListRow> & { readonly truncated: boolean };

/** `GET /api/findings`: at most 50 in all; `truncated` is true when more were left out. */
export type FindingsReply = PageReply<FindingRow> & { readonly truncated: boolean };

/** The most characters of a document's content `GET /api/documents/:id` returns. */
export const DOCUMENT_CONTENT_LIMIT = 60_000;
/** The most checkpoints `GET /api/sessions/:id` lists (the newest are kept). */
export const SESSION_CHECKPOINT_LIMIT = 1000;
/** The most findings `GET /api/findings` returns, in all. */
export const FINDINGS_LIMIT = 50;
/** The most items `GET /api/review` lists (the service's own limit; a test keeps them equal). */
export const REVIEW_QUEUE_LIMIT = 200;

/** `GET /api/documents/:id`. `truncated`: the content was cut at `DOCUMENT_CONTENT_LIMIT` characters. */
export interface DocumentPageReply {
  readonly document: DocumentRow;
  readonly versions: readonly {
    readonly version: number;
    readonly contentHash: string;
    readonly size: number;
    readonly capturedAt: string;
  }[];
  readonly sessions: readonly Ref[];
  readonly entries: readonly Ref[];
  readonly content: string | null;
  readonly truncated: boolean;
}

/** `GET /api/sessions/:id`. `truncated`: there are more than `SESSION_CHECKPOINT_LIMIT` checkpoints. */
export interface SessionPageReply {
  readonly session: SessionRow;
  readonly checkpoints: readonly {
    readonly id: number;
    readonly kind: string;
    readonly area: string;
    readonly summary: string;
    readonly createdAt: string;
  }[];
  readonly records: readonly RecordRow[];
  readonly truncated: boolean;
}

// --- Changes -------------------------------------------------------------------------------------

/** `GET /api/changes/preview`: what the change will do, in words, and the hash a confirm carries. */
export interface PreviewReply {
  readonly shown: string;
  /** Empty when a sensitive entry is involved (a hash bound to the reveal is made by the page). */
  readonly shownHash: string;
  readonly warning: string | null;
  readonly sensitive: boolean;
}

/**
 * A refused change that came back as HTTP 200: `outcome` is `"refused"` and `note` is the
 * human-readable reason, never empty. `why` (a short code) comes with a refused decision or mark;
 * `confidence` with a refused signal.
 */
export interface ChangeRefusedReply {
  readonly outcome: "refused";
  readonly note: string;
  readonly why?: string;
  readonly confidence?: number;
}

/**
 * A refused change that came back as HTTP 422: the body is `{ error: "refused", note }`, `note`
 * the human-readable reason. (The other error bodies are `{ error: <code> }` with no note.)
 */
export interface ChangeRefusedError {
  readonly error: "refused";
  readonly note: string;
}

/** What a change did, per action. Where the note is: `note` on a decision, mark, signal, verify and reinstate. */
export type ChangeDoneReply =
  | {
      readonly outcome: "approved";
      readonly proposalId: number;
      readonly entryId: string;
      readonly revision: number;
      readonly note: string;
    } // approve: the stored entry's words are not in the reply
  | Exclude<DecisionResult, { outcome: "refused" | "approved" }> // reject, undo
  | Exclude<MarkResult, { outcome: "refused" }> // mark
  | (Omit<SignalResult, "outcome"> & { readonly outcome: "recorded" }) // confirm, contradict
  | { readonly outcome: "verified" | "already"; readonly note: string } // verify
  | { readonly entryId: string; readonly closedItems: number; readonly blocked: boolean } // archive
  | { readonly disputed: [string, string] } // dispute
  | { readonly winner: string; readonly replaced: string } // settle
  | { readonly entryId: string; readonly state: string; readonly note?: string } // reinstate
  | { readonly closed: number; readonly outcome: ReviewOutcome }; // close

/**
 * The reply of `POST /api/changes` when the status is 200: the change was made, or an owner
 * method said no in its result. Tell them apart with `"outcome" in reply && reply.outcome ===
 * "refused"`; then `reply.note` says why. A refusal that is thrown instead is 422
 * (`ChangeRefusedError`); the pages handle both.
 */
export type ChangeReply = ChangeDoneReply | ChangeRefusedReply;

/**
 * Everything `POST /api/changes` can say about a change that was understood: `ChangeReply` arrives
 * with HTTP 200 (done, or refused in its result), `ChangeRefusedError` with HTTP 422. A page that
 * folds both into one value can branch on this and read `note` for either kind of refusal.
 */
export type ChangeOutcome = ChangeReply | ChangeRefusedError;
