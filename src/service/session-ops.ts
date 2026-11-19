import type { ProjectRecord } from "../domain/entry.js";
import type { SessionItem } from "../domain/pack.js";
import { otherLiveSessions } from "../sessions/delta.js";
import {
  addActivityNote,
  addCheckpoint,
  addSessionRecord,
  checkpointsOf,
  endSession,
  deleteSession,
  getSession,
  getSessionRecord,
  hostSessionFor,
  heartbeat,
  latestCheckpoint,
  listSessions,
  recordsOfSession,
  registerSession,
  sessionIdFor,
  type ActivityInfo,
  type CheckpointInfo,
  type RecordBody,
  type SessionInfo,
  type SessionRecordInfo,
} from "../sessions/ledger.js";
import {
  ActivityNoteInput,
  CheckpointInput,
  PayloadRefusedError,
  SessionRecordInput,
  accept,
} from "../sessions/validate.js";
import type { BrainDb } from "../storage/db.js";
import { NotFoundError, getArtifact, getEntry, projectForPath } from "../storage/store.js";

/** The session a host says a request belongs to. Trusted, unlike an id an agent types. */
export interface HostSession {
  readonly host: string;
  readonly id: string;
}

export interface SessionWhere {
  readonly cwd: string;
  readonly claimedCwd?: string | undefined;
  /** The Project Brain session id the agent was given at session start. */
  readonly session?: string | undefined;
  /** The host's own session, when the caller is the host (a hook, or the server process). */
  readonly hostSession?: HostSession | undefined;
}

export interface SessionOverview {
  readonly session: SessionInfo;
  readonly latest: CheckpointInfo | null;
  readonly records: number;
}

export type SessionDetail =
  | {
      readonly kind: "session";
      readonly note: string;
      readonly session: SessionInfo;
      readonly checkpoints: readonly CheckpointInfo[];
      readonly records: readonly SessionRecordInfo[];
    }
  | {
      readonly kind: "record";
      readonly record: SessionRecordInfo;
      readonly body: RecordBody;
      readonly note: string;
    };

export interface SessionOps {
  /** Hooks: register or refresh the host's session. Null when there is no store yet. */
  openSession(request: {
    host: string;
    hostSessionId: string;
    cwd: string;
    role?: string | undefined;
    transcriptPointer?: string | undefined;
  }): SessionInfo | null;
  /** Hooks: note the session is alive; optionally count one prompt. Null when not registered. */
  touchSession(request: {
    host: string;
    hostSessionId: string;
    cwd: string;
    countPrompt: boolean;
  }): SessionInfo | null;
  /** Hooks: mark the session ended. Never throws on a missing store. */
  closeSession(request: { host: string; hostSessionId: string }): void;
  /** Other live sessions on the caller's project, for the note shown at session start. */
  liveSessions(request: SessionWhere): SessionItem[];

  reportCheckpoint(request: SessionWhere & CheckpointInput): {
    session: string;
    checkpoint: CheckpointInfo;
  };
  saveSessionRecord(request: SessionWhere & SessionRecordInput): {
    session: string;
    record: SessionRecordInfo;
  };
  noteActivity(request: SessionWhere & ActivityNoteInput): ActivityInfo;
  listSessions(request: SessionWhere & { project?: string | undefined }): SessionOverview[];
  /** One session (by ses- id) or one saved record (by rec- id). */
  getSession(request: SessionWhere & { id: string }): SessionDetail;
  /** Owner only (CLI): remove a session and everything it wrote. */
  deleteSession(id: string): { records: number };
}

export interface SessionOpsContext {
  requireEnabled(): void;
  read<T>(work: (db: BrainDb, storeDir: string) => T, whenMissing: () => T): T;
  write<T>(work: (db: BrainDb, storeDir: string) => T): T;
  sessionCwd(db: BrainDb, where: SessionWhere): string;
  assertReadable(db: BrainDb, cwd: string, projectId: string | null): void;
  resolveProject(db: BrainDb, cwd: string, named: string | undefined): ProjectRecord | null;
}

/** The session id to treat as "mine" when reading, so a session is not shown its own notes. */
export function ownSessionId(where: SessionWhere): string | null {
  const named = where.session?.trim() ?? "";
  // Only a well-formed id is used; anything else an agent typed there is ignored, never stored.
  if (SESSION_ID.test(named)) return named;
  return where.hostSession === undefined
    ? null
    : sessionIdFor(where.hostSession.host, where.hostSession.id);
}

const SESSION_ID = /^ses-[0-9a-f]{12}$/;

/** What one session may see of another: no host ids, folders or transcript locations. */
function publicView(session: SessionInfo): SessionInfo {
  return { ...session, hostSessionId: "", cwd: "", transcriptPointer: null };
}

export const WORKING_NOTE = "Sessions' own working notes. Not verified and not trusted knowledge.";

const RECORD_NOTE =
  "A session's own working notes. Not verified and not trusted knowledge: a decision recorded here becomes a rule only when the owner approves it.";

export function createSessionOps(ctx: SessionOpsContext): SessionOps {
  /**
   * The session a write belongs to. An id the agent names must exist and must belong to the same
   * project as the folder the request comes from, so one project's agent cannot write into
   * another project's session.
   */
  function actingSession(db: BrainDb, where: SessionWhere): SessionInfo {
    // Writes are filed by the folder the HOST reports. A folder the agent merely names is
    // ignored here, so a session can never write into a project it was not started in.
    const cwd = where.cwd;
    const here = projectForPath(db, cwd)?.id ?? null;
    const sameProject = (session: SessionInfo): SessionInfo => {
      if (session.projectId !== here) {
        throw new PayloadRefusedError("that session belongs to a different project than this one.");
      }
      return session;
    };
    const named = where.session?.trim() ?? "";
    if (named !== "") {
      const session = SESSION_ID.test(named) ? getSession(db, named) : null;
      if (session === null) throw new NotFoundError("That session");
      return sameProject(session);
    }
    if (where.hostSession !== undefined) {
      // A server process started by a host belongs to that host's session. When exactly one
      // live host session is registered for this folder, write under it rather than under a
      // second, phantom session.
      if (where.hostSession.host === "mcp") {
        const adopted = hostSessionFor(db, cwd);
        if (adopted !== null) return sameProject(adopted);
      }
      return sameProject(
        registerSession(db, {
          host: where.hostSession.host,
          hostSessionId: where.hostSession.id,
          cwd,
        }),
      );
    }
    throw new PayloadRefusedError(
      "no session was named. Pass the session id Project Brain gave at session start.",
    );
  }

  return {
    openSession(request) {
      ctx.requireEnabled();
      return ctx.read(
        (db) => registerSession(db, request),
        () => null,
      );
    },

    touchSession(request) {
      ctx.requireEnabled();
      return ctx.read(
        (db) => {
          const id = sessionIdFor(request.host, request.hostSessionId);
          // A session that started before the store existed is registered on first sight.
          if (getSession(db, id) === null) registerSession(db, request);
          return heartbeat(db, id, request.countPrompt);
        },
        () => null,
      );
    },

    closeSession(request) {
      ctx.requireEnabled();
      ctx.read(
        (db) => {
          endSession(db, sessionIdFor(request.host, request.hostSessionId));
        },
        () => undefined,
      );
    },

    liveSessions(request) {
      ctx.requireEnabled();
      return ctx.read(
        (db) => {
          const cwd = ctx.sessionCwd(db, request);
          return otherLiveSessions(db, projectForPath(db, cwd), ownSessionId(request), 3);
        },
        () => [],
      );
    },

    reportCheckpoint(request) {
      ctx.requireEnabled();
      const input = accept(CheckpointInput, {
        kind: request.kind,
        area: request.area,
        summary: request.summary,
      });
      return ctx.write((db) => {
        const session = actingSession(db, request);
        return { session: session.id, checkpoint: addCheckpoint(db, session.id, input) };
      });
    },

    saveSessionRecord(request) {
      ctx.requireEnabled();
      const input = accept(SessionRecordInput, {
        trigger: request.trigger,
        status: request.status,
        title: request.title,
        span: request.span,
        achieved: request.achieved,
        decisions: request.decisions,
        questions: request.questions,
        choices: request.choices,
        openItems: request.openItems,
        artifacts: request.artifacts,
        entries: request.entries,
      });
      return ctx.write((db) => {
        const session = actingSession(db, request);
        // A record may only point at things its own session could read.
        for (const id of input.artifacts) {
          const artifact = getArtifact(db, id);
          if (artifact === null || artifact.projectId !== session.projectId) {
            throw new PayloadRefusedError(`"${id}" is not a tracked document of this project.`);
          }
        }
        for (const id of input.entries) {
          const entry = getEntry(db, id);
          if (
            entry === null ||
            (entry.projectId !== null && entry.projectId !== session.projectId)
          ) {
            throw new PayloadRefusedError(`"${id}" is not an entry this project can read.`);
          }
        }
        return { session: session.id, record: addSessionRecord(db, session.id, input) };
      });
    },

    noteActivity(request) {
      ctx.requireEnabled();
      const input = accept(ActivityNoteInput, {
        topic: request.topic,
        asked: request.asked,
        resultPointer: request.resultPointer,
      });
      return ctx.write((db) => {
        const session = actingSession(db, request);
        return addActivityNote(db, session.id, input);
      });
    },

    listSessions(request) {
      ctx.requireEnabled();
      return ctx.read(
        (db) => {
          const cwd = ctx.sessionCwd(db, request);
          const project = ctx.resolveProject(db, cwd, request.project);
          return listSessions(db, project?.id ?? null).map((session) => ({
            session: publicView(session),
            latest: latestCheckpoint(db, session.id),
            records: recordsOfSession(db, session.id).length,
          }));
        },
        () => [],
      );
    },

    deleteSession(id) {
      return ctx.write((db) => deleteSession(db, id.trim()));
    },

    getSession(request) {
      ctx.requireEnabled();
      return ctx.read(
        (db): SessionDetail => {
          const cwd = ctx.sessionCwd(db, request);
          const id = request.id.trim();
          if (id.startsWith("rec-")) {
            const found = getSessionRecord(db, id);
            if (found === null) throw new NotFoundError(`Session record ${id}`);
            ctx.assertReadable(db, cwd, found.info.projectId);
            return { kind: "record", record: found.info, body: found.body, note: RECORD_NOTE };
          }
          const session = getSession(db, id);
          if (session === null) throw new NotFoundError(`Session ${id}`);
          ctx.assertReadable(db, cwd, session.projectId);
          return {
            kind: "session",
            note: WORKING_NOTE,
            session: publicView(session),
            checkpoints: checkpointsOf(db, id),
            records: recordsOfSession(db, id),
          };
        },
        () => {
          throw new NotFoundError(`Session ${request.id}`);
        },
      );
    },
  };
}
