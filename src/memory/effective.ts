/**
 * Effective confidence: how far an entry is trusted now. It starts from the confidence of the
 * current revision, moves with the signals sent since that revision was confirmed, and, for a
 * drifting fact, falls with the time since anything confirmed it. Computed on every read and
 * never written back into a revision.
 */
import { DAY_MS } from "../config/limits.js";
import { TUNING } from "../config/tuning.js";
import { gates } from "../domain/action.js";
import type { EntryRecord } from "../domain/entry.js";
import type { Standing } from "../domain/learning.js";
import { int, text, textOrNull, type BrainDb } from "../storage/db.js";
import { unconfirmedIds } from "../storage/learn-write.js";
import { heldReports } from "./held.js";
import type { CheckOutcome, Signal, SignalFact } from "./records.js";

export interface Effective {
  /** 0..5. */
  confidence: number;
  confirmedAt: string;
  /** The latest check outcome of the current revision. */
  check: CheckOutcome | null;
}

export interface CheckFact {
  outcome: CheckOutcome;
  revision: number;
  at: string;
}

export interface EffectiveFacts {
  checks: readonly CheckFact[];
  signals: readonly SignalFact[];
  /** The latest confirmation standing knows of: the revision's, or a later helpful mark. */
  helpfulAt: string;
}

const CONFIRMING: ReadonlySet<Signal> = new Set([
  "accepted-unedited",
  "approved-at-review",
  "restated",
]);
const CONTRADICTING: ReadonlySet<Signal> = new Set([
  "edited-back",
  "overridden",
  "rejected-proposal",
]);

/**
 * Only a drifting fact loses trust with time, and never a decision, a critical constraint or a
 * rule that asks before a command.
 */
export function decays(
  entry: Pick<EntryRecord, "type" | "stability" | "critical"> &
    Partial<Pick<EntryRecord, "action">>,
): boolean {
  return (
    entry.stability === "drift" &&
    entry.type !== "decision" &&
    !entry.critical &&
    !gates(entry.action)
  );
}

function later(a: string, b: string): string {
  return Date.parse(b) > Date.parse(a) ? b : a;
}

export function computeEffective(entry: EntryRecord, facts: EffectiveFacts, now: Date): Effective {
  let confidence = entry.confidence;
  let confirmedAt = later(entry.lastConfirmed, facts.helpfulAt);
  const since = Date.parse(entry.lastConfirmed);
  // A sort is stable: signals of the same instant keep the order they were recorded in.
  const signals = facts.signals
    .filter((s) => Date.parse(s.at) >= since)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const s of signals) {
    if (CONFIRMING.has(s.signal)) {
      confirmedAt = later(confirmedAt, s.at);
      if (entry.stability !== "bedrock") confidence = Math.min(5, confidence + 1);
    } else if (CONTRADICTING.has(s.signal) && entry.stability !== "bedrock") {
      // An agent's report stops at the floor and never raises; only the owner's goes below it, to
      // 1. Age is taken off afterwards, so the two add up.
      confidence =
        s.source === "owner"
          ? Math.max(1, confidence - 1)
          : Math.max(Math.min(confidence, TUNING.contradictFloor), confidence - 1);
    }
  }
  let check: CheckOutcome | null = null;
  let checkedAt = Number.NEGATIVE_INFINITY;
  for (const c of facts.checks) {
    if (c.revision !== entry.revision) continue;
    if (c.outcome === "passed") confirmedAt = later(confirmedAt, c.at);
    if (Date.parse(c.at) >= checkedAt) {
      checkedAt = Date.parse(c.at);
      check = c.outcome;
    }
  }
  if (decays(entry)) {
    const days = (now.getTime() - Date.parse(confirmedAt)) / DAY_MS;
    if (Number.isFinite(days) && days > 0) {
      confidence = Math.max(0, confidence - Math.floor(days / TUNING.driftDays));
    }
  }
  return { confidence, confirmedAt, check };
}

const CHUNK = 400;

/** A store opened for reading before migration 17 has no memory tables. */
function hasMemoryTables(db: BrainDb): boolean {
  return (
    db.sqlite
      .prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'entry_signal'")
      .get() !== undefined
  );
}

/** The effective confidence of each entry given, from two queries per few hundred entries. */
export function effectiveFor(
  db: BrainDb,
  entries: readonly EntryRecord[],
  standing: ReadonlyMap<string, Standing>,
  now: Date,
  /** Checks made just now: they count even where they could not be written down. */
  fresh: ReadonlyMap<string, CheckOutcome> = new Map(),
): ReadonlyMap<string, Effective> {
  const checks = new Map<string, CheckFact[]>();
  const signals = new Map<string, SignalFact[]>();
  const ids = [...new Set(entries.map((e) => e.id))];
  const stored = ids.length > 0 && hasMemoryTables(db);
  const held = heldReports(db, ids);
  for (let start = 0; stored && start < ids.length; start += CHUNK) {
    const chunk = ids.slice(start, start + CHUNK);
    const list = chunk.map(() => "?").join(", ");
    for (const r of db.sqlite
      .prepare(
        `SELECT entry_id, revision, outcome, at FROM entry_check WHERE entry_id IN (${list}) ORDER BY at, id`,
      )
      .all(...chunk)) {
      const id = text(r, "entry_id");
      const found = checks.get(id) ?? [];
      found.push({
        outcome: text(r, "outcome") as CheckOutcome,
        revision: int(r, "revision"),
        at: text(r, "at"),
      });
      checks.set(id, found);
    }
    for (const r of db.sqlite
      .prepare(
        `SELECT entry_id, signal, source, session_id, at FROM entry_signal WHERE entry_id IN (${list}) ORDER BY at, id`,
      )
      .all(...chunk)) {
      const id = text(r, "entry_id");
      const source = text(r, "source") === "owner" ? "owner" : "agent";
      if (source === "agent" && held(id, text(r, "at"))) continue;
      const found = signals.get(id) ?? [];
      found.push({
        signal: text(r, "signal") as Signal,
        source,
        sessionId: textOrNull(r, "session_id"),
        at: text(r, "at"),
      });
      signals.set(id, found);
    }
  }
  const out = new Map<string, Effective>();
  // The learning rule: an entry the pass wrote and the owner has not confirmed never counts for
  // more than the cap, whatever signals an agent sent about it.
  const unconfirmed = unconfirmedIds(db, ids);
  for (const entry of entries) {
    const outcome = fresh.get(entry.id);
    const own = checks.get(entry.id) ?? [];
    const computed = computeEffective(
      entry,
      {
        checks:
          outcome === undefined
            ? own
            : [...own, { outcome, revision: entry.revision, at: now.toISOString() }],
        signals: signals.get(entry.id) ?? [],
        helpfulAt: standing.get(entry.id)?.lastConfirmed ?? entry.lastConfirmed,
      },
      now,
    );
    out.set(
      entry.id,
      unconfirmed.has(entry.id)
        ? { ...computed, confidence: Math.min(computed.confidence, TUNING.learnMaxConfidence) }
        : computed,
    );
  }
  return out;
}
