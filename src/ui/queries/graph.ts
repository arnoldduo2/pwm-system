import { variantLinks } from "../../storage/links.js";
import type { BrainDb } from "../../storage/db.js";
import { NotFoundError } from "../../storage/store.js";
import { BadRequest } from "../types.js";
import type {
  GraphEdge,
  GraphEdgeKind,
  GraphNode,
  GraphNodeKind,
  GraphReply,
  Route,
} from "../types.js";
import { hostLabel, newestRecordTitles, sessionTitle } from "../session-title.js";
import { SENSITIVE_LABEL, everSensitiveIds, refFor, viewOf } from "../visible.js";
import { allMeta, type Meta } from "./entries.js";
import { proposalSensitiveWith } from "./review.js";
import type { ProposalPayload } from "../../domain/learning.js";

type Register = (method: "GET" | "POST", pattern: string, route: Route) => void;

/** The most nodes one reply carries. */
export const GRAPH_NODE_CAP = 500;
/** The most edges one reply carries. The brief names no number; this is the server's own. */
export const GRAPH_EDGE_CAP = 2000;
const DEFAULT_DEPTH = 2;
const MAX_DEPTH = 2;

const NODE_KINDS: readonly GraphNodeKind[] = [
  "project",
  "entry",
  "session",
  "record",
  "document",
  "proposal",
];

/** In the order an over-full reply keeps them: the meaning-bearing links first, membership last. */
const EDGE_KINDS: readonly GraphEdgeKind[] = [
  "replaced-by",
  "variant-of",
  "depends-on",
  "disputes",
  "evidence",
  "proposes",
  "mentions",
  "record-of",
  "produced-in",
  "belongs-to",
];

const asText = (value: unknown): string => (typeof value === "string" ? value : "");
const asNullable = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

interface Facts {
  /** The project the row belongs to; for a project, itself. */
  readonly projectId: string | null;
  readonly recency: string;
}

/** Everything the graph can name, read once with a fixed number of queries. */
interface Universe {
  readonly projects: Map<string, { name: string; private: boolean }>;
  readonly metas: Map<string, Meta>;
  /** Entries that have or ever had a sensitive revision. */
  readonly ever: Set<string>;
  readonly sessions: Map<string, Facts & { host: string; startedAt: string }>;
  readonly documents: Map<
    string,
    Facts & { kind: string; title: string; sessionId: string | null }
  >;
  readonly records: Map<string, Facts & { title: string; status: string; sessionId: string }>;
  readonly proposals: Map<
    string,
    Facts & { kind: string; target: string | null; result: string | null; payload: ProposalPayload }
  >;
}

function payloadOf(raw: unknown): ProposalPayload {
  try {
    const parsed: unknown = JSON.parse(asText(raw));
    if (typeof parsed === "object" && parsed !== null) return parsed as ProposalPayload;
  } catch {
    // an unreadable payload shows no words
  }
  return { reason: "" };
}

function universe(db: BrainDb): Universe {
  const projects = new Map<string, { name: string; private: boolean }>();
  for (const r of db.sqlite.prepare("SELECT id, name, visibility FROM project").all()) {
    projects.set(asText(r["id"]), {
      name: asText(r["name"]),
      private: r["visibility"] === "private",
    });
  }
  const metas = new Map<string, Meta>();
  for (const m of allMeta(db)) metas.set(m.id, m);
  const sessions: Universe["sessions"] = new Map();
  for (const r of db.sqlite
    .prepare("SELECT id, host, project_id, started_at, last_seen_at FROM session")
    .all()) {
    sessions.set(asText(r["id"]), {
      projectId: asNullable(r["project_id"]),
      recency: asText(r["last_seen_at"]),
      host: asText(r["host"]),
      startedAt: asText(r["started_at"]),
    });
  }
  const documents: Universe["documents"] = new Map();
  for (const r of db.sqlite
    .prepare("SELECT id, project_id, kind, title, session_id, updated_at FROM artifact")
    .all()) {
    documents.set(asText(r["id"]), {
      projectId: asNullable(r["project_id"]),
      recency: asText(r["updated_at"]),
      kind: asText(r["kind"]),
      title: asText(r["title"]),
      sessionId: asNullable(r["session_id"]),
    });
  }
  const records: Universe["records"] = new Map();
  for (const r of db.sqlite
    .prepare("SELECT id, session_id, project_id, title, status, created_at FROM session_record")
    .all()) {
    records.set(asText(r["id"]), {
      projectId: asNullable(r["project_id"]),
      recency: asText(r["created_at"]),
      title: asText(r["title"]),
      status: asText(r["status"]),
      sessionId: asText(r["session_id"]),
    });
  }
  const proposals: Universe["proposals"] = new Map();
  for (const r of db.sqlite
    .prepare(
      `SELECT id, project_id, kind, payload, target_entry_id, result_entry_id, created_at
       FROM proposal WHERE status = 'open'`,
    )
    .all()) {
    proposals.set(String(r["id"]), {
      projectId: asNullable(r["project_id"]),
      recency: asText(r["created_at"]),
      kind: asText(r["kind"]),
      target: asNullable(r["target_entry_id"]),
      result: asNullable(r["result_entry_id"]),
      payload: payloadOf(r["payload"]),
    });
  }
  return { projects, metas, ever: everSensitiveIds(db), sessions, documents, records, proposals };
}

const nodeId = (kind: GraphNodeKind, id: string): string => `${kind}:${id}`;

/** Plain code-unit order: the same on every machine, whatever its locale. */
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** One node of the graph before it is named. */
interface Cand {
  readonly id: string;
  readonly kind: GraphNodeKind;
  readonly raw: string;
  readonly recency: string;
  /** Something links to it but the row is gone. */
  readonly missing: boolean;
  /** A fixed label for a node that stands for text that named no row; never that text. */
  readonly label?: string;
}

function factsOf(u: Universe, kind: GraphNodeKind, raw: string): Facts | null {
  switch (kind) {
    case "project":
      return u.projects.has(raw) ? { projectId: raw, recency: "" } : null;
    case "entry": {
      const m = u.metas.get(raw);
      return m === undefined ? null : { projectId: m.projectId, recency: m.updatedAt };
    }
    case "session":
      return u.sessions.get(raw) ?? null;
    case "document":
      return u.documents.get(raw) ?? null;
    case "record":
      return u.records.get(raw) ?? null;
    case "proposal":
      return u.proposals.get(raw) ?? null;
  }
}

interface Built {
  readonly cands: Map<string, Cand>;
  readonly edges: Map<string, GraphEdge>;
}

/**
 * Every link the store holds, as edges between nodes. `scope` is a project id: only links that
 * start in that project are kept, and a link to a row of another project is left out. A link to a
 * row that is gone (deleted, forgotten, untracked) stays, pointing at a node marked missing.
 */
function build(db: BrainDb, u: Universe, scope: string | null): Built {
  const cands = new Map<string, Cand>();
  const edges = new Map<string, GraphEdge>();
  const unresolved: {
    kind: GraphEdgeKind;
    fromKind: GraphNodeKind;
    from: string;
    toKind: GraphNodeKind;
    text: string;
  }[] = [];

  const cand = (kind: GraphNodeKind, raw: string, found: Facts | null): void => {
    const id = nodeId(kind, raw);
    if (!cands.has(id)) {
      cands.set(id, { id, kind, raw, recency: found?.recency ?? "", missing: found === null });
    }
  };
  const inScope = (found: Facts | null): boolean =>
    found !== null && (scope === null || found.projectId === scope);

  const add = (
    kind: GraphEdgeKind,
    fromKind: GraphNodeKind,
    from: string,
    toKind: GraphNodeKind,
    to: string,
    free = false,
  ): void => {
    const source = factsOf(u, fromKind, from);
    if (!inScope(source)) return;
    // An entry that is or was sensitive keeps no evidence pointers on its page, so no edge shows what it
    // cites, whether the pointer names a row or not.
    if (kind === "evidence" && fromKind === "entry" && u.ever.has(from)) return;
    const target = factsOf(u, toKind, to);
    if (free && target === null) {
      // Free text (a pointer, a mention) that names no row: never a node of its own.
      unresolved.push({ kind, fromKind, from, toKind, text: to });
      return;
    }
    // A target that exists elsewhere is another project's: not drawn here.
    if (target !== null && !inScope(target)) return;
    // Only a row that can be forgotten or deleted is drawn as missing.
    if (
      target === null &&
      toKind !== "entry" &&
      toKind !== "document" &&
      toKind !== "record" &&
      toKind !== "session"
    ) {
      return;
    }
    cand(fromKind, from, source);
    cand(toKind, to, target);
    edges.set(`${from}|${kind}|${to}|${fromKind}|${toKind}`, {
      from: nodeId(fromKind, from),
      to: nodeId(toKind, to),
      kind,
    });
  };

  for (const r of db.sqlite
    .prepare("SELECT id, superseded_by FROM entry WHERE superseded_by IS NOT NULL")
    .all()) {
    add("replaced-by", "entry", asText(r["id"]), "entry", asText(r["superseded_by"]));
  }
  const links = variantLinks(db);
  for (const id of u.metas.keys()) {
    for (const parent of links.parents(id)) add("variant-of", "entry", id, "entry", parent);
  }
  for (const r of db.sqlite.prepare("SELECT entry_id, on_entry_id FROM entry_depends").all()) {
    add("depends-on", "entry", asText(r["entry_id"]), "entry", asText(r["on_entry_id"]));
  }
  for (const r of db.sqlite
    .prepare("SELECT a_id, b_id FROM dispute WHERE closed_at IS NULL")
    .all()) {
    add("disputes", "entry", asText(r["a_id"]), "entry", asText(r["b_id"]));
  }
  const evidenceKind: Readonly<Record<string, GraphNodeKind>> = {
    entry: "entry",
    artifact: "document",
    "session-record": "record",
  };
  for (const r of db.sqlite
    .prepare(
      `SELECT entry_id, kind, pointer FROM evidence_reference
       WHERE entry_id IS NOT NULL AND kind IN ('entry', 'artifact', 'session-record')`,
    )
    .all()) {
    const to = evidenceKind[asText(r["kind"])];
    if (to !== undefined)
      add("evidence", "entry", asText(r["entry_id"]), to, asText(r["pointer"]), true);
  }
  for (const [id, m] of u.metas) {
    if (m.projectId !== null) add("belongs-to", "entry", id, "project", m.projectId);
  }
  for (const [id, s] of u.sessions) {
    if (s.projectId !== null) add("belongs-to", "session", id, "project", s.projectId);
  }
  for (const [id, d] of u.documents) {
    if (d.projectId !== null) add("belongs-to", "document", id, "project", d.projectId);
    if (d.sessionId !== null) add("produced-in", "document", id, "session", d.sessionId, true);
  }
  for (const [id, r] of u.records) add("record-of", "record", id, "session", r.sessionId);
  // A record's body lists the entries and documents it names. A body that is not JSON is skipped.
  for (const r of db.sqlite
    .prepare(
      `SELECT r.id AS id, 'entry' AS kind, j.value AS target
         FROM (SELECT id, body FROM session_record WHERE json_valid(body)) r,
              json_each(r.body, '$.entries') j
         WHERE j.type = 'text' AND j.fullkey LIKE '$.entries[%'
       UNION ALL
       SELECT r.id, 'document', j.value
         FROM (SELECT id, body FROM session_record WHERE json_valid(body)) r,
              json_each(r.body, '$.artifacts') j
         WHERE j.type = 'text' AND j.fullkey LIKE '$.artifacts[%'`,
    )
    .all()) {
    const kind = r["kind"] === "document" ? "document" : "entry";
    add("mentions", "record", asText(r["id"]), kind, asText(r["target"]), true);
  }
  for (const [id, p] of u.proposals) {
    for (const target of new Set([p.target, p.result])) {
      if (target !== null) add("proposes", "proposal", id, "entry", target);
    }
  }
  // Number the unresolved targets in a fixed order, one node for each distinct text. The text is
  // used to sort and to tell two apart, and goes no further.
  const distinct = [...new Set(unresolved.map((x) => `${x.toKind}\u0000${x.text}`))].sort(compare);
  const numbered = new Map(distinct.map((key, n) => [key, n + 1]));
  for (const x of unresolved) {
    const n = numbered.get(`${x.toKind}\u0000${x.text}`) ?? 0;
    const id = `missing:${x.toKind}:${String(n)}`;
    if (!cands.has(id)) {
      cands.set(id, {
        id,
        kind: x.toKind,
        raw: id,
        recency: "",
        missing: true,
        label: `missing ${x.toKind}`,
      });
    }
    const source = factsOf(u, x.fromKind, x.from);
    cand(x.fromKind, x.from, source);
    edges.set(`${x.from}|${x.kind}|${id}|${x.fromKind}|${x.toKind}`, {
      from: nodeId(x.fromKind, x.from),
      to: id,
      kind: x.kind,
    });
  }
  return { cands, edges };
}

function csvOf<T extends string>(url: URL, name: string, allowed: readonly T[]): ReadonlySet<T> {
  const raw = url.searchParams.get(name);
  // Absent or empty: no filter.
  if (raw === null || raw === "") return new Set(allowed);
  const picked = new Set<T>();
  for (const part of raw.split(",")) {
    const found = allowed.find((a) => a === part);
    if (found === undefined) throw new BadRequest(`bad ${name}`);
    picked.add(found);
  }
  return picked;
}

function parseCentre(raw: string): { kind: GraphNodeKind; raw: string } {
  const at = raw.indexOf(":");
  if (at > 0) {
    const kind = NODE_KINDS.find((k) => k === raw.slice(0, at));
    if (kind !== undefined && raw.length > at + 1) return { kind, raw: raw.slice(at + 1) };
  }
  // A bare id is an entry's: the entry page asks for its own neighbourhood with it.
  return { kind: "entry", raw };
}

/** The nodes within `depth` steps of the centre. A project is a leaf: it is not walked through. */
function neighbourhood(
  built: Built,
  centre: string,
  depth: number,
): { found: Set<string>; steps: Map<string, number> } {
  const next = new Map<string, string[]>();
  const link = (a: string, b: string): void => {
    const list = next.get(a);
    if (list === undefined) next.set(a, [b]);
    else list.push(b);
  };
  for (const e of built.edges.values()) {
    link(e.from, e.to);
    link(e.to, e.from);
  }
  const steps = new Map<string, number>([[centre, 0]]);
  let level = [centre];
  for (let step = 1; step <= depth; step++) {
    const following: string[] = [];
    for (const id of level) {
      if (id !== centre && id.startsWith("project:")) continue;
      for (const other of next.get(id) ?? []) {
        if (steps.has(other)) continue;
        steps.set(other, step);
        following.push(other);
      }
    }
    level = following;
  }
  return { found: new Set(steps.keys()), steps };
}

/** What is kept first when the cap bites: entries, then the other rows, then missing nodes. */
const rank = (c: Cand): number => (c.missing ? 2 : c.kind === "entry" ? 0 : 1);

const byKeep = (a: Cand, b: Cand): number =>
  rank(a) - rank(b) || compare(b.recency, a.recency) || compare(a.id, b.id);

/** Names the nodes that are kept. Entry labels come from `refFor`, so a sensitive one is never read. */
function describe(db: BrainDb, u: Universe, kept: readonly Cand[]): GraphNode[] {
  const titles = newestRecordTitles(db);
  const privateProject = (projectId: string | null): boolean =>
    projectId !== null && u.projects.get(projectId)?.private === true;
  return kept.map((c): GraphNode => {
    const base = { id: c.id, kind: c.kind };
    if (c.missing) return { ...base, label: c.label ?? c.raw, missing: true };
    switch (c.kind) {
      case "project": {
        const p = u.projects.get(c.raw);
        return {
          ...base,
          label: p?.name ?? c.raw,
          ...(p?.private === true ? { sub: "private", private: true as const } : {}),
        };
      }
      case "entry": {
        const ref = refFor(db, c.raw);
        const meta = u.metas.get(c.raw);
        const sub =
          meta === undefined
            ? undefined
            : meta.sensitive
              ? SENSITIVE_LABEL
              : `${meta.type}, ${meta.state}`;
        // The kind and state say what `sub` says, so they go only where `sub` shows them.
        const shown =
          meta !== undefined && !meta.sensitive ? { entryType: meta.type, state: meta.state } : {};
        return {
          ...base,
          label: ref.label,
          ...(sub === undefined ? {} : { sub }),
          ...shown,
          ...(meta?.sensitive === true ? { sensitive: true as const } : {}),
          ...(ref.missing === true ? { missing: true as const } : {}),
          ...(ref.private === true ? { private: true as const } : {}),
        };
      }
      case "session": {
        const s = u.sessions.get(c.raw);
        if (s === undefined) return { ...base, label: c.raw };
        return {
          ...base,
          label: sessionTitle(s, titles.get(c.raw)),
          sub: hostLabel(s.host),
          ...(privateProject(s.projectId) ? { private: true as const } : {}),
        };
      }
      case "record": {
        const r = u.records.get(c.raw);
        if (r === undefined) return { ...base, label: c.raw };
        return {
          ...base,
          label: r.title,
          sub: r.status,
          ...(privateProject(r.projectId) ? { private: true as const } : {}),
        };
      }
      case "document": {
        const d = u.documents.get(c.raw);
        return {
          ...base,
          label: d?.title ?? c.raw,
          sub: d?.kind ?? "",
          ...(privateProject(d?.projectId ?? null) ? { private: true as const } : {}),
        };
      }
      case "proposal": {
        const p = u.proposals.get(c.raw);
        return {
          ...base,
          label: `proposal p${c.raw}`,
          sub: p?.kind ?? "",
          sensitive:
            p !== undefined &&
            proposalSensitiveWith(p.payload, [p.target, p.result], (id) => u.ever.has(id)),
          ...(privateProject(p?.projectId ?? null) ? { private: true as const } : {}),
        };
      }
    }
  });
}

/**
 * The memory graph of one project, or of the neighbourhood of one node.
 *
 * Cost, honestly: the reply is capped, but each request first loads the store's sessions,
 * documents, records, open proposals and entry metas into memory, and every link, before it cuts.
 * That is not narrowed to the project in project mode on purpose: a link to a row of another
 * project must be told apart from a link to a row that is gone, which needs every row's id. It is
 * ids and short columns, a local store's worth.
 *
 * Free text never becomes a node: the target of an evidence pointer, a record's mention or a
 * document's session that names no row is drawn as a fixed-label missing node whose id is a
 * number, never the text; from a sensitive entry it is not drawn. Ids from id columns (the
 * structural links) keep their own id on a missing node.
 *
 * Queries: a fixed set to read the store's rows and links, whatever its size. Naming the kept
 * nodes reads each kept entry (`refFor`) once, so those reads are bounded by the node cap, not by
 * the store.
 */
export function graphOf(db: BrainDb, url: URL): GraphReply {
  const project = url.searchParams.get("project");
  const around = url.searchParams.get("around");
  if ((project === null || project === "") === (around === null || around === "")) {
    throw new BadRequest("name one of project or around");
  }
  const kinds = csvOf(url, "kinds", NODE_KINDS);
  const edgeKinds = csvOf(url, "edges", EDGE_KINDS);
  let depth = DEFAULT_DEPTH;
  const named = url.searchParams.get("depth");
  if (named !== null) {
    if (!/^[0-9]$/.test(named)) throw new BadRequest("bad depth");
    depth = Number(named);
    if (depth < 1 || depth > MAX_DEPTH) throw new BadRequest("bad depth");
  }

  const u = universe(db);
  let primary: string;
  let candidates: Cand[];
  let built: Built;
  if (project !== null && project !== "") {
    if (!u.projects.has(project)) throw new NotFoundError(`Project ${project}`);
    built = build(db, u, project);
    primary = nodeId("project", project);
    const members = new Map(built.cands);
    const add = (kind: GraphNodeKind, raw: string, found: Facts): void => {
      const id = nodeId(kind, raw);
      if (!members.has(id))
        members.set(id, { id, kind, raw, recency: found.recency, missing: false });
    };
    add("project", project, { projectId: project, recency: "" });
    for (const [id, m] of u.metas)
      if (m.projectId === project) add("entry", id, { projectId: project, recency: m.updatedAt });
    for (const [id, s] of u.sessions) if (s.projectId === project) add("session", id, s);
    for (const [id, d] of u.documents) if (d.projectId === project) add("document", id, d);
    for (const [id, r] of u.records) if (r.projectId === project) add("record", id, r);
    for (const [id, p] of u.proposals) if (p.projectId === project) add("proposal", id, p);
    candidates = [...members.values()];
  } else {
    const centre = parseCentre(around ?? "");
    if (factsOf(u, centre.kind, centre.raw) === null)
      throw new NotFoundError(`Node ${around ?? ""}`);
    built = build(db, u, null);
    primary = nodeId(centre.kind, centre.raw);
    const { found } = neighbourhood(built, primary, depth);
    const known = new Map(built.cands);
    candidates = [...found].flatMap((id) => {
      const c = known.get(id);
      if (c !== undefined) return [c];
      // The centre may have no link at all, so it is not among the edges' nodes.
      const f = factsOf(u, centre.kind, centre.raw);
      return id === primary && f !== null
        ? [{ id, kind: centre.kind, raw: centre.raw, recency: f.recency, missing: false }]
        : [];
    });
  }

  // The centre of a neighbourhood stays whatever the filter says; a project is filtered like any node.
  const wanted = candidates.filter(
    (c) => (around !== null && c.id === primary) || kinds.has(c.kind),
  );
  wanted.sort((a, b) => (a.id === primary ? -1 : b.id === primary ? 1 : byKeep(a, b)));
  const kept = wanted.slice(0, GRAPH_NODE_CAP);
  const keptIds = new Set(kept.map((c) => c.id));
  const allIds = new Set(wanted.map((c) => c.id));

  const order = (e: GraphEdge): number => EDGE_KINDS.indexOf(e.kind);
  const matching = [...built.edges.values()]
    .filter((e) => edgeKinds.has(e.kind) && allIds.has(e.from) && allIds.has(e.to))
    .sort((a, b) => order(a) - order(b) || compare(a.from, b.from) || compare(a.to, b.to));
  const inside = matching.filter((e) => keptIds.has(e.from) && keptIds.has(e.to));
  const edges = inside.slice(0, GRAPH_EDGE_CAP);

  return {
    nodes: describe(db, u, kept),
    edges,
    truncated: wanted.length > kept.length || inside.length > edges.length,
    total: { nodes: wanted.length, edges: matching.length },
    limit: { nodes: GRAPH_NODE_CAP, edges: GRAPH_EDGE_CAP },
  };
}

export function registerGraphRoutes(add: Register): void {
  add("GET", "/api/graph", ({ db, url }) => graphOf(viewOf(db), url));
}
