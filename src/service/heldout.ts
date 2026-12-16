import type { ContextPack } from "../domain/pack.js";
import { tokenize } from "../text/tokens.js";

/**
 * Held-out retrieval evaluation. The cases in tests/fixtures/benchmark/heldout-cases.json were
 * written by someone who had seen only the entry texts, never the triggers, and the retriever is
 * never tuned against them. Scoring is entry-level: did the pack carry what the task needs, and
 * nothing it must not carry. A plain BM25 over entry text (no triggers) is the baseline the
 * trigger layer has to beat.
 */

export const TIERS = [
  "direct",
  "paraphrase",
  "indirect",
  "hard-negative",
  "prior-work",
  "already-decided",
] as const;
export type Tier = (typeof TIERS)[number];

export interface HeldoutCase {
  readonly id: string;
  /** The blind set adds two tiers the held-out report does not break out. */
  readonly tier: Tier | "wrong-decision" | "role";
  readonly project: string | null;
  readonly task: string;
  readonly mustRetrieve: readonly string[];
  readonly mustNotRetrieve: readonly string[];
  readonly expectClass: string;
  readonly why?: string;
}

export interface HeldoutSeed {
  readonly projects: readonly {
    readonly id: string;
    readonly root: string;
    readonly domains?: readonly string[];
  }[];
  readonly entries: readonly {
    readonly id: string;
    readonly scope: string;
    readonly scopeKey?: string;
    readonly critical: boolean;
    readonly fact: string;
    readonly status?: string;
    readonly sensitive?: boolean;
  }[];
}

/**
 * Written down before the first run. Changing them afterwards needs a recorded reason; they are
 * not tuned to a result.
 */
export const THRESHOLDS = {
  /** Applicable critical constraints retrieved, over all cases. */
  criticalRecall: 0.9,
  /** Share of required entries retrieved, over all cases that require some. */
  recall: 0.8,
  /** The same, paraphrase and indirect tiers only: the part triggers cannot fake. */
  recallParaphrase: 0.7,
  /** Share of hard-negative cases with no forbidden entry and no required entry missing. */
  hardNegativePass: 0.8,
  /** Cases whose novelty class matches the label. */
  classAccuracy: 0.6,
  /** The brain must beat the BM25 baseline's recall by at least this much. */
  marginOverBaseline: 0.05,
} as const;

export interface Outcome {
  readonly c: HeldoutCase;
  readonly got: readonly string[];
  readonly missing: readonly string[];
  readonly forbidden: readonly string[];
  readonly actualClass: string | null;
}

export function idsOf(pack: ContextPack): string[] {
  return [
    ...pack.instanceCard.map((e) => e.id),
    ...pack.subjectKit.map((e) => e.id),
    ...(pack.resolution.overflowCritical ?? []),
  ];
}

export function outcomeOf(
  c: HeldoutCase,
  got: readonly string[],
  actualClass: string | null,
): Outcome {
  const set = new Set(got);
  return {
    c,
    got,
    missing: c.mustRetrieve.filter((id) => !set.has(id)),
    forbidden: c.mustNotRetrieve.filter((id) => set.has(id)),
    actualClass,
  };
}

/** Entries a session in `project` may see: instance, its domains, its own project and areas. */
export function visibleTo(seed: HeldoutSeed, project: string | null): string[] {
  const domains = new Set(seed.projects.find((p) => p.id === project)?.domains ?? []);
  return seed.entries
    .filter(
      (e) =>
        e.scope === "instance" ||
        (e.scope === "domain" && domains.has(e.scopeKey ?? "")) ||
        ((e.scope === "project" || e.scope === "area") &&
          project !== null &&
          (e.scopeKey ?? "").split(":")[0] === project),
    )
    .map((e) => e.id);
}

/** Plain BM25 over entry text, no triggers, same scope rules. The baseline to beat. */
export function bm25Baseline(seed: HeldoutSeed, k = 5): (c: HeldoutCase) => string[] {
  const docs = seed.entries
    .filter((e) => e.status !== "superseded" && e.sensitive !== true)
    .map((e) => ({ id: e.id, tokens: tokenize(e.fact) }));
  const avg = docs.reduce((n, d) => n + d.tokens.length, 0) / Math.max(1, docs.length);
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d.tokens)) df.set(t, (df.get(t) ?? 0) + 1);
  const idf = (t: string) =>
    Math.log(1 + (docs.length - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
  return (c) => {
    const visible = new Set(visibleTo(seed, c.project));
    const query = [...new Set(tokenize(c.task))];
    return docs
      .filter((d) => visible.has(d.id))
      .map((d) => {
        const tf = new Map<string, number>();
        for (const t of d.tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
        const score = query.reduce((s, t) => {
          const f = tf.get(t) ?? 0;
          return f === 0
            ? s
            : s + (idf(t) * (f * 2.2)) / (f + 1.2 * (0.25 + (0.75 * d.tokens.length) / avg));
        }, 0);
        return { id: d.id, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .slice(0, k)
      .map((x) => x.id);
  };
}

export interface Metrics {
  readonly cases: number;
  readonly recall: number;
  readonly recallParaphrase: number;
  readonly criticalRecall: number;
  readonly hardNegativePass: number;
  readonly classAccuracy: number | null;
  readonly falseRetrievalRate: number;
  readonly avgEntries: number;
  readonly byTier: Readonly<Record<string, { n: number; recall: number; pass: number }>>;
}

const ratio = (a: number, b: number): number => (b === 0 ? 1 : a / b);

export function metricsOf(outcomes: readonly Outcome[], critical: ReadonlySet<string>): Metrics {
  const required = (o: Outcome) => o.c.mustRetrieve.length;
  const hit = (o: Outcome) => required(o) - o.missing.length;
  const sum = (os: readonly Outcome[], f: (o: Outcome) => number) =>
    os.reduce((n, o) => n + f(o), 0);
  const withReq = outcomes.filter((o) => required(o) > 0);
  const para = withReq.filter((o) => o.c.tier === "paraphrase" || o.c.tier === "indirect");
  const crit = outcomes.map((o) => ({
    need: o.c.mustRetrieve.filter((id) => critical.has(id)).length,
    miss: o.missing.filter((id) => critical.has(id)).length,
  }));
  const hardNeg = outcomes.filter((o) => o.c.tier === "hard-negative");
  const classed = outcomes.filter((o) => o.actualClass !== null);
  const forbiddenCases = outcomes.filter((o) => o.c.mustNotRetrieve.length > 0);
  const byTier: Record<string, { n: number; recall: number; pass: number }> = {};
  for (const tier of TIERS) {
    const os = outcomes.filter((o) => o.c.tier === tier);
    const rq = os.filter((o) => required(o) > 0);
    byTier[tier] = {
      n: os.length,
      recall: ratio(sum(rq, hit), sum(rq, required)),
      pass: ratio(
        os.filter((o) => o.missing.length === 0 && o.forbidden.length === 0).length,
        os.length,
      ),
    };
  }
  return {
    cases: outcomes.length,
    recall: ratio(sum(withReq, hit), sum(withReq, required)),
    recallParaphrase: ratio(sum(para, hit), sum(para, required)),
    criticalRecall: ratio(
      crit.reduce((n, x) => n + x.need - x.miss, 0),
      crit.reduce((n, x) => n + x.need, 0),
    ),
    hardNegativePass: ratio(
      hardNeg.filter((o) => o.missing.length === 0 && o.forbidden.length === 0).length,
      hardNeg.length,
    ),
    classAccuracy:
      classed.length === 0
        ? null
        : ratio(classed.filter((o) => o.actualClass === o.c.expectClass).length, classed.length),
    falseRetrievalRate: ratio(
      forbiddenCases.filter((o) => o.forbidden.length > 0).length,
      forbiddenCases.length,
    ),
    avgEntries: sum(outcomes, (o) => o.got.length) / Math.max(1, outcomes.length),
    byTier,
  };
}

export function verdict(
  brain: Metrics,
  baseline: Metrics,
): { name: string; ok: boolean; detail: string }[] {
  const pct = (n: number) => `${(n * 100).toFixed(0)}%`;
  const row = (name: string, value: number | null, min: number) => ({
    name,
    ok: value !== null && value >= min,
    detail: `${value === null ? "n/a" : pct(value)} (need ${pct(min)})`,
  });
  return [
    row("critical recall", brain.criticalRecall, THRESHOLDS.criticalRecall),
    row("recall", brain.recall, THRESHOLDS.recall),
    row("recall, paraphrase + indirect", brain.recallParaphrase, THRESHOLDS.recallParaphrase),
    row("hard-negative pass", brain.hardNegativePass, THRESHOLDS.hardNegativePass),
    row("novelty class accuracy", brain.classAccuracy, THRESHOLDS.classAccuracy),
    {
      name: "beats BM25 baseline recall",
      ok: brain.recall >= baseline.recall + THRESHOLDS.marginOverBaseline,
      detail: `brain ${pct(brain.recall)} vs baseline ${pct(baseline.recall)} (margin ${pct(THRESHOLDS.marginOverBaseline)})`,
    },
  ];
}

export function report(brain: Metrics, baseline: Metrics, outcomes: readonly Outcome[]): string[] {
  const pct = (n: number | null) => (n === null ? "  n/a" : `${(n * 100).toFixed(0).padStart(4)}%`);
  const lines = ["", "Held-out retrieval evaluation", ""];
  lines.push("tier              cases   brain recall  brain pass | baseline recall  baseline pass");
  for (const tier of TIERS) {
    const b = brain.byTier[tier];
    const k = baseline.byTier[tier];
    if (b === undefined || k === undefined) continue;
    lines.push(
      `${tier.padEnd(17)} ${String(b.n).padStart(5)}   ${pct(b.recall)}        ${pct(b.pass)}      | ${pct(k.recall)}           ${pct(k.pass)}`,
    );
  }
  lines.push(
    "",
    `overall recall   brain ${pct(brain.recall)}  baseline ${pct(baseline.recall)}`,
    `critical recall  brain ${pct(brain.criticalRecall)}  baseline ${pct(baseline.criticalRecall)}`,
    `false retrieval  brain ${pct(brain.falseRetrievalRate)}  baseline ${pct(baseline.falseRetrievalRate)}`,
    `class accuracy   brain ${pct(brain.classAccuracy)}`,
    `avg entries      brain ${brain.avgEntries.toFixed(1)}  baseline ${baseline.avgEntries.toFixed(1)}`,
    "",
  );
  for (const v of verdict(brain, baseline))
    lines.push(`${v.ok ? "PASS" : "FAIL"}  ${v.name}: ${v.detail}`);
  lines.push("", "Misses:");
  for (const o of outcomes) {
    if (o.missing.length === 0 && o.forbidden.length === 0) continue;
    lines.push(
      `  ${o.c.id} [${o.c.tier}] "${o.c.task.slice(0, 70)}" missing [${o.missing.join(", ")}] forbidden [${o.forbidden.join(", ")}]`,
    );
  }
  return lines;
}
