/**
 * The thin index: one line per set of trigger phrases, pointing at entry ids. It holds no entry
 * text. What a session sees first is page 1; everything else is on later pages. Built from the
 * store on every request and never stored.
 */
import { INDEX_MAX_LINES, INDEX_MAX_TOKENS } from "../config/limits.js";
import { TUNING } from "../config/tuning.js";
import type { EntryRecord, ProjectRecord } from "../domain/entry.js";
import type { MemoryIndex } from "../domain/pack.js";
import { standingFor } from "../learning/standing.js";
import { INDEX_HEADING, indexFooter, indexLine, inline } from "../render/pack-text.js";
import { estimateTokens } from "../retrieval/tokens.js";
import { text, type BrainDb } from "../storage/db.js";
import { isUnconfirmed } from "../storage/learn-write.js";
import { entriesOfScope } from "../storage/store.js";
import { effectiveFor } from "./effective.js";
import { skillRank, skillRecordOf } from "./skills.js";

const MAX_TRIGGERS = 3;
const MAX_IDS = 5;
const MAX_TRIGGER_CHARS = 120;
/** Distinct sessions that found a pointer unhelpful before it leaves the first page. */
const UNHELPFUL_LIMIT = 3;

const RUNG = { area: 0, project: 1, domain: 2, instance: 3 } as const;
const SOURCE = { stated: 0, observed: 1, inferred: 2 } as const;

/** Up to three phrases, defused and cut so that together they stay within the limit. */
function shownTriggers(entry: EntryRecord): string[] {
  const shown: string[] = [];
  let room = MAX_TRIGGER_CHARS;
  for (const trigger of entry.triggers.slice(0, MAX_TRIGGERS)) {
    const separator = shown.length === 0 ? 0 : " | ".length;
    if (room <= separator) break;
    const part = inline(trigger).slice(0, room - separator);
    shown.push(part);
    room -= part.length + separator;
  }
  return shown;
}

function triggerKey(entry: EntryRecord): string {
  const normalised = entry.triggers.map((t) => t.toLowerCase().replace(/\s+/g, " ").trim());
  return JSON.stringify([...new Set(normalised)].sort());
}

/** The distinct sessions that found each entry unhelpful since it was last confirmed. */
function unhelpfulSessions(db: BrainDb, entries: readonly EntryRecord[]): Map<string, number> {
  const since = new Map(entries.map((e) => [e.id, Date.parse(e.lastConfirmed)]));
  const sessions = new Map<string, Set<string>>();
  for (const r of db.sqlite
    .prepare(
      "SELECT entry_id, session_id, at FROM entry_signal WHERE signal = 'unhelpful' AND session_id IS NOT NULL",
    )
    .all()) {
    const id = text(r, "entry_id");
    const from = since.get(id);
    if (from === undefined || Date.parse(text(r, "at")) < from) continue;
    const found = sessions.get(id) ?? new Set<string>();
    found.add(text(r, "session_id"));
    sessions.set(id, found);
  }
  return new Map([...sessions].map(([id, set]) => [id, set.size]));
}

/** What the index of a project (or, with none, of the instance) may point at, best first. */
function indexed(db: BrainDb, project: ProjectRecord | null) {
  const candidates = [
    ...entriesOfScope(db, "instance"),
    ...(project === null
      ? []
      : [
          ...entriesOfScope(db, "domain").filter((e) => project.domains.includes(e.scopeKey)),
          ...entriesOfScope(db, "project", project.id),
          ...entriesOfScope(db, "area", project.id),
        ]),
  ].filter((e) => e.state === "active" && !e.sensitive);
  const now = db.now();
  const standing = standingFor(db, candidates, now);
  const effective = effectiveFor(db, candidates, standing, now);
  const unhelpful = unhelpfulSessions(db, candidates);
  const track = new Map(
    candidates.filter((e) => e.type === "skill").map((e) => [e.id, skillRecordOf(db, e)]),
  );
  const ranked = (e: EntryRecord) => skillRank(track.get(e.id) ?? null);
  return candidates
    .map((entry) => {
      const confidence = effective.get(entry.id)?.confidence ?? entry.confidence;
      const doubts = unhelpful.get(entry.id) ?? 0;
      return {
        entry,
        confidence,
        rank: confidence - doubts,
        retired: !entry.critical && doubts >= UNHELPFUL_LIMIT,
      };
    })
    .filter(({ entry, confidence }) => entry.critical || confidence >= TUNING.packFloor)
    .filter(({ entry }) => standing.get(entry.id)?.suppressed !== true)
    .sort(
      (a, b) =>
        Number(b.entry.critical) - Number(a.entry.critical) ||
        RUNG[a.entry.scope] - RUNG[b.entry.scope] ||
        ranked(b.entry) - ranked(a.entry) ||
        SOURCE[a.entry.source] - SOURCE[b.entry.source] ||
        b.rank - a.rank ||
        a.entry.id.localeCompare(b.entry.id),
    );
}

interface Draft {
  readonly line: { triggers: string[]; ids: string[]; unconfirmed?: true };
  retired: boolean;
  critical: number;
}

/** Entries with the same trigger phrases share a line, at most five ids to a line. */
function drafts(db: BrainDb, project: ProjectRecord | null): Draft[] {
  const all: Draft[] = [];
  const open = new Map<string, Draft>();
  for (const { entry, retired } of indexed(db, project)) {
    const waiting = isUnconfirmed(db, entry.id);
    const key = `${String(retired)} ${String(waiting)} ${triggerKey(entry)}`;
    let draft = open.get(key);
    if (draft === undefined || draft.line.ids.length >= MAX_IDS) {
      draft = {
        line: {
          triggers: shownTriggers(entry),
          ids: [],
          ...(waiting ? { unconfirmed: true } : {}),
        },
        retired,
        critical: 0,
      };
      open.set(key, draft);
      all.push(draft);
    }
    draft.line.ids.push(inline(entry.id));
    if (entry.critical) draft.critical += 1;
  }
  return all;
}

/**
 * Cut the drafts into pages that each fit both limits, with room kept on every page for the
 * heading and the footer. A retired line never goes on the first page.
 */
function paginate(all: readonly Draft[]): Draft[][] {
  const total = all.reduce((n, d) => n + d.line.ids.length, 0);
  const frame = [INDEX_HEADING, indexFooter(total, total)];
  const pages: Draft[][] = [];
  let waiting = [...all.filter((d) => !d.retired)];
  const retired = all.filter((d) => d.retired);
  do {
    const page: Draft[] = [];
    const shown = [...frame];
    while (waiting.length > 0) {
      const next = waiting[0] as Draft;
      shown.push(indexLine(next.line));
      const fits =
        shown.length <= INDEX_MAX_LINES && estimateTokens(shown.join("\n")) <= INDEX_MAX_TOKENS;
      // A page always takes one line, so that paging ends.
      if (!fits && page.length > 0) break;
      page.push(next);
      waiting.shift();
    }
    pages.push(page);
    if (pages.length === 1) waiting = [...waiting, ...retired];
  } while (waiting.length > 0);
  return pages;
}

/** Every page of the index, built once. */
export function indexPages(db: BrainDb, project: ProjectRecord | null): MemoryIndex[] {
  const pages = paginate(drafts(db, project));
  const later = pages.slice(1).flat();
  const demoted = later.reduce((n, d) => n + d.line.ids.length, 0);
  const criticalDemoted = later.reduce((n, d) => n + d.critical, 0);
  return pages.map((lines, at) => ({
    page: at + 1,
    pages: pages.length,
    lines: lines.map((d) => d.line),
    demoted,
    criticalDemoted,
  }));
}

/** One page. A page past the last is empty and says how many there are. */
export function buildIndex(db: BrainDb, project: ProjectRecord | null, page = 1): MemoryIndex {
  const all = indexPages(db, project);
  return all[page - 1] ?? { ...(all[0] as MemoryIndex), page, lines: [] };
}
