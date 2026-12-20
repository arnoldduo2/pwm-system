import { readArtifact } from "../../artifacts/artifacts.js";
import type { ArtifactRecord } from "../../domain/entry.js";
import type { BrainDb } from "../../storage/db.js";
import { NotFoundError, artifactVersions, getArtifact } from "../../storage/store.js";
import type { DocumentRow, Ref, Route } from "../types.js";
import { newestRecordTitles, sessionTitle } from "../session-title.js";
import { refFor, viewOf } from "../visible.js";
import { PAGE_SIZE, pageOf, sorterOf } from "./entries.js";

type Register = (method: "GET" | "POST", pattern: string, route: Route) => void;

const asText = (value: unknown): string => (typeof value === "string" ? value : "");

/** Shown in full on the document page, still bounded. */
const CONTENT_CHARS = 60_000;

const rowOf = (a: ArtifactRecord): DocumentRow => ({
  id: a.id,
  projectId: a.projectId,
  kind: a.kind,
  title: a.title,
  path: a.originPath,
  changedAt: a.updatedAt,
  versions: a.versions,
});

const SORTS: Record<string, (a: DocumentRow, b: DocumentRow) => number> = {
  date: (a, b) => b.changedAt.localeCompare(a.changedAt),
  kind: (a, b) => a.kind.localeCompare(b.kind),
  project: (a, b) => a.projectId.localeCompare(b.projectId),
  title: (a, b) => a.title.localeCompare(b.title),
};

export function listDocumentRows(
  db: BrainDb,
  url: URL,
): { rows: DocumentRow[]; page: number; pages: number; total: number } {
  const project = url.searchParams.get("project") ?? "";
  const sort = sorterOf(url, SORTS);
  const found = db.sqlite
    .prepare(`SELECT id FROM artifact ${project === "" ? "" : "WHERE project_id = ?"}`)
    .all(...(project === "" ? [] : [project]));
  const hits: DocumentRow[] = [];
  for (const r of found) {
    const a = getArtifact(db, asText(r["id"]));
    if (a !== null) hits.push(rowOf(a));
  }
  hits.sort((a, b) => sort(a, b) || a.id.localeCompare(b.id));
  const page = pageOf(url);
  return {
    rows: hits.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    page,
    pages: Math.max(1, Math.ceil(hits.length / PAGE_SIZE)),
    total: hits.length,
  };
}

function sessionRef(db: BrainDb, id: string): Ref {
  const s = db.sqlite.prepare("SELECT host, started_at FROM session WHERE id = ?").get(id);
  if (s === undefined) return { id, kind: "session", label: id, missing: true };
  const title = sessionTitle(
    { host: asText(s["host"]), startedAt: asText(s["started_at"]) },
    newestRecordTitles(db, id).get(id),
  );
  return { id, kind: "session", label: title };
}

export function documentPage(
  db: BrainDb,
  id: string,
): {
  document: DocumentRow;
  versions: { version: number; contentHash: string; size: number; capturedAt: string }[];
  sessions: Ref[];
  entries: Ref[];
  content: string | null;
  /** The content was cut at the page's limit: the document is longer than what is shown. */
  truncated: boolean;
} {
  const artifact = getArtifact(db, id);
  if (artifact === null) throw new NotFoundError(`Artifact ${id}`);
  // The underlying read, on the read-only handle: the same live-file, archived-copy and secret
  // rules as `getArtifact`, without the service's writable open.
  const read = readArtifact(db, id, { maxChars: CONTENT_CHARS });
  const sessionIds = new Set<string>();
  const own = db.sqlite.prepare("SELECT session_id FROM artifact WHERE id = ?").get(id);
  if (typeof own?.["session_id"] === "string" && own["session_id"] !== "") {
    sessionIds.add(own["session_id"]);
  }
  for (const r of db.sqlite
    .prepare(
      `SELECT DISTINCT session_id FROM session_record
       WHERE json_valid(body) AND EXISTS (SELECT 1 FROM json_each(body, '$.artifacts') WHERE value = ?)`,
    )
    .all(id)) {
    sessionIds.add(asText(r["session_id"]));
  }
  const entryIds = db.sqlite
    .prepare(
      `SELECT DISTINCT entry_id FROM evidence_reference
       WHERE kind = 'artifact' AND pointer = ? AND entry_id IS NOT NULL ORDER BY entry_id`,
    )
    .all(id)
    .map((r) => asText(r["entry_id"]));
  return {
    document: rowOf(artifact),
    versions: artifactVersions(db, id).map((v) => ({
      version: v.version,
      contentHash: v.contentHash,
      size: v.size,
      capturedAt: v.capturedAt,
    })),
    sessions: [...sessionIds].map((s) => sessionRef(db, s)),
    entries: entryIds.map((e) => refFor(db, e)),
    content: read.from === "none" ? null : read.text,
    truncated: read.from !== "none" && read.truncated,
  };
}

export function registerDocumentRoutes(add: Register): void {
  add("GET", "/api/documents", ({ db, url }) => listDocumentRows(viewOf(db), url));
  add("GET", "/api/documents/:id", ({ db, params }) =>
    documentPage(viewOf(db), params["id"] ?? ""),
  );
}
