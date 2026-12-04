import { DAY_MS } from "../config/limits.js";
import { TUNING } from "../config/tuning.js";
import { gates } from "../domain/action.js";
import type { EntryRecord } from "../domain/entry.js";
import type { Maturity, Standing } from "../domain/learning.js";
import { heldReports } from "../memory/held.js";
import { int, text, textOrNull, type BrainDb } from "../storage/db.js";

/**
 * Standing: what an entry's feedback adds up to, worked out from its events each time it is
 * asked for. Nothing here writes. An entry is never changed by a mark; taking it out of packs
 * (`suppressed`) and warning about it (`flagged`) are both read off the events and the state of
 * their review items, so closing those items is all it takes to bring an entry back.
 */

export type { Maturity, Standing };

/** One applied feedback event, as standing needs it. */
export interface FeedbackFact {
  readonly kind: "helpful" | "harmful";
  readonly severity: number | null;
  /** The base weight written with the event. 0: recorded, not counted. */
  readonly weight: number;
  readonly at: string;
  readonly sessionId: string | null;
  /** Its review item is open or escalated. */
  readonly underReview: boolean;
  /** An agent's report made while the entry was disputed (see memory/held.ts). */
  readonly held?: boolean;
}

export interface StandingInput {
  readonly entry: Pick<EntryRecord, "type" | "stability" | "critical" | "lastConfirmed"> &
    Partial<Pick<EntryRecord, "action">>;
  /** Applied events only. */
  readonly events: readonly FeedbackFact[];
  readonly now: Date;
}

/** True for type "decision" or stability "bedrock": never suppressed. */
export function neverDecays(entry: Pick<EntryRecord, "type" | "stability">): boolean {
  return entry.type === "decision" || entry.stability === "bedrock";
}

/** How much of an event's weight is left after `ageDays`. Halves every half-life. */
export function decayFactor(ageDays: number): number {
  if (!Number.isFinite(ageDays) || ageDays <= 0) return 1;
  return Math.pow(0.5, ageDays / TUNING.feedbackHalfLifeDays);
}

/** The multiplier of a harmful mark of this severity. A missing or odd severity counts as 1. */
export function severityWeight(severity: number | null): number {
  const index = Math.min(5, Math.max(1, Math.trunc(severity ?? 1))) - 1;
  return TUNING.harmSeverityWeight[index] ?? 1;
}

export function deriveMaturity(helpful: number, harmful: number, flagged: boolean): Maturity {
  if (flagged) return "flagged";
  const total = helpful + harmful;
  const harmShare = total > 0 ? harmful / total : 0;
  if (helpful >= TUNING.provenHelpful && harmShare < TUNING.provenMaxHarmShare) return "proven";
  if (helpful >= TUNING.establishedHelpful) return "established";
  return "candidate";
}

const TIER: Readonly<Record<Maturity, Standing["tier"]>> = {
  flagged: -1,
  candidate: 0,
  established: 1,
  proven: 2,
};

export function computeStanding(input: StandingInput): Standing {
  const { entry, now } = input;
  const fixed = neverDecays(entry);
  // Old marks count less only on drifting knowledge that is not a decision.
  const fades = entry.stability === "drift" && entry.type !== "decision";
  let helpful = 0;
  let harmful = 0;
  let events = 0;
  let lastConfirmed = entry.lastConfirmed;
  let liveHarm = false;
  let liveSevere = false;
  const liveSessions = new Set<string>();

  for (const event of input.events) {
    // An event recorded with weight 0 (a session marking its own entry) changes nothing.
    if (!(event.weight > 0)) continue;
    events += 1;
    const age = (now.getTime() - Date.parse(event.at)) / DAY_MS;
    const factor = fades ? decayFactor(age) : 1;
    if (event.kind === "helpful") {
      helpful += event.weight * factor;
      // Held praise counts as praise, but confirms nothing.
      if (event.held !== true && Date.parse(event.at) > Date.parse(lastConfirmed)) {
        lastConfirmed = event.at;
      }
      continue;
    }
    harmful += event.weight * severityWeight(event.severity) * factor;
    if (!event.underReview) continue;
    liveHarm = true;
    if ((event.severity ?? 0) >= TUNING.suppressSeverity) liveSevere = true;
    if (event.sessionId !== null) liveSessions.add(event.sessionId);
  }

  const total = helpful + harmful;
  const flagged =
    liveHarm ||
    (harmful >= TUNING.flaggedMinHarm && total > 0 && harmful / total >= TUNING.flaggedHarmShare);
  // A critical constraint, a decision, a bedrock fact and a rule that asks before a command are
  // flagged, never taken out: only the owner takes such a safeguard away.
  const suppressed =
    !entry.critical &&
    !fixed &&
    !gates(entry.action) &&
    (liveSevere || liveSessions.size >= TUNING.harmSessionsToSuppress);
  const maturity = deriveMaturity(helpful, harmful, flagged);
  return {
    helpful,
    harmful,
    score: helpful - harmful,
    events,
    maturity,
    tier: TIER[maturity],
    suppressed,
    flagged,
    lastConfirmed,
  };
}

/** A drifting fact is stale when nothing has confirmed it within `driftDays`. */
export function isStale(
  entry: Pick<EntryRecord, "stability">,
  standing: Pick<Standing, "lastConfirmed">,
  now: Date,
): boolean {
  if (entry.stability !== "drift") return false;
  const days = (now.getTime() - Date.parse(standing.lastConfirmed)) / DAY_MS;
  return Number.isFinite(days) && days > TUNING.driftDays;
}

const CHUNK = 400;

/**
 * The standing of each entry given, from one query per few hundred entries: their applied
 * feedback, each joined to whether its review item is still waiting.
 */
export function standingFor(
  db: BrainDb,
  entries: readonly EntryRecord[],
  now: Date,
  /** A feedback event to leave out, to ask how an entry would stand without it. */
  without: number | null = null,
): ReadonlyMap<string, Standing> {
  const facts = new Map<string, FeedbackFact[]>();
  const ids = [...new Set(entries.map((e) => e.id))];
  const held = heldReports(db, ids);
  for (let start = 0; start < ids.length; start += CHUNK) {
    const chunk = ids.slice(start, start + CHUNK);
    const found = db.sqlite
      .prepare(
        `SELECT f.entry_id, f.kind, f.severity, f.weight, f.created_at, f.session_id, f.source,
                EXISTS (SELECT 1 FROM review_item r
                        WHERE r.feedback_id = f.id AND r.state IN ('open', 'escalated')) AS under_review
         FROM feedback_event f
         WHERE f.status = 'applied' AND f.id IS NOT ?
           AND f.entry_id IN (${chunk.map(() => "?").join(", ")})
         ORDER BY f.id`,
      )
      .all(without, ...chunk);
    for (const r of found) {
      const severity = r["severity"];
      const weight = r["weight"];
      const id = text(r, "entry_id");
      const list = facts.get(id) ?? [];
      list.push({
        kind: text(r, "kind") === "harmful" ? "harmful" : "helpful",
        severity: typeof severity === "number" ? severity : null,
        weight: typeof weight === "number" ? weight : 0,
        at: text(r, "created_at"),
        sessionId: textOrNull(r, "session_id"),
        underReview: int(r, "under_review") === 1,
        // Asked of praise only: a harmful mark counts whenever it was made.
        held:
          text(r, "kind") === "helpful" &&
          text(r, "source") !== "owner" &&
          held(id, text(r, "created_at")),
      });
      facts.set(id, list);
    }
  }
  const out = new Map<string, Standing>();
  for (const entry of entries) {
    out.set(entry.id, computeStanding({ entry, events: facts.get(entry.id) ?? [], now }));
  }
  return out;
}

/** The standing of one entry, optionally as if one feedback event did not exist. */
export function standingOf(
  db: BrainDb,
  entry: EntryRecord,
  now: Date = db.now(),
  without: number | null = null,
): Standing {
  return (
    standingFor(db, [entry], now, without).get(entry.id) ??
    computeStanding({ entry, events: [], now })
  );
}
