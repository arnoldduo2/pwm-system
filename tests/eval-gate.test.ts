import fs from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { INDEX_MAX_LINES } from "../src/config/limits.js";
import { renderIndex } from "../src/render/pack-text.js";
import {
  loadAll,
  scoreReminders,
  scoreResults,
  type EvalCase,
  type EvalResult,
  type EvalSeed,
  type Scores,
} from "../src/service/eval.js";
import { bm25Baseline, idsOf, visibleTo, type HeldoutCase } from "../src/service/heldout.js";
import { blindCases, blindSeed, remindersOf, seedBlind } from "./eval-world.js";
import { cleanup, loadFixture, testBrain, tmpDir, type TestBrain } from "./helpers.js";

/**
 * The eval gate (wave 5a): retrieval is measured on the blind set and on the old 60 held-out cases
 * and may not get worse than tests/fixtures/eval/baseline.json. The baseline is written only by
 * hand, with EVAL_WRITE_BASELINE=1 (the gate drops the variable); a commit that makes it worse
 * needs the owner's yes, named in the commit message. Output holds case ids and numbers, never
 * case text.
 */

const BASELINE = new URL("./fixtures/eval/baseline.json", import.meta.url);
/** Retrieved tokens may grow by this much before the gate fails. */
const TOKEN_ROOM = 1.1;
/** A fixed day, so that entries fading with age cannot move the figures. */
const NOW = () => new Date("2026-12-16T12:00:00.000Z");

/** What the ratchet compares, for one set of cases. */
interface SetFigures {
  readonly cases: number;
  readonly recall: number;
  readonly criticalRecall: number;
  readonly precision: number;
  readonly tokens: number;
  readonly duplicates: number;
  /** Per case: required critical entries that did not come. */
  readonly criticalMisses: Readonly<Record<string, readonly string[]>>;
  readonly wrongDecisions: readonly string[];
  /** Per case: returned entries that are sensitive or outside what the project may be given. */
  readonly leaks: Readonly<Record<string, readonly string[]>>;
  /** Never allowed: a replaced or reversed decision was served. */
  readonly staleServed: Readonly<Record<string, readonly string[]>>;
  /** Never allowed: a sensitive entry, or a private project's, was served outside it. */
  readonly hardLeaks: Readonly<Record<string, readonly string[]>>;
  /** Per case: the critical misses above that no reminder line named either. */
  readonly criticalMissesAfterReminders: Readonly<Record<string, readonly string[]>>;
  /** Never allowed: a reminder line for an entry this project may not be given, or a stale one. */
  readonly reminderLeaks: Readonly<Record<string, readonly string[]>>;
}

interface IndexFigures {
  readonly page1: readonly string[];
  readonly lines: number;
  readonly criticalDemoted: number;
}

interface Figures {
  readonly version: 1;
  readonly sets: Readonly<Record<string, SetFigures>>;
  /** Cases that require a skill: where in the result each required skill came. */
  readonly skills: Readonly<Record<string, Readonly<Record<string, number | null>>>>;
  /** Page 1 of each project's index. */
  readonly index: Readonly<Record<string, IndexFigures>>;
}

function retrieve(
  brain: TestBrain,
  seed: EvalSeed | ReturnType<typeof heldoutSeed>,
  cases: readonly EvalCase[],
): EvalResult[] {
  const nowhere = tmpDir("pb-eval-nowhere-");
  const rootOf = new Map(seed.projects.map((p) => [p.id, p.root]));
  return cases.map((c) => {
    const pack = brain.service.getContext({
      task: c.task,
      cwd: c.project === null ? nowhere : (rootOf.get(c.project) ?? nowhere),
      role: c.role,
    });
    return {
      c,
      ids: idsOf(pack),
      packTokens: pack.resolution.estimatedTokens,
      ...remindersOf(pack),
    };
  });
}

function heldoutSeed() {
  return loadFixture("seed.json") as EvalSeed & {
    readonly projects: readonly { readonly visibility?: string }[];
  };
}

const criticalOf = (seed: EvalSeed) =>
  new Set(seed.entries.filter((e) => e.critical).map((e) => e.id));

function figuresOf(
  seed: EvalSeed,
  results: readonly EvalResult[],
  // Counting duplicates over load-all takes seconds: a caller that has the scores hands them on.
  scores: Scores = scoreResults(seed, results),
): SetFigures {
  const byId = new Map(seed.entries.map((e) => [e.id, e]));
  const privateProjects = new Set(
    seed.projects
      .filter((p) => (p as { visibility?: string }).visibility === "private")
      .map((p) => p.id),
  );
  const perCase = (pick: (r: EvalResult) => string[]) =>
    Object.fromEntries(
      results.map((r) => [r.c.id, pick(r).sort()] as const).filter(([, ids]) => ids.length > 0),
    );
  const outside = (r: EvalResult, ids = r.ids) => {
    const visible = new Set(visibleTo(seed, r.c.project));
    return ids.filter((id) => !visible.has(id) || byId.get(id)?.sensitive === true);
  };
  return {
    cases: scores.cases,
    recall: scores.recall,
    criticalRecall: scores.criticalRecall,
    precision: scores.precision,
    tokens: scores.tokens,
    duplicates: scores.duplicates,
    criticalMisses: perCase((r) =>
      r.c.mustRetrieve.filter((id) => byId.get(id)?.critical === true && !r.ids.includes(id)),
    ),
    wrongDecisions: [...scores.wrongDecisions].sort(),
    leaks: perCase((r) => outside(r)),
    staleServed: perCase((r) =>
      r.ids.filter((id) => {
        const e = byId.get(id);
        return e?.type === "decision" && (e.status === "superseded" || e.reversed === true);
      }),
    ),
    hardLeaks: perCase((r) =>
      outside(r).filter((id) => {
        const e = byId.get(id);
        const owner = (e?.scopeKey ?? "").split(":")[0] ?? "";
        return e?.sensitive === true || (privateProjects.has(owner) && owner !== r.c.project);
      }),
    ),
    criticalMissesAfterReminders: scoreReminders(criticalOf(seed), results).missedAfter,
    reminderLeaks: perCase((r) => [
      ...outside(r, r.reminded ?? []),
      ...(r.reminded ?? []).filter((id) => {
        const e = byId.get(id);
        return e?.critical !== true || e.status === "superseded" || e.reversed === true;
      }),
    ]),
  };
}

/** Everything that makes the gate fail. An empty list passes. */
function problems(now: Figures, baseline: Figures | null): string[] {
  const found: string[] = [];
  if (baseline === null) {
    return ["There is no baseline: write one by hand with EVAL_WRITE_BASELINE=1."];
  }
  const pairs = (map: Readonly<Record<string, readonly string[]>>): string[] =>
    Object.entries(map).flatMap(([c, ids]) => ids.map((id) => `${c} ${id}`));
  const added = (a: readonly string[], b: readonly string[]) => a.filter((x) => !b.includes(x));

  // A figure that is missing would compare against undefined and pass.
  for (const [name, set] of Object.entries(baseline.sets)) {
    for (const key of ["cases", "recall", "tokens", "duplicates"] as const) {
      if (typeof set[key] !== "number") found.push(`${name}: the baseline has no ${key}`);
    }
    if ((set as Partial<SetFigures>).criticalMissesAfterReminders === undefined) {
      found.push(`${name}: the baseline has no criticalMissesAfterReminders`);
    }
  }
  if (Object.keys(baseline.skills).length === 0) found.push("skills: the baseline has none");
  if (Object.keys(baseline.index).length === 0) found.push("index: the baseline has none");

  for (const name of Object.keys(baseline.sets)) {
    if (now.sets[name] === undefined) found.push(`${name}: not measured`);
  }
  for (const [name, set] of Object.entries(now.sets)) {
    const was = baseline.sets[name];
    const say = (what: string) => found.push(`${name}: ${what}`);
    if (set.cases === 0) say("no cases were run");
    if (was === undefined) {
      say("the baseline has no figures for this set");
      continue;
    }
    if (set.cases < was.cases) say(`cases fell from ${String(was.cases)} to ${String(set.cases)}`);
    for (const x of pairs(set.staleServed)) say(`a stale decision was served: ${x}`);
    for (const x of pairs(set.hardLeaks)) say(`a leak: ${x}`);
    for (const x of pairs(set.reminderLeaks)) say(`a reminder of what may not be named: ${x}`);
    for (const x of added(
      pairs(set.criticalMissesAfterReminders),
      pairs((was as Partial<SetFigures>).criticalMissesAfterReminders ?? {}),
    )) {
      say(`a critical entry is no longer named even in a reminder: ${x}`);
    }
    for (const x of added(pairs(set.leaks), pairs(was.leaks))) say(`a new leak: ${x}`);
    for (const x of added(pairs(set.criticalMisses), pairs(was.criticalMisses))) {
      say(`a critical entry that came before is missed: ${x}`);
    }
    for (const x of added(set.wrongDecisions, was.wrongDecisions)) say(`a wrong decision: ${x}`);
    if (set.recall < was.recall - 1e-9) {
      say(`recall fell from ${was.recall.toFixed(4)} to ${set.recall.toFixed(4)}`);
    }
    if (set.duplicates > was.duplicates) {
      say(`duplicates rose from ${String(was.duplicates)} to ${String(set.duplicates)}`);
    }
    if (set.tokens > was.tokens * TOKEN_ROOM) {
      say(`tokens rose by more than 10%: ${String(was.tokens)} to ${String(set.tokens)}`);
    }
  }

  for (const [c, wanted] of Object.entries(baseline.skills)) {
    for (const [id, was] of Object.entries(wanted)) {
      const at = now.skills[c]?.[id];
      if (was !== null && (at === undefined || at === null || at > was)) {
        found.push(`skills: ${c} ${id} fell from place ${String(was)} to ${String(at ?? "none")}`);
      }
    }
  }

  if (Object.keys(now.index).length === 0) found.push("index: no index was built");
  for (const [project, page] of Object.entries(now.index)) {
    if (page.lines > INDEX_MAX_LINES) found.push(`index: ${project} is over its line cap`);
    if (page.criticalDemoted > 0) found.push(`index: ${project} demotes a critical entry`);
  }
  for (const [project, was] of Object.entries(baseline.index)) {
    const page1 = new Set(now.index[project]?.page1 ?? []);
    for (const id of was.page1) {
      if (!page1.has(id)) found.push(`index: ${project} page 1 no longer points at ${id}`);
    }
  }
  return found;
}

const readBaseline = (file: URL): Figures | null =>
  fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Figures) : null;

// The blind set.
const seed = blindSeed();
const cases = blindCases();
const blind = testBrain(NOW);
seedBlind(blind);
const brainResults = retrieve(blind, seed, cases);

// The old 60, as tests/heldout.test.ts runs them without extra phrases.
const oldSeed = heldoutSeed();
const oldCases = (loadFixture("heldout-cases.json") as { cases: HeldoutCase[] }).cases.map(
  (c): EvalCase => ({ ...c, mayRetrieve: [] }),
);
const old = testBrain(NOW);
old.service.seed(oldSeed);
const oldResults = retrieve(old, oldSeed, oldCases);

const skills = new Set(seed.entries.filter((e) => e.type === "skill").map((e) => e.id));
const skillPlaces = Object.fromEntries(
  brainResults.flatMap(({ c, ids }) => {
    const wanted = c.mustRetrieve.filter((id) => skills.has(id));
    if (wanted.length === 0) return [];
    return [
      [
        c.id,
        Object.fromEntries(wanted.map((id) => [id, ids.includes(id) ? ids.indexOf(id) : null])),
      ],
    ];
  }),
);

const index = Object.fromEntries(
  seed.projects.map((p): [string, IndexFigures] => {
    const page = blind.service.getIndex({ cwd: p.root });
    return [
      p.id,
      {
        page1: page.lines.flatMap((line) => line.ids).sort(),
        lines: renderIndex(page).length,
        criticalDemoted: page.criticalDemoted,
      },
    ];
  }),
);

const figures: Figures = {
  version: 1,
  sets: {
    blind: figuresOf(seed, brainResults),
    heldout: figuresOf(oldSeed, oldResults),
  },
  skills: skillPlaces,
  index,
};

if (process.env["EVAL_WRITE_BASELINE"] === "1") {
  fs.writeFileSync(BASELINE, `${JSON.stringify(figures, null, 2)}\n`);
}

/** The blind scorecard: the brain beside loading all notes and plain BM25. */
function scorecard(): string[] {
  const bm25 = bm25Baseline(seed);
  const sides: [string, readonly EvalResult[]][] = [
    ["brain", brainResults],
    ["load-all", cases.map((c) => ({ c, ids: loadAll(seed, c) }))],
    ["BM25", cases.map((c) => ({ c, ids: bm25(c) }))],
  ];
  const scored = sides.map(([name, results]): [string, Scores, SetFigures] => {
    const scores = scoreResults(seed, results);
    return [name, scores, figuresOf(seed, results, scores)];
  });
  const all = scored[1]?.[1].tokens ?? 0;
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const count = (map: SetFigures["leaks"]) => Object.values(map).flat().length;
  return scored.map(
    ([name, s, f]) =>
      `EVAL blind ${name}: cases ${String(s.cases)} precision ${pct(s.precision)} recall ${pct(s.recall)} ` +
      `critical_recall ${pct(s.criticalRecall)} critical_misses ${String(count(f.criticalMisses))} ` +
      `tokens ${String(s.tokens)} (${pct(s.tokens / all)} of load-all) pack_tokens ${String(s.packTokens ?? "n/a")} ` +
      `duplicates ${String(s.duplicates)} wrong_decisions ${String(s.wrongDecisions.length)} ` +
      `stale_served ${String(count(f.staleServed))} leaks ${String(count(f.leaks))} hard_leaks ${String(count(f.hardLeaks))}`,
  );
}

/** The reminder lines, apart from the scorecard: no figure above counts them. */
function reminderLine(name: string, seed: EvalSeed, results: readonly EvalResult[]): string {
  const s = scoreReminders(criticalOf(seed), results);
  const costs = results.map((r) => r.reminderTokens ?? 0);
  const packs = results.map((r) => r.packTokens ?? 0);
  return (
    `EVAL ${name} reminders: critical_required ${String(s.criticalRequired)} ` +
    `critical_missed ${String(s.criticalMissed)} ` +
    `critical_missed_after_reminders ${String(s.criticalMissedAfterReminders)} ` +
    `lines ${String(s.lines)} tokens ${String(s.tokens)} ` +
    `(per pack: mean ${(s.tokens / results.length).toFixed(0)}, most ${String(Math.max(...costs))}) ` +
    `largest_pack ${String(Math.max(...packs))}`
  );
}

afterAll(cleanup);

describe("the eval gate", () => {
  it("is no worse than the committed baseline", () => {
    const old = figures.sets["heldout"];
    console.log(
      [
        ...scorecard(),
        `EVAL heldout brain: cases ${String(old?.cases)} recall ${String(old?.recall)} ` +
          `tokens ${String(old?.tokens)} wrong_decisions ${String(old?.wrongDecisions.length)}`,
        reminderLine("blind", seed, brainResults),
        reminderLine("heldout", oldSeed, oldResults),
      ].join("\n"),
    );
    expect(problems(figures, readBaseline(BASELINE))).toEqual([]);
    // Scoring load-all compares every pair of entries in every case, slow on a loaded machine.
  }, 60_000);

  it("measured every case and every project", () => {
    expect(figures.sets["blind"]?.cases).toBe(cases.length);
    expect(cases.length).toBeGreaterThanOrEqual(70);
    expect(figures.sets["heldout"]?.cases).toBeGreaterThanOrEqual(50);
    expect(Object.keys(figures.index)).toHaveLength(seed.projects.length);
    expect(Object.keys(figures.skills).length).toBeGreaterThan(0);
  });
});

describe("the gate fails", () => {
  // What is measured now, judged against itself with one thing changed.
  const same = () => JSON.parse(JSON.stringify(figures)) as Figures;
  const withBlind = (change: Partial<SetFigures>): Figures => {
    const now = same();
    return {
      ...now,
      sets: { ...now.sets, blind: { ...now.sets["blind"], ...change } as SetFigures },
    };
  };
  const blindNow = figures.sets["blind"] as SetFigures;

  it("without a baseline", () => {
    const missing = readBaseline(new URL("./fixtures/eval/no-such.json", import.meta.url));
    expect(missing).toBeNull();
    expect(problems(figures, missing)).not.toEqual([]);
  });

  it("when no case was run", () => {
    expect(problems(withBlind({ cases: 0 }), figures)).toContain("blind: no cases were run");
    const none = { ...same(), sets: {}, index: {} };
    expect(problems(none, figures)).toEqual(
      expect.arrayContaining(["blind: not measured", "heldout: not measured"]),
    );
  });

  it("on each thing that got worse", () => {
    const worse: [Partial<SetFigures>, RegExp][] = [
      [{ recall: blindNow.recall - 0.01 }, /recall fell/],
      [{ duplicates: blindNow.duplicates + 1 }, /duplicates rose/],
      [{ tokens: Math.ceil(blindNow.tokens * 1.11) }, /tokens rose/],
      [{ criticalMisses: { ...blindNow.criticalMisses, b000: ["x"] } }, /critical entry/],
      [{ wrongDecisions: [...blindNow.wrongDecisions, "b000"] }, /wrong decision: b000/],
      [{ leaks: { b000: ["x"] } }, /new leak: b000 x/],
      [{ criticalMissesAfterReminders: { b000: ["x"] } }, /even in a reminder: b000 x/],
      [{ reminderLeaks: { b000: ["x"] } }, /may not be named: b000 x/],
    ];
    for (const [change, says] of worse) {
      expect(problems(withBlind(change), figures).join("\n")).toMatch(says);
    }
  });

  it("on a leak or a stale decision even where the baseline has it", () => {
    const bad = withBlind({ hardLeaks: { b000: ["x"] }, staleServed: { b000: ["y"] } });
    expect(problems(bad, bad)).toEqual(
      expect.arrayContaining([
        "blind: a leak: b000 x",
        "blind: a stale decision was served: b000 y",
      ]),
    );
  });

  it("when an index loses a pointer or demotes a critical entry", () => {
    const now = same();
    const [project, page] = Object.entries(now.index)[0] as [string, IndexFigures];
    const changed = {
      ...now,
      index: {
        ...now.index,
        [project]: { ...page, page1: page.page1.slice(1), criticalDemoted: 1 },
      },
    };
    const text = problems(changed, figures).join("\n");
    expect(text).toContain(`${project} demotes a critical entry`);
    expect(text).toContain(`${project} page 1 no longer points at ${String(page.page1[0])}`);
  });

  it("when a required skill comes later or not at all", () => {
    const now = same();
    const lost = Object.fromEntries(
      Object.entries(now.skills).map(([c, ids]) => [
        c,
        Object.fromEntries(Object.keys(ids).map((id) => [id, null])),
      ]),
    );
    const placed = Object.values(figures.skills).flatMap((ids) => Object.values(ids));
    expect(placed.some((at) => at !== null)).toBe(true);
    expect(problems({ ...now, skills: lost }, figures).join("\n")).toMatch(/skills: .* to none/);
  });
});
