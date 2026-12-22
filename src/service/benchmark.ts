import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_LIMITS, type PackLimits } from "../config/limits.js";
import type { ContextPack } from "../domain/pack.js";
import { createBrainService } from "./brain-service.js";

/**
 * The retrieval benchmark's scoring, shared by tests/benchmark.test.ts (the release gate) and
 * `brain benchmark` (slice 4.2.2), so both report the same numbers. Every labelled case in
 * cases.json is run against a store built from seed.json.
 */

export interface BenchmarkCase {
  readonly id: string;
  readonly category: string;
  readonly project: string | null;
  readonly task?: string;
  readonly area?: string;
  readonly lookup?: string;
  readonly write?: boolean;
  /** `learning`: the steps are code in tests/benchmark.test.ts; the fixture holds the label. */
  readonly kind?: "proposal" | "artifact" | "checkpoint" | "task" | "learning";
  readonly input?: Readonly<Record<string, string>>;
  readonly limits?: { readonly maxTokens?: number; readonly maxEntries?: number };
  readonly expectClass?: string;
  /** A recorded limitation: why this case is accepted in the wrong class. */
  readonly classLimitation?: string;
  readonly mustRetrieve?: readonly string[];
  readonly mustNotRetrieve?: readonly string[];
  readonly expectArtifacts?: readonly string[];
  readonly mustNotArtifacts?: readonly string[];
  readonly expectProjects?: readonly string[];
  readonly mustNotStoreText?: string;
  readonly mustNotRetrieveText?: string;
}

export interface BenchmarkSeed {
  readonly projects: readonly { readonly id: string; readonly root: string }[];
  readonly entries: readonly { readonly id: string; readonly critical: boolean }[];
}

export interface CaseResult {
  readonly c: BenchmarkCase;
  readonly pack: ContextPack;
  readonly missing: readonly string[];
  readonly forbidden: readonly string[];
  readonly artifactProblems: readonly string[];
  readonly leaked: readonly string[];
  /**
   * Ordinary entries the pack kept while a critical constraint overflowed. Critical constraints
   * go first, so a tight budget squeezes them out last: this must always be empty.
   */
  readonly ordinaryOverCritical: readonly string[];
  readonly actualClass: string;
  readonly packOk: boolean;
  readonly classOk: boolean;
}

/** Cases that attempt a write through the proposal path; the test runs them separately. */
export function isProposalCase(c: BenchmarkCase): boolean {
  return c.kind === "proposal" || c.write === true;
}

/** The cases scored as retrieval: a task, no write, and not pending. */
export function retrievalCases(
  cases: readonly BenchmarkCase[],
  pending: Readonly<Record<string, string>> = {},
): BenchmarkCase[] {
  return cases.filter(
    (c) =>
      c.task !== undefined &&
      (c.kind === undefined || c.kind === "task") &&
      !isProposalCase(c) &&
      !(c.id in pending),
  );
}

/** The folder a case asks from: its project's root, or a folder in no project. */
export function cwdOf(c: BenchmarkCase, seed: BenchmarkSeed, nowhere: string): string {
  const root = c.project === null ? undefined : seed.projects.find((p) => p.id === c.project)?.root;
  return root ?? nowhere;
}

function ids(pack: ContextPack): string[] {
  return [
    ...pack.instanceCard.map((e) => e.id),
    ...pack.subjectKit.map((e) => e.id),
    ...(pack.resolution.overflowCritical ?? []),
  ];
}

/** Score one case's pack against its labels. */
export function scoreCase(c: BenchmarkCase, pack: ContextPack): CaseResult {
  const got = new Set(ids(pack));
  const artifacts = new Set(pack.artifacts.map((a) => a.id));
  const projects = new Set((pack.mentionedProjects ?? []).map((p) => p.id));
  const missing = (c.mustRetrieve ?? []).filter((id) => !got.has(id));
  const forbidden = (c.mustNotRetrieve ?? []).filter((id) => got.has(id));
  const artifactProblems = [
    ...(c.expectArtifacts ?? []).filter((id) => !artifacts.has(id)).map((id) => `missing ${id}`),
    ...(c.mustNotArtifacts ?? []).filter((id) => artifacts.has(id)).map((id) => `leaked ${id}`),
    ...(c.expectProjects ?? []).filter((id) => !projects.has(id)).map((id) => `no card ${id}`),
  ];
  const actualClass = pack.denied ? "denied" : pack.resolution.matchClass;
  const allowed = new Set([c.project, pack.lookup?.id ?? null]);
  const leaked = [
    ...pack.instanceCard,
    ...pack.subjectKit,
    ...(pack.criticalReminders ?? []),
  ].filter((e) => e.projectId !== null && e.projectId !== undefined && !allowed.has(e.projectId));
  // Critical constraints go first, so a tight budget squeezes them out last.
  const overflowed = pack.resolution.overflowCritical ?? [];
  const ordinaryOverCritical =
    overflowed.length === 0
      ? []
      : [...pack.instanceCard, ...pack.subjectKit].filter((e) => !e.critical).map((e) => e.id);
  return {
    c,
    pack,
    missing,
    forbidden,
    artifactProblems,
    leaked: leaked.map((e) => e.id),
    ordinaryOverCritical,
    actualClass,
    packOk: missing.length === 0 && forbidden.length === 0 && artifactProblems.length === 0,
    classOk: c.expectClass === undefined || c.expectClass === actualClass,
  };
}

/**
 * The scorecard: one line per category, the total, and each case in the wrong class, marked as a
 * recorded limitation (with its reason) or as new.
 */
export function scorecard(
  results: readonly CaseResult[],
  options: { readonly pending?: number; readonly debug?: boolean } = {},
): string[] {
  const by = new Map<string, { n: number; pack: number; cls: number }>();
  for (const r of results) {
    const row = by.get(r.c.category) ?? { n: 0, pack: 0, cls: 0 };
    row.n += 1;
    row.pack += r.packOk ? 1 : 0;
    row.cls += r.classOk ? 1 : 0;
    by.set(r.c.category, row);
  }
  const lines = [...by].map(
    ([category, v]) =>
      `${category.padEnd(24)} cases ${String(v.n).padStart(2)}  right knowledge ${String(v.pack).padStart(2)}  right class ${String(v.cls).padStart(2)}`,
  );
  const total = results.length;
  const packOk = results.filter((r) => r.packOk).length;
  const classOk = results.filter((r) => r.classOk).length;
  const wrongClass = results
    .filter((r) => !r.classOk || options.debug === true)
    .map((r) => {
      const head = `${r.c.id}: expected ${r.c.expectClass ?? ""}, got ${r.actualClass}`;
      if (!r.classOk && r.c.classLimitation !== undefined) {
        return `  recorded limitation ${head} | ${r.c.classLimitation}`;
      }
      return `  ${r.classOk ? "" : "NEW wrong class "}${head} | unresolved [${(r.pack.resolution.unresolved ?? []).join(" ")}] kit [${[...r.pack.instanceCard, ...r.pack.subjectKit].map((e) => e.id + ":" + e.why).join("; ")}]`;
    });
  return [
    "BENCHMARK",
    ...lines,
    `TOTAL run ${String(total)}  right knowledge ${String(packOk)}  right class ${String(classOk)}  pending ${String(options.pending ?? 0)}`,
    ...wrongClass,
  ];
}

/** The release-gate figures the test asserts, for `brain benchmark` to print beside the card. */
export function gates(results: readonly CaseResult[], seed: BenchmarkSeed): string[] {
  const critical = new Set(seed.entries.filter((e) => e.critical).map((e) => e.id));
  const criticalMisses = results.flatMap((r) => r.missing.filter((id) => critical.has(id)));
  const leaks = results.flatMap((r) => [...r.leaked, ...r.forbidden]);
  const rate = results.length === 0 ? 0 : results.filter((r) => r.packOk).length / results.length;
  const overCritical = results.flatMap((r) =>
    r.ordinaryOverCritical.map((id) => `${r.c.id}:${id}`),
  );
  return [
    `critical constraints missed ${String(criticalMisses.length)} (gate 0)`,
    `ordinary entries kept over an overflowed critical ${String(overCritical.length)} (gate 0)${overCritical.length === 0 ? "" : ` [${overCritical.join(" ")}]`}`,
    `knowledge from the wrong project ${String(leaks.length)} (gate 0)`,
    `right knowledge ${(rate * 100).toFixed(1)}% (gate 90%)`,
  ];
}

export interface BenchmarkRun {
  readonly results: readonly CaseResult[];
  /** The scorecard and the gate figures, as printed. */
  readonly lines: readonly string[];
  /** True when every gate holds. */
  readonly passed: boolean;
  /** Local harness measurements; provider token and task-success metrics are intentionally absent. */
  readonly metrics: {
    readonly cases: number;
    readonly successfulCases: number;
    readonly criticalMisses: number;
    readonly leakage: number;
    readonly durationMs: number;
    readonly providerTokens: null;
    readonly taskSuccess: null;
  };
}

function readFixture(dir: string, name: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as unknown;
}

/**
 * Run the fixtures in `fixturesDir` (seed.json, cases.json) against a fresh store in a new
 * temporary folder, removed afterwards. The configured store, the environment and the real home
 * folder are never used.
 */
export function runBenchmark(fixturesDir: string): BenchmarkRun {
  const started = performance.now();
  const seed = readFixture(fixturesDir, "seed.json") as BenchmarkSeed;
  const cases = (readFixture(fixturesDir, "cases.json") as { cases: BenchmarkCase[] }).cases;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pb-benchmark-"));
  try {
    const nowhere = path.join(tmp, "no-project");
    fs.mkdirSync(nowhere);
    const make = (limits?: Partial<PackLimits>) =>
      createBrainService({
        env: {},
        storeFlag: path.join(tmp, "store"),
        home: path.join(tmp, "home"),
        limits: { ...DEFAULT_LIMITS, ...limits },
      });
    const service = make();
    service.seed(seed);
    const results = retrievalCases(cases).map((c) => {
      const asking = c.limits === undefined ? service : make(c.limits);
      return scoreCase(
        c,
        asking.getContext({
          task: c.task ?? "",
          cwd: cwdOf(c, seed, nowhere),
          area: c.area,
          project: c.lookup,
        }),
      );
    });
    const gateLines = gates(results, seed);
    const critical = new Set(seed.entries.filter((e) => e.critical).map((e) => e.id));
    const passed =
      results.length > 0 &&
      results.every((r) => r.leaked.length === 0 && r.forbidden.length === 0) &&
      results.every((r) => r.ordinaryOverCritical.length === 0) &&
      results.every((r) => r.missing.every((id) => !critical.has(id))) &&
      results.filter((r) => r.packOk).length / results.length >= 0.9;
    const metrics = {
      cases: results.length,
      successfulCases: results.filter((r) => r.packOk).length,
      criticalMisses: results.flatMap((r) => r.missing.filter((id) => critical.has(id))).length,
      leakage: results.reduce((n, r) => n + r.leaked.length + r.forbidden.length, 0),
      durationMs: Math.round(performance.now() - started),
      providerTokens: null,
      taskSuccess: null,
    } as const;
    return {
      results,
      lines: [
        ...scorecard(results),
        "",
        ...gateLines,
        `METRICS cases ${String(metrics.cases)} successful ${String(metrics.successfulCases)} critical_misses ${String(metrics.criticalMisses)} leakage ${String(metrics.leakage)} duration_ms ${String(metrics.durationMs)}`,
        "METRICS provider_tokens unavailable task_success unavailable",
      ],
      passed,
      metrics,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
