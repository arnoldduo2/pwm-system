import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PackLimits } from "../src/config/limits.js";
import type { EntryInput } from "../src/domain/entry.js";
import type { ContextPack, PackEntry } from "../src/domain/pack.js";
import { autoSettle, settle } from "../src/memory/disputes.js";
import { openDispute, openDisputesOf, type CheckOutcome } from "../src/memory/records.js";
import { renderPack } from "../src/render/pack-text.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { archiveEntry, createEntry, getEntry, supersedeEntry } from "../src/storage/store.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

afterEach(cleanup);

const TASK = "beacon launch";

function world() {
  const brain = testBrain();
  const root = tmpDir("pb-shop-");
  fs.writeFileSync(path.join(root, "here.txt"), "x");
  brain.service.seed({
    version: 1,
    projects: [
      { id: "shop", name: "Shop", root },
      { id: "depot", name: "Depot", root: tmpDir("pb-depot-") },
    ],
    entries: [],
  });
  const withDb = <T>(work: (db: BrainDb) => T): T => {
    const db = openDb(path.join(brain.storeDir, DB_FILENAME));
    try {
      return work(db);
    } finally {
      db.close();
    }
  };
  return {
    ...brain,
    root,
    withDb,
    /** `matching` false: the entry is only reached through a dispute. */
    add(id: string, over: Partial<EntryInput> = {}, matching = true): void {
      withDb((db) =>
        createEntry(db, {
          id,
          scope: "project",
          scopeKey: "shop",
          type: "fact",
          text: `Statement ${id}.`,
          triggers: [matching ? TASK : `unrelated ${id}`],
          stability: "drift",
          ...over,
        }),
      );
    },
    dispute(a: string, b: string): void {
      withDb((db) => openDispute(db, a, b));
    },
    pack(limits: Partial<PackLimits> = {}): ContextPack {
      return brain.with({ limits }).getContext({ cwd: root, task: TASK });
    },
    state(id: string) {
      return withDb((db) => getEntry(db, id));
    },
    open: (id: string): number => withDb((db) => openDisputesOf(db, [id]).length),
  };
}

const all = (pack: ContextPack): PackEntry[] => [...pack.instanceCard, ...pack.subjectKit];
const ids = (pack: ContextPack): string[] =>
  all(pack)
    .map((e) => e.id)
    .sort();
const entry = (pack: ContextPack, id: string) => all(pack).find((e) => e.id === id);

describe("a disputed fact", () => {
  it("brings its other side, even below the floor, with both marked", () => {
    const w = world();
    w.add("a");
    w.add("b", { confidence: 1, source: "inferred" }, false);
    w.dispute("a", "b");
    const pack = w.pack();
    expect(ids(pack)).toEqual(["a", "b"]);
    expect(entry(pack, "a")?.disputedWith).toEqual(["b"]);
    expect(entry(pack, "b")?.disputedWith).toEqual(["a"]);
    expect(entry(pack, "b")?.why).toBe("disputed with a");
    expect(renderPack(pack)).toContain(
      "disputed: ask the user which is right before relying on either",
    );
    expect(w.service.getEntry({ cwd: w.root, id: "a" }).disputedWith).toEqual(["b"]);
  });

  it("says so without naming a side that cannot be read", () => {
    const w = world();
    w.add("a");
    w.add("hidden", { sensitive: true }, false);
    w.dispute("a", "hidden");
    const pack = w.pack();
    expect(ids(pack)).toEqual(["a"]);
    expect(entry(pack, "a")?.disputedUnreadable).toBe(true);
    expect(entry(pack, "a")?.disputedWith).toBeUndefined();
    expect(renderPack(pack)).toContain("one that is not readable here");
    expect(JSON.stringify(pack)).not.toContain("hidden");
    expect(w.service.getEntry({ cwd: w.root, id: "a" }).disputedWith).toBeUndefined();
  });

  it("is never split at the ordinary cap", () => {
    const w = world();
    for (const id of ["a", "b", "c", "d"]) w.add(id, { confidence: 5 });
    w.add("e", { confidence: 3 });
    w.add("f", {}, false);
    w.dispute("e", "f");
    const pack = w.pack();
    expect(ids(pack)).toEqual(["a", "b", "c", "d"]);
    expect(pack.resolution.omitted).toBe(2);
    expect(pack.resolution.expansionHandle).toContain("e");
    expect(pack.resolution.expansionHandle).toContain("f");
  });

  it("is never split at the token limit", () => {
    const w = world();
    w.add("a", { text: `Statement a. ${"word ".repeat(150)}` });
    w.add("b", { text: `Statement b. ${"word ".repeat(150)}` });
    w.dispute("a", "b");
    const seen = new Set<number>();
    for (let maxTokens = 200; maxTokens <= 1200; maxTokens += 50) {
      const pack = w.pack({ maxTokens });
      seen.add(all(pack).length);
      if (all(pack).length === 0) expect(pack.resolution.omitted).toBe(2);
    }
    expect([...seen].sort()).toEqual([0, 2]);
  });

  it("is handled as critical when either side is", () => {
    const w = world();
    for (const id of ["a", "b", "c", "d", "e"]) w.add(id, { confidence: 5 });
    w.add("rule", { critical: true, type: "constraint" });
    w.add("other", {}, false);
    w.dispute("rule", "other");
    const pack = w.pack();
    expect(ids(pack)).toEqual(["a", "b", "c", "d", "e", "other", "rule"]);
    const tight = w.pack({ maxTokens: 1 });
    expect([...(tight.resolution.overflowCritical ?? [])].sort()).toEqual(["other", "rule"]);
  });

  it("settles on its own when a check tells a drifting fact is wrong, and can be undone", () => {
    const w = world();
    w.add("old", { verify: "path-exists: gone.txt" });
    w.add("new", { verify: "path-exists: here.txt" }, false);
    w.dispute("old", "new");
    const pack = w.pack();
    expect(ids(pack)).toEqual(["new"]);
    expect(entry(pack, "new")?.disputedWith).toBeUndefined();
    expect(w.state("old")).toMatchObject({ state: "superseded", supersededBy: "new" });
    expect(w.open("new")).toBe(0);
    expect(
      w.withDb((db) =>
        db.sqlite.prepare("SELECT actor FROM audit_event WHERE kind = 'entry.superseded'").get(),
      ),
    ).toEqual({ actor: "brain-check" });
    w.service.reinstate({ id: "old" });
    expect(w.state("old")?.state).toBe("active");
    expect(w.state("new")?.state).toBe("active");
  });

  it("is left to the owner when the loser is a decision or both fail", () => {
    const w = world();
    w.add("old", { type: "decision", verify: "path-exists: gone.txt" });
    w.add("new", { verify: "path-exists: here.txt" });
    w.dispute("old", "new");
    expect(ids(w.pack())).toEqual(["new", "old"]);
    expect(w.state("old")?.state).toBe("active");
    expect(w.open("old")).toBe(1);
    const other = world();
    other.add("a", { verify: "path-exists: gone.txt" });
    other.add("b", { verify: "path-exists: also-gone.txt" });
    other.dispute("a", "b");
    expect(ids(other.pack())).toEqual(["a", "b"]);
    expect(other.open("a")).toBe(1);
  });

  /** What a check would settle between "old" (failed) and "new" (passed). */
  const ruled = (w: ReturnType<typeof world>) => {
    const outcomes = new Map<string, CheckOutcome>([
      ["old", "failed"],
      ["new", "passed"],
    ]);
    return w.withDb((db) => {
      const [dispute] = openDisputesOf(db, ["old"]);
      return dispute === undefined ? undefined : autoSettle(db, dispute, outcomes);
    });
  };

  it.each([
    ["critical", { critical: true, type: "constraint" }],
    ["sensitive", { sensitive: true }],
  ] as const)("never lets a check retire a %s side", (_name, over) => {
    const w = world();
    w.add("old", over);
    w.add("new");
    w.dispute("old", "new");
    expect(ruled(w)).toBeNull();
    expect(w.state("old")?.state).toBe("active");
    expect(w.open("old")).toBe(1);
  });

  // Disputes never join two projects, so scopes differ only within what one project reads.
  it("never lets a check settle against a side of a wider scope", () => {
    const w = world();
    w.add("old", { scope: "instance", scopeKey: "" });
    w.add("new");
    w.dispute("old", "new");
    expect(ruled(w)).toBeNull();
    expect(w.state("old")?.state).toBe("active");
    expect(w.open("old")).toBe(1);
  });

  it("does not bring the other side out of a private project", () => {
    const w = world();
    w.service.seed({
      version: 1,
      projects: [{ id: "vault", name: "Vault", root: tmpDir("pb-vault-"), visibility: "private" }],
      entries: [],
    });
    w.add("a", { scope: "instance", scopeKey: "" });
    w.add("vaulted", { scopeKey: "vault" }, false);
    w.dispute("a", "vaulted");
    const pack = w.pack();
    expect(ids(pack)).toEqual(["a"]);
    expect(entry(pack, "a")?.disputedUnreadable).toBe(true);
    expect(JSON.stringify(pack)).not.toContain("vaulted");
  });

  // The rule is reached only through the dispute, so it stands behind the ordinary side.
  it("holds a pair as critical when the rule stands behind the ordinary side", () => {
    const w = world();
    for (const id of ["a", "b", "c", "d"]) w.add(id, { confidence: 5 });
    w.add("fact", { confidence: 3 });
    w.add("rule", { critical: true, type: "constraint" }, false);
    w.dispute("fact", "rule");
    expect(ids(w.pack())).toEqual(["a", "b", "c", "d", "fact", "rule"]);
    expect([...(w.pack({ maxTokens: 1 }).resolution.overflowCritical ?? [])].sort()).toEqual([
      "fact",
      "rule",
    ]);
    let trimmed = 0;
    for (let maxTokens = 10; maxTokens <= 300; maxTokens += 5) {
      const shown = ids(w.pack({ maxTokens }));
      const ordinary = shown.filter((id) => id !== "fact" && id !== "rule");
      if (!shown.includes("rule")) expect(ordinary).toEqual([]);
      else if (ordinary.length < 4) trimmed += 1;
    }
    expect(trimmed).toBeGreaterThan(0);
  });

  it("is shown, not settled, when the loser leads to a critical rule through its variants", () => {
    const w = world();
    w.add("old", { verify: "path-exists: gone.txt" });
    w.add("middle", { variantOf: "old" }, false);
    w.add("rule", { variantOf: "middle", critical: true, type: "constraint" }, false);
    w.add("new", { verify: "path-exists: here.txt" });
    w.dispute("old", "new");
    const pack = w.pack();
    expect(entry(pack, "old")?.disputedWith).toEqual(["new"]);
    expect(ids(pack)).toContain("rule");
    expect(w.state("old")?.state).toBe("active");
    expect(w.open("old")).toBe(1);
  });

  it("is shown, not settled, when the upheld side is too little trusted to be offered", () => {
    const w = world();
    w.add("old", { verify: "path-exists: gone.txt" });
    w.add("faint", { source: "inferred", confidence: 1, verify: "path-exists: here.txt" });
    w.dispute("old", "faint");
    const pack = w.pack();
    expect(ids(pack)).toEqual(["faint", "old"]);
    expect(entry(pack, "old")?.disputedWith).toEqual(["faint"]);
    expect(w.state("old")?.state).toBe("active");
    expect(w.open("old")).toBe(1);
  });

  it("is settled by the owner, and retired when a side is archived", () => {
    const w = world();
    w.add("a");
    w.add("b");
    w.add("c");
    expect(() => {
      w.withDb((db) => {
        settle(db, "a", "b");
      });
    }).toThrow(/dispute/);
    expect(w.service.openDispute({ first: "a", second: "b" })).toEqual({ disputed: ["a", "b"] });
    w.dispute("b", "c");
    w.service.settleDispute({ winner: "a", loser: "b" });
    expect(w.state("b")).toMatchObject({ state: "superseded", supersededBy: "a" });
    expect(w.open("c")).toBe(0);
    w.dispute("a", "c");
    w.withDb((db) => {
      archiveEntry(db, "c");
    });
    expect(w.open("a")).toBe(0);
    expect(
      w.withDb((db) => db.sqlite.prepare("SELECT closed_by FROM dispute ORDER BY id").all()),
    ).toEqual([{ closed_by: "owner" }, { closed_by: "retired" }, { closed_by: "retired" }]);
  });

  const states = (w: ReturnType<typeof world>, ...names: string[]): string[] =>
    names.map((id) => {
      const e = w.state(id);
      return `${id}:${e?.state ?? "gone"}>${e?.supersededBy ?? ""}`;
    });
  const replace = (w: ReturnType<typeof world>, old: string, id: string): void => {
    w.withDb((db) =>
      supersedeEntry(
        db,
        old,
        {
          id,
          scope: "project",
          scopeKey: "shop",
          type: "fact",
          text: `Statement ${id}.`,
          triggers: [TASK],
          stability: "drift",
        },
        "moved on",
      ),
    );
  };

  it("says both are active, and how to record the dispute again", () => {
    const w = world();
    w.add("a");
    w.add("b");
    w.add("c");
    w.dispute("a", "b");
    w.service.settleDispute({ winner: "b", loser: "a" });
    expect(w.service.reinstate({ id: "a" })).toEqual({
      entryId: "a",
      state: "active",
      note: "a and b are now both active. If they still disagree, record it with: brain dispute a b",
    });
    w.withDb((db) => {
      archiveEntry(db, "c");
    });
    expect(w.service.reinstate({ id: "c" })).toEqual({ entryId: "c", state: "active" });
  });

  it("comes back beside the winner the owner chose, retiring nothing", () => {
    const w = world();
    w.add("a");
    w.add("b");
    w.dispute("a", "b");
    w.service.settleDispute({ winner: "b", loser: "a" });
    w.service.reinstate({ id: "a" });
    expect(states(w, "a", "b")).toEqual(["a:active>", "b:active>"]);
  });

  it("leaves a critical rule for everywhere in place when a project's loser comes back", () => {
    const w = world();
    w.add("local");
    w.add("rule", {
      scope: "instance",
      scopeKey: "",
      critical: true,
      type: "constraint",
      stability: "decision",
    });
    w.dispute("local", "rule");
    w.service.settleDispute({ winner: "rule", loser: "local" });
    w.service.reinstate({ id: "local" });
    expect(states(w, "local", "rule")).toEqual(["local:active>", "rule:active>"]);
    expect(ids(w.pack())).toContain("rule");
  });

  it("keeps later reinstates on the chain from circling or crossing a dispute", () => {
    const w = world();
    w.add("a");
    w.add("b");
    w.dispute("a", "b");
    w.service.settleDispute({ winner: "b", loser: "a" });
    replace(w, "b", "c");
    w.service.reinstate({ id: "a" });
    expect(states(w, "a", "b", "c")).toEqual(["a:active>", "b:superseded>c", "c:active>"]);
    w.service.reinstate({ id: "b" });
    expect(states(w, "a", "b", "c")).toEqual(["a:active>", "b:active>", "c:superseded>b"]);
    w.service.reinstate({ id: "c" });
    expect(states(w, "a", "b", "c")).toEqual(["a:active>", "b:superseded>c", "c:active>"]);
  });

  it("does not retire the winner of a dispute for an earlier version of the loser", () => {
    const w = world();
    w.add("first");
    w.add("rival");
    replace(w, "first", "second");
    w.dispute("second", "rival");
    w.service.settleDispute({ winner: "rival", loser: "second" });
    w.service.reinstate({ id: "first" });
    expect(states(w, "first", "second", "rival")).toEqual([
      "first:active>",
      "second:superseded>rival",
      "rival:active>",
    ]);
  });

  const disputedSide = () => {
    const w = learningWorld();
    w.withDb((db) =>
      createEntry(db, {
        id: "bay",
        scope: "project",
        scopeKey: "shop",
        type: "fact",
        text: "The loading bay opens at six.",
        triggers: ["loading bay"],
        stability: "drift",
      }),
    );
    const propose = (input: Record<string, unknown>): number =>
      queuedId(
        w.service.submitProposal({
          cwd: w.shop,
          hostSession: w.mcp("proposer"),
          input: { entryId: "bay", sourceClass: "stated", reason: "r", ...input },
        }),
      );
    const superseding = propose({
      kind: "supersede",
      replacement: { type: "fact", text: "The bay opens at nine.", triggers: ["bay hours"] },
    });
    const pitfall = propose({
      kind: "pitfall",
      pitfall: "arriving at the bay before nine",
      instead: "arrive at nine",
    });
    const revision = propose({
      kind: "revision",
      expectedRevision: 1,
      patch: { text: "The loading bay opens at half past six." },
    });
    return { ...w, superseding, pitfall, revision };
  };
  const openAgainstDeploy = (w: ReturnType<typeof disputedSide>): void => {
    w.withDb((db) => openDispute(db, "bay", "shop-deploy"));
  };

  it("keeps a proposal that would replace a disputed side from an approver agent", () => {
    const w = disputedSide();
    openAgainstDeploy(w);
    const token = w.service.createGrant({ role: "approver", name: "a1" }).token;
    const agent = w.with({ env: { PROJECT_BRAIN_GRANT: token }, now: w.clock });
    const ask = { cwd: w.shop, hostSession: w.mcp("approver") };
    for (const id of [w.superseding, w.pitfall]) {
      for (const action of ["approve", "reject"] as const) {
        expect(agent.agentDecide({ ...ask, id, action })).toMatchObject({
          outcome: "refused",
          why: "needs-owner",
        });
      }
    }
    expect(w.withDb((db) => openDisputesOf(db, ["bay"]))).toHaveLength(1);
    // A revision keeps the entry and its dispute, so it stays ordinary.
    expect(agent.agentDecide({ ...ask, id: w.revision, action: "approve" }).outcome).toBe(
      "approved",
    );
    expect(w.service.ownerDecide({ id: w.pitfall, action: "reject" }).outcome).toBe("rejected");
  });

  it("keeps it from chat too, even when the dispute opens after the prompt", () => {
    const w = disputedSide();
    const prompt = (id: number) => {
      w.service.openSession({ host: "claude-code", hostSessionId: "host-1", cwd: w.shop });
      return w.service.prepareChatDecision({
        host: "claude-code",
        hostSessionId: "host-1",
        cwd: w.shop,
        toolName: "mcp__plugin_project-brain_project-brain__approve_proposal",
        toolInput: { id },
        permissionMode: "default",
      });
    };
    const approve = (id: number) =>
      w.service.approveProposal({ cwd: w.shop, hostSession: w.mcp("anyone"), id });
    expect(prompt(w.superseding)?.decision).toBe("ask");
    openAgainstDeploy(w);
    expect(approve(w.superseding)).toMatchObject({ outcome: "refused", why: "needs-owner" });
    for (const id of [w.superseding, w.pitfall]) {
      expect(prompt(id)).toMatchObject({ decision: "deny" });
      expect(approve(id)).toMatchObject({ outcome: "refused", why: "needs-owner" });
    }
    expect(w.withDb((db) => getEntry(db, "bay"))?.state).toBe("active");
  });

  /** Revisions of both sides of a dispute, proposed by an agent; and both agent routes. */
  const bothSides = (w: LearningWorld, patches: Record<string, Record<string, unknown>>) => {
    const proposals = Object.entries(patches).map(([entryId, patch]) =>
      queuedId(
        w.service.submitProposal({
          cwd: w.shop,
          hostSession: w.mcp("proposer"),
          input: {
            kind: "revision",
            entryId,
            expectedRevision: 1,
            patch,
            sourceClass: "stated",
            reason: "r",
          },
        }),
      ),
    );
    const token = w.service.createGrant({ role: "approver", name: "a1" }).token;
    const agent = w.with({ env: { PROJECT_BRAIN_GRANT: token }, now: w.clock });
    w.service.openSession({ host: "claude-code", hostSessionId: "host-1", cwd: w.shop });
    const refusedEverywhere = (id: number): void => {
      expect(
        agent.agentDecide({ cwd: w.shop, hostSession: w.mcp("approver"), id, action: "approve" }),
      ).toMatchObject({ outcome: "refused", why: "needs-owner" });
      expect(
        w.service.prepareChatDecision({
          host: "claude-code",
          hostSessionId: "host-1",
          cwd: w.shop,
          toolName: "mcp__plugin_project-brain_project-brain__approve_proposal",
          toolInput: { id },
          permissionMode: "default",
        }),
      ).toMatchObject({ decision: "deny" });
      expect(
        w.service.approveProposal({ cwd: w.shop, hostSession: w.mcp("anyone"), id }),
      ).toMatchObject({ outcome: "refused", why: "needs-owner" });
    };
    return { proposals, refusedEverywhere };
  };

  it("keeps revisions that would let a check settle it from every agent route", () => {
    const w = disputedSide();
    openAgainstDeploy(w);
    // One revision makes a side fail its check, the other makes the other side pass.
    const { proposals, refusedEverywhere } = bothSides(w, {
      bay: { verify: "path-exists: gone.txt" },
      "shop-deploy": { verify: "path-exists: ." },
    });
    for (const id of proposals) refusedEverywhere(id);
    expect(w.withDb((db) => openDisputesOf(db, ["bay"]))).toHaveLength(1);
    const [first] = proposals;
    expect(w.service.ownerDecide({ id: first ?? 0, action: "approve" }).outcome).toBe("approved");
  });

  // A revision confirms the entry afresh, which makes a faded side trusted enough to win.
  it("keeps any revision of a faded side from every agent route", () => {
    const w = disputedSide();
    openAgainstDeploy(w);
    w.advance(200 * 86_400_000);
    const { proposals, refusedEverywhere } = bothSides(w, {
      bay: { text: "The loading bay opens at six sharp." },
    });
    for (const id of proposals) refusedEverywhere(id);
  });

  it("can be the answer to a conflict at the terminal, never in chat", () => {
    const w = learningWorld();
    w.withDb((db) =>
      createEntry(db, {
        id: "rule",
        scope: "project",
        scopeKey: "shop",
        type: "constraint",
        text: "Always use pnpm for every package script in this repository.",
        triggers: ["package script"],
        stability: "decision",
      }),
    );
    const outcome = w.propose("Never use pnpm for any package script in this repository.", {
      type: "constraint",
      triggers: ["package script"],
    });
    expect(outcome.outcome).toBe("conflict");
    const id = outcome.outcome === "conflict" ? outcome.proposalId : 0;
    const chat = w.service.resolveConflict({
      cwd: w.shop,
      id,
      outcome: "dispute" as "reject",
    });
    expect(chat.outcome).toBe("refused");
    const decided = w.service.ownerDecide({ id, action: "approve", onConflict: "dispute" });
    expect(decided.outcome).toBe("approved");
    const added = decided.outcome === "approved" ? decided.entry : undefined;
    expect(added).toMatchObject({ state: "active", variantOf: null });
    expect(w.withDb((db) => getEntry(db, "rule"))?.state).toBe("active");
    expect(w.withDb((db) => openDisputesOf(db, ["rule"]))).toHaveLength(1);
  });
});
