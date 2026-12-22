import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { DecisionView } from "../domain/decision.js";
import type { ClassCard } from "../domain/card.js";
import { buildClassCard } from "../retrieval/class-card.js";
import { setStack } from "../storage/stack.js";
import { decisionOf, listDecisions, reverseDecision } from "../memory/decisions.js";
import { skillRecordOf, type SkillRecord } from "../memory/skills.js";
import { DatabaseSync } from "node:sqlite";
import {
  readArtifact,
  scanArtifacts,
  trackArtifact,
  type ArtifactContent,
  type ScanResult,
  type TrackRequest,
  type TrackResult,
} from "../artifacts/artifacts.js";
import {
  locateClaudeCodeArtifact,
  locateProjectArtifact,
} from "../artifacts/locators/claude-code.js";
import {
  CAPTURE_ENV,
  DEFAULT_LIMITS,
  DEFAULT_NUDGE_PROMPTS,
  DISABLE_ENV,
  NUDGE_ENV,
  VERSION,
  type PackLimits,
  DRAIN_MS,
} from "../config/limits.js";
import {
  defaultUserConfigFile,
  readStoreRecord,
  resolveStorePath,
  storeRecordFile,
  type StorePathResult,
} from "../config/store-path.js";
import { sameDir } from "../config/store-rules.js";
import { allowlistDir, insideAllowlist, loadAllowlist } from "../config/allowlist.js";
import type {
  ArtifactRecord,
  EntryRecord,
  EntryType,
  ProjectInput,
  ProjectRecord,
  RevisionRecord,
} from "../domain/entry.js";
import type { Maturity, Standing } from "../domain/learning.js";
import type { ContextPack, Lane, MemoryIndex, ProjectPointer } from "../domain/pack.js";
import { NOT_SET_UP, badConfigNotice, storeMissingNotice } from "../render/pack-text.js";
import { areasOf, eligibleFor, packWithoutStore, resolveContext } from "../retrieval/resolve.js";
import { ContinuationStore, type ContinuationBinding } from "../retrieval/continuation.js";
import { buildTaskFrame } from "../retrieval/task-frame.js";
import {
  DB_FILENAME,
  openDb,
  schemaVersion,
  withTransaction,
  type BrainDb,
} from "../storage/db.js";
import { MIGRATIONS } from "../storage/migrations.js";
import {
  missingProject,
  removeProject,
  type RemoveProjectReport,
} from "../storage/remove-project.js";
import { exportMarkdown, type ExportResult } from "../storage/export.js";
import {
  NotFoundError,
  addTraceBestEffort,
  countArtifacts,
  countEntries,
  findProjects,
  getArtifact,
  getEntry,
  getProject,
  listArtifacts,
  listProjects,
  projectForPath,
  revisionHistory,
  saveProject,
  searchEntries,
  watermark,
} from "../storage/store.js";
import { countOpenProposals } from "../learning/proposals.js";
import { countOpenItems } from "../learning/review.js";
import { standingFor, standingOf } from "../learning/standing.js";
import { effectiveFor } from "../memory/effective.js";
import { predecessorsOf, previewSweep, sweepDecayed } from "../memory/aging.js";
import { mayNameFolder, missingBases } from "../memory/verify.js";
import { buildIndex } from "../memory/index-build.js";
import { openDisputesOf } from "../memory/records.js";
import { linkWarning, type LinkChange } from "../memory/link-warnings.js";
import {
  entriesOfScope,
  reinstateEntry,
  viaOwner,
  winnerBeside,
  type OwnerAs,
} from "../storage/store.js";
import { isUnconfirmed, unconfirmedIds } from "../storage/learn-write.js";
import { TUNING } from "../config/tuning.js";
import {
  countSessionRecords,
  getSession,
  heartbeat,
  sessionIdFor,
  type SessionRecordInfo,
} from "../sessions/ledger.js";
import { capabilityFor } from "../install/hosts.js";
import { createActionOps, type ActionOps } from "./action-ops.js";
import { createBatchOps, type BatchOps } from "./batch-ops.js";
import { createBootstrapOps, type BootstrapOps } from "./bootstrap-ops.js";
import { createLearningPassOps, type LearningPassOps } from "./learning-pass-ops.js";
import type { Channel } from "../plugins/contract/host-adapter.js";
import { EMPTY_CAPTURE_REPORT, captureReport, type CaptureReport } from "./capture-report.js";
import { pilotReport, type PilotReport } from "./pilot-report.js";
import {
  DRAIN_READINGS,
  adoptTranscript,
  observeLines,
  observeSession,
} from "../sessions/observe.js";
import { askedSincePrompt } from "../sessions/capture-store.js";
import { MARK_MAX, askFromLines, commitAsk, peek, substantive } from "../sessions/capture.js";
import { lastLineId, withoutTypedText } from "../sessions/lines.js";
import { provesOwnerWords } from "../config/host-trust.js";
import { renderCaptureAsk } from "../render/capture-ask.js";
import { shellDigest } from "../storage/shell-capture.js";
import {
  excludedArtifactIds,
  listMemoryFiles,
  refreshMemoryFiles,
  setMemoryOverride,
  type MemoryFileRow,
  type MemoryRole,
  type RefreshResult,
} from "../artifacts/memory-files.js";
import { keptFromCommand } from "../observer/spool.js";
import { looksSecret } from "../safety/secrets.js";
import {
  addRoute,
  raiseRoute,
  selectedOnTrace,
  bindTrace,
  boundTrace,
  briefly,
  currentTrace,
  openTrace,
  traceEvent,
} from "../storage/trace.js";
import { createTraceOps, type TraceOps } from "./trace-ops.js";
import { route } from "./router.js";
import { createLearningOps, type LearningOps } from "./learning-ops.js";
import { applySeed, type SeedResult } from "./seed.js";
import {
  createSessionOps,
  ownSessionId,
  type HostSession,
  type SessionOps,
  adoptedSession,
  type SessionWhere,
} from "./session-ops.js";

export interface BrainStatus {
  readonly version: string;
  readonly enabled: boolean;
  /** "learning": agents can propose knowledge; nothing is trusted until it is approved. */
  readonly stage: "learning";
  readonly store: {
    readonly resolved: boolean;
    readonly dir: string | null;
    readonly source: string | null;
    readonly exists: boolean;
    readonly schema: number | null;
    readonly problem: string | null;
    /**
     * The one line a host shows when Project Brain cannot be used: not set up, a config file that
     * cannot be used, or a configured store that has gone. Null when the store can be used.
     */
    readonly notice: string | null;
    /**
     * Set when the config file names a different store than the one `brain setup` last
     * confirmed (store-history.json): the store it confirmed. Null when they agree or there is
     * no record.
     */
    readonly changedFrom: string | null;
  };
  readonly knowledge: {
    readonly projects: number;
    readonly entries: number;
    readonly artifacts: number;
    readonly sessionRecords: number;
  };
  /** What is waiting: proposals nobody has decided, and review items not yet closed. */
  readonly learning: {
    readonly openProposals: number;
    readonly reviewItems: number;
  };
  readonly limits: PackLimits;
}

/**
 * Where a request comes from.
 *
 * `cwd` is the folder the host says the session is in (the server's launch folder, or the folder
 * a hook reports). `claimedCwd` is a folder the agent itself named in a tool call. The claim is
 * a convenience for hosts that start the server somewhere else; it is never enough to open a
 * private project, which only a session the host places inside that project can read.
 */
export interface Where {
  readonly cwd: string;
  readonly claimedCwd?: string | undefined;
  /** The Project Brain session id the agent was given, so its own notes are not echoed back. */
  readonly session?: string | undefined;
  /** The host's own session, when the caller is the host itself. */
  readonly hostSession?: HostSession | undefined;
  /** Which transport asked. A host that misses part of the lifecycle gets a reduced pack. */
  readonly channel?: Channel | undefined;
}

export interface ContextRequest extends Where {
  readonly task: string;
  /** A new task begins (the prompt hook): it gets a trace of its own. Otherwise one is joined. */
  readonly newTask?: boolean | undefined;
  readonly role?: string | undefined;
  /** A folder inside the project that the task is about. */
  readonly area?: string | undefined;
  /** Another project the user explicitly asked about. */
  readonly project?: string | undefined;
}

export interface SearchHit {
  readonly id: string;
  readonly type: string;
  readonly scope: string;
  readonly projectId: string | null;
  readonly critical: boolean;
  readonly text: string;
  /** Set when the entry has been reported harmful and that is not settled yet. */
  readonly note?: string;
  /** Written by the session-end learning pass; the owner has not confirmed it. */
  readonly unconfirmed?: true;
}

export interface EntryView {
  readonly entry: EntryRecord;
  readonly note: string | null;
  /** Track record from feedback, for an active entry. Derived, never stored. */
  readonly maturity?: Maturity;
  /** The entries this one replaced, newest first, with why. */
  readonly previous?: readonly { readonly id: string; readonly reason: string }[];
  /** Entries in an open dispute with this one: ask the user before relying on either. */
  readonly disputedWith?: readonly string[];
  /** For a decision: where it is in its life, why, and from when. */
  readonly decision?: DecisionView;
  /** A skill's record: origin, uses and how they went. */
  readonly record?: SkillRecord;
  /** Written by the session-end learning pass; the owner has not confirmed it. */
  readonly unconfirmed?: true;
}

/** What the next ageing sweep would do to the store as it stands. */
export interface AgingPreview {
  readonly schema: number;
  readonly archive: readonly AgingCandidate[];
  readonly savedByCheck: readonly AgingCandidate[];
  /** Left alone: the drive or project folder their check needs is not there. */
  readonly unchecked: readonly AgingCandidate[];
  /** Kept as they are, and left out of packs: not critical, effective confidence under the floor. */
  readonly belowFloor: readonly AgingCandidate[];
  /** Faded to nothing and not archived all the same: only the owner may retire these. */
  readonly heldBack: readonly (AgingCandidate & { readonly reason: string })[];
}

export interface AgingCandidate {
  readonly id: string;
  readonly projectId: string | null;
  readonly lastConfirmed: string;
}

/** Said wherever an entry that is out of automatic packs is still read on request. */
export const SUPPRESSED_NOTE =
  "This entry has been reported harmful and is left out of automatic context until those reports are reviewed. Check before relying on it.";
export const FLAGGED_NOTE =
  "This entry has been reported harmful and the report is under review. Check before relying on it.";
/** Said of a search hit trusted too little to be offered in a context pack. */
export const LOW_CONFIDENCE_NOTE = "low confidence; confirm before relying on it";

function harmNote(standing: Standing | undefined): string | null {
  if (standing === undefined) return null;
  return standing.suppressed ? SUPPRESSED_NOTE : standing.flagged ? FLAGGED_NOTE : null;
}

const HELD_BACK = "leads to a critical rule through its variants; only you can retire it";

/** The oldest schema `brain aging` can read: the one before the memory tables. */
const AGING_OLDEST_SCHEMA = 16;

export class BrainDisabledError extends Error {
  constructor() {
    super(`Project Brain is disabled (${DISABLE_ENV}=1).`);
    this.name = "BrainDisabledError";
  }
}

/** No store can be found: `brain setup` has not been run, or its config file cannot be used. */
export class NotSetUpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotSetUpError";
  }
}

/** The store the config file names is gone. It is never recreated silently. */
export class StoreMissingError extends Error {
  constructor(storeDir: string) {
    super(storeMissingNotice(storeDir));
    this.name = "StoreMissingError";
  }
}

/** The one-line notice for a store location that could not be resolved. */
function unresolvedNotice(store: Extract<StorePathResult, { ok: false }>): string {
  if (store.code === "not-configured") return NOT_SET_UP;
  if (store.code === "bad-config" && store.configFile !== undefined) {
    return badConfigNotice(store.configFile);
  }
  return store.reason;
}

/** A read across projects that the other project's visibility does not allow. */
export class AccessDeniedError extends Error {
  constructor(projectName: string) {
    super(
      `The project "${projectName}" is private. Its knowledge is only available from inside it.`,
    );
    this.name = "AccessDeniedError";
  }
}

/** The one application boundary. MCP, CLI and hooks all call this and hold no rules of their own. */
export interface BrainService
  extends SessionOps, LearningOps, ActionOps, LearningPassOps, BatchOps, BootstrapOps, TraceOps {
  /** After how many prompts without a saved record the agent is reminded. Zero means never. */
  nudgeEvery(): number;
  /** Whether the kill switch is off. Never touches the store. */
  enabled(): boolean;
  /**
   * Whether a store location is known and, when it came from the config file, the store is
   * there. Never opens the store. Hooks stay silent when it is false.
   */
  isSetUp(): boolean;
  /** Set up, but the configured store cannot be found. False where nothing was ever set up. */
  storeGone(): boolean;
  status(): BrainStatus;
  /**
   * A dated copy of the store beside it. Never overwrites an earlier copy, and never migrates
   * or writes to the store it copies: the copy is made over a read-only connection.
   */
  backup(): { file: string };
  getContext(request: ContextRequest): ContextPack;
  /** The next page of critical constraint ids that matched but did not fit a pack. */
  continueContext(request: ContextContinuationRequest): ContextContinuationPage;
  searchMemory(request: Where & { query: string; project?: string | undefined }): SearchHit[];
  /**
   * Hook only: archive the drifting facts that have faded to nothing and no check saves. Only on
   * a store already at this code's schema. Returns the ids archived.
   */
  sweepAging(): string[];
  /** The drives and folders that checks of this folder's knowledge cannot find. */
  missingFolders(request: Where): string[];
  /** What that sweep would do. Opens the store read-only and migrates nothing. */
  agingPreview(): AgingPreview;
  /**
   * Where the store is and which schema it is at, for `brain ui`. Opens the file read-only and
   * never migrates it. Throws NotSetUpError or StoreMissingError when there is no store.
   */
  uiStore(): { file: string; dir: string; schema: number; current: boolean };
  /** The status counts, read on a connection the caller opened read-only. Writes nothing. */
  uiCounts(sqlite: DatabaseSync): Pick<BrainStatus, "knowledge" | "learning"> & { schema: number };
  /** What to tell the owner before a step that would leave a critical rule harder to reach. */
  linkWarning(change: LinkChange): string | null;
  /** The owner brings back an archived or replaced entry. */
  reinstate(
    request: { id: string },
    via?: OwnerAs,
  ): { entryId: string; state: string; note?: string };
  getEntry(request: Where & { id: string }): EntryView;
  getRevisionHistory(request: Where & { id: string }): RevisionRecord[];
  /** The class card of the folder's project, or of one named. Null outside any project. */
  classCard(request: Where & { project?: string | undefined }): ClassCard | null;
  /** The owner says what a project is built with. An empty list takes the declaration back. */
  setProjectStack(request: { projectId: string; items: readonly string[] }): string[];
  /** The decisions of the folder's project, or of one named, proposals included. */
  decisions(request: Where & { project?: string | undefined }): DecisionView[];
  /** The owner, at a terminal. Nothing else ever reverses a decision. */
  reverseDecision(request: { entryId: string; reason: string }): DecisionView;
  findProject(query: string): ProjectPointer[];
  /** One page of the memory index for the session's project, or for one named. Pointers only. */
  getIndex(
    request: Where & { project?: string | undefined; page?: number | undefined },
  ): MemoryIndex;
  listArtifacts(request: Where & { project?: string | undefined }): ArtifactRecord[];
  getArtifact(
    request: Where & {
      id: string;
      section?: string | undefined;
      version?: number | undefined;
    },
  ): ArtifactContent;
  /**
   * Track a document. `owner` is true only for the owner at the CLI, who may track a document of
   * any registered project; an agent may only track documents of its own session's project or
   * of a host plans folder.
   */
  trackArtifact(request: TrackRequest & Where & { owner?: boolean | undefined }): TrackResult;
  /** Track a file a host session just wrote, if it is a plan-like document. Null when it is not. */
  captureHostArtifact(request: {
    file: string;
    cwd: string;
    sessionId?: string | undefined;
    /** The host whose session wrote it. Default: claude-code, which also has a plans folder. */
    host?: string | undefined;
    /** That session, so what is tracked lands on its task's trace. */
    hostSession?: HostSession | undefined;
  }): TrackResult | null;

  /**
   * Hook: note on the task's trace that a tool ran, keeping its name, the command's program and
   * subcommand word, and whether it worked. Sub-agents share their parent's session, so they
   * share its trace. Silent: nothing without a trace, with capture off or on an older store.
   */
  traceTool(request: {
    host: string;
    hostSessionId: string;
    cwd: string;
    tool: string;
    /** The command a shell tool ran. Only its first words are kept. */
    command?: string | undefined;
    ok: boolean;
  }): void;

  // Owner operations, reachable from the CLI only.
  saveProject(input: ProjectInput): ProjectRecord;
  /**
   * Remove a project and everything that belongs to it, after a backup of the store is made
   * beside it. The backup still holds the project: it is the way back, and is not reached.
   */
  removeProject(id: string): RemoveProjectReport & { backup: string };
  /** What `removeProject` would take out, changing nothing. */
  previewRemoveProject(id: string): RemoveProjectReport;
  listProjects(): ProjectRecord[];
  seed(data: unknown): SeedResult;
  scanArtifacts(): ScanResult;
  exportMarkdown(): ExportResult;
  /**
   * Bring a project's memory files up to date (stage 5.3). From a hook (`cwd`, with a time
   * budget) it never creates or migrates the store and returns null when there is nothing to do;
   * from the owner's CLI (`project`) it runs in full.
   */
  refreshMemoryFiles(request: {
    cwd?: string | undefined;
    project?: string | undefined;
    budgetMs?: number | undefined;
  }): RefreshResult | null;
  /**
   * Hook only: record what a host session did, from the new part of its own transcript (stage
   * 5.4). Silent and best effort; returns the record made, if any.
   */
  observeSession(request: {
    host: string;
    hostSessionId: string;
    transcript?: string | undefined;
    /** Keep taking readings towards the transcript's end for this long. One reading without it. */
    drainMs?: number | undefined;
    /** A host with no transcript file reports its context as lines, ending at message `mark`. */
    lines?: readonly string[] | undefined;
    mark?: string | undefined;
    /** The session is a fork: its context starts with copied history. */
    fork?: boolean | undefined;
  }): SessionRecordInfo | null;
  /**
   * Hook only: at the end of a task, decide whether to ask the agent for durable knowledge and
   * return the ask. Null (never an error) when it should stay silent. Asking is recorded.
   * A call moves past what it read. With `spendOnly` it never asks, and moves only when an ask
   * was made since the owner's latest prompt (it is then the reply to that ask).
   */
  captureAsk(request: {
    host: string;
    hostSessionId: string;
    cwd: string;
    transcript?: string | undefined;
    spendOnly?: boolean | undefined;
    /** A host with no transcript file reports its context as lines, ending at message `mark`. */
    lines?: readonly string[] | undefined;
    mark?: string | undefined;
    /** The session is a fork: its context starts with copied history. */
    fork?: boolean | undefined;
  }): { reason: string } | null;
  /** Owner: a project's memory files, with role and reason. */
  listMemoryFiles(project: string): MemoryFileRow[];
  /** Owner: include or exclude one file of a project. Returns its path inside the project. */
  setMemoryOverride(request: {
    file: string;
    choice: "include" | "exclude";
    role?: MemoryRole | undefined;
  }): { project: string; path: string };
  /** Phase 5 pilot: what the store recorded about one project's work, as numbers. Read-only. */
  pilotReport(request: {
    project: string;
    since?: string | undefined;
    baselineKb?: number | undefined;
  }): PilotReport;
  /** Owner: how often the end-of-task ask led to proposals, as counts. Read-only. */
  captureReport(request: Where & { project?: string | undefined }): CaptureReport;
}

export interface ContextContinuationRequest extends Where {
  readonly handle: string;
  readonly task: string;
  readonly project?: string | undefined;
  readonly area?: string | undefined;
  readonly revision: number;
  readonly pageSize?: number | undefined;
}

export interface ContextContinuationPage {
  readonly ids: readonly string[];
  readonly next: string | null;
  readonly complete: boolean;
  /** The store changed after the pack was made: ask for the context again after draining. */
  readonly changed: boolean;
}

/** A held id, with the type restriction of the read that matched it. */
interface Omitted {
  readonly id: string;
  readonly only: readonly EntryType[] | undefined;
}

export interface BrainServiceOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Directory of the running module. Never used to find the store: there is no dev fallback. */
  readonly moduleDir?: string | undefined;
  readonly storeFlag?: string | undefined;
  /** The config file `brain setup` writes. Default: the one under `home`. */
  readonly userConfigFile?: string | undefined;
  readonly limits?: PackLimits | undefined;
  readonly now?: (() => Date) | undefined;
  /** The user's home folder, where hosts keep their plans. */
  readonly home?: string | undefined;
  /** How long to wait for another writer; hooks pass a short value. */
  readonly busyTimeoutMs?: number | undefined;
}

export function isDisabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[DISABLE_ENV]?.trim() === "1";
}

const MAX_SEARCH_HITS = 8;

/** Whose call this is, from its first argument: a session-bearing request, or a hook's. */
function actingOf(request: unknown): SessionWhere | undefined {
  if (typeof request !== "object" || request === null) return undefined;
  const r = request as Partial<SessionWhere> & { host?: unknown; hostSessionId?: unknown };
  const cwd = typeof r.cwd === "string" ? r.cwd : "";
  if (r.hostSession !== undefined) {
    return { cwd, session: r.session, hostSession: r.hostSession };
  }
  return typeof r.host === "string" && typeof r.hostSessionId === "string"
    ? { cwd, hostSession: { host: r.host, id: r.hostSessionId } }
    : undefined;
}

/** A tool's name as a host gave it, kept only when it is plainly a name. */
function toolName(tool: string): string {
  return /^[A-Za-z0-9_.:-]{1,100}$/.test(tool) && !looksSecret(tool) ? tool : "other";
}

function short(text: string, max = 400): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function asPointer(project: ProjectRecord): ProjectPointer {
  const hidden = project.visibility === "private";
  return {
    id: project.id,
    name: project.name,
    root: hidden ? null : (project.roots[0] ?? null),
    purpose: hidden ? null : short(project.purpose, 160),
    private: hidden,
  };
}

/** What a host reported, without any typed text when it cannot show the owner typed it. */
function reportedLines(host: string, lines: readonly string[]): readonly string[] {
  return provesOwnerWords(host) ? lines : withoutTypedText(lines);
}

export function createBrainService(options: BrainServiceOptions): BrainService {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const continuations = new ContinuationStore<Omitted>();
  const home = options.home ?? os.homedir();
  /**
   * Whether the transcript observer may record this session (wave 4). With no allowlist file,
   * as before. With one, only a session in an allowlisted folder, while `transcripts` is on; with
   * an unreadable one, nothing. Read afresh each time, so an edit takes effect at once.
   */
  function observerMayWatch(folder: string): boolean {
    const list = loadAllowlist(allowlistDir(home));
    if (list.state === "absent") return true;
    if (list.state === "invalid") return false;
    return list.transcripts && insideAllowlist(list.roots, folder) !== null;
  }
  /** Folders outside any project where hosts keep plans. More are added with each host adapter. */
  const hostPlanDirs = [path.join(home, ".claude", "plans")];

  // The config file under the home this service was given, never the real one by accident.
  const userConfigFile = options.userConfigFile ?? defaultUserConfigFile(home);

  /** Resolved on every call, so a running server picks up the store as soon as setup is done. */
  function storePath(): StorePathResult {
    return resolveStorePath({ flag: options.storeFlag, env: options.env, userConfigFile, home });
  }

  /**
   * The store setup last confirmed, when the config file now names a different one: someone
   * rewrote the config without the owner confirming it at a terminal. Null otherwise.
   */
  function changedFrom(store: StorePathResult): string | null {
    if (!store.ok || store.source !== "user-config") return null;
    const recorded = readStoreRecord(storeRecordFile(userConfigFile));
    return recorded !== null && !sameDir(recorded, store.dir) ? recorded : null;
  }

  /**
   * The store file to use, or why there is none. A store found through the config file must
   * exist: only an explicit --store or PROJECT_BRAIN_HOME is created on first use.
   */
  function storeFile(): { readonly file: string; readonly dir: string; readonly exists: boolean } {
    const store = storePath();
    if (!store.ok) throw new NotSetUpError(unresolvedNotice(store));
    const file = path.join(store.dir, DB_FILENAME);
    const exists = fs.existsSync(file);
    if (!exists && store.source === "user-config") throw new StoreMissingError(store.dir);
    return { file, dir: store.dir, exists };
  }

  function storeGone(): boolean {
    try {
      storeFile();
      return false;
    } catch (err) {
      return err instanceof StoreMissingError;
    }
  }

  function requireEnabled(): void {
    if (isDisabled(options.env)) throw new BrainDisabledError();
  }

  function taskDigest(task: string): string {
    return crypto.createHash("sha256").update(task).digest("hex");
  }

  function continuationBinding(
    request: Where & { task: string; area?: string | undefined },
    cwdProjectId: string | null,
    projectId: string | null,
  ): ContinuationBinding {
    return {
      taskDigest: taskDigest(request.task),
      cwdProjectId,
      projectId,
      area: request.area?.trim() || null,
      session: ownSessionId(request),
    };
  }

  /**
   * Give a pack whose critical constraints did not all fit a handle to every one left out: the
   * ones the task matched first, then the ones it only had no reminder line for.
   */
  function withContinuation(
    request: Where & { task: string; area?: string | undefined },
    pack: ContextPack,
    only?: readonly EntryType[],
  ): ContextPack {
    const omitted = [
      ...(pack.resolution.overflowCritical ?? []),
      ...(pack.resolution.omittedReminders ?? []),
    ];
    if (omitted.length === 0) return pack;
    const binding = continuationBinding(
      request,
      pack.projectCard.id,
      pack.lookup?.id ?? pack.projectCard.id,
    );
    const handle = continuations.start(
      { ...binding, origin: { cwd: request.cwd, claimedCwd: request.claimedCwd } },
      omitted.map((id) => ({ id, only })),
    );
    return { ...pack, resolution: { ...pack.resolution, continuationHandle: handle } };
  }

  /** The request now being served, so what it writes lands on its task's trace. */
  let acting: SessionWhere | undefined;

  /**
   * The session whose trace a request belongs to. For a server process: the open host session
   * of this project that it names, since that says which one is asking; else the one it was
   * adopted into; else its own.
   */
  function traceSession(db: BrainDb, where: SessionWhere): string | null {
    const host = where.hostSession;
    if (host === undefined) return null;
    if (host.host !== "mcp") return sessionIdFor(host.host, host.id);
    const named = ownSessionId(where);
    const session = named === null ? null : getSession(db, named);
    if (
      session !== null &&
      session.host !== "mcp" &&
      session.endedAt === null &&
      session.projectId === (projectForPath(db, where.cwd)?.id ?? null)
    ) {
      return session.id;
    }
    return adoptedSession(db, where)?.id ?? sessionIdFor(host.host, host.id);
  }

  /**
   * Left where a session's newest task could not be given a trace, so that what follows is not
   * filed on the task before it. A file, not a row: the store may be what could not be written.
   */
  const gapFile = (storeDir: string, session: string): string =>
    path.join(storeDir, "trace-gap", session.replace(/[^A-Za-z0-9-]/g, "_"));

  function markGap(session: string, gap: boolean): void {
    try {
      const file = gapFile(path.dirname(storeFile().file), session);
      if (!gap) fs.rmSync(file, { force: true });
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "");
      }
    } catch {
      // The trace is a record, not part of the answer.
    }
  }

  function open(file: string): BrainDb {
    const db = openDb(file, { now: options.now, busyTimeoutMs: options.busyTimeoutMs });
    const where = acting;
    if (where !== undefined) {
      briefly(db, () => {
        const session = traceSession(db, where);
        const gone = session === null || fs.existsSync(gapFile(path.dirname(file), session));
        bindTrace(db, gone ? null : currentTrace(db, session));
      });
    }
    return db;
  }

  /** Give this request a trace of its own, or one where its session has none yet. */
  function traceTask(db: BrainDb, request: ContextRequest): void {
    if (acting === undefined || (request.newTask !== true && boundTrace(db) !== null)) return;
    const host = request.channel?.host ?? request.hostSession?.host;
    const session = briefly(db, () => traceSession(db, request));
    if (session === null || host === undefined) {
      bindTrace(db, null);
      return;
    }
    const opened = briefly(db, () =>
      openTrace(db, {
        sessionId: session,
        projectId: projectForPath(db, request.cwd)?.id ?? null,
        host,
      }),
    );
    // Null unbinds the last task's trace: a new task never adds to it.
    bindTrace(db, opened);
    markGap(session, opened === null);
  }

  /** The lane of the pack's task, on the trace bound to `db`. Never fails the pack. */
  function traceRoute(db: BrainDb, pack: ContextPack): void {
    const trace = boundTrace(db);
    if (trace === null) return;
    briefly(db, () => {
      const chosen = route(pack);
      addRoute(db, trace, chosen.lane, chosen.reasons);
    });
  }

  /** A shell command failed: the task goes up one lane. Silent, like every trace write. */
  function toolSurprise(db: BrainDb): Lane | null {
    const trace = boundTrace(db);
    if (captureOff || trace === null) return null;
    return briefly(db, () => raiseRoute(db, trace, "tool-failed"));
  }

  /** A command rule fired. It is a surprise when the task had not retrieved one of the entries. */
  function ruleSurprise(db: BrainDb, entryIds: readonly string[]): Lane | null {
    const trace = boundTrace(db);
    if (captureOff || trace === null || entryIds.length === 0) return null;
    return briefly(db, () => {
      const seen = selectedOnTrace(db, trace);
      return entryIds.every((id) => seen.has(id)) ? null : raiseRoute(db, trace, "rule-unexpected");
    });
  }

  /** A tool the host ran, on the trace bound to this connection. Never fails the hook. */
  function traceRan(
    db: BrainDb,
    ran: SessionWhere & { tool: string; command?: string | undefined; ok: boolean },
  ): void {
    if (captureOff) return;
    briefly(db, () => {
      // A session that runs tools is alive: it is not to be taken for gone and replaced.
      const session = traceSession(db, ran);
      if (session !== null) heartbeat(db, session, false);
    });
    const trace = boundTrace(db);
    if (trace === null) return;
    const kept = ran.command === undefined ? null : keptFromCommand(ran.command);
    briefly(db, () => {
      traceEvent(db, trace, "tool", null, {
        tool: toolName(ran.tool),
        ...(kept === null ? {} : { program: kept.program }),
        ...(kept?.subcommand == null ? {} : { subcommand: kept.subcommand }),
        ok: ran.ok,
      });
    });
  }

  /** Every call says whose it is for as long as it runs. All service calls are synchronous. */
  function tracked(service: BrainService): BrainService {
    const wrapped = Object.entries(service).map(([name, value]: [string, unknown]) => {
      if (typeof value !== "function") return [name, value];
      const call = (...args: unknown[]): unknown => {
        const previous = acting;
        acting = actingOf(args[0]);
        try {
          return (value as (...a: unknown[]) => unknown).apply(service, args);
        } finally {
          acting = previous;
        }
      };
      return [name, call];
    });
    return Object.fromEntries(wrapped) as BrainService;
  }

  /**
   * Read without creating anything: a --store or PROJECT_BRAIN_HOME store that does not exist yet
   * yields `whenMissing`. Throws NotSetUpError when no store is configured, and
   * StoreMissingError when the configured one is gone.
   */
  function read<T>(work: (db: BrainDb, storeDir: string) => T, whenMissing: () => T): T {
    const store = storeFile();
    if (!store.exists) return whenMissing();
    const db = open(store.file);
    try {
      return work(db, store.dir);
    } finally {
      db.close();
    }
  }

  /**
   * Write. A --store or PROJECT_BRAIN_HOME store is created on first use; a configured store is
   * never created here (setup does that), so a deleted one is an error, not a fresh empty store.
   */
  function write<T>(work: (db: BrainDb, storeDir: string) => T): T {
    const store = storeFile();
    const db = open(store.file);
    try {
      return work(db, store.dir);
    } finally {
      db.close();
    }
  }

  /**
   * The folder to treat the session as being in. An agent's claim is accepted unless it points
   * into a private project that the host has not actually placed the session in.
   */
  function sessionCwd(db: BrainDb, where: Where): string {
    const claimed = where.claimedCwd?.trim() ?? "";
    if (claimed === "") return where.cwd;
    const project = projectForPath(db, claimed);
    const hostProject = projectForPath(db, where.cwd);
    if (project?.visibility === "private" && hostProject?.id !== project.id) return where.cwd;
    return claimed;
  }

  /** May a session in `cwd` read knowledge that belongs to `projectId`? */
  function assertReadable(db: BrainDb, cwd: string, projectId: string | null): void {
    if (projectId === null) return;
    const owner = getProject(db, projectId);
    if (owner === null || owner.visibility !== "private") return;
    if (projectForPath(db, cwd)?.id !== projectId) throw new AccessDeniedError(owner.name);
  }

  function resolveProject(
    db: BrainDb,
    cwd: string,
    named: string | undefined,
  ): ProjectRecord | null {
    if (named === undefined || named.trim() === "") return projectForPath(db, cwd);
    const wanted = named.trim();
    const found =
      getProject(db, wanted) ?? findProjects(db, wanted).find((m) => m.strength >= 2)?.project;
    if (found === undefined) throw new NotFoundError(`A project matching "${wanted}"`);
    assertReadable(db, cwd, found.id);
    return found;
  }

  /** Record that one project's knowledge was read from another. Never fails the read. */
  function traceLookup(db: BrainDb, cwd: string, target: string | null, what: string): void {
    const from = projectForPath(db, cwd)?.id ?? null;
    if (target === null || target === from) return;
    addTraceBestEffort(db, {
      projectId: from,
      lookupProjectId: target,
      taskText: what,
      matchClass: `lookup:${what}`,
      selected: [],
      rejected: [],
      tokens: 0,
      overflow: false,
    });
  }

  const nudge = (() => {
    const raw = options.env[NUDGE_ENV]?.trim() ?? "";
    return /^\d+$/.test(raw) ? Number(raw) : DEFAULT_NUDGE_PROMPTS;
  })();

  const captureOff = /^(off|0|false)$/i.test(options.env[CAPTURE_ENV]?.trim() ?? "");

  /** `read` for a pack: without a usable store, the empty pack that says why. */
  function readPack(
    work: (db: BrainDb) => ContextPack,
    whenMissing: () => ContextPack,
  ): ContextPack {
    try {
      return read(work, whenMissing);
    } catch (err) {
      // Never a guessed location: an empty pack whose notice is the one line.
      if (!(err instanceof NotSetUpError) && !(err instanceof StoreMissingError)) throw err;
      return { ...whenMissing(), notice: err.message };
    }
  }

  /**
   * Like read, but only when the store is already at this code's schema: a hook that fires on
   * every file read must never be the thing that migrates a live store (a server still running the
   * older code would then refuse every call until restarted). Otherwise nothing is done.
   */
  function readIfCurrent(work: (db: BrainDb, storeDir: string) => void): void {
    let store: { file: string; exists: boolean };
    try {
      store = storeFile();
    } catch {
      return;
    }
    if (!store.exists) return;
    const probe = new DatabaseSync(store.file, { readOnly: true });
    const version = (() => {
      try {
        return probe.prepare("PRAGMA user_version").get()?.["user_version"];
      } finally {
        probe.close();
      }
    })();
    if (version === STORE_SCHEMA) read(work, () => undefined);
  }

  const ctx = {
    home,
    requireEnabled,
    storeFile,
    storeGone,
    read,
    write,
    readIfCurrent,
    sessionCwd,
    assertReadable,
    resolveProject,
  };

  const learning = createLearningOps({
    ...ctx,
    limits,
    env: options.env,
    readPack,
    withContinuation,
  });

  return tracked({
    ...createSessionOps(ctx),
    ...createActionOps({
      ...ctx,
      limits,
      traceRan,
      toolSurprise,
      ruleSurprise,
      propose: (request) => learning.submitProposal(request),
    }),
    ...learning,
    ...createLearningPassOps({ home, captureOff, requireEnabled, readIfCurrent, write, read }),
    ...createBootstrapOps({ write }),
    ...createTraceOps(ctx),
    ...createBatchOps({
      requireEnabled,
      write,
      read,
      propose: (request) => learning.submitProposal(request),
    }),

    nudgeEvery(): number {
      return nudge;
    },

    enabled(): boolean {
      return !isDisabled(options.env);
    },

    storeGone,

    isSetUp(): boolean {
      try {
        storeFile();
        return true;
      } catch {
        return false;
      }
    },

    backup(): { file: string } {
      const store = storeFile();
      if (!store.exists) throw new Error("There is no store to back up yet.");
      return backupStore(store.dir, options.now ?? (() => new Date()));
    },

    status(): BrainStatus {
      const store = storePath();
      const disabled = isDisabled(options.env);
      const exists = store.ok && fs.existsSync(path.join(store.dir, DB_FILENAME));
      const missing = store.ok && store.source === "user-config" && !exists;
      const none = {
        schema: null as number | null,
        projects: 0,
        entries: 0,
        artifacts: 0,
        sessionRecords: 0,
        openProposals: 0,
        reviewItems: 0,
      };
      // The kill switch means the store is left completely alone, not even opened. Status always
      // answers: without a usable store it reports why instead of throwing.
      const counts =
        disabled || !exists
          ? none
          : read(
              (db) => ({
                schema: schemaVersion(db),
                projects: listProjects(db).length,
                entries: countEntries(db),
                artifacts: countArtifacts(db),
                sessionRecords: countSessionRecords(db),
                openProposals: countOpenProposals(db),
                reviewItems: countOpenItems(db),
              }),
              () => none,
            );
      return {
        version: VERSION,
        enabled: !disabled,
        stage: "learning",
        store: store.ok
          ? {
              resolved: true,
              dir: store.dir,
              source: store.source,
              exists,
              schema: counts.schema,
              problem: missing ? storeMissingNotice(store.dir) : null,
              notice: missing ? storeMissingNotice(store.dir) : null,
              changedFrom: changedFrom(store),
            }
          : {
              resolved: false,
              dir: null,
              source: null,
              exists: false,
              schema: null,
              problem: store.reason,
              notice: unresolvedNotice(store),
              changedFrom: null,
            },
        knowledge: {
          projects: counts.projects,
          entries: counts.entries,
          artifacts: counts.artifacts,
          sessionRecords: counts.sessionRecords,
        },
        learning: { openProposals: counts.openProposals, reviewItems: counts.reviewItems },
        limits,
      };
    },

    getContext(request: ContextRequest): ContextPack {
      requireEnabled();
      const base = {
        task: request.task,
        role: request.role,
        area: request.area,
        lookup: request.project,
        limits,
        sessionId: ownSessionId(request),
        ownSessionIds: [
          ownSessionId(request) ?? "",
          request.hostSession === undefined
            ? ""
            : sessionIdFor(request.hostSession.host, request.hostSession.id),
        ],
        // The service decides full or reduced; the transport only says which channel it is.
        ...capabilityFor(request.channel),
      };
      return readPack(
        (db) => {
          traceTask(db, request);
          // A registered server process is alive while it asks. A read never registers one.
          // Best effort: a busy store must not cost the agent its context.
          if (request.hostSession?.host === "mcp") {
            try {
              heartbeat(db, sessionIdFor("mcp", request.hostSession.id), false);
            } catch {
              // The heartbeat is a convenience.
            }
          }
          const pack = resolveContext(db, {
            ...base,
            cwd: sessionCwd(db, request),
            hostCwd: request.cwd,
            ownSessionIds: [...base.ownSessionIds, adoptedSession(db, request)?.id ?? ""],
            passOnHandoffs: request.channel !== undefined && request.channel.via !== "cli",
          });
          traceRoute(db, pack);
          return withContinuation(request, pack);
        },
        () => packWithoutStore({ ...base, cwd: request.cwd }),
      );
    },

    continueContext(request: ContextContinuationRequest): ContextContinuationPage {
      requireEnabled();
      return read(
        (db) => {
          // The pack carries the audit watermark it was made at. A later write does not void the
          // held ids (each is checked again below); the page only says the store has changed.
          const changed = watermark(db) !== request.revision;
          const { origin = request } = continuations.bindingOf(request.handle);
          // A call that names no folder, from the same server folder, means the result's own.
          const unnamed = (request.claimedCwd?.trim() ?? "") === "" && request.cwd === origin.cwd;
          // Either way the folder is judged again against what is stored now.
          const cwd = sessionCwd(db, unnamed ? origin : request);
          const current = projectForPath(db, cwd);
          const target = resolveProject(db, cwd, request.project);
          const page = continuations.next(
            request.handle,
            continuationBinding(request, current?.id ?? null, target?.id ?? null),
            request.pageSize ?? 8,
          );
          const view = {
            target,
            lookup: target !== null && target.id !== current?.id,
            area: buildTaskFrame(request).area,
            cwd,
          };
          if (!unnamed) {
            const before = areasOf(db, { ...view, cwd: sessionCwd(db, origin) });
            if (areasOf(db, view) !== before) {
              throw new Error(
                "continuation does not belong to this task or scope: the folder given is in another area than the result's. Call continue_context with that result's folder, or with none.",
              );
            }
          }
          const readable = page.items.filter(({ id, only }) => {
            const entry = getEntry(db, id);
            if (entry === null || entry.state !== "active" || entry.sensitive) return false;
            const eligible = eligibleFor({ ...view, only });
            if (!eligible(entry.scope, entry.scopeKey, entry.projectId, entry.type)) return false;
            try {
              assertReadable(db, cwd, entry.projectId);
            } catch {
              return false;
            }
            return !standingOf(db, entry).suppressed;
          });
          return {
            ids: readable.map((item) => item.id),
            next: page.next,
            complete: page.complete,
            changed,
          };
        },
        () => {
          throw new Error("continuation is expired or unknown; restart the search");
        },
      );
    },

    getIndex(request): MemoryIndex {
      requireEnabled();
      return read(
        (db) => {
          const cwd = sessionCwd(db, request);
          const named = request.project !== undefined && request.project.trim() !== "";
          const project = resolveProject(db, cwd, request.project);
          if (named) traceLookup(db, cwd, project?.id ?? null, "get_index");
          // Without a name the project is the folder's own: a private one is read only there.
          assertReadable(db, cwd, project?.id ?? null);
          return buildIndex(db, project, request.page ?? 1);
        },
        () => ({ page: 1, pages: 1, lines: [], demoted: 0, criticalDemoted: 0 }),
      );
    },

    searchMemory(request): SearchHit[] {
      requireEnabled();
      return read(
        (db) => {
          const cwd = sessionCwd(db, request);
          const named = request.project !== undefined && request.project.trim() !== "";
          const project = resolveProject(db, cwd, request.project);
          if (named) traceLookup(db, cwd, project?.id ?? null, "search_memory");
          const hits = searchEntries(db, request.query, { project })
            .filter((e) => !e.sensitive)
            .filter((e) => !named || e.projectId === project?.id)
            .slice(0, MAX_SEARCH_HITS);
          const now = db.now();
          const standing = standingFor(db, hits, now);
          const effective = effectiveFor(db, hits, standing, now);
          const waitingIds = unconfirmedIds(
            db,
            hits.map((e) => e.id),
          );
          return hits.map((e) => {
            const low =
              !e.critical && (effective.get(e.id)?.confidence ?? e.confidence) < TUNING.packFloor;
            const notes = [harmNote(standing.get(e.id)), low ? LOW_CONFIDENCE_NOTE : null].filter(
              (n): n is string => n !== null,
            );
            const note = notes.length === 0 ? null : notes.join(" ");
            const waiting = waitingIds.has(e.id);
            return {
              id: e.id,
              type: e.type,
              scope: e.scope,
              projectId: e.projectId,
              critical: e.critical && !waiting,
              text: `${short(e.text)}${waiting ? " (unconfirmed)" : ""}`,
              ...(note === null ? {} : { note }),
              ...(waiting ? { unconfirmed: true as const } : {}),
            };
          });
        },
        () => [],
      );
    },

    getEntry(request): EntryView {
      requireEnabled();
      return read(
        (db) => {
          const cwd = sessionCwd(db, request);
          const entry = getEntry(db, request.id);
          if (entry === null) throw new NotFoundError(`Entry ${request.id}`);
          assertReadable(db, cwd, entry.projectId);
          traceLookup(db, cwd, entry.projectId, "get_entry");
          const standing = entry.state === "active" ? standingOf(db, entry) : undefined;
          const note =
            entry.state === "deleted"
              ? "This entry was deleted; its content is gone."
              : entry.state === "superseded"
                ? `This entry was replaced by ${entry.supersededBy ?? "a newer entry"}. Do not rely on it.`
                : entry.state === "archived"
                  ? "This entry is archived and no longer part of normal retrieval."
                  : harmNote(standing);
          // Another entry is named only where it may be read.
          const readable = (id: string): boolean => {
            const found = getEntry(db, id);
            if (found === null || found.sensitive) return false;
            try {
              assertReadable(db, cwd, found.projectId);
            } catch {
              return false;
            }
            return true;
          };
          const previous = predecessorsOf(db, entry.id).filter(({ id }) => readable(id));
          const disputedWith = openDisputesOf(db, [entry.id])
            .map((d) => (d.a === entry.id ? d.b : d.a))
            .filter(readable);
          const waiting = entry.state === "active" && isUnconfirmed(db, entry.id);
          const shown = waiting
            ? `(unconfirmed) The session-end learning pass wrote this and the owner has not confirmed it; it counts for at most 3.${note === null ? "" : ` ${note}`}`
            : note;
          return {
            entry,
            note: shown,
            ...(waiting ? { unconfirmed: true as const } : {}),
            ...(standing === undefined || standing.maturity === "candidate"
              ? {}
              : { maturity: standing.maturity }),
            ...(previous.length === 0 ? {} : { previous }),
            ...(disputedWith.length === 0 ? {} : { disputedWith }),
            ...(entry.type !== "decision" || entry.state === "deleted"
              ? {}
              : { decision: decisionOf(db, entry, db.now()) }),
            ...(entry.type !== "skill" || entry.state === "deleted"
              ? {}
              : { record: skillRecordOf(db, entry, projectForPath(db, cwd)?.id ?? null) }),
          };
        },
        () => {
          throw new NotFoundError(`Entry ${request.id}`);
        },
      );
    },

    classCard(request): ClassCard | null {
      requireEnabled();
      return read(
        (db) => {
          const cwd = sessionCwd(db, request);
          const wanted = request.project?.trim() ?? "";
          const project =
            wanted === ""
              ? projectForPath(db, cwd)
              : (getProject(db, wanted) ??
                findProjects(db, wanted).find((m) => m.strength >= 2)?.project ??
                null);
          if (project === null) {
            if (wanted !== "") throw new NotFoundError(`Project ${wanted}`);
            return null;
          }
          assertReadable(db, cwd, project.id);
          return buildClassCard(db, project, db.now());
        },
        () => null,
      );
    },

    setProjectStack(request): string[] {
      requireEnabled();
      return write((db) => setStack(db, request.projectId, request.items));
    },

    decisions(request): DecisionView[] {
      requireEnabled();
      return read(
        (db) => {
          const cwd = sessionCwd(db, request);
          const wanted = request.project?.trim() ?? "";
          const project =
            wanted === ""
              ? projectForPath(db, cwd)
              : (getProject(db, wanted) ??
                findProjects(db, wanted).find((m) => m.strength >= 2)?.project ??
                null);
          if (project === null) {
            if (wanted !== "") throw new NotFoundError(`Project ${wanted}`);
            return [];
          }
          assertReadable(db, cwd, project.id);
          return listDecisions(db, project, db.now());
        },
        () => [],
      );
    },

    reverseDecision(request): DecisionView {
      requireEnabled();
      return write((db) => {
        reverseDecision(db, request.entryId, request.reason);
        const entry = getEntry(db, request.entryId);
        if (entry === null) throw new NotFoundError(`Entry ${request.entryId}`);
        return decisionOf(db, entry, db.now());
      });
    },

    sweepAging(): string[] {
      requireEnabled();
      let archived: string[] = [];
      readIfCurrent((db) => {
        archived = sweepDecayed(db);
      });
      return archived;
    },

    missingFolders(request): string[] {
      requireEnabled();
      return read(
        (db) => {
          const project = projectForPath(db, sessionCwd(db, request));
          const here =
            project === null
              ? []
              : [
                  ...entriesOfScope(db, "domain").filter((e) =>
                    project.domains.includes(e.scopeKey),
                  ),
                  ...entriesOfScope(db, "project", project.id),
                  ...entriesOfScope(db, "area", project.id),
                ];
          return missingBases(
            db,
            [...entriesOfScope(db, "instance"), ...here].filter(
              (e) => e.state === "active" && !e.sensitive,
            ),
          ).filter((base) => mayNameFolder(db, base, project?.id ?? null));
        },
        () => [],
      );
    },

    agingPreview(): AgingPreview {
      requireEnabled();
      const store = storeFile();
      if (!store.exists) throw new Error("There is no store to look at yet.");
      const sqlite = new DatabaseSync(store.file, { readOnly: true });
      const db: BrainDb = {
        sqlite,
        file: store.file,
        now: options.now ?? (() => new Date()),
        close: () => {
          sqlite.close();
        },
      };
      try {
        const schema = Number(sqlite.prepare("PRAGMA user_version").get()?.["user_version"]);
        if (schema < AGING_OLDEST_SCHEMA || schema > STORE_SCHEMA) {
          throw new Error(
            `The store is at schema ${String(schema)}; this preview reads ${String(AGING_OLDEST_SCHEMA)} to ${String(STORE_SCHEMA)}.`,
          );
        }
        const found = previewSweep(db);
        const brief = (e: EntryRecord): AgingCandidate => ({
          id: e.id,
          projectId: e.projectId,
          lastConfirmed: e.lastConfirmed,
        });
        return {
          schema,
          archive: found.archive.map(brief),
          savedByCheck: found.saved.map(brief),
          unchecked: found.unchecked.map(brief),
          belowFloor: found.belowFloor.map(brief),
          heldBack: found.heldBack.map((e) => ({ ...brief(e), reason: HELD_BACK })),
        };
      } finally {
        db.close();
      }
    },

    uiCounts(sqlite) {
      const db: BrainDb = {
        sqlite,
        file: "",
        now: options.now ?? (() => new Date()),
        close: () => undefined,
      };
      return {
        schema: schemaVersion(db),
        knowledge: {
          projects: listProjects(db).length,
          entries: countEntries(db),
          artifacts: countArtifacts(db),
          sessionRecords: countSessionRecords(db),
        },
        learning: { openProposals: countOpenProposals(db), reviewItems: countOpenItems(db) },
      };
    },

    uiStore() {
      requireEnabled();
      const store = storeFile();
      if (!store.exists) throw new StoreMissingError(store.dir);
      const sqlite = new DatabaseSync(store.file, { readOnly: true });
      try {
        const schema = Number(sqlite.prepare("PRAGMA user_version").get()?.["user_version"]);
        return { file: store.file, dir: store.dir, schema, current: schema === STORE_SCHEMA };
      } finally {
        sqlite.close();
      }
    },

    linkWarning(change) {
      return write((db) => linkWarning(db, change));
    },

    reinstate(request, via) {
      const { entry, beside } = write((db) =>
        viaOwner(db, via, () =>
          withTransaction(db, () => {
            // Asked first: afterwards the entry no longer says what it lost to.
            const beside = winnerBeside(db, request.id.trim());
            return { entry: reinstateEntry(db, request.id.trim(), "owner-cli"), beside };
          }),
        ),
      );
      const done = { entryId: entry.id, state: entry.state };
      if (beside === null) return done;
      return {
        ...done,
        note: `${entry.id} and ${beside} are now both active. If they still disagree, record it with: brain dispute ${entry.id} ${beside}`,
      };
    },

    getRevisionHistory(request): RevisionRecord[] {
      requireEnabled();
      return read(
        (db) => {
          const cwd = sessionCwd(db, request);
          const entry = getEntry(db, request.id);
          if (entry === null) throw new NotFoundError(`Entry ${request.id}`);
          assertReadable(db, cwd, entry.projectId);
          traceLookup(db, cwd, entry.projectId, "get_revision_history");
          return revisionHistory(db, request.id);
        },
        () => {
          throw new NotFoundError(`Entry ${request.id}`);
        },
      );
    },

    findProject(query: string): ProjectPointer[] {
      requireEnabled();
      return read(
        (db) =>
          query.trim() === ""
            ? listProjects(db).map(asPointer)
            : findProjects(db, query).map((m) => asPointer(m.project)),
        () => [],
      );
    },

    listArtifacts(request): ArtifactRecord[] {
      requireEnabled();
      return read(
        (db) => {
          const cwd = sessionCwd(db, request);
          const project = resolveProject(db, cwd, request.project);
          if (project === null) return [];
          traceLookup(db, cwd, project.id, "list_artifacts");
          // Memory files the owner excluded, or that are no longer memory, are not listed.
          const excluded = excludedArtifactIds(db, project.id);
          return listArtifacts(db, project.id).filter((a) => !excluded.has(a.id));
        },
        () => [],
      );
    },

    getArtifact(request): ArtifactContent {
      requireEnabled();
      return read(
        (db) => {
          const cwd = sessionCwd(db, request);
          const artifact = getArtifact(db, request.id);
          if (artifact === null) throw new NotFoundError(`Artifact ${request.id}`);
          assertReadable(db, cwd, artifact.projectId);
          traceLookup(db, cwd, artifact.projectId, "get_artifact");
          return readArtifact(db, request.id, {
            section: request.section,
            version: request.version,
          });
        },
        () => {
          throw new NotFoundError(`Artifact ${request.id}`);
        },
      );
    },

    trackArtifact(request): TrackResult {
      requireEnabled();
      return write((db, storeDir) => {
        const cwd = sessionCwd(db, request);
        return trackArtifact(
          db,
          storeDir,
          { ...request, cwd },
          {
            sessionProject: projectForPath(db, cwd),
            hostPlanDirs,
            owner: request.owner === true,
          },
        );
      });
    },

    traceTool(request): void {
      requireEnabled();
      // Never the thing that migrates a store, and nothing is made where there is none.
      if (!captureOff) {
        readIfCurrent((db) => {
          traceRan(db, {
            ...request,
            hostSession: { host: request.host, id: request.hostSessionId },
          });
        });
      }
    },

    captureHostArtifact(request): TrackResult | null {
      requireEnabled();
      // Never create a store from a hook: with no store there is no project to file under.
      return read(
        (db, storeDir) => {
          const project = projectForPath(db, request.cwd);
          const root = project?.roots[0];
          if (project === null || root === undefined) return null;
          const host = request.host ?? "claude-code";
          const locate = host === "claude-code" ? locateClaudeCodeArtifact : locateProjectArtifact;
          const located = locate(request.file, { home, projectRoot: root });
          if (located === null) return null;
          return trackArtifact(
            db,
            storeDir,
            {
              file: request.file,
              cwd: request.cwd,
              kind: located.kind,
              host,
              sessionId: request.sessionId,
            },
            { sessionProject: project, hostPlanDirs, owner: false },
          );
        },
        () => null,
      );
    },

    saveProject(input: ProjectInput): ProjectRecord {
      return write((db) => saveProject(db, input));
    },

    removeProject(id: string): RemoveProjectReport & { backup: string } {
      const store = storeFile();
      if (!store.exists) throw new Error("There is no store yet.");
      // Refuse an unknown id before making a backup nobody needs.
      const missing = read(
        (db) => (getProject(db, id.trim()) === null ? missingProject(db, id.trim()) : null),
        () => new NotFoundError(`Project ${id.trim()}`),
      );
      if (missing !== null) throw missing;
      const { file } = backupStore(store.dir, options.now ?? (() => new Date()));
      return { ...write((db, dir) => removeProject(db, dir, id)), backup: file };
    },

    previewRemoveProject(id: string): RemoveProjectReport {
      return write((db, dir) => removeProject(db, dir, id, { dryRun: true }));
    },

    listProjects(): ProjectRecord[] {
      return read(
        (db) => listProjects(db),
        () => [],
      );
    },

    seed(data: unknown): SeedResult {
      return write((db) => applySeed(db, data));
    },

    scanArtifacts(): ScanResult {
      return write((db, storeDir) => scanArtifacts(db, storeDir, hostPlanDirs));
    },

    refreshMemoryFiles(request): RefreshResult | null {
      requireEnabled();
      if (request.project !== undefined) {
        const id = request.project.trim();
        return write((db, dir) => {
          const project = getProject(db, id);
          if (project === null) throw new NotFoundError(`Project ${id}`);
          return refreshMemoryFiles(db, dir, project, { budgetMs: request.budgetMs });
        });
      }
      const cwd = request.cwd;
      if (cwd === undefined) return null;
      let result: RefreshResult | null = null;
      readIfCurrent((db, dir) => {
        const project = projectForPath(db, cwd);
        if (project === null) return;
        result = refreshMemoryFiles(db, dir, project, { budgetMs: request.budgetMs });
      });
      return result;
    },

    observeSession(request): SessionRecordInfo | null {
      requireEnabled();
      let made: SessionRecordInfo | null = null;
      readIfCurrent((db) => {
        const session = getSession(db, sessionIdFor(request.host, request.hostSessionId));
        if (session === null || session.projectId === null) return;
        const project = getProject(db, session.projectId);
        const root = project?.roots[0];
        if (root === undefined || projectForPath(db, session.cwd)?.id !== session.projectId) return;
        if (!observerMayWatch(session.cwd)) return;
        if (request.lines !== undefined) {
          const lines = reportedLines(request.host, request.lines);
          const mark = request.mark ?? lastLineId(lines);
          if (mark === undefined || mark.length > MARK_MAX) return;
          const { fork } = request;
          made = observeLines(db, session.id, { projectRoot: root, lines, mark, fork });
          return;
        }
        const deadline = Date.now() + (request.drainMs ?? 0);
        for (let reading = 0; reading < DRAIN_READINGS; reading++) {
          const result = observeSession(db, session.id, {
            home,
            projectRoot: root,
            hostSessionId: request.hostSessionId,
            ...(request.transcript === undefined ? {} : { transcript: request.transcript }),
          });
          made = result.record ?? made;
          // Nothing taken means a line still being written: it is for next time.
          const done = !result.more || result.bytesRead === 0 || Date.now() >= deadline;
          if (done) break;
        }
      });
      return made;
    },

    // `request.cwd` is part of the host's request but not used for the decision: the session's own
    // cwd is.
    captureAsk(request): { reason: string } | null {
      if (captureOff) return null;
      try {
        requireEnabled();
        let ask: { reason: string } | null = null;
        readIfCurrent((db) => {
          const session = getSession(db, sessionIdFor(request.host, request.hostSessionId));
          if (session === null || session.projectId === null) return;
          const root = getProject(db, session.projectId)?.roots[0];
          if (root === undefined || projectForPath(db, session.cwd)?.id !== session.projectId)
            return;
          // The session is alive at the end of a task, however long it ran: an MCP call made in
          // reply to the ask is then matched to it. Not a prompt, so no prompt is counted.
          heartbeat(db, session.id, false);
          if (request.lines !== undefined) {
            const hints = askFromLines(db, session, {
              home,
              projectRoot: root,
              hostSessionId: request.hostSessionId,
              lines: reportedLines(request.host, request.lines),
              mark: request.mark,
              fork: request.fork,
            });
            if (hints !== null) {
              const ownerWords = provesOwnerWords(request.host);
              ask = {
                reason: renderCaptureAsk(hints, {
                  ownerWords,
                  digest: shellDigest(db, session.projectId, session.startedAt),
                }),
              };
            }
            return;
          }
          adoptTranscript(db, session.id, request.transcript, request.hostSessionId, home);
          if (request.spendOnly === true && !askedSincePrompt(db, session.id)) return;
          let mayAsk = request.spendOnly !== true;
          let lost = false;
          const deadline = Date.now() + DRAIN_MS;
          // A span the reading bound cut short is followed to its end, so nothing of this task
          // is left to be taken for the next one.
          do {
            const span = peek(db, session.id, {
              home,
              projectRoot: root,
              hostSessionId: request.hostSessionId,
              ...(request.transcript === undefined ? {} : { transcript: request.transcript }),
            });
            if (span === null) return;
            const made = commitAsk(db, session, span, mayAsk, () => {
              lost = true;
            });
            // Another Stop is at work on this session: the rest is its to judge.
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            if (lost) return;
            if (made !== null) {
              ask = {
                reason: renderCaptureAsk(made.hints, {
                  ownerWords: true,
                  digest: shellDigest(db, session.projectId, session.startedAt),
                }),
              };
            }
            // One task is judged once.
            if (substantive(span.observation)) mayAsk = false;
            if (!span.truncated) return;
          } while (Date.now() < deadline);
        });
        return ask;
      } catch {
        return null;
      }
    },

    listMemoryFiles(project: string): MemoryFileRow[] {
      return read(
        (db) => {
          const found = getProject(db, project.trim());
          if (found === null) throw new NotFoundError(`Project ${project.trim()}`);
          return listMemoryFiles(db, found.id);
        },
        () => {
          throw new NotFoundError(`Project ${project.trim()}`);
        },
      );
    },

    setMemoryOverride(request): { project: string; path: string } {
      return write((db) => {
        const project = projectForPath(db, request.file);
        if (project === null) {
          throw new Error(
            `${request.file} is not inside a registered project. Use brain track for it.`,
          );
        }
        const rel = setMemoryOverride(db, project, request.file, request.choice, request.role);
        return { project: project.id, path: rel };
      });
    },

    pilotReport(request): PilotReport {
      return read(
        (db) => pilotReport(db, request.project, request.since, { baselineKb: request.baselineKb }),
        () => {
          throw new NotFoundError(`Project ${request.project.trim()}`);
        },
      );
    },

    captureReport(request): CaptureReport {
      requireEnabled();
      const named = request.project !== undefined && request.project.trim() !== "";
      return read(
        (db) => {
          const project = named
            ? resolveProject(db, sessionCwd(db, request), request.project)
            : null;
          return captureReport(db, project?.id);
        },
        () => EMPTY_CAPTURE_REPORT,
      );
    },

    exportMarkdown(): ExportResult {
      return write((db, storeDir) => exportMarkdown(db, storeDir));
    },
  });
}

/** The store's file name inside its folder, for setup's messages. */
export const STORE_FILENAME = DB_FILENAME;
/** The schema version a store created by this build has. */
export const STORE_SCHEMA = MIGRATIONS.length;

/** What is in a folder that might hold a store. Read without changing anything. */
export type StoreProbe =
  | { readonly kind: "missing" }
  | { readonly kind: "not-a-folder" }
  | { readonly kind: "empty-folder" }
  /** No brain.db, but only what a store leaves beside it (backups, -wal/-shm, its folders). */
  | { readonly kind: "missing-store" }
  | {
      readonly kind: "store";
      readonly schema: number;
      /** The schema this build writes; an older store is upgraded when it is opened. */
      readonly current: number;
      readonly entries: number;
      readonly projects: number;
    }
  | { readonly kind: "newer-schema"; readonly schema: number; readonly current: number }
  | { readonly kind: "foreign"; readonly reason: string };

/**
 * What a store leaves beside brain.db: its write-ahead log and index, dated backups and upgrade
 * copies, and the folders for archived documents and Markdown exports.
 */
function isStoreSidecar(name: string): boolean {
  if (name === "artifacts" || name === "export") return true;
  if (name === `${DB_FILENAME}-wal` || name === `${DB_FILENAME}-shm`) return true;
  if (name === `${DB_FILENAME}-journal`) return true;
  return name.startsWith(`${DB_FILENAME}.`) && name.endsWith(".bak");
}

/**
 * Look at `dir` without creating, migrating or writing anything. `brain.db` is opened read-only;
 * a file that is not a Project Brain store (or not SQLite at all) is `foreign`.
 */
export function probeStore(dir: string): StoreProbe {
  const stat = fs.statSync(dir, { throwIfNoEntry: false });
  if (stat === undefined) return { kind: "missing" };
  if (!stat.isDirectory()) return { kind: "not-a-folder" };
  const names = fs.readdirSync(dir);
  if (names.length === 0) return { kind: "empty-folder" };
  const file = path.join(dir, DB_FILENAME);
  if (!fs.existsSync(file)) {
    return names.every(isStoreSidecar)
      ? { kind: "missing-store" }
      : { kind: "foreign", reason: `it holds other files and no ${DB_FILENAME}` };
  }
  const current = MIGRATIONS.length;
  let sqlite: DatabaseSync | undefined;
  try {
    sqlite = new DatabaseSync(file, { readOnly: true });
    const version = sqlite.prepare("PRAGMA user_version").get()?.["user_version"];
    const schema = typeof version === "number" ? version : 0;
    if (schema === 0) return { kind: "foreign", reason: `its ${DB_FILENAME} has no schema` };
    if (schema > current) return { kind: "newer-schema", schema, current };
    const db: BrainDb = { sqlite, file, now: () => new Date(), close: () => undefined };
    return {
      kind: "store",
      schema,
      current,
      entries: countEntries(db),
      projects: listProjects(db).length,
    };
  } catch {
    return { kind: "foreign", reason: `its ${DB_FILENAME} is not a Project Brain store` };
  } finally {
    sqlite?.close();
  }
}

/**
 * Create the store in `dir` (folders included) and bring its schema up to date, then close it.
 * An existing older store is upgraded, with the usual dated copy kept beside it.
 */
export function initStore(dir: string, now?: () => Date): StoreProbe {
  openDb(path.join(dir, DB_FILENAME), { now }).close();
  return probeStore(dir);
}

/**
 * Copy the store in `dir` to `brain.db.v<schema>-<stamp>.manual.bak` beside it. The store is
 * opened read-only and never migrated: an older store stays at its schema, byte for byte, and
 * the copy carries the schema it really has. `VACUUM INTO` reads one consistent snapshot,
 * write-ahead log included. No audit row is written, because that would write to the store.
 */
export function backupStore(dir: string, now: () => Date): { file: string } {
  const source = path.join(dir, DB_FILENAME);
  const sqlite = new DatabaseSync(source, { readOnly: true });
  try {
    const version = sqlite.prepare("PRAGMA user_version").get()?.["user_version"];
    const schema = typeof version === "number" ? version : 0;
    const stamp = now().toISOString().replace(/[:.]/g, "-");
    const name = `${DB_FILENAME}.v${String(schema)}-${stamp}.manual.bak`;
    const file = path.join(dir, name);
    if (fs.existsSync(file)) {
      throw new Error(`A backup named ${name} already exists. Nothing was overwritten.`);
    }
    sqlite.prepare("VACUUM INTO ?").run(file);
    return { file };
  } finally {
    sqlite.close();
  }
}

/** One full-text index of the store and what checking it on its own found. */
export interface FtsCheck {
  readonly table: string;
  /** Empty when the index is sound. */
  readonly problems: readonly string[];
}

/** What `brain doctor` learns about a store folder. */
export interface StoreDiagnosis {
  readonly probe: StoreProbe;
  /** `PRAGMA integrity_check`: empty when it says ok; null when the file could not be checked. */
  readonly integrity: readonly string[] | null;
  /** Each full-text index, checked on its own. Empty when the file could not be checked. */
  readonly fts: readonly FtsCheck[];
  /** Backup files beside `brain.db`, by name, oldest first. */
  readonly backups: readonly string[];
}

/** At most this many problems are reported per check; the first ones say enough. */
const MAX_CHECK_PROBLEMS = 20;

function checkRows(sqlite: DatabaseSync, pragma: string): string[] {
  return sqlite
    .prepare(pragma)
    .all()
    .map((row) => Object.values(row)[0])
    .map((value) => (typeof value === "string" ? value : String(value)))
    .filter((value) => value !== "ok");
}

/**
 * Check the store in `dir` without creating, migrating or writing anything: `probeStore`, then
 * `PRAGMA integrity_check` and a per-table check of every full-text index, all on one read-only
 * connection. (FTS5's own `integrity-check` command is an INSERT, which a read-only connection
 * refuses; `PRAGMA integrity_check(<table>)` runs the same check for one virtual table.)
 */
export function diagnoseStore(dir: string): StoreDiagnosis {
  const probe = probeStore(dir);
  const backups =
    probe.kind === "missing" || probe.kind === "not-a-folder"
      ? []
      : fs
          .readdirSync(dir)
          .filter((f) => f.startsWith(`${DB_FILENAME}.`) && f.endsWith(".bak"))
          .sort();
  if (probe.kind !== "store" && probe.kind !== "newer-schema") {
    return { probe, integrity: null, fts: [], backups };
  }
  let sqlite: DatabaseSync | undefined;
  try {
    sqlite = new DatabaseSync(path.join(dir, DB_FILENAME), { readOnly: true });
    const integrity = checkRows(sqlite, `PRAGMA integrity_check(${String(MAX_CHECK_PROBLEMS)})`);
    const tables = sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%USING fts5%' ORDER BY name",
      )
      .all()
      .map((row) => row["name"])
      .filter((name): name is string => typeof name === "string");
    const db = sqlite;
    const fts = tables.map((table) => {
      try {
        // The name comes from sqlite_master, not from input; quoted all the same.
        const quoted = `"${table.replaceAll('"', '""')}"`;
        return { table, problems: checkRows(db, `PRAGMA integrity_check(${quoted})`) };
      } catch (err) {
        return { table, problems: [err instanceof Error ? err.message : String(err)] };
      }
    });
    return { probe, integrity, fts, backups };
  } catch (err) {
    return {
      probe,
      integrity: [err instanceof Error ? err.message : String(err)],
      fts: [],
      backups,
    };
  } finally {
    sqlite?.close();
  }
}
