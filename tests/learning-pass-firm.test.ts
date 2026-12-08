import { afterEach, describe, expect, it } from "vitest";
import type { LearnItemResult } from "../src/domain/learning.js";
import { decide } from "../src/learning/proposals.js";
import { listLearnWrites } from "../src/storage/learn-write.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// Review fixes: caps cover queued items, "firm" covers more than decisions, restating is bounded.

afterEach(cleanup);

function learn(w: LearningWorld, session: string, items: unknown[]): readonly LearnItemResult[] {
  return w.service.recordLearning({
    cwd: w.shop,
    hostSession: w.mcp(session),
    input: { items },
  }).results;
}

function item(text: string, extra: Record<string, unknown> = {}) {
  return {
    type: "fact",
    text,
    triggers: ["ledger format"],
    source: "observed",
    basis: "own-action",
    evidence: [{ kind: "file", pointer: "notes/ledger.md" }],
    ...extra,
  };
}

const NEGATED = [
  "The ledger is not kept as append-only rows, one per posting.",
  "The ledger is not kept as append-only rows, one for each posting.",
  "The ledger is not kept as append-only rows, one per posting line.",
  "The ledger is not kept as append-only rows, one per posting entry.",
  "The ledger is not kept as append-only rows, one per single posting.",
  "The ledger is not kept as append-only rows, one per posting made.",
  "The ledger is not kept as append-only rows, one per posting here.",
];

const SUFFIX = [
  "here",
  "today",
  "always",
  "again",
  "daily",
  "weekly",
  "early",
  "late",
  "fast",
  "slow",
  "north",
  "south",
  "east",
  "west",
  "red",
  "blue",
  "green",
  "gold",
  "grey",
  "pink",
  "plain",
  "fresh",
  "quiet",
  "loud",
  "warm",
  "cold",
  "dry",
  "wet",
  "high",
  "low",
];

describe("queued proposals count against the caps", () => {
  it("six negated paraphrases of a decision in one session: five handled, the rest refused", () => {
    const w = learningWorld();
    const results = NEGATED.slice(0, 6).flatMap((t) => learn(w, "s1", [item(t)]));
    const handled = results.filter((r) => r.outcome === "queued");
    expect(handled.length).toBe(5);
    expect(results[5]?.outcome).toBe("refused");
    expect(results[5]?.reason).toMatch(/already added 5|use submit_proposal/);
    w.withDb((db) => {
      expect(Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM proposal").get()?.["n"])).toBe(5);
      expect(
        Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM review_item").get()?.["n"]),
      ).toBeLessThanOrEqual(5);
    });
  });

  it("the day cap holds across sessions", () => {
    const w = learningWorld();
    let queued = 0;
    for (let s = 0; s < 6; s += 1) {
      for (let i = 0; i < 5; i += 1) {
        const text = `The ledger is not kept as append-only rows, one per posting ${SUFFIX[(s * 5 + i) % SUFFIX.length] ?? ""}.`;
        const [r] = learn(w, `day-${String(s)}`, [item(text)]);
        if (r?.outcome === "queued") queued += 1;
      }
    }
    expect(queued).toBe(20);
  });
});

describe("what counts as firm", () => {
  it("a conflict with a constraint queues a proposal and disputes nothing", () => {
    const w = learningWorld();
    const [r] = learn(w, "s1", [
      item("Every package script in this repository does not use pnpm.", {
        triggers: ["package script"],
      }),
    ]);
    expect(r?.outcome).toBe("queued");
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-pnpm" }).disputedWith ?? []).toEqual([]);
    w.withDb((db) => {
      expect(listLearnWrites(db)).toEqual([]);
    });
  });

  it("a conflict with an instance-scope entry queues a proposal and disputes nothing", () => {
    const w = learningWorld();
    const [r] = learn(w, "s1", [
      item("Documentation is not written in British English.", {
        triggers: ["write documentation"],
      }),
    ]);
    expect(r?.outcome).toBe("queued");
    expect(w.service.getEntry({ cwd: w.shop, id: "house-english" }).disputedWith ?? []).toEqual([]);
    w.withDb((db) => {
      expect(listLearnWrites(db)).toEqual([]);
    });
  });

  it("a restatement of an instance-scope or constraint entry is left to the owner", () => {
    const w = learningWorld();
    const before = w.service.getEntry({ cwd: w.shop, id: "house-english" }).entry;
    const [r] = learn(w, "s1", [
      item("Documentation is written in British English.", { triggers: ["write documentation"] }),
    ]);
    expect(r).toMatchObject({ outcome: "confirmed", reason: "left to the owner" });
    expect(w.service.getEntry({ cwd: w.shop, id: "house-english" }).entry.revision).toBe(
      before.revision,
    );
  });

  it("a restatement of a bedrock entry is left to the owner", () => {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      projects: [{ id: "shop", name: "Shop", root: w.shop, domains: ["retail"] }],
      entries: [
        {
          id: "shop-bedrock",
          scope: "project",
          scopeKey: "shop",
          type: "fact",
          stability: "bedrock",
          triggers: ["anvil weight"],
          fact: "The anvil in the forge weighs two hundred kilograms exactly.",
        },
      ],
    });
    const before = w.service.getEntry({ cwd: w.shop, id: "shop-bedrock" }).entry;
    const [r] = learn(w, "s1", [
      item("The anvil in the forge weighs two hundred kilograms exactly.", {
        triggers: ["anvil weight"],
      }),
    ]);
    expect(r).toMatchObject({ outcome: "confirmed", reason: "left to the owner" });
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-bedrock" }).entry.revision).toBe(
      before.revision,
    );
  });
});

describe("restating an entry nobody confirmed", () => {
  const TEXT = "Velvet fixtures reset themselves when the glacier flag is raised.";

  it("does not move last_confirmed or the revision", () => {
    const w = learningWorld();
    const [written] = learn(w, "s1", [item(TEXT, { triggers: ["velvet fixtures"] })]);
    const id = written?.entryId ?? "";
    const before = w.service.getEntry({ cwd: w.shop, id }).entry;
    w.advance(3 * 24 * 60 * 60 * 1000);
    const [again] = learn(w, "s2", [item(TEXT, { triggers: ["velvet fixtures"] })]);
    expect(again?.outcome).toBe("confirmed");
    const after = w.service.getEntry({ cwd: w.shop, id }).entry;
    expect(after.lastConfirmed).toBe(before.lastConfirmed);
    expect(after.revision).toBe(before.revision);
    expect(after.confidence).toBe(before.confidence);
  });

  it("an entry a session wrote through a proposal is not bumped by that session", () => {
    const w = learningWorld();
    const text = "Quartz sessions expire after the monsoon timer fires twice.";
    const made = w.propose(text, { session: "author", triggers: ["quartz sessions"] });
    expect(made.outcome).toBe("queued");
    const proposalId = made.outcome === "queued" ? made.proposalId : 0;
    const entryId = w.withDb((db) => {
      const done = decide(db, proposalId, "approve", {
        decidedBy: "owner-cli",
        sessionId: null,
        reason: "ok",
      });
      return done.outcome === "approved" ? done.entry.id : "";
    });
    expect(entryId).not.toBe("");
    const before = w.service.getEntry({ cwd: w.shop, id: entryId }).entry;
    const [r] = w.service.recordLearning({
      cwd: w.shop,
      hostSession: w.mcp("author"),
      input: { items: [item(text, { triggers: ["quartz sessions"] })] },
    }).results;
    expect(r?.outcome).toBe("confirmed");
    const after = w.service.getEntry({ cwd: w.shop, id: entryId }).entry;
    expect(after.revision).toBe(before.revision);
    expect(after.confidence).toBe(before.confidence);
  });
});
