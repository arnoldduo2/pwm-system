import fs from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import {
  bm25Baseline,
  idsOf,
  metricsOf,
  outcomeOf,
  report,
  TIERS,
  verdict,
  visibleTo,
  type HeldoutCase,
  type HeldoutSeed,
} from "../src/service/heldout.js";
import { cleanup, loadFixture, testBrain, tmpDir } from "./helpers.js";

/**
 * Held-out retrieval evaluation (see src/service/heldout.ts). It measures; it does not gate by
 * default. Run `HELDOUT_ENFORCE=1 pnpm vitest run tests/heldout.test.ts` to fail on a missed
 * threshold, and `HELDOUT_REPORT=<file>` to save the report. The fixture is never tuned against.
 */

const seed = loadFixture("seed.json") as HeldoutSeed;
const cases = (loadFixture("heldout-cases.json") as { cases: HeldoutCase[] }).cases;
const critical = new Set(seed.entries.filter((e) => e.critical).map((e) => e.id));
const known = new Set(seed.entries.map((e) => e.id));

// HELDOUT_ENRICH=<file>: extra phrases per entry id, written without sight of the cases, as a
// host agent would propose them when an entry is saved. They are added as examples.
const enrichFile = process.env["HELDOUT_ENRICH"];
const extra =
  enrichFile === undefined || enrichFile === ""
    ? {}
    : (JSON.parse(fs.readFileSync(enrichFile, "utf8")) as { entries: Record<string, string[]> })
        .entries;
const brain = testBrain();
brain.service.seed({
  ...seed,
  entries: seed.entries.map((e) => ({ ...e, examples: extra[e.id] ?? [] })),
});
const nowhere = tmpDir("pb-heldout-nowhere-");
const rootOf = new Map(seed.projects.map((p) => [p.id, p.root]));

afterAll(cleanup);

const baseline = bm25Baseline(seed);
const brainOutcomes = cases.map((c) => {
  const pack = brain.service.getContext({
    task: c.task,
    cwd: c.project === null ? nowhere : (rootOf.get(c.project) ?? nowhere),
  });
  return outcomeOf(c, idsOf(pack), pack.resolution.matchClass);
});
const baselineOutcomes = cases.map((c) => outcomeOf(c, baseline(c), null));
const brainMetrics = metricsOf(brainOutcomes, critical);
const baselineMetrics = metricsOf(baselineOutcomes, critical);

describe("held-out fixture integrity", () => {
  it("has unique ids, known tiers and enough cases per tier", () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const c of cases) expect(TIERS, c.id).toContain(c.tier);
    expect(cases.length).toBeGreaterThanOrEqual(50);
  });

  it("labels only real entries, and only ones the asking project may see", () => {
    for (const c of cases) {
      const visible = new Set(visibleTo(seed, c.project));
      for (const id of [...c.mustRetrieve, ...c.mustNotRetrieve])
        expect(known.has(id), `${c.id} ${id}`).toBe(true);
      for (const id of c.mustRetrieve)
        expect(visible.has(id), `${c.id} must ${id} not visible`).toBe(true);
      expect(
        c.mustRetrieve.filter((id) => c.mustNotRetrieve.includes(id)),
        c.id,
      ).toEqual([]);
    }
  });

  it("includes critical-constraint cases", () => {
    const n = cases.flatMap((c) => c.mustRetrieve).filter((id) => critical.has(id)).length;
    expect(n).toBeGreaterThanOrEqual(12);
  });
});

describe("held-out retrieval evaluation", () => {
  const lines = report(brainMetrics, baselineMetrics, brainOutcomes);
  it("reports the scorecard", () => {
    console.log(lines.join("\n"));
    const file = process.env["HELDOUT_REPORT"];
    if (file !== undefined && file !== "") fs.writeFileSync(file, `${lines.join("\n")}\n`);
    expect(lines.length).toBeGreaterThan(5);
  });

  it.skipIf(process.env["HELDOUT_ENFORCE"] !== "1")("meets the pre-declared thresholds", () => {
    const failed = verdict(brainMetrics, baselineMetrics).filter((v) => !v.ok);
    expect(failed.map((v) => `${v.name}: ${v.detail}`)).toEqual([]);
  });
});
