import { afterEach, describe, expect, it } from "vitest";
import { TUNING } from "../src/config/tuning.js";
import {
  classifyAgainst,
  contentHash,
  coreTokens,
  overlap,
  polarity,
  tokenHash,
} from "../src/learning/dedup.js";
import { feedbackOf } from "../src/learning/feedback.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId } from "./learning-world.js";

// Slice 3.2.2: deduplication at intake, with the negation guard.

afterEach(cleanup);

describe("the negation guard (pure)", () => {
  it("reads direction from an odd or even number of cue words", () => {
    expect(polarity("Always use pnpm")).toBe("do");
    expect(polarity("Never use pnpm")).toBe("do-not");
    expect(polarity("Don't use pnpm")).toBe("do-not");
    expect(polarity("You cannot use pnpm here")).toBe("do-not");
    expect(polarity("Never deploy without running the tests")).toBe("do");
    expect(polarity("Use not only pnpm but also corepack")).toBe("do");
    expect(polarity("Avoid npm")).toBe("do-not");
  });

  it("drops cue and modal words, so opposite statements share a subject", () => {
    expect(coreTokens("Always use pnpm")).toEqual(coreTokens("Never use pnpm"));
    expect(coreTokens("Always use pnpm")).toEqual(["use", "pnpm"]);
    expect(overlap(coreTokens("always use pnpm"), coreTokens("never use pnpm"))).toBe(1);
  });

  it("tokenHash tells 'use X' from 'do not use X'; contentHash ignores case and punctuation", () => {
    expect(tokenHash("Use pnpm for scripts")).not.toBe(tokenHash("Do not use pnpm for scripts"));
    // The same words in the same order, give or take modals and punctuation, share a hash...
    expect(tokenHash("Use pnpm for scripts")).toBe(tokenHash("Always use pnpm for scripts!"));
    // ...and in another order they do not (review fix of 2026-11-20: word order carries meaning).
    expect(tokenHash("Use pnpm for scripts")).not.toBe(tokenHash("For scripts, always use pnpm!"));
    expect(contentHash("Use pnpm, for scripts.")).toBe(contentHash("use PNPM for scripts"));
    expect(contentHash("Use pnpm")).not.toBe(contentHash("Use npm"));
    // Too little subject to tell statements apart: no token hash at all.
    expect(tokenHash("Do it")).toBe("");
  });

  it("classifies against candidates: duplicate, unsure, conflict, similar, none", () => {
    const known = [
      { id: "a", text: "Always use pnpm for every package script in this repository." },
      {
        id: "b",
        text: "Deploy the billing service after running the database migration script on staging.",
      },
    ];
    expect(
      classifyAgainst("always use pnpm for every package script in this repository", known),
    ).toEqual({ kind: "duplicate", entryId: "a", sure: true });
    expect(classifyAgainst("In this repository use pnpm for every package script.", known)).toEqual(
      { kind: "duplicate", entryId: "a", sure: true },
    );
    expect(
      classifyAgainst("Never use pnpm for any package script in this repository.", known),
    ).toEqual({ kind: "conflict", entryId: "a" });
    const nearly =
      "Deploy the billing service nightly after running the database migration script on staging.";
    const j = overlap(coreTokens(nearly), coreTokens(known[1]?.text ?? ""));
    expect(j).toBeGreaterThanOrEqual(TUNING.dedupOverlap);
    expect(j).toBeLessThan(TUNING.dedupSure);
    expect(classifyAgainst(nearly, known)).toEqual({
      kind: "duplicate",
      entryId: "b",
      sure: false,
    });
    expect(classifyAgainst("The office printer is on the second floor.", known)).toEqual({
      kind: "none",
      similarTo: null,
    });
  });
});

describe("dedup at intake", () => {
  it("a restatement becomes one helpful mark and no proposal", () => {
    const w = learningWorld();
    const result = w.propose("In this repository, use pnpm for every package script!", {
      triggers: ["package script"],
    });
    expect(result).toMatchObject({ outcome: "helpful-mark", entryId: "shop-pnpm", applied: true });
    expect(w.service.ownerQueue()).toEqual([]);
    expect(w.service.status().learning).toEqual({ openProposals: 0, reviewItems: 0 });
    const events = w.withDb((db) => feedbackOf(db, "shop-pnpm"));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "helpful",
      origin: "restatement",
      status: "applied",
      source: "agent",
      weight: 1,
    });

    // One mark per entry per session: saying it again adds nothing.
    const again = w.propose("Use pnpm for every package script in this repository.");
    expect(again).toMatchObject({ outcome: "helpful-mark", entryId: "shop-pnpm" });
    expect(w.withDb((db) => feedbackOf(db, "shop-pnpm"))).toHaveLength(1);
  });

  it("a probable restatement is held for a reviewer: a pending mark, the proposal, one item", () => {
    const w = learningWorld();
    const result = w.propose(
      "Deploy the billing service nightly after running the database migration script on staging.",
      { type: "procedure", triggers: ["deploy billing"] },
    );
    expect(result).toMatchObject({
      outcome: "helpful-mark",
      entryId: "shop-deploy",
      applied: false,
    });
    const events = w.withDb((db) => feedbackOf(db, "shop-deploy"));
    expect(events).toHaveLength(1);
    expect(events[0]?.status).toBe("pending-review");
    const queue = w.service.ownerQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      kind: "mark",
      reason: "unsure-restatement",
      state: "open",
      entryId: "shop-deploy",
      feedbackId: events[0]?.id,
    });
    expect(queue[0]?.proposal?.status).toBe("open");
  });

  it("'always X' against 'never X' is a conflict, and neither changes", () => {
    const w = learningWorld();
    const before = w.service.getEntry({ cwd: w.shop, id: "shop-pnpm" }).entry;
    const result = w.propose("Never use pnpm for any package script in this repository.", {
      type: "constraint",
      triggers: ["package script"],
    });
    expect(result).toMatchObject({ outcome: "conflict", conflictsWith: "shop-pnpm" });
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-pnpm" }).entry).toEqual(before);
    expect(w.withDb((db) => feedbackOf(db, "shop-pnpm"))).toEqual([]);
    const queue = w.service.ownerQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      kind: "flag",
      reason: "conflict",
      state: "escalated",
      escalation: "born-flag",
      entryId: "shop-pnpm",
    });
    // The contradicting text is in no pack.
    const pack = w.service.getContext({ task: "add a package script", cwd: w.shop });
    expect(JSON.stringify(pack)).not.toContain("Never use pnpm");
    expect(pack.subjectKit.map((e) => e.id)).toEqual(["shop-pnpm"]);
  });

  it("a rejected text is blocked when it is proposed again, in the same words and order", () => {
    const w = learningWorld();
    const text = "Quokkas are fed at noon by the east gate.";
    const id = queuedId(w.propose(text));
    expect(w.service.ownerDecide({ id, action: "reject" }).outcome).toBe("rejected");
    expect(w.propose(text, { session: "someone-else" })).toMatchObject({ outcome: "blocked" });
    // Different wording around the same words in the same order is still the same statement.
    expect(w.propose("Quokkas are always fed at noon, by the east gate!")).toMatchObject({
      outcome: "blocked",
    });
    // The same words in another order are not blocked by hash; they wait for review instead.
    expect(w.propose("By the east gate, quokkas are fed at noon").outcome).toBe("queued");
    // The block list holds hashes only.
    w.withDb((db) => {
      const rows = db.sqlite.prepare("SELECT * FROM blocked_content").all();
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain("uokka");
    });
    // A rejection blocks its own scope only: another project may still learn it.
    expect(w.propose(text, { cwd: w.depot }).outcome).toBe("queued");
    // And the opposite statement is a different thing.
    expect(w.propose("Quokkas are never fed at noon by the east gate.").outcome).toBe("queued");
  });

  it("swapped word order is never a sure restatement, and is not blocked by the other's hash", () => {
    // Review fix of 2026-11-20: equal word sets in a different order mean something else.
    const pairs: [string, string][] = [
      ["Use npm instead of pnpm for scripts.", "Use pnpm instead of npm for scripts."],
      ["Copy staging data into production nightly.", "Copy production data into staging nightly."],
      ["Deploy billing before the ledger service.", "Deploy the ledger service before billing."],
    ];
    for (const [a, b] of pairs) {
      expect(tokenHash(a), a).not.toBe(tokenHash(b));
      expect(classifyAgainst(b, [{ id: "known", text: a }]), a).toEqual({
        kind: "duplicate",
        entryId: "known",
        sure: false,
      });
      // The same order is still sure.
      expect(classifyAgainst(a, [{ id: "known", text: a.toUpperCase() }]), a).toMatchObject({
        sure: true,
      });
    }

    const w = learningWorld();
    w.service.seed({
      version: 1,
      entries: [
        {
          id: "shop-npm",
          scope: "project",
          scopeKey: "shop",
          type: "constraint",
          stability: "decision",
          triggers: ["install tooling"],
          fact: "Use npm instead of pnpm for the tooling scripts.",
        },
      ],
    });
    // At intake the swap is held for a reviewer, never counted as a confirmation.
    const swapped = w.propose("Use pnpm instead of npm for the tooling scripts.", {
      type: "constraint",
      triggers: ["install tooling"],
    });
    expect(swapped).toMatchObject({ outcome: "helpful-mark", entryId: "shop-npm", applied: false });
    expect(w.withDb((db) => feedbackOf(db, "shop-npm"))[0]?.status).toBe("pending-review");
    expect(w.service.ownerQueue()[0]).toMatchObject({ reason: "unsure-restatement" });

    // A rejected text does not block its swapped twin.
    const rejected = queuedId(
      w.propose("Feed the quokkas before the wombats each morning.", { session: "s2" }),
    );
    expect(w.service.ownerDecide({ id: rejected, action: "reject" }).outcome).toBe("rejected");
    expect(
      w.propose("Feed the wombats before the quokkas each morning.", { session: "s2" }).outcome,
    ).toBe("queued");
  });

  it("the same text proposed twice while waiting is one proposal", () => {
    const w = learningWorld();
    const first = queuedId(w.propose("The loading bay closes at six."));
    const second = w.propose("The loading bay closes at six.", { session: "another" });
    expect(second).toMatchObject({ outcome: "queued", proposalId: first });
    expect(w.service.status().learning.openProposals).toBe(1);
  });
});
