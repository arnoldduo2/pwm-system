import { describe, expect, it } from "vitest";
import { TUNING } from "../src/config/tuning.js";
import type { EntryRecord } from "../src/domain/entry.js";
import {
  computeStanding,
  decayFactor,
  deriveMaturity,
  isStale,
  neverDecays,
  severityWeight,
  type FeedbackFact,
} from "../src/learning/standing.js";

// Standing is a pure calculation over feedback events (design note of 2026-11-20, C4 and E).

const NOW = new Date("2026-11-20T08:00:00Z");
const DAY = 86_400_000;
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * DAY).toISOString();

type Subject = Pick<EntryRecord, "type" | "stability" | "critical" | "lastConfirmed">;
const fact: Subject = {
  type: "fact",
  stability: "drift",
  critical: false,
  lastConfirmed: daysAgo(400),
};
const procedure: Subject = { ...fact, type: "procedure", stability: "decision" };
/** The only kind whose marks fade. */
const drifting: Subject = { ...procedure, stability: "drift" };
const decision: Subject = { ...fact, type: "decision", stability: "decision" };
const bedrock: Subject = { ...fact, type: "fact", stability: "bedrock" };
const criticalRule: Subject = { ...procedure, type: "constraint", critical: true };

function helpful(ageDays = 0, weight = 1, sessionId: string | null = "ses-a"): FeedbackFact {
  return {
    kind: "helpful",
    severity: null,
    weight,
    at: daysAgo(ageDays),
    sessionId,
    underReview: false,
  };
}

function harmful(
  severity: number,
  sessionId: string | null,
  underReview: boolean,
  ageDays = 0,
): FeedbackFact {
  return { kind: "harmful", severity, weight: 1, at: daysAgo(ageDays), sessionId, underReview };
}

function standing(entry: Subject, events: FeedbackFact[]) {
  return computeStanding({ entry, events, now: NOW });
}

describe("the numbers in force", () => {
  it("are the ones the design note set", () => {
    expect(TUNING).toMatchObject({
      feedbackHalfLifeDays: 90,
      markWeight: { agent: 1, owner: 2, "review-agent": 1 },
      harmSeverityWeight: [1, 2, 4, 6, 10],
      establishedHelpful: 2,
      provenHelpful: 6,
      provenMaxHarmShare: 0.1,
      flaggedMinHarm: 4,
      flaggedHarmShare: 0.4,
      harmSessionsToSuppress: 3,
      suppressSeverity: 5,
      driftDays: 45,
    });
  });
});

describe("decay", () => {
  it("halves every 90 days: a helpful mark 180 days old counts a quarter of a fresh one", () => {
    expect(decayFactor(0)).toBe(1);
    expect(decayFactor(90)).toBeCloseTo(0.5, 10);
    expect(decayFactor(180)).toBeCloseTo(0.25, 10);
    const fresh = standing(drifting, [helpful(0)]);
    const old = standing(drifting, [helpful(180)]);
    expect(fresh.helpful).toBe(1);
    expect(old.helpful).toBeCloseTo(0.25, 10);
    expect(old.helpful / fresh.helpful).toBeCloseTo(0.25, 10);
  });

  it("does not touch a decision or a bedrock fact: an old mark counts in full", () => {
    expect(neverDecays(decision)).toBe(true);
    expect(neverDecays(bedrock)).toBe(true);
    expect(neverDecays(procedure)).toBe(false);
    expect(neverDecays(fact)).toBe(false);
    expect(standing(decision, [helpful(180)]).helpful).toBe(1);
    expect(standing(bedrock, [helpful(1000)]).helpful).toBe(1);
    // Harm against them does not fade either.
    expect(standing(decision, [harmful(3, "ses-a", false, 900)]).harmful).toBe(4);
  });

  it("fades old harm on a drifting entry as it fades old praise", () => {
    expect(standing(drifting, [harmful(3, "ses-a", false, 90)]).harmful).toBeCloseTo(2, 10);
  });

  // Owner decision of 2026-12-01: only drifting knowledge that is not a decision fades.
  it("keeps every mark in full on anything that does not drift, or is a decision", () => {
    const driftingDecision: Subject = { ...decision, stability: "drift" };
    for (const entry of [procedure, criticalRule, driftingDecision]) {
      expect(standing(entry, [helpful(180)]).helpful).toBe(1);
      expect(standing(entry, [harmful(3, "ses-a", false, 900)]).harmful).toBe(4);
    }
    // Who can be taken out of packs is unchanged: a decision-stability procedure still can.
    expect(standing(procedure, [harmful(5, "ses-a", true, 900)]).suppressed).toBe(true);
    expect(standing(driftingDecision, [harmful(5, "ses-a", true)]).suppressed).toBe(false);
  });

  it("never counts a mark dated in the future as more than a fresh one", () => {
    expect(standing(procedure, [helpful(-30)]).helpful).toBe(1);
  });
});

describe("severity", () => {
  it("weighs a harmful mark by its severity", () => {
    expect([1, 2, 3, 4, 5].map(severityWeight)).toEqual([1, 2, 4, 6, 10]);
    expect(standing(procedure, [harmful(1, "ses-a", false)]).score).toBe(-1);
    expect(standing(procedure, [helpful(), harmful(1, "ses-b", false)]).score).toBe(0);
    expect(standing(procedure, [harmful(5, "ses-a", false)]).harmful).toBe(10);
  });

  it("counts the owner's weight on both kinds", () => {
    const s = computeStanding({
      entry: procedure,
      events: [helpful(0, 2, null), { ...harmful(2, null, false), weight: 2 }],
      now: NOW,
    });
    expect(s).toMatchObject({ helpful: 2, harmful: 4, score: -2, events: 2 });
  });
});

describe("maturity", () => {
  it("moves candidate, established, proven at the thresholds", () => {
    expect(deriveMaturity(0, 0, false)).toBe("candidate");
    expect(deriveMaturity(1.99, 0, false)).toBe("candidate");
    expect(deriveMaturity(2, 0, false)).toBe("established");
    expect(deriveMaturity(5.99, 0, false)).toBe("established");
    expect(deriveMaturity(6, 0, false)).toBe("proven");
    // Proven needs under a tenth of harm.
    expect(deriveMaturity(9, 1, false)).toBe("established");
    expect(deriveMaturity(9.5, 1, false)).toBe("proven");
    expect(deriveMaturity(100, 0, true)).toBe("flagged");
  });

  it("gives each stage its tiebreak step", () => {
    const marks = (n: number) =>
      Array.from({ length: n }, (_, i) => helpful(0, 1, `ses-${String(i)}`));
    expect(standing(procedure, [])).toMatchObject({ maturity: "candidate", tier: 0 });
    expect(standing(procedure, marks(1))).toMatchObject({ maturity: "candidate", tier: 0 });
    expect(standing(procedure, marks(2))).toMatchObject({ maturity: "established", tier: 1 });
    expect(standing(procedure, marks(6))).toMatchObject({ maturity: "proven", tier: 2 });
  });

  it("falls back as praise ages", () => {
    const marks = Array.from({ length: 6 }, (_, i) => helpful(180, 1, `ses-${String(i)}`));
    // Six marks at a quarter each are worth 1.5.
    expect(standing(drifting, marks)).toMatchObject({ maturity: "candidate", tier: 0 });
    expect(standing(decision, marks)).toMatchObject({ maturity: "proven", tier: 2 });
  });

  it("flags by the harm rule: enough harm and a large enough share of it", () => {
    // One settled severity-1 nudge never flags.
    expect(standing(procedure, [harmful(1, "ses-a", false)]).flagged).toBe(false);
    // Severity 3 (weight 4) against one helpful: harm 4 of 5.
    expect(standing(procedure, [helpful(), harmful(3, "ses-b", false)])).toMatchObject({
      flagged: true,
      maturity: "flagged",
      tier: -1,
      suppressed: false,
    });
    // The same harm against plenty of praise is under the share.
    const praised = [
      ...Array.from({ length: 7 }, (_, i) => helpful(0, 1, `s${String(i)}`)),
      harmful(3, "x", false),
    ];
    expect(standing(procedure, praised)).toMatchObject({ flagged: false, maturity: "established" });
    // Severity 5 alone outweighs a proven entry's praise.
    const proven = Array.from({ length: 6 }, (_, i) => helpful(0, 1, `s${String(i)}`));
    expect(standing(procedure, [...proven, harmful(5, "x", false)]).maturity).toBe("flagged");
  });

  it("flags any entry with a harmful mark still under review", () => {
    expect(standing(procedure, [harmful(1, "ses-a", true)])).toMatchObject({
      flagged: true,
      suppressed: false,
    });
  });
});

describe("demotion is derived from marks that are still under review", () => {
  const three = [harmful(1, "ses-a", true), harmful(2, "ses-b", true), harmful(1, "ses-c", true)];

  it("takes an ordinary entry out after harmful marks from three separate sessions", () => {
    expect(standing(procedure, three.slice(0, 2)).suppressed).toBe(false);
    expect(standing(procedure, three)).toMatchObject({ suppressed: true, flagged: true });
  });

  it("does so at once for one severity-5 mark", () => {
    expect(standing(procedure, [harmful(4, "ses-a", true)]).suppressed).toBe(false);
    expect(standing(procedure, [harmful(5, "ses-a", true)]).suppressed).toBe(true);
  });

  it("brings the entry back when the review items close", () => {
    const settled = three.map((e) => ({ ...e, underReview: false }));
    expect(standing(procedure, settled).suppressed).toBe(false);
    expect(standing(procedure, [harmful(5, "ses-a", false)]).suppressed).toBe(false);
  });

  it("counts sessions, not marks, and never the owner's marks", () => {
    const sameSession = [
      harmful(1, "ses-a", true),
      harmful(1, "ses-a", true),
      harmful(1, "ses-a", true),
    ];
    expect(standing(procedure, sameSession).suppressed).toBe(false);
    const owner = [harmful(4, null, true), harmful(4, null, true), harmful(4, null, true)];
    expect(standing(procedure, owner).suppressed).toBe(false);
  });

  it("flags a critical constraint, a decision and a bedrock fact and never takes them out", () => {
    const worst = [...three, harmful(5, "ses-d", true)];
    for (const entry of [criticalRule, decision, bedrock]) {
      expect(standing(entry, worst)).toMatchObject({ suppressed: false, flagged: true, tier: -1 });
    }
  });

  it("ignores a mark recorded with weight 0", () => {
    const uncounted = [
      { ...harmful(5, "ses-a", true), weight: 0 },
      { ...helpful(0), weight: 0 },
    ];
    expect(standing(procedure, uncounted)).toMatchObject({
      helpful: 0,
      harmful: 0,
      score: 0,
      events: 0,
      flagged: false,
      suppressed: false,
      maturity: "candidate",
      lastConfirmed: procedure.lastConfirmed,
    });
  });
});

describe("drift", () => {
  it("is stale when nothing has confirmed a drifting fact within 45 days", () => {
    const at = (days: number) => ({ lastConfirmed: daysAgo(days) });
    expect(isStale(fact, at(44), NOW)).toBe(false);
    expect(isStale(fact, at(45), NOW)).toBe(false);
    expect(isStale(fact, at(46), NOW)).toBe(true);
    expect(isStale(procedure, at(500), NOW)).toBe(false);
    expect(isStale(bedrock, at(500), NOW)).toBe(false);
  });

  it("takes a counted helpful mark as a confirmation, and nothing else", () => {
    expect(standing(fact, []).lastConfirmed).toBe(fact.lastConfirmed);
    expect(standing(fact, [helpful(10)]).lastConfirmed).toBe(daysAgo(10));
    expect(standing(fact, [helpful(10), helpful(3, 1, "ses-b")]).lastConfirmed).toBe(daysAgo(3));
    expect(standing(fact, [harmful(1, "ses-a", false, 2)]).lastConfirmed).toBe(fact.lastConfirmed);
    const recent = { ...fact, lastConfirmed: daysAgo(1) };
    expect(standing(recent, [helpful(10)]).lastConfirmed).toBe(daysAgo(1));
    expect(isStale(fact, standing(fact, [helpful(10)]), NOW)).toBe(false);
    expect(isStale(fact, standing(fact, [helpful(60)]), NOW)).toBe(true);
  });
});
