import { afterEach, describe, expect, it } from "vitest";
import { DAY_MS } from "../src/config/limits.js";
import { TUNING } from "../src/config/tuning.js";
import type { EntryRecord } from "../src/domain/entry.js";
import { standingFor } from "../src/learning/standing.js";
import { computeEffective, decays, effectiveFor } from "../src/memory/effective.js";
import { recordCheck, recordSignal, type Signal, type SignalFact } from "../src/memory/records.js";
import { openDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { createEntry, getEntry, reviseEntry } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld } from "./learning-world.js";

afterEach(cleanup);

const START = "2026-01-01T00:00:00.000Z";
const day = (n: number): Date => new Date(Date.parse(START) + n * DAY_MS);

function entry(over: Partial<EntryRecord> = {}): EntryRecord {
  return {
    type: "fact",
    stability: "drift",
    critical: false,
    confidence: 5,
    revision: 1,
    lastConfirmed: START,
    ...over,
  } as EntryRecord;
}

function signal(name: Signal, at: Date, source: "owner" | "agent" = "agent"): SignalFact {
  return { signal: name, source, sessionId: source === "agent" ? "s" : null, at: at.toISOString() };
}

function effective(
  e: EntryRecord,
  now: Date,
  facts: Partial<Parameters<typeof computeEffective>[1]> = {},
) {
  return computeEffective(
    e,
    { checks: [], signals: [], helpfulAt: e.lastConfirmed, ...facts },
    now,
  );
}

describe("effective confidence", () => {
  it("takes a point off a drifting fact every 45 days, down to 0", () => {
    const at = (days: number) => effective(entry(), day(days)).confidence;
    expect([at(0), at(44), at(45), at(90), at(224), at(225), at(2000)]).toEqual([
      5, 5, 4, 3, 1, 0, 0,
    ]);
    expect(TUNING).toMatchObject({
      driftDays: 45,
      packFloor: 2,
      contradictFloor: 2,
      maxChecks: 16,
    });
  });

  // The order a reviewer reproduced: age counts before a good record does.
  it("ranks a well-marked drifting entry over its equal until day 45, then under it", () => {
    const w = learningWorld();
    const twin = (id: string, stability: string) => ({
      id,
      scope: "project",
      scopeKey: "shop",
      type: "procedure",
      stability,
      triggers: ["forklift charging"],
      fact: `Charge the forklift at bay ${id}.`,
    });
    w.service.seed({
      version: 1,
      entries: [twin("shop-a-plain", "decision"), twin("shop-z-marked", "drift")],
    });
    for (let n = 0; n < 3; n += 1) {
      w.service.ownerMark({ entryId: "shop-z-marked", kind: "helpful" });
    }
    const order = (): string[] =>
      w.service.getContext({ task: "forklift charging", cwd: w.shop }).subjectKit.map((e) => e.id);
    w.advance(44 * DAY_MS);
    expect(order()).toEqual(["shop-z-marked", "shop-a-plain"]);
    w.advance(DAY_MS);
    expect(order()).toEqual(["shop-a-plain", "shop-z-marked"]);
  });

  it.each([
    ["bedrock", { stability: "bedrock" }],
    ["decision stability", { stability: "decision" }],
    ["type decision", { type: "decision" }],
    ["critical", { critical: true }],
  ] as const)("never decays: %s", (_name, over) => {
    const e = entry({ confidence: 4, ...over });
    expect(decays(e)).toBe(false);
    expect(effective(e, day(1000)).confidence).toBe(4);
  });

  // Owner decision of 2026-12-01: age and agent reports add up.
  it("subtracts age after the report step, so a report on an old fact can hide it", () => {
    const e = entry({ confidence: 4 });
    const signals = [signal("overridden", day(1))];
    expect(effective(e, day(95)).confidence).toBe(2);
    expect(effective(e, day(95), { signals }).confidence).toBe(1);
    const low = entry({ confidence: 2 });
    expect(effective(low, day(46), { signals }).confidence).toBe(1);
    expect(effective(low, day(1), { signals }).confidence).toBe(2);
  });

  it("stops an agent's report step at 2; the owner's goes to 1", () => {
    const e = entry({ confidence: 4, stability: "decision" });
    const three = [1, 2, 3].map((n) => signal("overridden", day(n)));
    expect(effective(e, day(5), { signals: three }).confidence).toBe(2);
    const owner = [...three, signal("overridden", day(4), "owner")];
    expect(effective(e, day(5), { signals: owner }).confidence).toBe(1);
    const more = [...owner, signal("rejected-proposal", day(4), "owner")];
    expect(effective(e, day(5), { signals: more }).confidence).toBe(1);
    // An agent contradiction after the owner's never lifts the entry back to 2.
    const later = [...owner, signal("edited-back", day(5))];
    expect(effective(e, day(6), { signals: later }).confidence).toBe(1);
  });

  it("applies signals oldest first, whatever order they arrive in", () => {
    const e = entry({ confidence: 5, stability: "decision" });
    const signals = [signal("restated", day(2)), signal("overridden", day(1))];
    expect(effective(e, day(3), { signals }).confidence).toBe(5);
  });

  it("confirms up to 5, and a confirming signal restarts the clock", () => {
    const e = entry();
    const out = effective(e, day(100), { signals: [signal("approved-at-review", day(90))] });
    expect(out).toMatchObject({ confidence: 5, confirmedAt: day(90).toISOString() });
    expect(
      effective(entry({ confidence: 3 }), day(1), { signals: [signal("restated", day(1))] })
        .confidence,
    ).toBe(4);
  });

  it("ignores unhelpful reports, and signals older than the revision", () => {
    const e = entry({ confidence: 3 });
    const signals = [
      signal("unhelpful", day(1)),
      signal("overridden", day(-1)),
      signal("restated", day(-2)),
    ];
    expect(effective(e, day(2), { signals }).confidence).toBe(3);
  });

  it("keeps the confidence of a bedrock fact under every signal", () => {
    const e = entry({ stability: "bedrock", confidence: 4 });
    const signals = [signal("overridden", day(1), "owner"), signal("restated", day(2))];
    expect(effective(e, day(3), { signals }).confidence).toBe(4);
  });

  it("restores the base after a passed check, and ignores a check of an older revision", () => {
    const passed = { outcome: "passed" as const, revision: 1, at: day(100).toISOString() };
    expect(effective(entry(), day(100), { checks: [passed] })).toEqual({
      confidence: 5,
      confirmedAt: day(100).toISOString(),
      check: "passed",
    });
    const revised = entry({ revision: 2 });
    expect(effective(revised, day(100), { checks: [passed] })).toEqual({
      confidence: 3,
      confirmedAt: START,
      check: null,
    });
    const failed = { outcome: "failed" as const, revision: 1, at: day(101).toISOString() };
    expect(effective(entry(), day(101), { checks: [failed, passed] })).toMatchObject({
      confidence: 5,
      check: "failed",
    });
  });

  it("counts a helpful mark as confirmation", () => {
    expect(effective(entry(), day(100), { helpfulAt: day(95).toISOString() }).confidence).toBe(5);
  });

  it("reads checks and signals from the store, and counts a check not yet written", () => {
    let now = day(0);
    const db = openDb(":memory:", { now: () => now });
    for (const id of ["a", "b"]) {
      createEntry(db, {
        id,
        type: "fact",
        scope: "instance",
        text: id,
        triggers: [id],
        stability: "drift",
      });
    }
    now = day(90);
    recordCheck(db, "a", 1, "passed");
    recordSignal(db, { entryId: "b", signal: "overridden", sessionId: "s", projectId: null });
    const entries = ["a", "b"].map((id) => getEntry(db, id) as EntryRecord);
    const standing = standingFor(db, entries, now);
    const out = effectiveFor(db, entries, standing, now);
    expect(out.get("a")).toMatchObject({ confidence: 5, check: "passed" });
    expect(out.get("b")).toMatchObject({ confidence: 2, check: null });
    const overlaid = effectiveFor(db, entries, standing, now, new Map([["b", "passed" as const]]));
    expect(overlaid.get("b")).toMatchObject({ confidence: 4, check: "passed" });
    // A revision starts again: the old signal no longer counts.
    now = day(91);
    const revised = reviseEntry(db, "b", 1, { text: "b again" }, "changed", "owner");
    expect(effectiveFor(db, [revised], new Map(), now).get("b")).toMatchObject({ confidence: 5 });
    db.close();
  });

  it("works on a store without the memory tables", () => {
    const db = openDb(":memory:", { migrations: MIGRATIONS.slice(0, 16) });
    const e = entry({ id: "a" });
    expect(effectiveFor(db, [e], new Map(), day(45)).get("a")).toMatchObject({ confidence: 4 });
    db.close();
  });
});
