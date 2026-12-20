import { publicView } from "../../service/session-ops.js";
import {
  checkpointsOf,
  getSession,
  getSessionRecord,
  recordsOfSession,
} from "../../sessions/ledger.js";
import type { SessionRecordInfo } from "../../sessions/ledger.js";
import type { BrainDb } from "../../storage/db.js";
import { NotFoundError, ftsMatch } from "../../storage/store.js";
import type { RecordPage, RecordRow, Route, SessionRow } from "../types.js";
import { newestRecordTitles, sessionTitle } from "../session-title.js";
import { documentRefFor, refFor, viewOf } from "../visible.js";
import { PAGE_SIZE, pageOf } from "./entries.js";

type Register = (method: "GET" | "POST", pattern: string, route: Route) => void;

const asText = (value: unknown): string => (typeof value === "string" ? value : "");
const asNumber = (value: unknown): number => (typeof value === "number" ? value : 0);

function recordRow(info: SessionRecordInfo): RecordRow {
  return {
    id: info.id,
    sessionId: info.sessionId,
    projectId: info.projectId,
    trigger: info.trigger,
    status: info.status,
    title: info.title,
    createdAt: info.createdAt,
  };
}

/** One session as listed, built from the same view other sessions are given. */
function sessionRow(
  db: BrainDb,
  id: string,
  titles: ReadonlyMap<string, string> = newestRecordTitles(db, id),
): SessionRow | null {
  const found = getSession(db, id);
  if (found === null) return null;
  const s = publicView(found);
  const count = db.sqlite
    .prepare("SELECT COUNT(*) AS n FROM session_record WHERE session_id = ?")
    .get(id);
  const last = db.sqlite
    .prepare("SELECT kind, summary FROM checkpoint WHERE session_id = ? ORDER BY id DESC LIMIT 1")
    .get(id);
  return {
    id: s.id,
    title: sessionTitle(s, titles.get(id)),
    host: s.host,
    projectId: s.projectId,
    role: s.role,
    startedAt: s.startedAt,
    lastSeenAt: s.lastSeenAt,
    endedAt: s.endedAt,
    state: s.state,
    records: asNumber(count?.["n"]),
    latest:
      last === undefined ? null : { kind: asText(last["kind"]), summary: asText(last["summary"]) },
  };
}

const SORTS: Record<string, (a: SessionRow, b: SessionRow) => number> = {
  date: (a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt),
  host: (a, b) => a.host.localeCompare(b.host),
  project: (a, b) => (a.projectId ?? "\uffff").localeCompare(b.projectId ?? "\uffff"),
  records: (a, b) => b.records - a.records,
};

/** An ISO time against a bound given as a date or a time: a date bound covers its whole day. */
const notAfter = (at: string, to: string): boolean => at.slice(0, to.length) <= to;

export function listSessionRows(
  db: BrainDb,
  url: URL,
): { rows: SessionRow[]; page: number; pages: number; total: number } {
  const project = url.searchParams.get("project") ?? "";
  const host = url.searchParams.get("host") ?? "";
  const status = url.searchParams.get("status") ?? "";
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? "";
  const sort = SORTS[url.searchParams.get("sort") ?? ""] ?? SORTS["date"];
  const all: SessionRow[] = [];
  const titles = newestRecordTitles(db);
  for (const r of db.sqlite.prepare("SELECT id FROM session").all()) {
    const row = sessionRow(db, asText(r["id"]), titles);
    if (row !== null) all.push(row);
  }
  const hits = all
    .filter(
      (s) =>
        (project === "" || s.projectId === project) &&
        (host === "" || s.host === host) &&
        (status === "" || s.state === status) &&
        (from === "" || s.startedAt >= from) &&
        (to === "" || notAfter(s.startedAt, to)),
    )
    .sort((a, b) => (sort?.(a, b) ?? 0) || a.id.localeCompare(b.id));
  const page = pageOf(url);
  return {
    rows: hits.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    page,
    pages: Math.max(1, Math.ceil(hits.length / PAGE_SIZE)),
    total: hits.length,
  };
}

/** The most checkpoints one session page lists. */
const CHECKPOINT_CAP = 1000;

export function sessionPage(
  db: BrainDb,
  id: string,
): {
  session: SessionRow;
  checkpoints: { id: number; kind: string; area: string; summary: string; createdAt: string }[];
  records: RecordRow[];
  /** The session has more checkpoints than are listed (the newest are kept). */
  truncated: boolean;
} {
  const session = sessionRow(db, id);
  if (session === null) throw new NotFoundError(`Session ${id}`);
  // One more than is listed, to know whether there are more.
  const found = checkpointsOf(db, id, CHECKPOINT_CAP + 1);
  return {
    session,
    truncated: found.length > CHECKPOINT_CAP,
    checkpoints: found.slice(0, CHECKPOINT_CAP).map((c) => ({
      id: c.id,
      kind: c.kind,
      area: c.area,
      summary: c.summary,
      createdAt: c.createdAt,
    })),
    records: recordsOfSession(db, id).map(recordRow),
  };
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

export function recordPage(db: BrainDb, id: string): RecordPage {
  const found = getSessionRecord(db, id);
  if (found === null) throw new NotFoundError(`Record ${id}`);
  const { body } = found;
  return {
    record: recordRow(found.info),
    body: {
      achieved: body.achieved,
      decisions: body.decisions,
      questions: body.questions,
      choices: body.choices,
      openItems: body.openItems,
      // An id that names a forgotten entry or an untracked document comes back marked missing.
      entries: strings(body.entries).map((e) => refFor(db, e)),
      documents: strings(body.artifacts).map((d) => documentRefFor(db, d)),
    },
  };
}

export function searchSessionRows(
  db: BrainDb,
  url: URL,
): { rows: (RecordRow & { snippet: string; host: string })[]; page: number; pages: number } {
  const page = pageOf(url);
  const match = ftsMatch(url.searchParams.get("q") ?? "");
  if (match === null) return { rows: [], page, pages: 1 };
  const project = url.searchParams.get("project") ?? "";
  const from = `FROM session_record_fts
    JOIN session_record r ON r.id = session_record_fts.record_id
    JOIN session s ON s.id = r.session_id
    WHERE session_record_fts MATCH ? ${project === "" ? "" : "AND r.project_id = ?"}`;
  const params = project === "" ? [match] : [match, project];
  const total = asNumber(db.sqlite.prepare(`SELECT COUNT(*) AS n ${from}`).get(...params)?.["n"]);
  const found = db.sqlite
    .prepare(
      `SELECT r.id AS record_id, s.host AS host,
              snippet(session_record_fts, 2, '', '', ' … ', 24) AS snippet
       ${from} ORDER BY bm25(session_record_fts), r.id LIMIT ${String(PAGE_SIZE)} OFFSET ?`,
    )
    .all(...params, (page - 1) * PAGE_SIZE);
  const rows: (RecordRow & { snippet: string; host: string })[] = [];
  for (const r of found) {
    const info = getSessionRecord(db, asText(r["record_id"]))?.info;
    if (info === undefined) continue;
    const snippet = asText(r["snippet"]);
    rows.push({
      ...recordRow(info),
      snippet: snippet === "" ? info.title : snippet,
      host: asText(r["host"]),
    });
  }
  return { rows, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

export function registerSessionRoutes(add: Register): void {
  add("GET", "/api/sessions", ({ db, url }) => listSessionRows(viewOf(db), url));
  add("GET", "/api/sessions/:id", ({ db, params }) => sessionPage(viewOf(db), params["id"] ?? ""));
  add("GET", "/api/records/:id", ({ db, params }) => recordPage(viewOf(db), params["id"] ?? ""));
  add("GET", "/api/search/sessions", ({ db, url }) => searchSessionRows(viewOf(db), url));
}
