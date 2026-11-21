import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  readArtifact,
  scanArtifacts,
  trackArtifact,
  type ArtifactContent,
  type ScanResult,
  type TrackRequest,
  type TrackResult,
} from "../artifacts/artifacts.js";
import { locateClaudeCodeArtifact } from "../artifacts/locators/claude-code.js";
import {
  DEFAULT_LIMITS,
  DEFAULT_NUDGE_PROMPTS,
  DISABLE_ENV,
  NUDGE_ENV,
  VERSION,
  type PackLimits,
} from "../config/limits.js";
import {
  defaultUserConfigFile,
  resolveStorePath,
  type StorePathResult,
} from "../config/store-path.js";
import type {
  ArtifactRecord,
  EntryRecord,
  ProjectInput,
  ProjectRecord,
  RevisionRecord,
} from "../domain/entry.js";
import type { Maturity, Standing } from "../domain/learning.js";
import type { ContextPack, ProjectPointer } from "../domain/pack.js";
import { packWithoutStore, resolveContext } from "../retrieval/resolve.js";
import { DB_FILENAME, openDb, schemaVersion, type BrainDb } from "../storage/db.js";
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
} from "../storage/store.js";
import { countOpenProposals } from "../learning/proposals.js";
import { countOpenItems } from "../learning/review.js";
import { standingFor, standingOf } from "../learning/standing.js";
import { countSessionRecords } from "../sessions/ledger.js";
import { createLearningOps, type LearningOps } from "./learning-ops.js";
import { applySeed, type SeedResult } from "./seed.js";
import {
  createSessionOps,
  ownSessionId,
  type HostSession,
  type SessionOps,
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
}

export interface ContextRequest extends Where {
  readonly task: string;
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
}

export interface EntryView {
  readonly entry: EntryRecord;
  readonly note: string | null;
  /** Track record from feedback, for an active entry. Derived, never stored. */
  readonly maturity?: Maturity;
}

/** Said wherever an entry that is out of automatic packs is still read on request. */
export const SUPPRESSED_NOTE =
  "This entry has been reported harmful and is left out of automatic context until those reports are reviewed. Check before relying on it.";
export const FLAGGED_NOTE =
  "This entry has been reported harmful and the report is under review. Check before relying on it.";

function harmNote(standing: Standing | undefined): string | null {
  if (standing === undefined) return null;
  return standing.suppressed ? SUPPRESSED_NOTE : standing.flagged ? FLAGGED_NOTE : null;
}

export class BrainDisabledError extends Error {
  constructor() {
    super(`Project Brain is disabled (${DISABLE_ENV}=1).`);
    this.name = "BrainDisabledError";
  }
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
export interface BrainService extends SessionOps, LearningOps {
  /** After how many prompts without a saved record the agent is reminded. Zero means never. */
  nudgeEvery(): number;
  /** Whether the kill switch is off. Never touches the store. */
  enabled(): boolean;
  status(): BrainStatus;
  getContext(request: ContextRequest): ContextPack;
  searchMemory(request: Where & { query: string; project?: string | undefined }): SearchHit[];
  getEntry(request: Where & { id: string }): EntryView;
  getRevisionHistory(request: Where & { id: string }): RevisionRecord[];
  findProject(query: string): ProjectPointer[];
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
  }): TrackResult | null;

  // Owner operations, reachable from the CLI only.
  saveProject(input: ProjectInput): ProjectRecord;
  listProjects(): ProjectRecord[];
  seed(data: unknown): SeedResult;
  scanArtifacts(): ScanResult;
  exportMarkdown(): ExportResult;
}

export interface BrainServiceOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly moduleDir: string;
  readonly storeFlag?: string | undefined;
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

export function createBrainService(options: BrainServiceOptions): BrainService {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const home = options.home ?? os.homedir();
  /** Folders outside any project where hosts keep plans. More are added with each host adapter. */
  const hostPlanDirs = [path.join(home, ".claude", "plans")];

  function storePath(): StorePathResult {
    return resolveStorePath({
      flag: options.storeFlag,
      env: options.env,
      userConfigFile: options.userConfigFile ?? defaultUserConfigFile(),
      moduleDir: options.moduleDir,
    });
  }

  function requireEnabled(): void {
    if (isDisabled(options.env)) throw new BrainDisabledError();
  }

  function open(file: string): BrainDb {
    return openDb(file, { now: options.now, busyTimeoutMs: options.busyTimeoutMs });
  }

  /** Read without creating anything: a store that does not exist yet yields `whenMissing`. */
  function read<T>(work: (db: BrainDb, storeDir: string) => T, whenMissing: () => T): T {
    const store = storePath();
    if (!store.ok) return whenMissing();
    const file = path.join(store.dir, DB_FILENAME);
    if (!fs.existsSync(file)) return whenMissing();
    const db = open(file);
    try {
      return work(db, store.dir);
    } finally {
      db.close();
    }
  }

  /** Write, creating the store on first use. Fails when no store location is configured. */
  function write<T>(work: (db: BrainDb, storeDir: string) => T): T {
    const store = storePath();
    if (!store.ok) throw new Error(store.reason);
    const db = open(path.join(store.dir, DB_FILENAME));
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

  const ctx = { requireEnabled, read, write, sessionCwd, assertReadable, resolveProject };

  return {
    ...createSessionOps(ctx),
    ...createLearningOps({ ...ctx, limits, env: options.env }),

    nudgeEvery(): number {
      return nudge;
    },

    enabled(): boolean {
      return !isDisabled(options.env);
    },

    status(): BrainStatus {
      const store = storePath();
      const disabled = isDisabled(options.env);
      const none = {
        schema: null as number | null,
        projects: 0,
        entries: 0,
        artifacts: 0,
        sessionRecords: 0,
        openProposals: 0,
        reviewItems: 0,
      };
      // The kill switch means the store is left completely alone, not even opened.
      const counts = disabled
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
              exists: fs.existsSync(path.join(store.dir, DB_FILENAME)),
              schema: counts.schema,
              problem: null,
            }
          : {
              resolved: false,
              dir: null,
              source: null,
              exists: false,
              schema: null,
              problem: store.reason,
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
      };
      return read(
        (db) => resolveContext(db, { ...base, cwd: sessionCwd(db, request) }),
        () => packWithoutStore({ ...base, cwd: request.cwd }),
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
          const standing = standingFor(db, hits, db.now());
          return hits.map((e) => {
            const note = harmNote(standing.get(e.id));
            return {
              id: e.id,
              type: e.type,
              scope: e.scope,
              projectId: e.projectId,
              critical: e.critical,
              text: short(e.text),
              ...(note === null ? {} : { note }),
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
          return standing === undefined || standing.maturity === "candidate"
            ? { entry, note }
            : { entry, note, maturity: standing.maturity };
        },
        () => {
          throw new NotFoundError(`Entry ${request.id}`);
        },
      );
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
          return listArtifacts(db, project.id);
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

    captureHostArtifact(request): TrackResult | null {
      requireEnabled();
      // Never create a store from a hook: with no store there is no project to file under.
      return read(
        (db, storeDir) => {
          const project = projectForPath(db, request.cwd);
          const root = project?.roots[0];
          if (project === null || root === undefined) return null;
          const located = locateClaudeCodeArtifact(request.file, { home, projectRoot: root });
          if (located === null) return null;
          return trackArtifact(
            db,
            storeDir,
            {
              file: request.file,
              cwd: request.cwd,
              kind: located.kind,
              host: "claude-code",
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

    exportMarkdown(): ExportResult {
      return write((db, storeDir) => exportMarkdown(db, storeDir));
    },
  };
}
