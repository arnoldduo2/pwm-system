import { afterEach, describe, expect, it } from "vitest";
import { skillRank, skillRecordOf } from "../src/memory/skills.js";
import { renderPack } from "../src/render/pack-text.js";
import { createEntry, getEntry } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

// A skill keeps a record of how its uses went, and the record ranks it among equal matches.

afterEach(cleanup);

function approvedId(w: LearningWorld, proposalId: number): string {
  const done = w.service.ownerDecide({ id: proposalId, action: "approve" });
  return done.outcome === "approved" ? done.entry.id : "";
}

function skill(w: LearningWorld, id: string, text: string, triggers = ["rotate certificates"]) {
  w.withDb((db) =>
    createEntry(db, {
      id,
      type: "skill",
      scope: "project",
      scopeKey: "shop",
      text,
      triggers,
      stability: "decision",
    }),
  );
}

let sessions = 0;
function outcome(
  w: LearningWorld,
  entryId: string,
  result: "success" | "failed",
  extra: { session?: string; note?: string; cwd?: string; sourceClass?: string } = {},
) {
  sessions += 1;
  return w.service.reportSkillOutcome({
    entryId,
    outcome: result,
    note: extra.note ?? (result === "failed" ? "It timed out." : undefined),
    sourceClass: extra.sourceClass,
    cwd: extra.cwd ?? w.shop,
    hostSession: w.mcp(extra.session ?? `runner-${String(sessions)}`),
  });
}

const record = (w: LearningWorld, id: string) =>
  w.withDb((db) => {
    const entry = getEntry(db, id);
    if (entry === null) throw new Error("no entry");
    return skillRecordOf(db, entry);
  });

const run = (w: LearningWorld, id: string, results: string) => {
  for (const r of results) {
    w.advance(1000);
    expect(outcome(w, id, r === "s" ? "success" : "failed").outcome).toBe("recorded");
  }
};

const order = (w: LearningWorld, task = "rotate certificates") =>
  w.service
    .getContext({ task, cwd: w.shop })
    .subjectKit.map((e) => e.id)
    .filter((id) => id.startsWith("skill-"));

const flags = (w: LearningWorld) => w.service.ownerQueue().filter((i) => i.reason === "poor-skill");

describe("standing", () => {
  it("needs three runs, then follows the share of successes over the last twenty", () => {
    const w = learningWorld();
    skill(w, "skill-a", "Rotate certificates with the rotate script.");
    expect(record(w, "skill-a")).toMatchObject({
      uses: 0,
      standing: "untried",
      lastUsed: null,
      origin: "added by the owner",
    });
    run(w, "skill-a", "ss");
    expect(record(w, "skill-a").standing).toBe("untried");
    run(w, "skill-a", "s");
    expect(record(w, "skill-a").standing).toBe("proven");
    run(w, "skill-a", "ff");
    expect(record(w, "skill-a")).toMatchObject({ standing: "mixed", succeeded: 3, failed: 2 });
    run(w, "skill-a", "s".repeat(18));
    expect(record(w, "skill-a")).toMatchObject({
      uses: 23,
      succeeded: 18,
      failed: 2,
      standing: "proven",
      recentNotes: ["It timed out.", "It timed out."],
    });
  });

  it("ranks proven above untried above poor", () => {
    expect([skillRank(null)]).toEqual([0]);
    const w = learningWorld();
    skill(w, "skill-c-poor", "Rotate certificates the old way.");
    skill(w, "skill-b-untried", "Rotate certificates the new way.");
    skill(w, "skill-a-proven", "Rotate certificates the safe way.");
    run(w, "skill-c-poor", "fff");
    run(w, "skill-a-proven", "sss");
    const expected = ["skill-a-proven", "skill-b-untried", "skill-c-poor"];
    expect(order(w)).toEqual(expected);
    const index = w.service.getIndex({ cwd: w.shop });
    const shown = index.lines.flatMap((l) => l.ids).filter((id) => id.startsWith("skill-"));
    expect(shown).toEqual(expected);
  });

  it("does not put a weaker match above a better one", () => {
    const w = learningWorld();
    skill(w, "skill-a-half", "Rotate keys.", ["rotate keys"]);
    skill(w, "skill-b-full", "Rotate certificates.", ["rotate certificates"]);
    run(w, "skill-a-half", "sss");
    run(w, "skill-b-full", "fff");
    expect(order(w, "rotate certificates now")[0]).toBe("skill-b-full");
  });
});

describe("what is shown", () => {
  it("says how often it was used, and warns about a poor one", () => {
    const w = learningWorld();
    skill(w, "skill-good", "Rotate certificates with the rotate script.");
    run(w, "skill-good", "ssssssf");
    let text = renderPack(w.service.getContext({ task: "rotate certificates", cwd: w.shop }));
    expect(text).toContain("used 7 times, 6 worked");
    skill(w, "skill-bad", "Rotate certificates by hand.");
    run(w, "skill-bad", "sfff");
    text = renderPack(w.service.getContext({ task: "rotate certificates", cwd: w.shop }));
    expect(text).toContain("poor record: 1 of 4 worked; check before using");
    expect(w.service.getEntry({ cwd: w.shop, id: "skill-bad" }).record).toMatchObject({
      uses: 4,
      standing: "poor",
    });
  });

  it("records where an approved skill was built", () => {
    const w = learningWorld();
    const queued = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("builder"),
      input: {
        kind: "new-entry",
        sourceClass: "observed",
        reason: "worked twice",
        entry: { type: "skill", text: "Rebuild the search index.", triggers: ["rebuild index"] },
      },
    });
    const id = approvedId(w, queuedId(queued));
    expect(record(w, id).origin).toBe("built in Shop, 2026-11");
    w.service.ownerSkillNote({ entryId: id, note: "Run it at night." });
    expect(record(w, id).ownerNote).toBe("Run it at night.");
  });
});

describe("one review item", () => {
  it("opens once when a skill becomes poor, and archiving closes it", () => {
    const w = learningWorld();
    skill(w, "skill-bad", "Rotate certificates by hand.");
    run(w, "skill-bad", "ff");
    expect(flags(w)).toEqual([]);
    run(w, "skill-bad", "ff");
    expect(flags(w)).toMatchObject([{ entryId: "skill-bad" }]);
    expect(flags(w)[0]?.headline).toContain("poor record");
    w.service.archiveEntry({ id: "skill-bad" });
    expect(flags(w)).toEqual([]);
  });
});

describe("refusals", () => {
  const stored = (w: LearningWorld) =>
    w.withDb((db) => db.sqlite.prepare("SELECT * FROM skill_outcome").all());

  it("refuses what a mark refuses", () => {
    const w = learningWorld();
    skill(w, "skill-a", "Rotate certificates.");
    expect(outcome(w, "skill-a", "success", { sourceClass: "web" }).outcome).toBe("refused");
    expect(outcome(w, "skill-a", "success", { cwd: w.depot }).outcome).toBe("refused");
    expect(outcome(w, "shop-pnpm", "success").outcome).toBe("refused");
    expect(outcome(w, "skill-a", "failed", { note: "" }).outcome).toBe("refused");
    expect(outcome(w, "skill-a", "failed", { note: "x".repeat(201) }).outcome).toBe("refused");
    const secret = "ghp_" + "a1B2c3D4e5".repeat(4).slice(0, 36);
    expect(outcome(w, "skill-a", "failed", { note: `token ${secret}` }).outcome).toBe("refused");
    expect(stored(w)).toEqual([]);
    expect(w.rawStore()).not.toContain(secret.slice(4, 20));
    expect(
      w.service.reportSkillOutcome({ entryId: "skill-a", outcome: "success", cwd: w.shop }).outcome,
    ).toBe("refused");
  });

  it("limits a session to five per skill and thirty a day", () => {
    const w = learningWorld();
    for (let n = 0; n < 7; n += 1)
      skill(w, `skill-${String(n)}`, `Rotate certificates ${String(n)}.`);
    for (let n = 0; n < 5; n += 1) {
      expect(outcome(w, "skill-0", "success", { session: "one" }).outcome).toBe("recorded");
    }
    expect(outcome(w, "skill-0", "success", { session: "one" }).outcome).toBe("refused");
    for (let n = 5; n < 30; n += 1) {
      const id = `skill-${String(1 + Math.floor((n - 5) / 5))}`;
      expect(outcome(w, id, "success", { session: "one" }).outcome).toBe("recorded");
    }
    expect(outcome(w, "skill-6", "success", { session: "one" }).outcome).toBe("refused");
    w.advance(25 * 60 * 60 * 1000);
    expect(outcome(w, "skill-6", "success", { session: "one" }).outcome).toBe("recorded");
  });

  it("stores but does not count a session's outcome on its own skill", () => {
    const w = learningWorld();
    const queued = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("builder"),
      input: {
        kind: "new-entry",
        sourceClass: "observed",
        reason: "worked",
        entry: { type: "skill", text: "Rebuild the search index.", triggers: ["rebuild index"] },
      },
    });
    const id = approvedId(w, queuedId(queued));
    expect(outcome(w, id, "success", { session: "builder" }).outcome).toBe("recorded");
    expect(record(w, id).uses).toBe(0);
    expect(stored(w)).toMatchObject([{ counted: 0 }]);
  });

  it("takes the owner's own report at the terminal", () => {
    const w = learningWorld();
    skill(w, "skill-a", "Rotate certificates.");
    expect(w.service.ownerSkillOutcome({ entryId: "skill-a", outcome: "success" }).outcome).toBe(
      "recorded",
    );
    expect(record(w, "skill-a").uses).toBe(1);
  });
});
