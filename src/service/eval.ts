import type { Lane } from "../domain/pack.js";
import { classifyAgainst } from "../learning/dedup.js";
import { estimateTokens } from "../retrieval/tokens.js";
import { tokenize, topicTokens } from "../text/tokens.js";
import { metricsOf, outcomeOf, visibleTo, type HeldoutCase, type HeldoutSeed } from "./heldout.js";

/**
 * Scoring retrieval against loading every note (wave 5a). Like `heldout.ts` it scores entry ids:
 * the caller runs the retriever, or `loadAll`, and hands over what came back for each case.
 */

export interface EvalEntry {
  readonly id: string;
  readonly scope: string;
  readonly scopeKey?: string;
  readonly type: string;
  readonly critical: boolean;
  readonly fact: string;
  readonly triggers?: readonly string[];
  readonly examples?: readonly string[];
  readonly status?: string;
  readonly supersededBy?: string;
  /** A decision that was taken back. A seed file cannot say this: the harness applies it. */
  readonly reversed?: boolean;
  readonly sensitive?: boolean;
}

export interface EvalSeed {
  readonly projects: HeldoutSeed["projects"];
  readonly entries: readonly EvalEntry[];
}

export interface EvalCase extends HeldoutCase {
  /** Useful if returned, not required. */
  readonly mayRetrieve: readonly string[];
  readonly role?: string;
}

/** What came back for one case. `packTokens` is the brain's own estimate of its whole pack. */
export interface EvalResult {
  readonly c: EvalCase;
  readonly ids: readonly string[];
  readonly packTokens?: number;
  /** Critical rules named in a reminder line only. Never counted as retrieved. */
  readonly reminded?: readonly string[];
  /** What the reminder block added to the pack. */
  readonly reminderTokens?: number;
}

/**
 * Reminder lines (owner, 2026-12-22), on their own: no figure in `Scores` counts them. A rule
 * that was only counted ("n more") is not delivered and stays missed here.
 */
export interface ReminderScores {
  readonly lines: number;
  /** Added to all packs together. */
  readonly tokens: number;
  readonly criticalRequired: number;
  readonly criticalMissed: number;
  readonly criticalMissedAfterReminders: number;
  /** Per case: the required critical entries neither matched nor named in a line. */
  readonly missedAfter: Readonly<Record<string, readonly string[]>>;
}

export function scoreReminders(
  critical: ReadonlySet<string>,
  results: readonly (Omit<EvalResult, "c"> & {
    readonly c: Pick<HeldoutCase, "id" | "mustRetrieve">;
  })[],
): ReminderScores {
  let criticalRequired = 0;
  let criticalMissed = 0;
  const missedAfter: Record<string, string[]> = {};
  for (const { c, ids, reminded = [] } of results) {
    const required = c.mustRetrieve.filter((id) => critical.has(id));
    const missed = required.filter((id) => !ids.includes(id));
    const after = missed.filter((id) => !reminded.includes(id));
    criticalRequired += required.length;
    criticalMissed += missed.length;
    if (after.length > 0) missedAfter[c.id] = after.sort();
  }
  return {
    lines: results.reduce((n, r) => n + (r.reminded?.length ?? 0), 0),
    tokens: results.reduce((n, r) => n + (r.reminderTokens ?? 0), 0),
    criticalRequired,
    criticalMissed,
    criticalMissedAfterReminders: Object.values(missedAfter).flat().length,
    missedAfter,
  };
}

export interface Scores {
  readonly cases: number;
  /** Share of returned entries that the case requires or allows. */
  readonly precision: number;
  readonly recall: number;
  readonly criticalRecall: number;
  /** Estimated over the returned entry texts, summed over the cases. */
  readonly tokens: number;
  /** The brain's own estimates summed; null when none were given. */
  readonly packTokens: number | null;
  /** Pairs within one result that are the same entry or say the same thing. */
  readonly duplicates: number;
  /** Cases that served a stale or forbidden decision, or missed a required one. */
  readonly wrongDecisions: readonly string[];
}

/** What a notes folder would put in context: everything in scope, replaced notes included. */
export function loadAll(seed: EvalSeed, c: Pick<HeldoutCase, "project">): string[] {
  const visible = new Set(visibleTo(seed, c.project));
  return seed.entries.filter((e) => visible.has(e.id) && e.sensitive !== true).map((e) => e.id);
}

const stale = (e: EvalEntry): boolean => e.status === "superseded" || e.reversed === true;

function duplicatePairs(entries: readonly EvalEntry[]): number {
  let pairs = 0;
  entries.forEach((a, i) => {
    for (const b of entries.slice(i + 1)) {
      if (a.id === b.id) {
        pairs += 1;
        continue;
      }
      const verdict = classifyAgainst(a.fact, [{ id: b.id, text: b.fact }]);
      if (verdict.kind === "duplicate" && verdict.sure) pairs += 1;
    }
  });
  return pairs;
}

export function scoreResults(seed: EvalSeed, results: readonly EvalResult[]): Scores {
  const byId = new Map(seed.entries.map((e) => [e.id, e]));
  const entryOf = (id: string): EvalEntry => {
    const found = byId.get(id);
    if (found === undefined) throw new Error(`A result or a case names no entry: ${id}.`);
    return found;
  };
  const isDecision = (id: string): boolean => entryOf(id).type === "decision";

  let returned = 0;
  let relevant = 0;
  let tokens = 0;
  let packTokens: number | null = null;
  let duplicates = 0;
  const wrongDecisions: string[] = [];

  const outcomes = results.map(({ c, ids, packTokens: pack }) => {
    const entries = ids.map(entryOf);
    const wanted = new Set([...c.mustRetrieve, ...c.mayRetrieve]);
    const outcome = outcomeOf(c, ids, null);
    returned += ids.length;
    relevant += ids.filter((id) => wanted.has(id)).length;
    tokens += entries.reduce((n, e) => n + estimateTokens(e.fact), 0);
    if (pack !== undefined) packTokens = (packTokens ?? 0) + pack;
    duplicates += duplicatePairs(entries);
    const served = entries.some((e) => e.type === "decision" && stale(e));
    if (served || outcome.forbidden.some(isDecision) || outcome.missing.some(isDecision)) {
      wrongDecisions.push(c.id);
    }
    return outcome;
  });

  const critical = new Set(seed.entries.filter((e) => e.critical).map((e) => e.id));
  const metrics = metricsOf(outcomes, critical);
  return {
    cases: results.length,
    precision: returned === 0 ? 1 : relevant / returned,
    recall: metrics.recall,
    criticalRecall: metrics.criticalRecall,
    tokens,
    packTokens,
    duplicates,
    wrongDecisions,
  };
}

/**
 * Why a required entry did not come. `vocabulary`: the task shares no word with anything stored
 * about it, so no lexical ranking could have found it. `ranking`: it shares one and still lost.
 */
export function missKind(entry: EvalEntry, task: string): "vocabulary" | "ranking" {
  const stored = new Set(
    tokenize([entry.fact, ...(entry.triggers ?? []), ...(entry.examples ?? [])].join(" ")),
  );
  // Action words say what to do, not what about: sharing one is not sharing a subject.
  return topicTokens(tokenize(task)).some((t) => stored.has(t)) ? "ranking" : "vocabulary";
}

/** What the router said of one case, and which of its required entries did not come. */
export interface RouteResult {
  readonly id: string;
  readonly label: Lane;
  readonly lane: Lane;
  readonly missed: readonly string[];
  readonly missedCritical: readonly string[];
}

/** The figures of the route set (wave 5b): case ids, so a wrong lane can be looked at. */
export interface RouteScores {
  readonly cases: number;
  readonly exact: number;
  /** Reflex given where the label is not reflex. */
  readonly reflexWrong: readonly string[];
  /** Routine or reflex where a required critical entry was not returned. */
  readonly cheapWithCriticalMiss: readonly string[];
  /** Routine where the label is full. */
  readonly routineWhereFull: readonly string[];
  /** Reflex cases that got reflex. */
  readonly reflexGiven: readonly string[];
}

export function scoreRoutes(results: readonly RouteResult[]): RouteScores {
  const ids = (wanted: (r: RouteResult) => boolean) =>
    results
      .filter(wanted)
      .map((r) => r.id)
      .sort();
  return {
    cases: results.length,
    exact: results.filter((r) => r.lane === r.label).length,
    reflexWrong: ids((r) => r.lane === "reflex" && r.label !== "reflex"),
    cheapWithCriticalMiss: ids((r) => r.lane !== "full" && r.missedCritical.length > 0),
    routineWhereFull: ids((r) => r.lane === "routine" && r.label === "full"),
    reflexGiven: ids((r) => r.lane === "reflex" && r.label === "reflex"),
  };
}
