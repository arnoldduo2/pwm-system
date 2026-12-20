import { decisionOf } from "../../memory/decisions.js";
import { predecessorsOf } from "../../memory/aging.js";
import { openDisputesOf } from "../../memory/records.js";
import { skillRecordOf } from "../../memory/skills.js";
import type { BrainDb } from "../../storage/db.js";
import { unconfirmedIds } from "../../storage/learn-write.js";
import {
  NOT_FORGOTTEN_SQL,
  NotFoundError,
  ftsMatch,
  getEntry,
  revisionHistory,
} from "../../storage/store.js";
import { allowedActions } from "../allowed.js";
import { BadRequest } from "../types.js";
import type { EntryPage, EntryRow, EntryRowState, Ref, Route } from "../types.js";
import { placeholder, refFor, sensitiveRevisions, shownHash, viewOf } from "../visible.js";

/** One page of rows, in every list the UI shows. */
export const PAGE_SIZE = 50;

type Register = (method: "GET" | "POST", pattern: string, route: Route) => void;

/** What is known of an entry without reading its words. */
export interface Meta {
  readonly id: string;
  readonly type: string;
  readonly scope: string;
  readonly projectId: string | null;
  readonly state: EntryRowState;
  readonly critical: boolean;
  readonly unconfirmed: boolean;
  readonly sensitive: boolean;
  readonly private: boolean;
  readonly confidence: number;
  readonly updatedAt: string;
  readonly source: { host: string | null; sessionId: string | null };
}

const asText = (value: unknown): string => (typeof value === "string" ? value : "");
const asNumber = (value: unknown): number => (typeof value === "number" ? value : 0);

/** Which session each entry came from: its proposal's session, or the session that learned it. */
function sourcesOf(db: BrainDb): Map<string, { host: string | null; sessionId: string }> {
  const found = new Map<string, { host: string | null; sessionId: string }>();
  const take = (sql: string): void => {
    for (const r of db.sqlite.prepare(sql).all()) {
      const id = asText(r["entry_id"]);
      // Oldest first, so the session that created the entry wins over one that revised it.
      if (found.has(id)) continue;
      found.set(id, {
        sessionId: asText(r["session_id"]),
        host: typeof r["host"] === "string" ? r["host"] : null,
      });
    }
  };
  take(
    `SELECT p.result_entry_id AS entry_id, p.session_id AS session_id, s.host AS host
     FROM proposal p LEFT JOIN session s ON s.id = p.session_id
     WHERE p.result_entry_id IS NOT NULL AND p.session_id IS NOT NULL ORDER BY p.id`,
  );
  take(
    `SELECT w.entry_id AS entry_id, w.session_id AS session_id, s.host AS host
     FROM learn_write w LEFT JOIN session s ON s.id = w.session_id
     WHERE w.session_id IS NOT NULL ORDER BY w.id`,
  );
  return found;
}

/** Every entry the store still holds, forgotten ones left out. */
export function allMeta(db: BrainDb): Meta[] {
  const found = db.sqlite
    .prepare(
      `SELECT e.id, e.type, e.scope, e.project_id, e.state, r.critical, r.sensitive, r.confidence,
              r.created_at AS updated_at, p.visibility
       FROM entry e
       JOIN entry_revision r ON r.entry_id = e.id AND r.revision = e.current_revision
       LEFT JOIN project p ON p.id = e.project_id
       WHERE ${NOT_FORGOTTEN_SQL}`,
    )
    .all();
  const ids = found.map((r) => asText(r["id"]));
  const waiting = unconfirmedIds(db, ids);
  const disputed = new Set<string>();
  for (const d of openDisputesOf(db, ids)) {
    disputed.add(d.a);
    disputed.add(d.b);
  }
  const sources = sourcesOf(db);
  return found.map((r) => {
    const id = asText(r["id"]);
    const stored = asText(r["state"]);
    const state: EntryRowState =
      stored === "archived" || stored === "superseded"
        ? stored
        : disputed.has(id)
          ? "disputed"
          : "active";
    const from = sources.get(id);
    return {
      id,
      type: asText(r["type"]),
      scope: asText(r["scope"]),
      projectId: typeof r["project_id"] === "string" ? r["project_id"] : null,
      state,
      critical: r["critical"] === 1,
      unconfirmed: waiting.has(id),
      sensitive: r["sensitive"] === 1,
      private: r["visibility"] === "private",
      confidence: asNumber(r["confidence"]),
      updatedAt: asText(r["updated_at"]),
      source: from === undefined ? { host: null, sessionId: null } : { ...from },
    };
  });
}

/** The row the UI lists. Text is read here and only here, and left out when sensitive. */
function rowOf(db: BrainDb, meta: Meta): EntryRow {
  const entry = getEntry(db, meta.id);
  return placeholder({ ...meta, text: entry?.text ?? "" });
}

/** No list has more pages than this; a larger number is a bad request, never an OFFSET. */
const MAX_PAGE = 1_000_000;

export const pageOf = (url: URL): number => {
  const n = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  if (n > MAX_PAGE) throw new BadRequest("bad page");
  return n;
};

const flag = (url: URL, name: string): boolean => {
  const v = url.searchParams.get(name);
  return v === "1" || v === "true";
};

const SORTS: Record<string, (a: Meta, b: Meta) => number> = {
  date: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  kind: (a, b) => a.type.localeCompare(b.type),
  // Entries with no known host go last.
  host: (a, b) => (a.source.host ?? "\uffff").localeCompare(b.source.host ?? "\uffff"),
  project: (a, b) => (a.projectId ?? "\uffff").localeCompare(b.projectId ?? "\uffff"),
};

/**
 * The sorter a `sort` query names; the default, date, when none is named. A name that is not one
 * of the table's own keys (`__proto__`, `constructor`) is a bad request, never a lookup.
 */
export function sorterOf<T>(url: URL, sorts: Readonly<Record<string, T>>): T {
  const name = url.searchParams.get("sort") ?? "";
  const key = name === "" ? "date" : name;
  const found = Object.hasOwn(sorts, key) ? sorts[key] : undefined;
  if (found === undefined) throw new BadRequest("bad sort");
  return found;
}

export function listEntries(
  db: BrainDb,
  url: URL,
): {
  rows: EntryRow[];
  page: number;
  pages: number;
  total: number;
} {
  const project = url.searchParams.get("project") ?? "";
  const type = url.searchParams.get("type") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const sort = sorterOf(url, SORTS);
  const critical = flag(url, "critical");
  const unconfirmed = flag(url, "unconfirmed");
  const hits = allMeta(db)
    .filter(
      (m) =>
        (project === "" || m.projectId === project) &&
        (type === "" || m.type === type) &&
        (state === "" || m.state === state) &&
        (!critical || m.critical) &&
        (!unconfirmed || m.unconfirmed),
    )
    .sort((a, b) => sort(a, b) || a.id.localeCompare(b.id));
  const page = pageOf(url);
  const slice = hits.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  return {
    rows: slice.map((m) => rowOf(db, m)),
    page,
    pages: Math.max(1, Math.ceil(hits.length / PAGE_SIZE)),
    total: hits.length,
  };
}

export function searchEntryRows(
  db: BrainDb,
  url: URL,
): { rows: (EntryRow & { snippet: string | null })[]; page: number; pages: number } {
  const page = pageOf(url);
  const match = ftsMatch(url.searchParams.get("q") ?? "");
  if (match === null) return { rows: [], page, pages: 1 };
  const project = url.searchParams.get("project") ?? "";
  const where = `entry_fts MATCH ? AND ${NOT_FORGOTTEN_SQL}
    ${project === "" ? "" : "AND e.project_id = ?"}`;
  const params = project === "" ? [match] : [match, project];
  const from = `FROM entry_fts f JOIN entry e ON e.id = f.entry_id`;
  const total = asNumber(
    db.sqlite.prepare(`SELECT COUNT(*) AS n ${from} WHERE ${where}`).get(...params)?.["n"],
  );
  const found = db.sqlite
    .prepare(
      `SELECT e.id AS id, snippet(entry_fts, -1, '', '', '…', 12) AS snippet ${from}
       WHERE ${where} ORDER BY bm25(entry_fts, 0.0, 3.0, 1.0), e.id LIMIT ? OFFSET ?`,
    )
    .all(...params, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  const metas = new Map(allMeta(db).map((m) => [m.id, m]));
  const rows: (EntryRow & { snippet: string | null })[] = [];
  for (const r of found) {
    const meta = metas.get(asText(r["id"]));
    if (meta === undefined) continue;
    rows.push(
      placeholder({
        ...rowOf(db, meta),
        snippet: typeof r["snippet"] === "string" ? r["snippet"] : null,
      }),
    );
  }
  return { rows, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

/** The ids on one side of a link, as pointers. A forgotten entry is left out of a back-link. */
function refsTo(db: BrainDb, ids: readonly string[]): Ref[] {
  return ids.map((id) => refFor(db, id));
}

function column(db: BrainDb, sql: string, ...params: string[]): string[] {
  return db.sqlite
    .prepare(sql)
    .all(...params)
    .map((r) => asText(Object.values(r)[0]));
}

function linkedFrom(db: BrainDb, id: string): Ref[] {
  const found = new Map<string, Ref>();
  const add = (ref: Ref): void => {
    if (ref.missing === true) return;
    found.set(`${ref.kind}:${ref.id}`, ref);
  };
  const entries = [
    ...column(
      db,
      "SELECT id FROM entry WHERE (superseded_by = ?1 OR variant_of = ?1) AND state <> 'deleted'",
      id,
    ),
    ...column(db, "SELECT entry_id FROM entry_depends WHERE on_entry_id = ?", id),
    ...column(
      db,
      "SELECT entry_id FROM evidence_reference WHERE kind = 'entry' AND pointer = ? AND entry_id IS NOT NULL",
      id,
    ),
  ];
  for (const ref of refsTo(db, entries)) add(ref);
  for (const n of column(
    db,
    "SELECT CAST(proposal_id AS TEXT) FROM evidence_reference WHERE kind = 'entry' AND pointer = ? AND proposal_id IS NOT NULL",
    id,
  )) {
    add({ id: n, kind: "proposal", label: `proposal p${n}` });
  }
  for (const r of db.sqlite
    .prepare(
      `SELECT id, title FROM session_record
       WHERE json_valid(body) AND EXISTS (SELECT 1 FROM json_each(body, '$.entries') WHERE value = ?)
       ORDER BY created_at, id`,
    )
    .all(id)) {
    add({ id: asText(r["id"]), kind: "record", label: asText(r["title"]) });
  }
  return [...found.values()];
}

export function entryPage(db: BrainDb, id: string): EntryPage {
  const meta = allMeta(db).find((m) => m.id === id);
  const entry = getEntry(db, id);
  if (meta === undefined || entry === null) throw new NotFoundError(`Entry ${id}`);
  const disputes = openDisputesOf(db, [id]).map((d) => (d.a === id ? d.b : d.a));
  // A revision that was sensitive keeps no reason here, whatever the entry is now.
  const secret = sensitiveRevisions(db, id);
  const page: EntryPage = {
    ...rowOf(db, meta),
    allowed: allowedActions(db, entry),
    triggers: [...entry.triggers],
    revisions: revisionHistory(db, id).map((r) => ({
      revision: r.revision,
      at: r.createdAt,
      reason: secret.has(r.revision) ? null : r.reason,
    })),
    evidence: db.sqlite
      .prepare("SELECT kind, pointer FROM evidence_reference WHERE entry_id = ? ORDER BY id")
      .all(id)
      .map((r) => {
        const kind = asText(r["kind"]);
        // An entry that was ever sensitive keeps no pointer, as on its why page: one can quote it.
        if (secret.size > 0) return { kind, pointer: "" };
        const pointer = asText(r["pointer"]);
        return kind === "entry" ? { kind, pointer, ref: refFor(db, pointer) } : { kind, pointer };
      }),
    replaces: refsTo(
      db,
      predecessorsOf(db, id).map((p) => p.id),
    ),
    replacedBy: entry.supersededBy === null ? null : refFor(db, entry.supersededBy),
    variantOf: entry.variantOf === null ? null : refFor(db, entry.variantOf),
    dependsOn: refsTo(
      db,
      column(
        db,
        "SELECT on_entry_id FROM entry_depends WHERE entry_id = ? ORDER BY on_entry_id",
        id,
      ),
    ),
    disputes: refsTo(db, disputes),
    linkedFrom: linkedFrom(db, id),
    decision:
      entry.type === "decision"
        ? (() => {
            const made = decisionOf(db, entry, db.now());
            // The rationale can fall back to the reason of the proposal that created the entry.
            return secret.size > 0
              ? {
                  ref: made.ref,
                  state: made.state,
                  rationale: "",
                  effectiveAt: made.effectiveAt,
                  text: made.text,
                }
              : made;
          })()
        : null,
    skill:
      entry.type === "skill"
        ? (() => {
            const made = skillRecordOf(db, entry);
            // Notes and the origin are words written about the skill: none once it was sensitive.
            return secret.size > 0
              ? {
                  origin: "",
                  uses: made.uses,
                  lastUsed: made.lastUsed,
                  succeeded: made.succeeded,
                  failed: made.failed,
                  recentNotes: [],
                  notesAre: made.notesAre,
                  ownerNote: "",
                  standing: made.standing,
                }
              : made;
          })()
        : null,
  };
  return placeholder(page);
}

export function registerEntryRoutes(add: Register): void {
  add("GET", "/api/entries", ({ db, url }) => listEntries(viewOf(db), url));
  add("GET", "/api/search/entries", ({ db, url }) => searchEntryRows(viewOf(db), url));
  add("GET", "/api/entries/:id", ({ db, params }) => entryPage(viewOf(db), params["id"] ?? ""));
  add("POST", "/api/entries/:id/reveal", ({ service, params }) => {
    const shown = service.ownerReveal({ id: params["id"] ?? "" });
    return { ...shown, shownHash: shownHash(shown.text) };
  });
}
