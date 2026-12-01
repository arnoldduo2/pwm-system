import { afterEach, describe, expect, it } from "vitest";
import { DAY_MS } from "../src/config/limits.js";
import { standingFor } from "../src/learning/standing.js";
import { effectiveFor } from "../src/memory/effective.js";
import { closeDispute, openDispute, recordSignal, type Signal } from "../src/memory/records.js";
import type { BrainDb } from "../src/storage/db.js";
import { createEntry, getEntry } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

afterEach(cleanup);

// While an entry is disputed, what agents report about it is kept but does not move how far it
// is trusted or when it was last confirmed, then or later (owner decision of 2026-12-01).

const START = Date.parse("2026-11-20T08:00:00Z");
const OLD = new Date(START - 100 * DAY_MS).toISOString();

/** "fact" is a drifting fact of confidence 3, last confirmed 100 days ago: trusted 1 now. */
function world() {
  const w = learningWorld();
  w.withDb((db) => {
    for (const id of ["fact", "rival"]) {
      createEntry(
        db,
        {
          id,
          scope: "project",
          scopeKey: "shop",
          type: "fact",
          text: `Statement ${id}.`,
          triggers: [`topic ${id}`],
          stability: "drift",
          confidence: 3,
        },
        { lastConfirmed: OLD },
      );
    }
  });
  const dispute = (): number => w.withDb((db) => openDispute(db, "fact", "rival").id);
  const close = (id: number): void => {
    w.withDb((db) => {
      closeDispute(db, id, null, "owner");
    });
  };
  return { ...w, dispute, close };
}

function trust(w: LearningWorld, id = "fact") {
  return w.withDb((db: BrainDb) => {
    const entry = getEntry(db, id);
    if (entry === null) throw new Error("gone");
    const standing = standingFor(db, [entry], db.now());
    const effective = effectiveFor(db, [entry], standing, db.now()).get(id);
    return {
      confidence: effective?.confidence,
      confirmedAt: effective?.confirmedAt,
      standing: standing.get(id),
    };
  });
}

function signal(w: LearningWorld, sign: Signal, session: string | null): string {
  return w.withDb((db) =>
    recordSignal(db, { entryId: "fact", signal: sign, sessionId: session, projectId: "shop" }),
  );
}

function agentMark(w: LearningWorld, session: string, kind: "helpful" | "harmful" = "helpful") {
  return w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp(session),
    entryId: "fact",
    kind,
    ...(kind === "harmful" ? { severity: 5, reason: "It broke the build." } : {}),
  });
}

describe("agent reports about a disputed entry", () => {
  it("are recorded and change nothing, also after the dispute is closed", () => {
    const w = world();
    const untouched = trust(w);
    expect(untouched).toMatchObject({ confidence: 1, confirmedAt: OLD });
    const id = w.dispute();
    w.advance(DAY_MS);
    expect(signal(w, "restated", "s1")).toBe("recorded");
    expect(agentMark(w, "s2").outcome).toBe("applied");
    const during = trust(w);
    expect(during).toMatchObject({ confidence: 1, confirmedAt: OLD });
    expect(during.standing?.lastConfirmed).toBe(OLD);
    // The mark itself is kept and counted as praise.
    expect(during.standing?.helpful).toBeGreaterThan(0);

    w.advance(DAY_MS);
    w.close(id);
    w.advance(DAY_MS);
    expect(trust(w)).toMatchObject({ confidence: 1, confirmedAt: OLD });
    expect(trust(w).standing?.lastConfirmed).toBe(OLD);
  });

  it("do not lower trust either", () => {
    const w = world();
    w.dispute();
    w.advance(DAY_MS);
    const before = trust(w).confidence;
    signal(w, "overridden", "s1");
    expect(trust(w).confidence).toBe(before);
  });

  it("count when they were sent before the dispute opened, or after it closed", () => {
    const early = world();
    signal(early, "restated", "s1");
    early.advance(DAY_MS);
    const id = early.dispute();
    expect(trust(early).confidence).toBe(4);
    early.advance(DAY_MS);
    early.close(id);

    const late = world();
    const closed = late.dispute();
    late.advance(DAY_MS);
    late.close(closed);
    late.advance(DAY_MS);
    signal(late, "restated", "s1");
    expect(trust(late).confidence).toBe(4);
    late.advance(DAY_MS);
    expect(agentMark(late, "s2").outcome).toBe("applied");
    expect(trust(late).standing?.lastConfirmed).toBe(late.clock().toISOString());
  });

  it("leave the owner's own confirmations counting", () => {
    const w = world();
    w.dispute();
    w.advance(DAY_MS);
    signal(w, "approved-at-review", null);
    expect(trust(w)).toMatchObject({ confidence: 4, confirmedAt: w.clock().toISOString() });

    w.advance(DAY_MS);
    w.service.ownerMark({ entryId: "fact", kind: "helpful" });
    expect(trust(w).confirmedAt).toBe(w.clock().toISOString());
  });

  it("leave a harmful mark counting and holding the entry back", () => {
    const w = world();
    w.dispute();
    w.advance(DAY_MS);
    agentMark(w, "s1", "harmful");
    expect(trust(w).standing).toMatchObject({ flagged: true, suppressed: true });
  });
});
