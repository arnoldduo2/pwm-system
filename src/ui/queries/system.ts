import { countOpenItems } from "../../learning/review.js";
import { countOpenProposals } from "../../learning/proposals.js";
import { countSessionRecords } from "../../sessions/ledger.js";
import type { BrainDb } from "../../storage/db.js";
import { countArtifacts } from "../../storage/store.js";
import type { EntryRowState, Route, SystemHostId, SystemReply } from "../types.js";
import { HOSTS } from "../session-title.js";
import { viewOf } from "../visible.js";
import { allMeta } from "./entries.js";

type Register = (method: "GET" | "POST", pattern: string, route: Route) => void;

const WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;

function count(db: BrainDb, sql: string, ...params: string[]): number {
  return Number(db.sqlite.prepare(sql).get(...params)?.["n"] ?? 0);
}

/**
 * The numbers behind the flow picture, all read from the store: nothing here is a guess.
 *
 * - `sessions7d`: sessions of that host seen (last activity) in the last 7 days.
 * - `seen`, `lastSeenAt`: whether the store has ever recorded a session from the host, and when the
 *   newest one was last active. The store holds no install state (`brain hosts` lists what each
 *   host can do, not which are present), so this is all it can say.
 * - `findingsMax`: open proposals that could stand on the notice board: a new entry or a pitfall of
 *   a project or area. The board shows fewer when it hides one resting on content a session read.
 */
export function systemOf(db: BrainDb): SystemReply {
  const since = new Date(db.now().getTime() - WINDOW_DAYS * DAY_MS).toISOString();

  const recent = new Map<string, number>();
  for (const r of db.sqlite
    .prepare("SELECT host, COUNT(*) AS n FROM session WHERE last_seen_at >= ? GROUP BY host")
    .all(since)) {
    recent.set(String(r["host"]), Number(r["n"]));
  }
  const latest = new Map<string, string>();
  for (const r of db.sqlite
    .prepare("SELECT host, MAX(last_seen_at) AS at FROM session GROUP BY host")
    .all()) {
    latest.set(String(r["host"]), String(r["at"]));
  }
  const hosts = HOSTS.map(([id, label]) => ({
    id: id as SystemHostId,
    label,
    seen: latest.has(id),
    lastSeenAt: latest.get(id) ?? null,
    sessions7d: recent.get(id) ?? 0,
  }));

  const entriesByState: Record<EntryRowState, number> = {
    active: 0,
    archived: 0,
    superseded: 0,
    disputed: 0,
  };
  for (const m of allMeta(db)) entriesByState[m.state] += 1;

  return {
    hosts,
    store: {
      entriesByState,
      documents: countArtifacts(db),
      sessionRecords: countSessionRecords(db),
      openReviewItems: countOpenItems(db),
      openProposals: countOpenProposals(db),
      traces7d: count(db, "SELECT COUNT(*) AS n FROM task_trace WHERE opened_at >= ?", since),
    },
    out: {
      openHandoffs: count(db, "SELECT COUNT(*) AS n FROM handoff WHERE state = 'open'"),
      findingsMax: count(
        db,
        `SELECT COUNT(*) AS n FROM proposal
         WHERE status = 'open' AND kind IN ('new-entry', 'pitfall') AND scope IN ('project', 'area')`,
      ),
    },
    windowDays: WINDOW_DAYS,
  };
}

export function registerSystemRoutes(add: Register): void {
  add("GET", "/api/system", ({ db }) => systemOf(viewOf(db)));
}
