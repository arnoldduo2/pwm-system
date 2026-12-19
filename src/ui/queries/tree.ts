import type { BrainDb } from "../../storage/db.js";
import { NotFoundError } from "../../storage/store.js";
import { BadRequest } from "../types.js";
import type { ProjectRow, Ref, Route, TreeNode } from "../types.js";
import { documentRefFor, isPrivateProject, refFor, viewOf } from "../visible.js";
import { PAGE_SIZE, allMeta, pageOf, type Meta } from "./entries.js";

type Register = (method: "GET" | "POST", pattern: string, route: Route) => void;

const asText = (value: unknown): string => (typeof value === "string" ? value : "");
const asNumber = (value: unknown): number => (typeof value === "number" ? value : 0);

/** The hosts the tree names, in the order it shows them. */
const HOSTS: readonly (readonly [string, string])[] = [
  ["claude-code", "Claude Code"],
  ["codex", "Codex"],
  ["opencode", "OpenCode"],
  ["antigravity", "Antigravity"],
  ["mcp", "MCP"],
];
const SEED_LABEL = "owner / seed";

const hostLabel = (host: string): string => HOSTS.find(([id]) => id === host)?.[1] ?? host;

/** The entry groups of the by-kind tree. */
const KINDS: readonly (readonly [string, string])[] = [
  ["decision", "Decisions"],
  ["fact", "Facts"],
  ["procedure", "Procedures"],
  ["constraint", "Constraints"],
  ["skill", "Skills"],
];

const SESSION_GROUPS = ["records", "entries", "proposals", "documents"] as const;
type SessionGroup = (typeof SESSION_GROUPS)[number];

const SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** What a node key asks for. Keys are made and read only here. */
type Key =
  | { kind: "entries"; type: string }
  | { kind: "sessions" }
  | { kind: "documents" }
  | { kind: "review" }
  | { kind: "host"; host: string }
  | { kind: "seed" }
  | { kind: "seed-entries" }
  | { kind: "seed-documents" }
  | { kind: "session"; id: string }
  | { kind: "session-group"; id: string; group: SessionGroup };

function parseKey(by: "kind" | "source", node: string): Key {
  const bad = (): never => {
    throw new BadRequest("bad node key");
  };
  const parts = node.split(":");
  const [head, a, b] = parts;
  if (by === "kind") {
    if (head !== "kind" || parts.length !== 2 || a === undefined) return bad();
    if (KINDS.some(([type]) => type === a)) return { kind: "entries", type: a };
    if (a === "sessions") return { kind: "sessions" };
    if (a === "documents") return { kind: "documents" };
    if (a === "review") return { kind: "review" };
    return bad();
  }
  if (head === "seed" && parts.length === 1) return { kind: "seed" };
  if (head === "seed" && parts.length === 2) {
    if (a === "entries") return { kind: "seed-entries" };
    if (a === "documents") return { kind: "seed-documents" };
    return bad();
  }
  if (head === "host" && parts.length === 2 && a !== undefined && a !== "") {
    try {
      return { kind: "host", host: decodeURIComponent(a) };
    } catch {
      return bad();
    }
  }
  if (head === "session" && a !== undefined && SESSION_ID.test(a)) {
    if (parts.length === 2) return { kind: "session", id: a };
    const group = SESSION_GROUPS.find((g) => g === b);
    if (parts.length === 3 && group !== undefined) return { kind: "session-group", id: a, group };
  }
  return bad();
}

const hostKey = (host: string): string => `host:${encodeURIComponent(host)}`;

interface SessionInfo {
  readonly id: string;
  readonly host: string;
  readonly projectId: string | null;
  readonly lastSeenAt: string;
}

/** Everything one tree request needs about one project, read once. */
interface Scope {
  readonly db: BrainDb;
  readonly project: string;
  readonly metas: readonly Meta[];
  readonly sessions: ReadonlyMap<string, SessionInfo>;
  readonly documents: readonly { id: string; sessionId: string | null }[];
}

function scopeOf(db: BrainDb, project: string): Scope {
  const exists = db.sqlite.prepare("SELECT 1 FROM project WHERE id = ?").get(project);
  if (exists === undefined) throw new NotFoundError(`Project ${project}`);
  const sessions = new Map<string, SessionInfo>();
  for (const r of db.sqlite
    .prepare("SELECT id, host, project_id, last_seen_at FROM session")
    .all()) {
    const id = asText(r["id"]);
    sessions.set(id, {
      id,
      host: asText(r["host"]),
      projectId: typeof r["project_id"] === "string" ? r["project_id"] : null,
      lastSeenAt: asText(r["last_seen_at"]),
    });
  }
  const documents = db.sqlite
    .prepare("SELECT id, session_id FROM artifact WHERE project_id = ? ORDER BY id")
    .all(project)
    .map((r) => ({
      id: asText(r["id"]),
      sessionId:
        typeof r["session_id"] === "string" && r["session_id"] !== "" ? r["session_id"] : null,
    }));
  return {
    db,
    project,
    metas: allMeta(db).filter((m) => m.projectId === project),
    sessions,
    documents,
  };
}

/** The session an entry came from, when that session still exists; else it is owner / seed. */
const entrySession = (scope: Scope, m: Meta): string | null =>
  m.source.sessionId !== null && scope.sessions.has(m.source.sessionId) ? m.source.sessionId : null;

const documentSession = (scope: Scope, sessionId: string | null): string | null =>
  sessionId !== null && scope.sessions.has(sessionId) ? sessionId : null;

/**
 * The sessions shown under this project: those started in it, and those that supplied one of its
 * entries or documents even when started elsewhere.
 */
function treeSessions(scope: Scope): SessionInfo[] {
  const ids = new Set<string>();
  for (const s of scope.sessions.values()) if (s.projectId === scope.project) ids.add(s.id);
  for (const m of scope.metas) {
    const id = entrySession(scope, m);
    if (id !== null) ids.add(id);
  }
  for (const d of scope.documents) {
    const id = documentSession(scope, d.sessionId);
    if (id !== null) ids.add(id);
  }
  const found: SessionInfo[] = [];
  for (const id of ids) {
    const s = scope.sessions.get(id);
    if (s !== undefined) found.push(s);
  }
  return found.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt) || a.id.localeCompare(b.id));
}

const slice = <T>(items: readonly T[], url: URL): T[] => {
  const page = pageOf(url);
  return items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
};

const group = (key: string, label: string, count: number): TreeNode => ({
  key,
  label,
  count,
  ...(count > 0 ? { lazy: true as const } : {}),
});

const leaf = (key: string, ref: Ref): TreeNode => ({ key, label: ref.label, count: 0, ref });

const newestFirst = (a: Meta, b: Meta): number =>
  b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);

const entryLeaves = (scope: Scope, metas: readonly Meta[], url: URL): TreeNode[] =>
  slice([...metas].sort(newestFirst), url).map((m) =>
    leaf(`entry:${m.id}`, refFor(scope.db, m.id)),
  );

const documentLeaves = (scope: Scope, ids: readonly string[], url: URL): TreeNode[] =>
  slice(ids, url).map((id) => leaf(`document:${id}`, documentRefFor(scope.db, id)));

function sessionRef(s: SessionInfo): Ref {
  return { id: s.id, kind: "session", label: `${hostLabel(s.host)} session ${s.id}` };
}

function countOf(db: BrainDb, sql: string, ...params: string[]): number {
  return asNumber(db.sqlite.prepare(sql).get(...params)?.["n"]);
}

function byKindTop(scope: Scope): TreeNode[] {
  const nodes = KINDS.map(([type, label]) =>
    group(`kind:${type}`, label, scope.metas.filter((m) => m.type === type).length),
  );
  const sessions = countOf(
    scope.db,
    "SELECT COUNT(*) AS n FROM session WHERE project_id = ?",
    scope.project,
  );
  // Open items of this project: the same "not closed" the status count uses. Only counted here.
  const review = countOf(
    scope.db,
    "SELECT COUNT(*) AS n FROM review_item WHERE project_id = ? AND state <> 'closed'",
    scope.project,
  );
  return [
    ...nodes,
    group("kind:sessions", "Sessions", sessions),
    group("kind:documents", "Documents", scope.documents.length),
    { key: "kind:review", label: "Review queue", count: review },
  ];
}

function bySourceTop(scope: Scope): TreeNode[] {
  const perHost = new Map<string, number>();
  for (const s of treeSessions(scope)) perHost.set(s.host, (perHost.get(s.host) ?? 0) + 1);
  const known = new Set(HOSTS.map(([id]) => id));
  const order = [
    ...HOSTS.map(([id]) => id).filter((id) => perHost.has(id)),
    ...[...perHost.keys()].filter((id) => !known.has(id)).sort(),
  ];
  const nodes = order.map((host) => group(hostKey(host), hostLabel(host), perHost.get(host) ?? 0));
  const seed =
    scope.metas.filter((m) => entrySession(scope, m) === null).length +
    scope.documents.filter((d) => documentSession(scope, d.sessionId) === null).length;
  return seed > 0 ? [...nodes, group("seed", SEED_LABEL, seed)] : nodes;
}

function sessionNodes(scope: Scope, host: string, url: URL): TreeNode[] {
  return slice(
    treeSessions(scope).filter((s) => s.host === host),
    url,
  ).map((s) => {
    const items = sessionItems(scope, s.id);
    const total = items.records + items.entries.length + items.proposals + items.documents.length;
    return { ...group(`session:${s.id}`, sessionRef(s).label, total), ref: sessionRef(s) };
  });
}

function sessionItems(
  scope: Scope,
  id: string,
): { records: number; entries: Meta[]; proposals: number; documents: string[] } {
  const { db } = scope;
  return {
    records: countOf(db, "SELECT COUNT(*) AS n FROM session_record WHERE session_id = ?", id),
    entries: scope.metas.filter((m) => entrySession(scope, m) === id),
    proposals: countOf(
      db,
      "SELECT COUNT(*) AS n FROM proposal WHERE session_id = ? AND status = 'open'",
      id,
    ),
    documents: scope.documents
      .filter((d) => documentSession(scope, d.sessionId) === id)
      .map((d) => d.id),
  };
}

function sessionGroups(scope: Scope, id: string): TreeNode[] {
  if (!treeSessions(scope).some((s) => s.id === id)) throw new NotFoundError(`Session ${id}`);
  const items = sessionItems(scope, id);
  return [
    group(`session:${id}:records`, "Records", items.records),
    group(`session:${id}:entries`, "Entries", items.entries.length),
    group(`session:${id}:proposals`, "Proposals", items.proposals),
    group(`session:${id}:documents`, "Documents", items.documents.length),
  ];
}

function sessionGroupLeaves(scope: Scope, id: string, which: SessionGroup, url: URL): TreeNode[] {
  if (!treeSessions(scope).some((s) => s.id === id)) throw new NotFoundError(`Session ${id}`);
  const { db } = scope;
  const offset = (pageOf(url) - 1) * PAGE_SIZE;
  if (which === "entries") return entryLeaves(scope, sessionItems(scope, id).entries, url);
  if (which === "documents") return documentLeaves(scope, sessionItems(scope, id).documents, url);
  if (which === "records") {
    return db.sqlite
      .prepare(
        `SELECT id, title, project_id FROM session_record WHERE session_id = ?
         ORDER BY created_at DESC, id LIMIT ? OFFSET ?`,
      )
      .all(id, PAGE_SIZE, offset)
      .map((r) => {
        const project = typeof r["project_id"] === "string" ? r["project_id"] : null;
        return leaf(`record:${asText(r["id"])}`, {
          id: asText(r["id"]),
          kind: "record",
          label: asText(r["title"]),
          ...(isPrivateProject(db, project) ? { private: true as const } : {}),
        });
      });
  }
  return db.sqlite
    .prepare(
      `SELECT id, project_id FROM proposal WHERE session_id = ? AND status = 'open'
       ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .all(id, PAGE_SIZE, offset)
    .map((r) => {
      const n = String(asNumber(r["id"]));
      const project = typeof r["project_id"] === "string" ? r["project_id"] : null;
      return leaf(`proposal:${n}`, {
        id: n,
        kind: "proposal",
        label: `proposal p${n}`,
        ...(isPrivateProject(db, project) ? { private: true as const } : {}),
      });
    });
}

export function treeNodes(db: BrainDb, url: URL): TreeNode[] {
  const project = url.searchParams.get("project") ?? "";
  const by = url.searchParams.get("by");
  if (project === "" || (by !== "kind" && by !== "source")) throw new BadRequest("bad tree query");
  const node = url.searchParams.get("node");
  // Parse before reading anything, so a bad key is a 400 whatever the store holds.
  const key = node === null ? null : parseKey(by, node);
  const scope = scopeOf(db, project);
  if (key === null) return by === "kind" ? byKindTop(scope) : bySourceTop(scope);
  switch (key.kind) {
    case "entries":
      return entryLeaves(
        scope,
        scope.metas.filter((m) => m.type === key.type),
        url,
      );
    case "sessions": {
      const rows = treeSessions(scope).filter((s) => s.projectId === project);
      return slice(rows, url).map((s) => leaf(`session:${s.id}`, sessionRef(s)));
    }
    case "documents":
      return documentLeaves(
        scope,
        scope.documents.map((d) => d.id),
        url,
      );
    case "review":
      return [];
    case "host":
      return sessionNodes(scope, key.host, url);
    case "seed":
      return [
        group(
          "seed:entries",
          "Entries",
          scope.metas.filter((m) => entrySession(scope, m) === null).length,
        ),
        group(
          "seed:documents",
          "Documents",
          scope.documents.filter((d) => documentSession(scope, d.sessionId) === null).length,
        ),
      ];
    case "seed-entries":
      return entryLeaves(
        scope,
        scope.metas.filter((m) => entrySession(scope, m) === null),
        url,
      );
    case "seed-documents":
      return documentLeaves(
        scope,
        scope.documents
          .filter((d) => documentSession(scope, d.sessionId) === null)
          .map((d) => d.id),
        url,
      );
    case "session":
      return sessionGroups(scope, key.id);
    case "session-group":
      return sessionGroupLeaves(scope, key.id, key.group, url);
  }
}

export function listProjectRows(db: BrainDb): ProjectRow[] {
  const entries = new Map<string, number>();
  for (const m of allMeta(db)) {
    if (m.projectId !== null) entries.set(m.projectId, (entries.get(m.projectId) ?? 0) + 1);
  }
  const counts = (table: string): Map<string, number> =>
    new Map(
      db.sqlite
        .prepare(
          `SELECT project_id, COUNT(*) AS n FROM ${table} WHERE project_id IS NOT NULL GROUP BY project_id`,
        )
        .all()
        .map((r) => [asText(r["project_id"]), asNumber(r["n"])]),
    );
  const sessions = counts("session");
  const documents = counts("artifact");
  return db.sqlite
    .prepare("SELECT id, name, visibility FROM project ORDER BY id")
    .all()
    .map((r) => {
      const id = asText(r["id"]);
      return {
        id,
        name: asText(r["name"]),
        private: r["visibility"] === "private",
        entries: entries.get(id) ?? 0,
        sessions: sessions.get(id) ?? 0,
        documents: documents.get(id) ?? 0,
      };
    });
}

export function registerTreeRoutes(add: Register): void {
  add("GET", "/api/projects", ({ db }) => listProjectRows(viewOf(db)));
  add("GET", "/api/tree", ({ db, url }) => treeNodes(viewOf(db), url));
}
