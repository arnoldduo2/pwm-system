import { describe, expect, it } from "vitest";
import {
  loadAll,
  missKind,
  scoreReminders,
  scoreResults,
  type EvalCase,
  type EvalSeed,
} from "../src/service/eval.js";
import { estimateTokens } from "../src/retrieval/tokens.js";

// The blind set's measures (wave 5a): what retrieval returned against loading every note.

const entry = (
  id: string,
  fact: string,
  extra: Partial<EvalSeed["entries"][number]> = {},
): EvalSeed["entries"][number] => ({
  id,
  scope: "project",
  scopeKey: "shop",
  type: "fact",
  critical: false,
  fact,
  ...extra,
});

const VAT = "Round VAT on every invoice line, never on the invoice total.";
const LEDGER = "The ledger is kept as append-only rows, one per posting.";
const OLD_LEDGER = "The ledger is rewritten in place at month end.";
const DROPPED = "Exports are sent by email every Friday.";
const PNPM = "Always use pnpm for every package script in this repository.";

const seed: EvalSeed = {
  projects: [
    { id: "shop", root: "/shop", domains: ["retail"] },
    { id: "depot", root: "/depot" },
  ],
  entries: [
    entry("vat", VAT, { critical: true, type: "constraint" }),
    entry("vat-copy", VAT.toUpperCase()),
    entry("ledger", LEDGER, { type: "decision" }),
    entry("ledger-old", OLD_LEDGER, {
      type: "decision",
      status: "superseded",
      supersededBy: "ledger",
    }),
    entry("email", DROPPED, { type: "decision", reversed: true }),
    entry("pnpm", PNPM, { scope: "instance", scopeKey: "" }),
    entry("retail", "Prices are shown with tax included.", {
      scope: "domain",
      scopeKey: "retail",
    }),
    entry("till", "The till drawer key is kept by the shift lead.", {
      scope: "area",
      scopeKey: "shop:till",
    }),
    entry("pallet", "Pallets are 1200 by 1000 millimetres.", { scopeKey: "depot" }),
    entry("secret", "The vendor margin is private.", { sensitive: true }),
  ],
};

const aCase = (extra: Partial<EvalCase> = {}): EvalCase => ({
  id: "c1",
  tier: "direct",
  project: "shop",
  task: "round the vat on an invoice",
  mustRetrieve: ["vat"],
  mustNotRetrieve: [],
  mayRetrieve: [],
  expectClass: "known",
  ...extra,
});

const one = (ids: string[], extra: Partial<EvalCase> = {}, packTokens?: number) =>
  scoreResults(seed, [
    { c: aCase(extra), ids, ...(packTokens === undefined ? {} : { packTokens }) },
  ]);

describe("load-all", () => {
  it("is every visible entry, replaced ones included and sensitive ones left out", () => {
    expect(loadAll(seed, aCase())).toEqual([
      "vat",
      "vat-copy",
      "ledger",
      "ledger-old",
      "email",
      "pnpm",
      "retail",
      "till",
    ]);
    expect(loadAll(seed, aCase({ project: "depot" }))).toEqual(["pnpm", "pallet"]);
    expect(loadAll(seed, aCase({ project: null }))).toEqual(["pnpm"]);
  });
});

describe("the measures", () => {
  it("counts precision over what must or may come", () => {
    expect(one(["vat", "pnpm", "till", "retail"], { mayRetrieve: ["pnpm"] }).precision).toBe(0.5);
    expect(one([]).precision).toBe(1);
  });

  it("counts recall and critical recall", () => {
    const s = one(["ledger"], { mustRetrieve: ["vat", "ledger", "pnpm"] });
    expect(s.recall).toBeCloseTo(1 / 3);
    expect(s.criticalRecall).toBe(0);
    expect(one(["vat"]).criticalRecall).toBe(1);
  });

  it("estimates tokens over the returned texts, with the pack's own estimate beside it", () => {
    const s = one(["vat", "ledger"], {}, 500);
    expect(s.tokens).toBe(estimateTokens(VAT) + estimateTokens(LEDGER));
    expect(s.packTokens).toBe(500);
    expect(one(["vat"]).packTokens).toBeNull();
  });

  it("counts pairs with the same id or the same text", () => {
    expect(one(["vat", "ledger"]).duplicates).toBe(0);
    expect(one(["vat", "vat"]).duplicates).toBe(1);
    expect(one(["vat", "vat-copy"]).duplicates).toBe(1);
    expect(one(["vat", "vat-copy", "vat"]).duplicates).toBe(3);
  });

  it("counts a case that serves a replaced, reversed or forbidden decision", () => {
    expect(one(["vat", "ledger"]).wrongDecisions).toEqual([]);
    expect(one(["vat", "ledger-old"]).wrongDecisions).toEqual(["c1"]);
    expect(one(["vat", "email"]).wrongDecisions).toEqual(["c1"]);
    expect(one(["vat", "ledger"], { mustNotRetrieve: ["ledger"] }).wrongDecisions).toEqual(["c1"]);
    // Forbidden, but not a decision: that is precision's to count.
    expect(one(["vat", "till"], { mustNotRetrieve: ["till"] }).wrongDecisions).toEqual([]);
  });

  it("counts a case that misses a required decision", () => {
    expect(one([], { mustRetrieve: ["ledger"] }).wrongDecisions).toEqual(["c1"]);
    expect(one([], { mustRetrieve: ["vat"] }).wrongDecisions).toEqual([]);
  });

  it("adds up over cases", () => {
    const s = scoreResults(seed, [
      { c: aCase(), ids: ["vat", "till"] },
      { c: aCase({ id: "c2", mustRetrieve: ["ledger"] }), ids: ["vat", "vat"] },
    ]);
    expect(s).toMatchObject({
      cases: 2,
      precision: 0.25,
      recall: 0.5,
      duplicates: 1,
      wrongDecisions: ["c2"],
      tokens: estimateTokens(VAT) * 3 + estimateTokens(seed.entries[7]?.fact ?? ""),
    });
  });

  it("refuses a result that names no entry", () => {
    expect(() => one(["nope"])).toThrow(/nope/);
  });
});

describe("the reminder figures", () => {
  const critical = new Set(["vat", "till", "pnpm"]);
  const results = [
    {
      c: aCase({ mustRetrieve: ["vat", "ledger"] }),
      ids: [],
      reminded: ["vat"],
      reminderTokens: 40,
    },
    { c: aCase({ id: "c2", mustRetrieve: ["till", "pnpm"] }), ids: ["pnpm"], reminded: ["vat"] },
  ];

  it("count a required critical rule as reached only by a line that names it", () => {
    expect(scoreReminders(critical, results)).toEqual({
      lines: 2,
      tokens: 40,
      criticalRequired: 3,
      criticalMissed: 2,
      criticalMissedAfterReminders: 1,
      missedAfter: { c2: ["till"] },
    });
  });

  it("change none of the figures for matched entries", () => {
    const bare = results.map(({ c, ids }) => ({ c, ids }));
    expect(scoreResults(seed, results)).toEqual(scoreResults(seed, bare));
  });
});

describe("the kind of a miss", () => {
  const ledger = entry("ledger", LEDGER, {
    triggers: ["posting format"],
    examples: ["how are journal lines stored"],
  });

  it("is vocabulary when the task shares no word with the fact, triggers or examples", () => {
    expect(missKind(ledger, "round the vat on an invoice")).toBe("vocabulary");
  });

  it("does not count an action word as shared vocabulary", () => {
    const tested = entry("t", "Run the test suite before a release.");
    expect(missKind(tested, "test the vat rounding")).toBe("vocabulary");
  });

  it("is ranking when a word is shared but the entry did not come", () => {
    expect(missKind(ledger, "change the ledger")).toBe("ranking");
    expect(missKind(ledger, "pick a format")).toBe("ranking");
    expect(missKind(ledger, "where is the journal")).toBe("ranking");
  });
});
