import { DAY_MS } from "../config/limits.js";
import { TUNING } from "../config/tuning.js";
import type { EntryRecord } from "../domain/entry.js";
import { decays, effectiveFor } from "../memory/effective.js";
import { text, textOrNull, type BrainDb } from "../storage/db.js";
import { confirmLearnWrites, unconfirmedIds } from "../storage/learn-write.js";
import { activeEntries, audit, getEntry, reviseEntry } from "../storage/store.js";
import { standingFor } from "./standing.js";

/**
 * The weekly review (wave 4): what changed in the store since the owner last looked, and the
 * three things the owner may do with an entry there. Nothing here runs by itself. The reminder is
 * one line at session start; the review is `brain review --weekly` at a terminal.
 */

const REVIEWED_KEY = "weekly_review_at";
const NUDGED_KEY = "weekly_nudge_session";

export interface WeeklyItem {
  /** An entry id, `dispute:<n>` or `p<n>`. */
  readonly ref: string;
  readonly kind: "entry" | "dispute" | "finding";
  /** The text of an entry; withheld (empty) for a sensitive one. */
  readonly text: string;
  readonly projectId: string | null;
  /** Why it is listed, in a few plain words. */
  readonly why: string;
  readonly source?: string;
  readonly confidence?: number;
  readonly unconfirmed?: true;
}

export interface WeeklyView {
  readonly since: string;
  readonly newEntries: readonly WeeklyItem[];
  readonly decayed: readonly WeeklyItem[];
  readonly archived: readonly WeeklyItem[];
  readonly disputed: readonly WeeklyItem[];
  readonly unverified: readonly WeeklyItem[];
  /** One line on the routes since the last review; left out when there were none. */
  readonly routes?: string;
}

function hasTable(db: BrainDb, name: string): boolean {
  return (
    db.sqlite
      .prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name) !== undefined
  );
}

function getState(db: BrainDb, key: string): string | null {
  if (!hasTable(db, "review_state")) return null;
  const row = db.sqlite.prepare("SELECT value FROM review_state WHERE key = ?").get(key);
  return row === undefined ? null : text(row, "value");
}

function setState(db: BrainDb, key: string, value: string): void {
  db.sqlite
    .prepare(
      `INSERT INTO review_state (key, value, at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at`,
    )
    .run(key, value, db.now().toISOString());
}

export function lastWeeklyReview(db: BrainDb): string | null {
  return getState(db, REVIEWED_KEY);
}

/** Finishing a pass: the reminder stays quiet for `weeklyNudgeDays`. */
export function finishWeeklyReview(db: BrainDb): string {
  const now = db.now().toISOString();
  setState(db, REVIEWED_KEY, now);
  audit(db, "owner-cli", "weekly.reviewed", "-");
  return now;
}

/** From when the view looks: the last review, or a week back for the first one. */
export function weeklySince(db: BrainDb): string {
  return lastWeeklyReview(db) ?? new Date(db.now().getTime() - 7 * DAY_MS).toISOString();
}

function itemOf(e: EntryRecord, why: string, waiting: boolean): WeeklyItem {
  return {
    ref: e.id,
    kind: "entry",
    text: e.sensitive ? "" : e.text,
    projectId: e.projectId,
    why,
    source: e.source,
    confidence: e.confidence,
    ...(waiting ? { unconfirmed: true as const } : {}),
  };
}

function ids(db: BrainDb, sql: string, ...params: string[]): string[] {
  return db.sqlite
    .prepare(sql)
    .all(...params)
    .map((r) => text(r, "id"));
}

/**
 * The routes of the tasks opened since `since` (wave 5b), by the lane each was first given.
 * Counts only, never a task or an entry. Null when they cannot be read: a route never fails the
 * view, nor the session-start reminder that is read from it.
 */
function routeLineOf(
  db: BrainDb,
  since: string,
  only?: { readonly project: string | null },
): string | null {
  if (!hasTable(db, "trace_event")) return null;
  const rows = db.sqlite
    .prepare(
      `WITH routed AS (
         SELECT t.id AS trace, MIN(e.id) AS first, COUNT(*) - 1 AS ups
         FROM trace_event e JOIN task_trace t ON t.id = e.trace_id
         WHERE e.kind = 'route' AND t.opened_at >= ?1
           AND (?2 = 0 OR t.project_id IS NULL OR t.project_id = ?3)
         GROUP BY t.id)
       SELECT f.ref AS lane, COUNT(*) AS n, SUM(routed.ups) AS ups,
         SUM(EXISTS (SELECT 1 FROM trace_event x WHERE x.trace_id = routed.trace
               AND x.kind = 'tool' AND json_extract(x.detail, '$.ok') = 0)) AS failed
       FROM routed JOIN trace_event f ON f.id = routed.first GROUP BY f.ref`,
    )
    .all(since, only === undefined ? 0 : 1, only?.project ?? null);
  if (rows.length === 0) return null;
  const lanes = new Map(rows.map((r) => [text(r, "lane"), r]));
  const sum = (column: string, ...names: string[]) =>
    names.reduce((n, name) => n + Number(lanes.get(name)?.[column] ?? 0), 0);
  const perLane = ["reflex", "routine", "full"]
    .map((lane) => `${lane} ${String(sum("n", lane))}`)
    .join(", ");
  return (
    `Routes since the last review: ${perLane}; ` +
    `hand-ups ${String(sum("ups", "reflex", "routine", "full"))}; ` +
    `reflex or routine tasks with a failed tool ${String(sum("failed", "reflex", "routine"))}. ` +
    "A lane set too high cannot be detected."
  );
}

export function weeklyView(
  db: BrainDb,
  since: string,
  only?: { readonly project: string | null },
): WeeklyView {
  const entry = (id: string): EntryRecord | null => {
    const found = getEntry(db, id);
    return found?.state === "active" ? found : null;
  };

  // New: what the pass wrote and nobody confirmed, and what was approved in the window.
  const waiting = hasTable(db, "learn_write")
    ? ids(
        db,
        `SELECT DISTINCT entry_id AS id FROM learn_write
         WHERE kind = 'new' AND confirmed_at IS NULL AND undone_at IS NULL ORDER BY id`,
      )
    : [];
  const approved = ids(
    db,
    `SELECT DISTINCT result_entry_id AS id FROM proposal
     WHERE status = 'approved' AND undone_at IS NULL AND result_entry_id IS NOT NULL
       AND decided_at >= ? AND kind IN ('new-entry', 'supersede', 'pitfall') ORDER BY id`,
    since,
  );
  const unconfirmed = unconfirmedIds(db, [...waiting, ...approved]);
  const newEntries: WeeklyItem[] = [];
  const seen = new Set<string>();
  for (const id of [...waiting, ...approved]) {
    if (seen.has(id)) continue;
    seen.add(id);
    const e = entry(id);
    if (e === null) continue;
    newEntries.push(
      itemOf(
        e,
        unconfirmed.has(id)
          ? "written by the learning pass; not confirmed"
          : "approved since the last review",
        unconfirmed.has(id),
      ),
    );
  }

  // Decayed: below the floor now, or a point lost to age inside the window.
  const now = db.now();
  const active = activeEntries(db).filter((e) => decays(e));
  const effective = effectiveFor(db, active, standingFor(db, active, now), now);
  const decayed: WeeklyItem[] = [];
  for (const e of active) {
    const state = effective.get(e.id);
    if (state === undefined) continue;
    const lost = e.confidence - state.confidence;
    const steps = Math.floor(
      (now.getTime() - Date.parse(state.confirmedAt)) / DAY_MS / TUNING.driftDays,
    );
    const lastStep = Date.parse(state.confirmedAt) + steps * TUNING.driftDays * DAY_MS;
    const lostInWindow = lost > 0 && steps > 0 && lastStep >= Date.parse(since);
    if (state.confidence < TUNING.packFloor || lostInWindow) {
      decayed.push(
        itemOf(
          e,
          state.confidence < TUNING.packFloor
            ? `trust has fallen to ${String(state.confidence)}, below what packs offer`
            : `lost trust with age: ${String(e.confidence)} to ${String(state.confidence)}`,
          false,
        ),
      );
    }
  }

  const archived = ids(
    db,
    "SELECT DISTINCT subject AS id FROM audit_event WHERE kind = 'entry.archived' AND at >= ? ORDER BY id",
    since,
  ).flatMap((id) => {
    const e = getEntry(db, id);
    return e?.state === "archived" ? [itemOf(e, "archived since the last review", false)] : [];
  });

  const disputed = hasTable(db, "dispute")
    ? db.sqlite
        .prepare("SELECT id, a_id, b_id FROM dispute WHERE closed_at IS NULL ORDER BY id")
        .all()
        .map((r): WeeklyItem => ({
          ref: `dispute:${String(r["id"])}`,
          kind: "dispute",
          text: "",
          projectId: null,
          why: `${text(r, "a_id")} and ${text(r, "b_id")} disagree; settle with brain settle <winner> <loser>`,
        }))
    : [];

  const unverified = hasTable(db, "finding_verification")
    ? db.sqlite
        .prepare(
          `SELECT p.id, p.project_id FROM proposal p
           WHERE p.status = 'open' AND p.kind IN ('new-entry', 'pitfall') AND p.origin = 'agent'
             AND NOT EXISTS (SELECT 1 FROM finding_verification v WHERE v.proposal_id = p.id)
           ORDER BY p.id`,
        )
        .all()
        .map((r): WeeklyItem => ({
          ref: `p${String(r["id"])}`,
          kind: "finding",
          text: "",
          projectId: textOrNull(r, "project_id"),
          why: "a proposal nobody has checked yet; see brain review",
        }))
    : [];

  let routes: string | null = null;
  try {
    routes = routeLineOf(db, since, only);
  } catch {
    // The line is left out.
  }
  const view = {
    since,
    newEntries,
    decayed,
    archived,
    disputed,
    unverified,
    ...(routes === null ? {} : { routes }),
  };
  return only === undefined ? view : scoped(db, view, only.project);
}

/** The view without anything of another project: what a reader in this folder may see. */
function scoped(db: BrainDb, view: WeeklyView, project: string | null): WeeklyView {
  const mine = (id: string | null) => id === null || id === project;
  const items = (list: readonly WeeklyItem[]) => list.filter((i) => mine(i.projectId));
  const sides = hasTable(db, "dispute")
    ? new Map(
        db.sqlite
          .prepare("SELECT id, a_id, b_id FROM dispute WHERE closed_at IS NULL")
          .all()
          .map((r) => [`dispute:${String(r["id"])}`, [text(r, "a_id"), text(r, "b_id")]]),
      )
    : new Map<string, string[]>();
  return {
    since: view.since,
    newEntries: items(view.newEntries),
    decayed: items(view.decayed),
    archived: items(view.archived),
    disputed: view.disputed.filter((i) =>
      (sides.get(i.ref) ?? []).every((id) => mine(getEntry(db, id)?.projectId ?? null)),
    ),
    unverified: items(view.unverified),
    // Counted for this folder already.
    ...(view.routes === undefined ? {} : { routes: view.routes }),
  };
}

export function weeklyTotals(view: WeeklyView): { n: number; m: number; others: number } {
  return {
    n: view.newEntries.length,
    m: view.disputed.length,
    others: view.decayed.length + view.archived.length + view.unverified.length,
  };
}

function storeAgeDays(db: BrainDb): number {
  const first = db.sqlite.prepare("SELECT MIN(at) AS at FROM audit_event").get();
  const at = first === undefined ? null : textOrNull(first, "at");
  return at === null ? 0 : (db.now().getTime() - Date.parse(at)) / DAY_MS;
}

/**
 * The one line for session start, or null. Shown once per session, never with nothing waiting,
 * never inside `weeklyNudgeDays` of a review.
 */
export function weeklyReminder(db: BrainDb, sessionId: string): string | null {
  if (!hasTable(db, "review_state")) return null;
  const last = lastWeeklyReview(db);
  const due =
    last === null
      ? storeAgeDays(db) > TUNING.weeklyNudgeDays
      : (db.now().getTime() - Date.parse(last)) / DAY_MS > TUNING.weeklyNudgeDays;
  if (!due) return null;
  if (getState(db, NUDGED_KEY) === sessionId) return null;
  const view = weeklyView(db, weeklySince(db));
  const { n, m, others } = weeklyTotals(view);
  if (n + m + others === 0) return null;
  setState(db, NUDGED_KEY, sessionId);
  return `Weekly review is due: ${String(n)} new, ${String(m)} disputed. Run brain review --weekly.`;
}

// --- the owner's three actions: each is the owner's own, at a terminal --------------------------

function active(db: BrainDb, id: string): EntryRecord {
  const e = getEntry(db, id);
  if (e?.state !== "active") throw new Error(`Entry ${id} is not active.`);
  return e;
}

/** Approve: the owner's word, so source `stated`, confidence 5, and no longer unconfirmed. */
export function approveInReview(db: BrainDb, id: string): EntryRecord {
  const e = active(db, id);
  const next = reviseEntry(
    db,
    id,
    e.revision,
    { source: "stated", confidence: 5 },
    "Weekly review: approved by the owner.",
    "owner-cli",
  );
  confirmLearnWrites(db, id);
  audit(db, "owner-cli", "weekly.approved", id);
  return next;
}

/** Edit: the owner types the new text; a new revision keeps the old one, `stated`, confidence 5. */
export function editInReview(db: BrainDb, id: string, newText: string): EntryRecord {
  const e = active(db, id);
  const next = reviseEntry(
    db,
    id,
    e.revision,
    { text: newText, source: "stated", confidence: 5 },
    "Weekly review: edited by the owner.",
    "owner-cli",
  );
  confirmLearnWrites(db, id);
  audit(db, "owner-cli", "weekly.edited", id);
  return next;
}
