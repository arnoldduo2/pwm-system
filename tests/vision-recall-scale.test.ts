import { performance } from "node:perf_hooks";
import { afterAll, describe, expect, it } from "vitest";
import { cleanup, testBrain, tmpDir } from "./helpers.js";

afterAll(cleanup);

describe("synthetic retrieval scale measurement", () => {
  it("reports critical-candidate and variant-family costs without a latency gate", () => {
    const brain = testBrain();
    const cwd = tmpDir("vision-scale-project-");
    const root = {
      id: "scale-root",
      scope: "project",
      scopeKey: "scale",
      type: "constraint",
      stability: "decision",
      critical: true,
      triggers: ["synthetic scale deployment"],
      fact: "Check synthetic scale deployment before release.",
    };
    const critical = Array.from({ length: 600 }, (_, i) => ({
      ...root,
      id: `scale-critical-${String(i)}`,
      fact: `Synthetic scale deployment constraint ${String(i)}.`,
    }));
    const variants = Array.from({ length: 200 }, (_, i) => ({
      ...root,
      id: `scale-variant-${String(i)}`,
      critical: false,
      variantOf: "scale-root",
      fact: `Synthetic scale deployment variant ${String(i)}.`,
    }));
    const unrelated = Array.from({ length: 1200 }, (_, i) => ({
      ...root,
      id: `scale-unrelated-${String(i)}`,
      critical: false,
      triggers: [`unrelated synthetic topic ${String(i)}`],
      fact: `Unrelated synthetic record ${String(i)}.`,
    }));
    brain.service.seed({
      version: 1,
      projects: [{ id: "scale", name: "Synthetic scale", root: cwd }],
      entries: [root, ...critical, ...variants, ...unrelated],
    });
    const times: number[] = [];
    let last = brain.service.getContext({ cwd, task: "synthetic scale deployment" });
    for (let i = 0; i < 5; i += 1) {
      const start = performance.now();
      last = brain.service.getContext({ cwd, task: "synthetic scale deployment" });
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(
      `scale: records=2001 critical=601 variants=200 warm_runs=5 median_ms=${times[2]?.toFixed(1) ?? "unavailable"} max_ms=${times[4]?.toFixed(1) ?? "unavailable"} variant_incomplete=${String(last.resolution.variantTraversalIncomplete)} overflow=${String(last.resolution.overflowCritical?.length ?? 0)}`,
    );
    // This scale intentionally overflows the pack: shown plus drained must still be every
    // critical rule seeded. No latency gate.
    const got = new Set([...last.instanceCard, ...last.subjectKit].map((entry) => entry.id));
    let handle = last.resolution.continuationHandle ?? null;
    while (handle !== null) {
      const page = brain.service.continueContext({
        cwd,
        task: "synthetic scale deployment",
        handle,
        revision: last.resolution.revisionWatermark,
        pageSize: 128,
      });
      for (const id of page.ids) got.add(id);
      handle = page.next;
    }
    const seeded = [root, ...critical].map((entry) => entry.id);
    expect(seeded).toHaveLength(601);
    expect(seeded.filter((id) => !got.has(id))).toEqual([]);
    // Seeding and six reads of 2001 records pass the default timeout when the suite runs in parallel.
  }, 120_000);
});
