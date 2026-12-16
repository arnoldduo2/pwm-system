import { DAY_MS } from "../config/limits.js";
import { sha256 } from "../safety/hash.js";
import { int, text, textOrNull, withTransaction, type BrainDb, type Row } from "../storage/db.js";
import { NotFoundError, audit, normalisePath, projectForPath } from "../storage/store.js";
import { deleteSessionTraces, pruneTraces } from "../storage/trace.js";
import {
  PayloadRefusedError,
  type CheckpointKind,
  type ParsedSessionRecord,
  type RecordStatus,
  type RecordTrigger,
} from "./validate.js";

/** A session counts as active while its last heartbeat is younger than this. */
export const ACTIVE_MS = 30 * 60 * 1000;
/** After that, its checkpoints stay eligible for matching for this long. */
export const RECENT_MS = DAY_MS;
/** Activity notes are offered for this long. */
export const ACTIVITY_MS = 7 * DAY_MS;

export type SessionState = "active" | "recent" | "expired" | "ended";

export interface SessionInfo {
  readonly id: string;
  readonly host: string;
  readonly hostSessionId: string;
  readonly projectId: string | null;
  readonly role: string;
  readonly cwd: string;
  readonly startedAt: string;
  readonly lastSeenAt: string;
  readonly endedAt: string | null;
  readonly promptsSinceRecord: number;
  /** Where the host keeps this session's transcript. A pointer only: the file is never read. */
  readonly transcriptPointer: string | null;
  readonly state: SessionState;
}

export interface CheckpointInfo {
  readonly id: number;
  readonly sessionId: string;
  readonly kind: CheckpointKind;
  readonly area: string;
  readonly summary: string;
  readonly createdAt: string;
}

export interface RecordBody {
  readonly achieved: readonly string[];
  readonly decisions: readonly { decision: string; why: string }[];
  readonly questions: readonly { question: string; answer: string }[];
  readonly choices: readonly { question: string; options: readonly string[]; chosen: string }[];
  readonly openItems: readonly string[];
  readonly artifacts: readonly string[];
  readonly entries: readonly string[];
}

export interface SessionRecordInfo {
  readonly id: string;
  readonly sessionId: string;
  readonly seq: number;
  readonly projectId: string | null;
  readonly trigger: RecordTrigger | "observed";
  readonly status: RecordStatus;
  readonly title: string;
  readonly span: string;
  readonly transcriptPointer: string | null;
  readonly createdAt: string;
}

export interface ActivityInfo {
  readonly id: number;
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly topic: string;
  readonly asked: string;
  readonly resultPointer: string;
  readonly host: string;
  readonly createdAt: string;
}

function rows(db: BrainDb, sql: string, ...params: (string | number | null)[]): Row[] {
  return db.sqlite.prepare(sql).all(...params);
}
function row(db: BrainDb, sql: string, ...params: (string | number | null)[]): Row | undefined {
  return db.sqlite.prepare(sql).get(...params);
}
function run(db: BrainDb, sql: string, ...params: (string | number | null)[]): void {
  db.sqlite.prepare(sql).run(...params);
}
function iso(db: BrainDb): string {
  return db.now().toISOString();
}

/** A stable id for a host's session, so the same session always maps to the same row. */
export function sessionIdFor(host: string, hostSessionId: string): string {
  return `ses-${sha256(`${host}\n${hostSessionId}`).slice(0, 12)}`;
}

/**
 * How a host's own session id is stored: as given when it is a sane size, else as its hash, so
 * two long ids can never collide on a shared prefix. Tickets store it the same way, so the two
 * can be compared.
 */
export function storedHostSessionId(hostSessionId: string): string {
  return hostSessionId.length <= 120 ? hostSessionId : `sha256:${sha256(hostSessionId)}`;
}

function stateOf(db: BrainDb, lastSeenAt: string, endedAt: string | null): SessionState {
  const age = db.now().getTime() - Date.parse(lastSeenAt);
  if (age > ACTIVE_MS + RECENT_MS) return "expired";
  if (endedAt !== null) return "ended";
  return age <= ACTIVE_MS ? "active" : "recent";
}

function sessionFromRow(db: BrainDb, r: Row): SessionInfo {
  const lastSeenAt = text(r, "last_seen_at");
  const endedAt = textOrNull(r, "ended_at");
  return {
    id: text(r, "id"),
    host: text(r, "host"),
    hostSessionId: text(r, "host_session_id"),
    projectId: textOrNull(r, "project_id"),
    role: text(r, "role"),
    cwd: text(r, "cwd"),
    startedAt: text(r, "started_at"),
    lastSeenAt,
    endedAt,
    promptsSinceRecord: int(r, "prompts_since_record"),
    transcriptPointer: textOrNull(r, "transcript_pointer"),
    state: stateOf(db, lastSeenAt, endedAt),
  };
}

export function getSession(db: BrainDb, id: string): SessionInfo | null {
  const r = row(db, "SELECT * FROM session WHERE id = ?", id);
  return r === undefined ? null : sessionFromRow(db, r);
}

export interface RegisterInput {
  readonly host: string;
  readonly hostSessionId: string;
  /** The folder the host says the session is in. Decides the session's project. */
  readonly cwd: string;
  readonly role?: string | undefined;
  readonly transcriptPointer?: string | undefined;
}

/**
 * Register a session, or refresh one already registered (a resumed or compacted session keeps
 * its id). The project comes from the folder, never from anything the agent says.
 */
export function registerSession(db: BrainDb, input: RegisterInput): SessionInfo {
  const id = sessionIdFor(input.host, input.hostSessionId);
  const now = iso(db);
  const project = projectForPath(db, input.cwd);
  // Values from a host are stored only when they are a sane size.
  const hostSessionId = storedHostSessionId(input.hostSessionId);
  const pointer =
    input.transcriptPointer !== undefined && input.transcriptPointer.length <= MAX_PATH_CHARS
      ? normalisePath(input.transcriptPointer)
      : null;
  const cwd = input.cwd.length <= MAX_PATH_CHARS ? normalisePath(input.cwd) : "";
  return withTransaction(db, () => {
    const existing = getSession(db, id);
    if (existing === null) {
      pruneWorkingMemory(db);
      run(
        db,
        `INSERT INTO session (id, host, host_session_id, project_id, role, cwd, started_at,
           last_seen_at, transcript_pointer) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.host.slice(0, 40),
        hostSessionId,
        project?.id ?? null,
        (input.role ?? "").slice(0, 60),
        cwd,
        now,
        now,
        pointer,
      );
      audit(db, "system", "session.registered", id, { host: input.host.slice(0, 40) });
    } else {
      // A session that comes back is live again: clear the ended mark. A session that began
      // before its folder was registered as a project joins that project now.
      run(
        db,
        `UPDATE session SET last_seen_at = ?, ended_at = NULL,
           project_id = COALESCE(project_id, ?) WHERE id = ?`,
        now,
        project?.id ?? null,
        id,
      );
    }
    return getSession(db, id) as SessionInfo;
  });
}

const MAX_PATH_CHARS = 1024;

/** How long each kind of working memory is kept before it is removed for good. */
export const KEEP_MS = {
  checkpoint: 30 * 24 * 60 * 60 * 1000,
  activity: ACTIVITY_MS,
  trace: 90 * 24 * 60 * 60 * 1000,
  idleSession: 30 * 24 * 60 * 60 * 1000,
} as const;

/**
 * Remove working memory that is past its keep time, so these tables cannot grow without bound.
 * Session records are kept until the owner deletes them; a session with records is kept too.
 */
export function pruneWorkingMemory(db: BrainDb): void {
  const before = (ms: number) => new Date(db.now().getTime() - ms).toISOString();
  run(db, "DELETE FROM checkpoint WHERE created_at < ?", before(KEEP_MS.checkpoint));
  run(db, "DELETE FROM activity_note WHERE created_at < ?", before(KEEP_MS.activity));
  run(db, "DELETE FROM retrieval_trace WHERE at < ?", before(KEEP_MS.trace));
  pruneTraces(db, before(KEEP_MS.trace));
  // Reads behind a recorded task outcome are kept as long as the outcome, so the report stays
  // right for old tasks; the rest expire with the traces.
  run(
    db,
    `DELETE FROM session_file_event WHERE at < ?
       AND session_id NOT IN (SELECT session_id FROM task_outcome)`,
    before(KEEP_MS.trace),
  );
  // An idle session's capture asks go with it; they are only counted while the session lives.
  const idle = `last_seen_at < ?
       AND id NOT IN (SELECT session_id FROM session_record)
       AND id NOT IN (SELECT session_id FROM checkpoint)
       AND id NOT IN (SELECT session_id FROM activity_note)
       AND id NOT IN (SELECT session_id FROM session_file_event)
       AND id NOT IN (SELECT session_id FROM task_outcome)`;
  run(
    db,
    `DELETE FROM task_capture WHERE session_id IN (SELECT id FROM session WHERE ${idle})`,
    before(KEEP_MS.idleSession),
  );
  run(db, `DELETE FROM session WHERE ${idle}`, before(KEEP_MS.idleSession));
}

/** How many of each kind one session may write in a day. Beyond this, writes are refused. */
export const DAILY_CAP = {
  checkpoint: 60,
  record: 30,
  activity: 30,
  proposal: 20,
  mark: 40,
  signal: 30,
  assessment: 100,
} as const;

function writtenToday(db: BrainDb, table: string, sessionId: string): number {
  const since = new Date(db.now().getTime() - DAY_MS).toISOString();
  return int(
    row(
      db,
      `SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ? AND created_at >= ?`,
      sessionId,
      since,
    ) ?? {},
    "n",
  );
}

function enforceCap(
  db: BrainDb,
  kind: "checkpoint" | "record" | "activity",
  sessionId: string,
): void {
  const table = { checkpoint: "checkpoint", record: "session_record", activity: "activity_note" }[
    kind
  ];
  if (writtenToday(db, table, sessionId) >= DAILY_CAP[kind]) {
    throw new PayloadRefusedError(
      `this session has already saved ${String(DAILY_CAP[kind])} of these in the last day.`,
    );
  }
}

/**
 * Owner only: remove a session and everything it wrote (checkpoints, records, notes), for
 * example when a record turns out to hold something that should not be kept.
 */
export function deleteSession(db: BrainDb, id: string): { records: number } {
  return withTransaction(db, () => {
    // A server process that only read has traces and no session row: those can still be removed.
    const traced = db.sqlite.prepare("SELECT 1 FROM task_trace WHERE session_id = ?").get(id);
    if (getSession(db, id) === null && traced === undefined) mustSession(db, id);
    const records = rows(db, "SELECT id FROM session_record WHERE session_id = ?", id);
    for (const r of records)
      run(db, "DELETE FROM session_record_fts WHERE record_id = ?", text(r, "id"));
    run(db, "DELETE FROM session_record WHERE session_id = ?", id);
    run(db, "DELETE FROM checkpoint WHERE session_id = ?", id);
    run(db, "DELETE FROM activity_note WHERE session_id = ?", id);
    run(db, "DELETE FROM session_file_event WHERE session_id = ?", id);
    run(db, "DELETE FROM task_outcome WHERE session_id = ?", id);
    run(db, "DELETE FROM task_capture WHERE session_id = ?", id);
    run(db, "DELETE FROM entry_signal WHERE session_id = ?", id);
    run(db, "DELETE FROM handoff WHERE session_id = ?", id);
    // These are facts about entries and findings; they stay, without naming the session.
    run(db, "UPDATE constraint_event SET session_id = NULL WHERE session_id = ?", id);
    run(db, "UPDATE skill_outcome SET session_id = NULL WHERE session_id = ?", id);
    run(db, "UPDATE finding_verification SET session_id = NULL WHERE session_id = ?", id);
    run(db, "UPDATE learn_write SET session_id = NULL WHERE session_id = ?", id);
    // The proposals a batch grouped stay; only the grouping goes with the session.
    run(
      db,
      `DELETE FROM decision_batch_item WHERE batch_id IN
         (SELECT id FROM decision_batch WHERE session_id = ?)`,
      id,
    );
    run(db, "DELETE FROM decision_batch WHERE session_id = ?", id);
    run(db, "DELETE FROM review_state WHERE key = 'weekly_nudge_session' AND value = ?", id);
    run(db, "UPDATE retrieval_trace SET session_id = NULL WHERE session_id = ?", id);
    deleteSessionTraces(db, [id]);
    run(db, "DELETE FROM session WHERE id = ?", id);
    audit(db, "owner", "session.deleted", id, { records: records.length });
    return { records: records.length };
  });
}

/**
 * The host session an MCP server process most plausibly belongs to: the one live session that a
 * hook of `host` (the host that launched the server) registered for the same folder. Null when
 * there is none, or more than one. A session registered by an MCP process is never adopted.
 */
export function hostSessionFor(db: BrainDb, cwd: string, host: string): SessionInfo | null {
  const since = new Date(db.now().getTime() - ACTIVE_MS).toISOString();
  const found = rows(
    db,
    `SELECT * FROM session WHERE host = ? AND host <> 'mcp' AND cwd = ? AND ended_at IS NULL
       AND last_seen_at >= ? ORDER BY last_seen_at DESC LIMIT 2`,
    host,
    normalisePath(cwd),
    since,
  );
  return found.length === 1 && found[0] !== undefined ? sessionFromRow(db, found[0]) : null;
}

/**
 * How many live sessions of `host` are in `cwd`, as `hostSessionFor` counts them (it adopts only
 * when there is exactly one). Lets a refusal say whether there were none or several.
 */
export function liveHostSessionCount(db: BrainDb, cwd: string, host: string): number {
  const since = new Date(db.now().getTime() - ACTIVE_MS).toISOString();
  return rows(
    db,
    `SELECT id FROM session WHERE host = ? AND host <> 'mcp' AND cwd = ? AND ended_at IS NULL
       AND last_seen_at >= ?`,
    host,
    normalisePath(cwd),
    since,
  ).length;
}

/** Note that a session is still alive, and count one more prompt since its last record. */
export function heartbeat(db: BrainDb, id: string, countPrompt: boolean): SessionInfo | null {
  run(
    db,
    `UPDATE session SET last_seen_at = ?, ended_at = NULL,
       prompts_since_record = prompts_since_record + ?,
       last_prompt_at = CASE WHEN ? = 1 THEN ? ELSE last_prompt_at END WHERE id = ?`,
    iso(db),
    countPrompt ? 1 : 0,
    countPrompt ? 1 : 0,
    iso(db),
    id,
  );
  return getSession(db, id);
}

export function endSession(db: BrainDb, id: string): void {
  run(db, "UPDATE session SET ended_at = ? WHERE id = ? AND ended_at IS NULL", iso(db), id);
}

/** Sessions of a project (or of no project), newest activity first, expired ones left out. */
export function listSessions(db: BrainDb, projectId: string | null, limit = 20): SessionInfo[] {
  const found =
    projectId === null
      ? rows(
          db,
          "SELECT * FROM session WHERE project_id IS NULL ORDER BY last_seen_at DESC LIMIT ?",
          limit * 3,
        )
      : rows(
          db,
          "SELECT * FROM session WHERE project_id = ? ORDER BY last_seen_at DESC LIMIT ?",
          projectId,
          limit * 3,
        );
  return found
    .map((r) => sessionFromRow(db, r))
    .filter((s) => s.state !== "expired")
    .slice(0, limit);
}

// ---------------------------------------------------------------------------------------------
// Checkpoints
// ---------------------------------------------------------------------------------------------

function checkpointFromRow(r: Row): CheckpointInfo {
  return {
    id: int(r, "id"),
    sessionId: text(r, "session_id"),
    kind: text(r, "kind") as CheckpointKind,
    area: text(r, "area"),
    summary: text(r, "summary"),
    createdAt: text(r, "created_at"),
  };
}

function mustSession(db: BrainDb, id: string): SessionInfo {
  const session = getSession(db, id);
  if (session === null) throw new NotFoundError(`Session ${id}`);
  return session;
}

export function addCheckpoint(
  db: BrainDb,
  sessionId: string,
  input: { kind: CheckpointKind; area: string; summary: string },
): CheckpointInfo {
  return withTransaction(db, () => {
    mustSession(db, sessionId);
    enforceCap(db, "checkpoint", sessionId);
    run(
      db,
      "INSERT INTO checkpoint (session_id, kind, area, summary, created_at) VALUES (?, ?, ?, ?, ?)",
      sessionId,
      input.kind,
      input.area,
      input.summary,
      iso(db),
    );
    run(
      db,
      "UPDATE session SET last_seen_at = ?, ended_at = NULL WHERE id = ?",
      iso(db),
      sessionId,
    );
    const r = row(
      db,
      "SELECT * FROM checkpoint WHERE session_id = ? ORDER BY id DESC LIMIT 1",
      sessionId,
    );
    return checkpointFromRow(r ?? {});
  });
}

export function latestCheckpoint(db: BrainDb, sessionId: string): CheckpointInfo | null {
  const r = row(
    db,
    "SELECT * FROM checkpoint WHERE session_id = ? ORDER BY id DESC LIMIT 1",
    sessionId,
  );
  return r === undefined ? null : checkpointFromRow(r);
}

export function checkpointsOf(db: BrainDb, sessionId: string, limit = 20): CheckpointInfo[] {
  return rows(
    db,
    "SELECT * FROM checkpoint WHERE session_id = ? ORDER BY id DESC LIMIT ?",
    sessionId,
    limit,
  ).map(checkpointFromRow);
}

// ---------------------------------------------------------------------------------------------
// Session records
// ---------------------------------------------------------------------------------------------

function recordFromRow(r: Row): SessionRecordInfo {
  return {
    id: text(r, "id"),
    sessionId: text(r, "session_id"),
    seq: int(r, "seq"),
    projectId: textOrNull(r, "project_id"),
    trigger: text(r, "trigger") as RecordTrigger | "observed",
    status: text(r, "status") as RecordStatus,
    title: text(r, "title"),
    span: text(r, "span"),
    transcriptPointer: textOrNull(r, "transcript_pointer"),
    createdAt: text(r, "created_at"),
  };
}

function searchableText(record: ParsedSessionRecord): string {
  return [
    record.span,
    ...record.achieved,
    ...record.decisions.flatMap((d) => [d.decision, d.why]),
    ...record.questions.flatMap((q) => [q.question, q.answer]),
    ...record.choices.flatMap((c) => [c.question, c.chosen]),
    ...record.openItems,
  ].join(" | ");
}

/**
 * Save the record of one stretch of a session. Records of a session are numbered in order and
 * never changed afterwards; saving one resets the session's prompt count.
 */
export function addSessionRecord(
  db: BrainDb,
  sessionId: string,
  record: ParsedSessionRecord,
  options: { observed?: boolean } = {},
): SessionRecordInfo {
  // An observed record is made by the plugin from the transcript, not by the agent: it is not
  // counted against the agent's daily cap, and it does not stop the agent being asked for its own.
  const observed = options.observed === true;
  return withTransaction(db, () => {
    const session = mustSession(db, sessionId);
    if (!observed) enforceCap(db, "record", sessionId);
    const last = row(
      db,
      "SELECT MAX(seq) AS n FROM session_record WHERE session_id = ?",
      sessionId,
    );
    const seq = int(last ?? {}, "n") + 1;
    const id = `rec-${sessionId.slice(4)}-${String(seq)}`;
    const body: RecordBody = {
      achieved: record.achieved,
      decisions: record.decisions,
      questions: record.questions,
      choices: record.choices,
      openItems: record.openItems,
      artifacts: record.artifacts,
      entries: record.entries,
    };
    run(
      db,
      `INSERT INTO session_record (id, session_id, seq, project_id, trigger, status, title, span,
         body, transcript_pointer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      sessionId,
      seq,
      session.projectId,
      observed ? "observed" : record.trigger,
      record.status,
      record.title,
      record.span,
      JSON.stringify(body),
      session.transcriptPointer,
      iso(db),
    );
    run(
      db,
      "INSERT INTO session_record_fts (record_id, title, text) VALUES (?, ?, ?)",
      id,
      `${record.title} ${record.span}`,
      searchableText(record),
    );
    if (!observed) {
      run(
        db,
        "UPDATE session SET prompts_since_record = 0, last_seen_at = ?, ended_at = NULL WHERE id = ?",
        iso(db),
        sessionId,
      );
    }
    audit(db, observed ? "plugin" : "session", "session.record", id, {
      trigger: observed ? "observed" : record.trigger,
      seq,
    });
    return recordFromRow(row(db, "SELECT * FROM session_record WHERE id = ?", id) ?? {});
  });
}

export function getSessionRecord(
  db: BrainDb,
  id: string,
): { info: SessionRecordInfo; body: RecordBody } | null {
  const r = row(db, "SELECT * FROM session_record WHERE id = ?", id);
  if (r === undefined) return null;
  return { info: recordFromRow(r), body: JSON.parse(text(r, "body")) as RecordBody };
}

export function recordsOfSession(db: BrainDb, sessionId: string): SessionRecordInfo[] {
  return rows(db, "SELECT * FROM session_record WHERE session_id = ? ORDER BY seq", sessionId).map(
    recordFromRow,
  );
}

/** Records of one project, or of sessions in no project, newest first. */
export function recordsOfProject(
  db: BrainDb,
  projectId: string | null,
  limit = 50,
): SessionRecordInfo[] {
  const found =
    projectId === null
      ? rows(
          db,
          "SELECT * FROM session_record WHERE project_id IS NULL ORDER BY created_at DESC LIMIT ?",
          limit,
        )
      : rows(
          db,
          "SELECT * FROM session_record WHERE project_id = ? ORDER BY created_at DESC LIMIT ?",
          projectId,
          limit,
        );
  return found.map(recordFromRow);
}

/** The words a record can be found by. */
export function recordSearchText(db: BrainDb, id: string): { title: string; text: string } {
  const r = row(db, "SELECT title, text FROM session_record_fts WHERE record_id = ?", id);
  return {
    title: r === undefined ? "" : text(r, "title"),
    text: r === undefined ? "" : text(r, "text"),
  };
}

export function countSessionRecords(db: BrainDb): number {
  return int(row(db, "SELECT COUNT(*) AS n FROM session_record") ?? {}, "n");
}

// ---------------------------------------------------------------------------------------------
// Activity notes
// ---------------------------------------------------------------------------------------------

function activityFromRow(r: Row): ActivityInfo {
  return {
    id: int(r, "id"),
    sessionId: text(r, "session_id"),
    projectId: textOrNull(r, "project_id"),
    topic: text(r, "topic"),
    asked: text(r, "asked"),
    resultPointer: text(r, "result_pointer"),
    host: text(r, "host"),
    createdAt: text(r, "created_at"),
  };
}

export function addActivityNote(
  db: BrainDb,
  sessionId: string,
  note: { topic: string; asked: string; resultPointer: string },
): ActivityInfo {
  return withTransaction(db, () => {
    const session = mustSession(db, sessionId);
    enforceCap(db, "activity", sessionId);
    run(
      db,
      `INSERT INTO activity_note (session_id, project_id, topic, asked, result_pointer, host, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      sessionId,
      session.projectId,
      note.topic,
      note.asked,
      note.resultPointer,
      session.host,
      iso(db),
    );
    const r = row(
      db,
      "SELECT * FROM activity_note WHERE session_id = ? ORDER BY id DESC LIMIT 1",
      sessionId,
    );
    return activityFromRow(r ?? {});
  });
}

/**
 * Notes still inside the retention window that this scope may see. A session in a project sees
 * that project's notes only; a session in no project sees notes made in no project. Notes never
 * cross from outside into a project, so an agent started anywhere cannot place text into a
 * project's context.
 */
export function recentActivity(db: BrainDb, projectId: string | null, limit = 500): ActivityInfo[] {
  const since = new Date(db.now().getTime() - ACTIVITY_MS).toISOString();
  const found =
    projectId === null
      ? rows(
          db,
          "SELECT * FROM activity_note WHERE created_at >= ? AND project_id IS NULL ORDER BY id DESC LIMIT ?",
          since,
          limit,
        )
      : rows(
          db,
          "SELECT * FROM activity_note WHERE created_at >= ? AND project_id = ? ORDER BY id DESC LIMIT ?",
          since,
          projectId,
          limit,
        );
  return found.map(activityFromRow);
}
