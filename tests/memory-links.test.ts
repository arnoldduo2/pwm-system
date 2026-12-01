import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { DAY_MS } from "../src/config/limits.js";
import type { EntryInput } from "../src/domain/entry.js";
import { autoSettle } from "../src/memory/disputes.js";
import { openDispute, type CheckOutcome } from "../src/memory/records.js";
import {
  createEntry,
  getEntry,
  leadsToCritical,
  privacyDelete,
  supersedeEntry,
} from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

afterEach(cleanup);

// A replacement takes over the variant links of what it replaces, in both directions, so a
// critical relative stays reachable (owner decision of 2026-12-01).

const TASK = "beacon launch";

function add(w: LearningWorld, id: string, over: Partial<EntryInput> = {}): void {
  w.withDb((db) =>
    createEntry(db, {
      id,
      scope: "project",
      scopeKey: "shop",
      type: "procedure",
      text: `Way ${id}.`,
      triggers: [`unrelated ${id}`],
      stability: "decision",
      ...over,
    }),
  );
}

/** "way" is matched by the task; "base" is its parent and "rule" its child, both critical. */
function family(w: LearningWorld, over: Partial<EntryInput> = {}): void {
  add(w, "base", { type: "constraint", critical: true });
  add(w, "way", { variantOf: "base", triggers: [TASK], ...over });
  add(w, "rule", { variantOf: "way", type: "constraint", critical: true });
}

function ids(w: LearningWorld, cwd = w.shop): string[] {
  const pack = w.service.getContext({ cwd, task: TASK });
  return [...pack.instanceCard, ...pack.subjectKit].map((e) => e.id).sort();
}

/** The variants a pack names beside this entry without offering them. */
function named(w: LearningWorld, id: string): readonly string[] {
  const pack = w.service.getContext({ cwd: w.shop, task: TASK });
  return [...pack.instanceCard, ...pack.subjectKit].find((e) => e.id === id)?.otherVariants ?? [];
}

function proposeSupersede(
  w: LearningWorld,
  old: string,
  extra: Record<string, unknown> = {},
): number {
  return queuedId(
    w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("proposer"),
      input: {
        kind: "supersede",
        sourceClass: "stated",
        reason: "a better way",
        entryId: old,
        replacement: {
          type: "procedure",
          text: `A newer way than ${old}.`,
          triggers: [TASK],
          ...extra,
        },
      },
    }),
  );
}

function approve(w: LearningWorld, id: number, entryId: string): void {
  const result = w.service.ownerDecide({ id, action: "approve", entryId });
  expect(result.outcome, JSON.stringify(result)).toBe("approved");
}

function replace(w: LearningWorld, old: string, next: string): number {
  const id = proposeSupersede(w, old);
  approve(w, id, next);
  return id;
}

const state = (w: LearningWorld, id: string) => w.withDb((db) => getEntry(db, id)?.state);

describe("a replacement takes over the variant links", () => {
  it("by an approver agent, through a chain of replacements", () => {
    const w = learningWorld();
    family(w);
    expect(ids(w)).toEqual(["base", "rule", "way"]);
    const token = w.service.createGrant({ role: "approver", name: "a1" }).token;
    const approver = w.with({ env: { PROJECT_BRAIN_GRANT: token }, now: w.clock });
    const id = proposeSupersede(w, "way");
    const result = approver.agentDecide({
      cwd: w.shop,
      hostSession: w.mcp("approver"),
      id,
      action: "approve",
      reasoning: "Matches what the session did.",
    });
    expect(result.outcome, JSON.stringify(result)).toBe("approved");
    if (result.outcome !== "approved") return;
    const next = result.entry?.id ?? "";
    expect(ids(w)).toEqual(["base", next, "rule"].sort());

    replace(w, next, "third");
    expect(ids(w)).toEqual(["base", "rule", "third"]);
  });

  it("by a pitfall", () => {
    const w = learningWorld();
    family(w);
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("proposer"),
        input: {
          kind: "pitfall",
          sourceClass: "stated",
          reason: "it fails",
          entryId: "way",
          pitfall: "Way way loses the receipt.",
          instead: "Keep the receipt first.",
        },
      }),
    );
    approve(w, id, "trap");
    expect(ids(w)).toEqual(["base", "rule", "trap"]);
  });

  it("by a promotion, without showing a project's relatives to another project", () => {
    const w = learningWorld();
    family(w);
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("proposer"),
        input: {
          kind: "promotion",
          sourceClass: "stated",
          reason: "true everywhere",
          entryId: "way",
          toScope: "instance",
        },
      }),
    );
    approve(w, id, "wide");
    expect(ids(w)).toEqual(["base", "rule", "wide"]);
    expect(ids(w, w.depot)).toEqual(["wide"]);
  });

  it("by the owner settling a dispute, for the winner", () => {
    const w = learningWorld();
    family(w);
    add(w, "rival", { triggers: [TASK] });
    w.service.openDispute({ first: "rival", second: "way" });
    w.service.settleDispute({ winner: "rival", loser: "way" });
    expect(ids(w)).toEqual(["base", "rival", "rule"]);
  });

  it("by a check settling a dispute, for the winner", () => {
    const w = learningWorld();
    add(w, "old", { stability: "drift", triggers: [TASK] });
    add(w, "side", { variantOf: "old" });
    add(w, "new", { stability: "drift", triggers: [TASK] });
    const settled = w.withDb((db) => {
      const dispute = openDispute(db, "new", "old");
      const outcomes = new Map<string, CheckOutcome>([
        ["new", "passed"],
        ["old", "failed"],
      ]);
      return autoSettle(db, dispute, outcomes);
    });
    expect(settled).toEqual({ winner: "new", loser: "old" });
    // Not critical and not what the task matched: named beside the winner, so it can be read.
    expect(ids(w)).toEqual(["new"]);
    expect(named(w, "new")).toEqual(["side"]);
  });

  it("through a replaced version whose content was forgotten", () => {
    const w = learningWorld();
    family(w);
    replace(w, "way", "second");
    replace(w, "second", "third");
    w.withDb((db) => {
      privacyDelete(db, "second", "owner", "privacy");
    });
    expect(ids(w)).toEqual(["base", "rule", "third"]);
  });

  it("when its own variant replaces it, with no circle", () => {
    const w = learningWorld();
    family(w);
    add(w, "child", { variantOf: "way", triggers: [TASK] });
    w.service.openDispute({ first: "child", second: "way" });
    w.service.settleDispute({ winner: "child", loser: "way" });
    expect(ids(w)).toEqual(["base", "child", "rule"]);
    expect(w.withDb((db) => leadsToCritical(db, "child"))).toBe(true);
    expect(w.withDb((db) => getEntry(db, "child")?.variantOf)).toBe("way");
  });

  it("and is then held back from an ageing sweep, and warned about when archived", () => {
    const w = learningWorld();
    add(w, "way", { stability: "drift", triggers: [TASK] });
    add(w, "rule", { variantOf: "way", type: "constraint", critical: true });
    w.withDb((db) => {
      supersedeEntry(
        db,
        "way",
        {
          id: "next",
          scope: "project",
          scopeKey: "shop",
          type: "fact",
          text: "A newer way.",
          triggers: [TASK],
          stability: "drift",
          confidence: 1,
        },
        "newer",
      );
    });
    w.advance(400 * DAY_MS);
    expect(w.service.agingPreview().heldBack.map((e) => e.id)).toEqual(["next"]);
    expect(w.service.linkWarning({ action: "archive", entryId: "next" })).toContain("rule");
  });
});

describe("undo and reinstate", () => {
  it("undo gives the links back, with those added to the replacement meanwhile", () => {
    const w = learningWorld();
    family(w);
    const id = replace(w, "way", "next");
    add(w, "late", { variantOf: "next", type: "constraint", critical: true });
    expect(ids(w)).toEqual(["base", "late", "next", "rule"]);
    expect(w.service.ownerUndo(id).outcome).toBe("undone");
    expect(ids(w)).toEqual(["base", "late", "rule", "way"]);

    // The undone replacement brought back has its own link again.
    w.service.reinstate({ id: "next" });
    expect(w.service.getEntry({ cwd: w.shop, id: "next" }).entry.state).toBe("active");
    expect(ids(w)).toEqual(["base", "late", "next", "rule", "way"]);
  });

  it("undo does not keep a link that the undone replacement declared for itself", () => {
    const w = learningWorld();
    add(w, "way", { triggers: [TASK] });
    add(w, "other", { type: "constraint", critical: true });
    const id = proposeSupersede(w, "way", { variantOf: "other" });
    approve(w, id, "next");
    expect(ids(w)).toEqual(["next", "other"]);
    expect(w.service.ownerUndo(id).outcome).toBe("undone");
    expect(ids(w)).toEqual(["way"]);
  });

  it("reinstating the replaced version gives it the links, old and new", () => {
    const w = learningWorld();
    family(w);
    replace(w, "way", "next");
    add(w, "late", { variantOf: "next", type: "constraint", critical: true });
    w.service.reinstate({ id: "way" });
    expect(state(w, "next")).toBe("superseded");
    expect(ids(w)).toEqual(["base", "late", "rule", "way"]);
  });

  it("reinstating the loser of a dispute takes its links back, beside the winner", () => {
    const w = learningWorld();
    family(w);
    add(w, "rival", { triggers: [TASK] });
    w.service.openDispute({ first: "rival", second: "way" });
    w.service.settleDispute({ winner: "rival", loser: "way" });
    add(w, "late", { variantOf: "rival" });
    w.service.reinstate({ id: "way" });
    // "way" matches the task itself, so its critical relatives are reached through it.
    expect(ids(w)).toEqual(["base", "rival", "rule", "way"]);
    // What was linked to the winner afterwards stays with the winner.
    expect(named(w, "rival")).toEqual(["late"]);
    expect(w.withDb((db) => leadsToCritical(db, "rival"))).toBe(false);
  });
});

describe("a link that cannot move is said, never lost in silence", () => {
  it("names the rules when the winner of a dispute is read in fewer places", () => {
    const w = learningWorld();
    add(w, "wide", { scope: "instance", scopeKey: "", triggers: [TASK] });
    add(w, "rule", {
      scope: "instance",
      scopeKey: "",
      variantOf: "wide",
      type: "constraint",
      critical: true,
    });
    add(w, "local", { triggers: [TASK] });
    w.service.openDispute({ first: "local", second: "wide" });
    const warning = w.service.linkWarning({ action: "settle", winner: "local", loser: "wide" });
    expect(warning).toContain("rule");
    expect(warning).toMatch(/not every reader/i);
    // Between two entries of one scope everything moves, so there is nothing to say.
    add(w, "twin", { triggers: [TASK] });
    add(w, "kept", { variantOf: "twin", type: "constraint", critical: true });
    expect(w.service.linkWarning({ action: "settle", winner: "local", loser: "twin" })).toBeNull();
  });

  it("leaves out a rule whose every reader can read the winner", () => {
    const w = learningWorld();
    add(w, "wide", { scope: "instance", scopeKey: "", triggers: [TASK] });
    add(w, "shop-only", { variantOf: "wide", type: "constraint", critical: true });
    add(w, "local", { triggers: [TASK] });
    w.service.openDispute({ first: "local", second: "wide" });
    expect(w.service.linkWarning({ action: "settle", winner: "local", loser: "wide" })).toBeNull();
  });

  it("names the rules an undo of a promotion cuts off from other projects", () => {
    const w = learningWorld();
    family(w);
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("proposer"),
        input: {
          kind: "promotion",
          sourceClass: "stated",
          reason: "true everywhere",
          entryId: "way",
          toScope: "instance",
        },
      }),
    );
    approve(w, id, "wide");
    add(w, "everywhere", {
      scope: "instance",
      scopeKey: "",
      variantOf: "wide",
      type: "constraint",
      critical: true,
    });
    const warning = w.service.linkWarning({ action: "undo", proposalId: id });
    expect(warning).toContain("everywhere");
    // The project's own rules are handed back to the restored entry.
    expect(warning).not.toContain("base");
  });

  it("names the rules when a replacement is sensitive", () => {
    const w = learningWorld();
    family(w);
    const plain = proposeSupersede(w, "way");
    expect(w.service.linkWarning({ action: "approve", proposalId: plain })).toBeNull();
    w.service.ownerDecide({ id: plain, action: "reject", block: false });
    const id = proposeSupersede(w, "way", { sensitive: true });
    const warning = w.service.linkWarning({ action: "approve", proposalId: id });
    expect(warning).toContain("base");
    expect(warning).toContain("rule");
  });

  it("names the rules an undo would cut off: an entry with nothing to hand them to", () => {
    const w = learningWorld();
    const id = queuedId(w.propose("Beacons are launched at dawn.", { triggers: [TASK] }));
    approve(w, id, "dawn");
    add(w, "rule", { variantOf: "dawn", type: "constraint", critical: true });
    expect(w.service.linkWarning({ action: "undo", proposalId: id })).toContain("rule");
  });

  it("says nothing of an undo that hands every link back", () => {
    const w = learningWorld();
    family(w);
    const id = replace(w, "way", "next");
    add(w, "late", { variantOf: "next", type: "constraint", critical: true });
    expect(w.service.linkWarning({ action: "undo", proposalId: id })).toBeNull();
  });

  it("names the rules when reinstating narrows who is led to them", () => {
    const w = learningWorld();
    add(w, "way", { triggers: [TASK] });
    w.withDb((db) => {
      supersedeEntry(
        db,
        "way",
        {
          id: "wide",
          scope: "instance",
          scopeKey: "",
          type: "procedure",
          text: "A way for everyone.",
          triggers: [TASK],
          stability: "decision",
        },
        "wider",
      );
    });
    add(w, "rule", {
      scope: "instance",
      scopeKey: "",
      variantOf: "wide",
      type: "constraint",
      critical: true,
    });
    expect(w.service.linkWarning({ action: "reinstate", entryId: "way" })).toContain("rule");
  });

  it("says nothing of an entry or proposal it does not know", () => {
    const w = learningWorld();
    expect(w.service.linkWarning({ action: "archive", entryId: "nope" })).toBeNull();
    expect(w.service.linkWarning({ action: "reinstate", entryId: "nope" })).toBeNull();
    expect(w.service.linkWarning({ action: "undo", proposalId: 99 })).toBeNull();
    expect(w.service.linkWarning({ action: "approve", proposalId: 99 })).toBeNull();
  });
});

describe("the owner is warned before confirming", () => {
  function terminal(w: LearningWorld, answers: boolean, typed: string[] = []) {
    const seen: string[] = [];
    const io = {
      out: (t: string) => seen.push(t),
      err: (t: string) => seen.push(t),
      confirm: (question: string) => {
        seen.push(`ASKED ${question}`);
        return Promise.resolve(answers);
      },
      ask: () => Promise.resolve(typed.shift() ?? "quit"),
      interactive: true,
      env: { PROJECT_BRAIN_HOME: w.storeDir },
      cwd: w.shop,
      moduleDir: tmpDir("pb-module-"),
      bundlePath: path.join(w.storeDir, "brain.mjs"),
      home: w.home,
      appData: w.home,
      now: w.clock,
    } as unknown as CliIo;
    const at = (part: string): number => seen.findIndex((line) => line.includes(part));
    return { io, seen, at };
  }

  it("on brain archive, naming the rules first", async () => {
    const w = learningWorld();
    family(w);
    const t = terminal(w, false);
    expect(await runCli(["archive", "way"], t.io)).toBe(1);
    expect(t.at("Warning")).toBeGreaterThanOrEqual(0);
    expect(t.seen[t.at("Warning")]).toContain("base");
    expect(t.seen[t.at("Warning")]).toContain("rule");
    expect(t.at("Warning")).toBeLessThan(t.at("ASKED"));
    expect(state(w, "way")).toBe("active");

    const quiet = terminal(w, true);
    expect(await runCli(["archive", "shop-deploy"], quiet.io)).toBe(0);
    expect(quiet.at("Warning")).toBe(-1);
  });

  it("on brain settle and brain undo", async () => {
    const w = learningWorld();
    const id = queuedId(w.propose("Beacons are launched at dawn.", { triggers: [TASK] }));
    approve(w, id, "dawn");
    add(w, "rule", { variantOf: "dawn", type: "constraint", critical: true });
    const undo = terminal(w, false);
    expect(await runCli(["undo", String(id)], undo.io)).toBe(1);
    expect(undo.at("Warning")).toBeLessThan(undo.at("ASKED"));
    expect(undo.at("Warning")).toBeGreaterThanOrEqual(0);

    add(w, "wide", { scope: "instance", scopeKey: "", triggers: [TASK] });
    add(w, "wide-rule", {
      scope: "instance",
      scopeKey: "",
      variantOf: "wide",
      type: "constraint",
      critical: true,
    });
    w.service.openDispute({ first: "dawn", second: "wide" });
    const settle = terminal(w, false);
    expect(await runCli(["settle", "dawn", "wide"], settle.io)).toBe(1);
    expect(settle.seen[settle.at("Warning")]).toContain("wide-rule");
    expect(settle.at("Warning")).toBeLessThan(settle.at("ASKED"));
  });

  it("on brain approve", async () => {
    const w = learningWorld();
    family(w);
    const id = proposeSupersede(w, "way", { sensitive: true });
    const t = terminal(w, false);
    expect(await runCli(["approve", String(id)], t.io)).toBe(1);
    expect(t.seen[t.at("Warning")]).toContain("rule");
    expect(t.at("Warning")).toBeLessThan(t.at("ASKED"));
  });

  it("on retiring from brain review, which then needs a yes", async () => {
    const w = learningWorld();
    family(w);
    w.service.markEntry({
      cwd: w.shop,
      hostSession: w.mcp("m1"),
      entryId: "way",
      kind: "harmful",
      severity: 2,
      reason: "It skipped a step.",
    });
    const declined = terminal(w, false, ["retire", "quit"]);
    expect(await runCli(["review"], declined.io)).toBe(0);
    expect(declined.seen[declined.at("Warning")]).toContain("rule");
    expect(declined.at("Warning")).toBeLessThan(declined.at("ASKED"));
    expect(state(w, "way")).toBe("active");

    const accepted = terminal(w, true, ["retire", "quit"]);
    expect(await runCli(["review"], accepted.io)).toBe(0);
    expect(state(w, "way")).toBe("archived");
  });
});
