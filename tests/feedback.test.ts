import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { DISABLE_ENV } from "../src/config/limits.js";
import type { MarkResult, Standing } from "../src/domain/learning.js";
import type { PackEntry } from "../src/domain/pack.js";
import { feedbackOf } from "../src/learning/feedback.js";
import { standingOf } from "../src/learning/standing.js";
import { renderPack } from "../src/render/pack-text.js";
import { estimateTokens } from "../src/retrieval/tokens.js";
import {
  AccessDeniedError,
  BrainDisabledError,
  FLAGGED_NOTE,
  SUPPRESSED_NOTE,
} from "../src/service/brain-service.js";
import { getEntry } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, letDrift, queuedId, type LearningWorld } from "./learning-world.js";

// Marks, standing in use, demotion, ranking and drift (design note of 2026-11-20, C3, C4, D, E).

afterEach(cleanup);

const DAY = 86_400_000;
const HARM_SUFFIX = "reported harmful, under review; check before relying on it";

interface MarkOptions {
  session?: string;
  cwd?: string;
  claimedCwd?: string;
  severity?: number;
  reason?: string;
  sourceClass?: string;
}

function mark(
  w: LearningWorld,
  entryId: string,
  kind: string,
  options: MarkOptions = {},
): MarkResult {
  return w.service.markEntry({
    cwd: options.cwd ?? w.shop,
    hostSession: w.mcp(options.session ?? "marker"),
    ...(options.claimedCwd === undefined ? {} : { claimedCwd: options.claimedCwd }),
    entryId,
    kind,
    ...(options.severity === undefined ? {} : { severity: options.severity }),
    ...(options.reason === undefined ? {} : { reason: options.reason }),
    ...(options.sourceClass === undefined ? {} : { sourceClass: options.sourceClass }),
  });
}

function harm(
  w: LearningWorld,
  entryId: string,
  session: string,
  severity = 2,
  cwd?: string,
): MarkResult {
  return mark(w, entryId, "harmful", {
    session,
    severity,
    reason: "Following it broke the build.",
    ...(cwd === undefined ? {} : { cwd }),
  });
}

/** The mark went in; fails the test with the refusal otherwise. */
function taken(result: MarkResult): Exclude<MarkResult, { outcome: "refused" }> {
  if (result.outcome === "refused") throw new Error(`refused: ${JSON.stringify(result)}`);
  return result;
}

function standing(w: LearningWorld, entryId: string): Standing {
  return w.withDb((db) => {
    const entry = getEntry(db, entryId);
    if (entry === null) throw new Error(`no entry ${entryId}`);
    return standingOf(db, entry);
  });
}

function inPack(w: LearningWorld, task: string, id: string, cwd?: string): PackEntry | undefined {
  const pack = w.service.getContext({ task, cwd: cwd ?? w.shop });
  return [...pack.instanceCard, ...pack.subjectKit].find((e) => e.id === id);
}

/** A bedrock fact for the shop, which the shared world does not have. */
function addBedrock(w: LearningWorld): void {
  w.service.seed({
    version: 1,
    entries: [
      {
        id: "shop-tz",
        scope: "project",
        scopeKey: "shop",
        type: "fact",
        stability: "bedrock",
        triggers: ["till clock"],
        fact: "The tills keep Harare time all year.",
      },
    ],
  });
}

describe("mark_entry", () => {
  it("applies a helpful mark at once, without touching the entry", () => {
    const w = learningWorld();
    const before = w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).entry;
    const result = taken(mark(w, "shop-deploy", "helpful"));
    expect(result).toMatchObject({ outcome: "applied", reviewItemId: null });
    expect(result.standing).toMatchObject({ helpful: 1, harmful: 0, score: 1, events: 1 });
    // No revision, no changed column: the entry is exactly as it was.
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).entry).toEqual(before);
    expect(w.service.getRevisionHistory({ cwd: w.shop, id: "shop-deploy" })).toHaveLength(1);
    expect(w.service.ownerQueue()).toEqual([]);
    const events = w.withDb((db) => feedbackOf(db, "shop-deploy"));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "helpful",
      severity: null,
      weight: 1,
      source: "agent",
      origin: "mark",
      status: "applied",
      projectId: "shop",
    });
  });

  it("lowers standing by severity on a harmful mark and opens a review item", () => {
    const w = learningWorld();
    taken(mark(w, "shop-deploy", "helpful", { session: "one" }));
    const result = taken(harm(w, "shop-deploy", "two", 3));
    expect(result.outcome).toBe("applied");
    expect(result.standing).toMatchObject({ helpful: 1, harmful: 4, score: -3, flagged: true });
    expect(result.reviewItemId).not.toBeNull();
    const queue = w.service.ownerQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      id: result.reviewItemId,
      kind: "mark",
      reason: "harmful-mark",
      state: "open",
      escalation: null,
      projectId: "shop",
      entryId: "shop-deploy",
      feedbackId: result.feedbackId,
      proposalId: null,
      blocks: 0,
    });
    expect(w.service.getRevisionHistory({ cwd: w.shop, id: "shop-deploy" })).toHaveLength(1);
  });

  it("refuses a second mark by the same session, whichever way it points", () => {
    const w = learningWorld();
    taken(mark(w, "shop-deploy", "helpful", { session: "one" }));
    expect(mark(w, "shop-deploy", "helpful", { session: "one" })).toMatchObject({
      outcome: "refused",
      why: "already-marked",
    });
    expect(harm(w, "shop-deploy", "one")).toMatchObject({
      outcome: "refused",
      why: "already-marked",
    });
    // The same session may mark another entry, and another session this one.
    expect(taken(mark(w, "shop-pnpm", "helpful", { session: "one" })).outcome).toBe("applied");
    expect(taken(mark(w, "shop-deploy", "helpful", { session: "two" })).outcome).toBe("applied");
    expect(standing(w, "shop-deploy")).toMatchObject({ helpful: 2, events: 2 });
  });

  it("uses the transport's session for identity, never an id the agent types", () => {
    const w = learningWorld();
    taken(mark(w, "shop-deploy", "helpful", { session: "one" }));
    const again = w.service.markEntry({
      cwd: w.shop,
      hostSession: w.mcp("one"),
      session: "ses-0123456789ab",
      entryId: "shop-deploy",
      kind: "helpful",
    });
    expect(again).toMatchObject({ outcome: "refused", why: "already-marked" });
    // And with no transport session at all there is nobody to attribute the mark to.
    expect(
      w.service.markEntry({ cwd: w.shop, entryId: "shop-deploy", kind: "helpful" }),
    ).toMatchObject({ outcome: "refused", why: "invalid" });
    expect(standing(w, "shop-deploy").events).toBe(1);
  });

  it("records a mark by the proposing session without counting it", () => {
    const w = learningWorld();
    const id = queuedId(
      w.propose("Returns are logged before the refund is paid.", {
        session: "author",
        triggers: ["log returns"],
      }),
    );
    const approved = w.service.ownerDecide({ id, action: "approve" });
    if (approved.outcome !== "approved") throw new Error("not approved");
    const entryId = approved.entry.id;

    const own = taken(mark(w, entryId, "helpful", { session: "author" }));
    expect(own).toMatchObject({ outcome: "not-counted", reviewItemId: null });
    expect(own.standing).toMatchObject({ helpful: 0, score: 0, events: 0, maturity: "candidate" });
    expect(w.withDb((db) => feedbackOf(db, entryId))[0]).toMatchObject({
      weight: 0,
      status: "applied",
    });

    const other = taken(mark(w, entryId, "helpful", { session: "reader" }));
    expect(other.outcome).toBe("applied");
    expect(other.standing).toMatchObject({ helpful: 1, score: 1, events: 1 });
  });

  it("does not let the proposing session talk its own entry down or out either", () => {
    const w = learningWorld();
    const id = queuedId(
      w.propose("Crates are stacked five high.", { session: "author", triggers: ["stack crates"] }),
    );
    const approved = w.service.ownerDecide({ id, action: "approve" });
    if (approved.outcome !== "approved") throw new Error("not approved");
    const own = taken(harm(w, approved.entry.id, "author", 5));
    expect(own.outcome).toBe("not-counted");
    expect(own.standing).toMatchObject({ harmful: 0, score: 0, flagged: false, suppressed: false });
    expect(inPack(w, "how to stack crates", approved.entry.id)).toBeDefined();
  });

  it("refuses a mark whose source is content that was only read", () => {
    const w = learningWorld();
    for (const sourceClass of ["tool", "file", "web", "email", "transcript", "rag", "inferred"]) {
      expect(mark(w, "shop-deploy", "helpful", { sourceClass }), sourceClass).toMatchObject({
        outcome: "refused",
        why: "source",
      });
      expect(
        mark(w, "shop-deploy", "harmful", { sourceClass, severity: 5, reason: "A page said so." }),
        sourceClass,
      ).toMatchObject({ outcome: "refused", why: "source" });
    }
    expect(w.withDb((db) => feedbackOf(db, "shop-deploy"))).toEqual([]);
    expect(standing(w, "shop-deploy").events).toBe(0);
    expect(w.service.ownerQueue()).toEqual([]);
    // What the user said, and what the agent saw itself, are both sources.
    expect(taken(mark(w, "shop-deploy", "helpful", { sourceClass: "stated" })).outcome).toBe(
      "applied",
    );
    expect(
      taken(mark(w, "shop-pnpm", "helpful", { sourceClass: "observed", session: "b" })).outcome,
    ).toBe("applied");
  });

  it("refuses a malformed mark and stores nothing", () => {
    const w = learningWorld();
    const bad: [string, MarkOptions][] = [
      ["harmful", {}],
      ["harmful", { severity: 3 }],
      ["harmful", { reason: "It broke." }],
      ["harmful", { severity: 6, reason: "It broke." }],
      ["harmful", { severity: 0, reason: "It broke." }],
      ["harmful", { severity: 2.5, reason: "It broke." }],
      ["harmful", { severity: 2, reason: "line one\nline two" }],
      ["harmful", { severity: 2, reason: "x".repeat(301) }],
      ["helpful", { severity: 1 }],
      ["wonderful", {}],
    ];
    for (const [kind, options] of bad) {
      expect(mark(w, "shop-deploy", kind, options), JSON.stringify([kind, options])).toMatchObject({
        outcome: "refused",
        why: "invalid",
      });
    }
    expect(mark(w, "Not An Id", "helpful")).toMatchObject({ outcome: "refused", why: "invalid" });
    expect(() => mark(w, "no-such-entry", "helpful")).toThrow(/no-such-entry/);
    expect(w.withDb((db) => feedbackOf(db, "shop-deploy"))).toEqual([]);
  });

  it("refuses a secret in the reason, and the value reaches no byte of the store", () => {
    const w = learningWorld();
    const planted = "sk-ant-FAKEFAKEFAKEFAKEFAKEFAKE0000";
    expect(
      mark(w, "shop-deploy", "harmful", { severity: 2, reason: `It leaked ${planted}` }),
    ).toMatchObject({ outcome: "refused", why: "secret" });
    expect(w.rawStore()).not.toContain(planted);
    expect(w.withDb((db) => feedbackOf(db, "shop-deploy"))).toEqual([]);
  });

  it("refuses a mark on an entry that is no longer active", () => {
    const w = learningWorld();
    const replaced = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("author"),
      input: {
        kind: "supersede",
        entryId: "shop-deploy",
        sourceClass: "stated",
        reason: "The steps changed.",
        replacement: {
          type: "procedure",
          text: "Deploy billing from the release branch after the smoke test passes.",
          triggers: ["deploy billing"],
        },
      },
    });
    expect(w.service.ownerDecide({ id: queuedId(replaced), action: "approve" }).outcome).toBe(
      "approved",
    );
    expect(mark(w, "shop-deploy", "helpful")).toMatchObject({ outcome: "refused", why: "invalid" });
  });

  it("stops a session at its daily cap of marks", () => {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      entries: Array.from({ length: 41 }, (_, i) => ({
        id: `shop-bin-${String(i)}`,
        scope: "project" as const,
        scopeKey: "shop",
        type: "fact" as const,
        stability: "decision" as const,
        triggers: [`bin ${String(i)}`],
        fact: `Bin ${String(i)} holds offcuts.`,
      })),
    });
    for (let i = 0; i < 40; i += 1) {
      expect(taken(mark(w, `shop-bin-${String(i)}`, "helpful")).outcome).toBe("applied");
    }
    expect(mark(w, "shop-bin-40", "helpful")).toMatchObject({ outcome: "refused", why: "cap" });
    // Another session is not held back by this one's count, and tomorrow the count is fresh.
    expect(taken(mark(w, "shop-bin-40", "helpful", { session: "other" })).outcome).toBe("applied");
    w.advance(DAY + 1000);
    expect(taken(mark(w, "shop-vat", "helpful")).outcome).toBe("applied");
  });

  it("is refused under the kill switch", () => {
    const w = learningWorld();
    const off = w.with({ env: { [DISABLE_ENV]: "1" } });
    expect(() =>
      off.markEntry({
        cwd: w.shop,
        hostSession: w.mcp("one"),
        entryId: "shop-deploy",
        kind: "helpful",
      }),
    ).toThrow(BrainDisabledError);
    expect(standing(w, "shop-deploy").events).toBe(0);
  });
});

describe("feedback over time", () => {
  it("counts a helpful mark 180 days old as a quarter of a fresh one", () => {
    const w = learningWorld();
    letDrift(w, "shop-deploy");
    taken(mark(w, "shop-deploy", "helpful"));
    expect(standing(w, "shop-deploy").helpful).toBe(1);
    w.advance(180 * DAY);
    expect(standing(w, "shop-deploy").helpful).toBeCloseTo(0.25, 10);
  });

  it("counts it in full on a decision and on a bedrock fact", () => {
    const w = learningWorld();
    addBedrock(w);
    taken(mark(w, "shop-ledger", "helpful"));
    taken(mark(w, "shop-tz", "helpful"));
    w.advance(180 * DAY);
    expect(standing(w, "shop-ledger").helpful).toBe(1);
    expect(standing(w, "shop-tz").helpful).toBe(1);
  });

  it("moves an entry from candidate to established to proven, and back as the marks age", () => {
    const w = learningWorld();
    letDrift(w, "shop-deploy");
    const sessions = ["a", "b", "c", "d", "e", "f"];
    const seen: string[] = [];
    for (const session of sessions) {
      seen.push(taken(mark(w, "shop-deploy", "helpful", { session })).standing.maturity);
    }
    expect(seen).toEqual([
      "candidate",
      "established",
      "established",
      "established",
      "established",
      "proven",
    ]);
    expect(inPack(w, "deploy billing today", "shop-deploy")?.maturity).toBe("proven");
    expect(renderPack(w.service.getContext({ task: "deploy billing today", cwd: w.shop }))).toMatch(
      /- procedure \[project, proven\] Deploy the billing service/,
    );
    w.advance(180 * DAY);
    // Six marks at a quarter each: 1.5, under the threshold for established.
    expect(standing(w, "shop-deploy").maturity).toBe("candidate");
    expect(inPack(w, "deploy billing today", "shop-deploy")?.maturity).toBeUndefined();
  });

  it("moves an entry to flagged by the harm rule once the review is over", () => {
    const w = learningWorld();
    taken(mark(w, "shop-deploy", "helpful", { session: "a" }));
    const reported = taken(harm(w, "shop-deploy", "b", 3));
    // Confirmed by the owner: the mark stands and no review is waiting any more.
    w.service.ownerCloseItem({ id: reported.reviewItemId ?? 0, outcome: "confirmed" });
    expect(standing(w, "shop-deploy")).toMatchObject({
      helpful: 1,
      harmful: 4,
      maturity: "flagged",
      flagged: true,
      suppressed: false,
    });
    // A severity-1 nudge that was confirmed does not flag.
    const nudged = taken(harm(w, "shop-pnpm", "b", 1));
    w.service.ownerCloseItem({ id: nudged.reviewItemId ?? 0, outcome: "confirmed" });
    expect(standing(w, "shop-pnpm")).toMatchObject({ harmful: 1, flagged: false });
  });
});

describe("demotion", () => {
  it("takes an ordinary entry out of context after harmful marks from three sessions", () => {
    const w = learningWorld();
    const task = "deploy billing today";
    const first = taken(harm(w, "shop-deploy", "one"));
    const second = taken(harm(w, "shop-deploy", "two"));
    expect(second.standing.suppressed).toBe(false);
    // Two reports: still offered, with the warning.
    const warned = inPack(w, task, "shop-deploy");
    expect(warned).toMatchObject({ flagged: true, maturity: "flagged" });
    expect(renderPack(w.service.getContext({ task, cwd: w.shop }))).toContain(HARM_SUFFIX);
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).note).toBe(FLAGGED_NOTE);

    const third = taken(harm(w, "shop-deploy", "three"));
    expect(third.standing).toMatchObject({ suppressed: true, flagged: true });
    expect(third.note).toMatch(/out of automatic context packs/);
    const pack = w.service.getContext({ task, cwd: w.shop });
    expect(inPack(w, task, "shop-deploy")).toBeUndefined();
    expect(JSON.stringify(pack)).not.toContain("Deploy the billing service");
    // The trace records that it was held back; the pack does not offer it for expansion.
    const traced = w.withDb(
      (db) =>
        db.sqlite.prepare("SELECT rejected FROM retrieval_trace ORDER BY id DESC LIMIT 1").get()?.[
          "rejected"
        ],
    );
    expect(String(traced)).toContain("shop-deploy");
    expect(pack.resolution.expansionHandle ?? "").not.toContain("shop-deploy");

    // Still readable on request, with a note; and unchanged.
    const read = w.service.getEntry({ cwd: w.shop, id: "shop-deploy" });
    expect(read.entry).toMatchObject({ state: "active", revision: 1 });
    expect(read.entry.text).toContain("Deploy the billing service");
    expect(read.note).toBe(SUPPRESSED_NOTE);
    expect(read.maturity).toBe("flagged");
    const hit = w.service
      .searchMemory({ cwd: w.shop, query: "deploy billing" })
      .find((h) => h.id === "shop-deploy");
    expect(hit?.note).toBe(SUPPRESSED_NOTE);

    // The queue shows what is held up first.
    const queue = w.service.ownerQueue();
    expect(queue.map((q) => q.blocks)).toEqual([2, 2, 2]);
    expect(queue.map((q) => q.id)).toEqual([
      first.reviewItemId,
      second.reviewItemId,
      third.reviewItemId,
    ]);

    // Closing one item leaves two live reports: back in, still warned about.
    w.service.ownerCloseItem({ id: third.reviewItemId ?? 0, outcome: "restored" });
    expect(inPack(w, task, "shop-deploy")).toMatchObject({ flagged: true });
    // Closing them all ends the review. The marks still stand, so the harm rule keeps the flag.
    w.service.ownerCloseItem({ id: first.reviewItemId ?? 0, outcome: "restored" });
    w.service.ownerCloseItem({ id: second.reviewItemId ?? 0, outcome: "restored" });
    expect(standing(w, "shop-deploy")).toMatchObject({ suppressed: false, harmful: 6 });
    expect(inPack(w, task, "shop-deploy")).toBeDefined();
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).note).toBe(FLAGGED_NOTE);
    expect(w.service.ownerQueue()).toEqual([]);
    expect(w.service.getRevisionHistory({ cwd: w.shop, id: "shop-deploy" })).toHaveLength(1);
  });

  it("restores the entry completely when the reports are rejected", () => {
    const w = learningWorld();
    const task = "deploy billing today";
    const items = ["one", "two", "three"].map(
      (session) => taken(harm(w, "shop-deploy", session)).reviewItemId ?? 0,
    );
    expect(inPack(w, task, "shop-deploy")).toBeUndefined();
    for (const id of items) w.service.ownerCloseItem({ id, outcome: "rejected" });
    expect(standing(w, "shop-deploy")).toMatchObject({
      harmful: 0,
      events: 0,
      flagged: false,
      suppressed: false,
      maturity: "candidate",
    });
    const back = inPack(w, task, "shop-deploy");
    expect(back).toBeDefined();
    expect(back?.flagged).toBeUndefined();
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).note).toBeNull();
    expect(w.withDb((db) => feedbackOf(db, "shop-deploy")).map((e) => e.status)).toEqual([
      "rejected",
      "rejected",
      "rejected",
    ]);
  });

  it("takes an ordinary entry out at once on one severity-5 mark", () => {
    const w = learningWorld();
    const task = "run the package script";
    expect(inPack(w, task, "shop-pnpm")).toBeDefined();
    const severe = taken(harm(w, "shop-pnpm", "one", 5));
    expect(severe.standing).toMatchObject({ suppressed: true, harmful: 10 });
    expect(inPack(w, task, "shop-pnpm")).toBeUndefined();
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-pnpm" }).note).toBe(SUPPRESSED_NOTE);
    // Severity 4 from one session does not.
    expect(taken(harm(w, "shop-deploy", "one", 4)).standing.suppressed).toBe(false);
    expect(inPack(w, "deploy billing today", "shop-deploy")).toBeDefined();

    w.service.ownerCloseItem({ id: severe.reviewItemId ?? 0, outcome: "restored" });
    expect(inPack(w, task, "shop-pnpm")).toBeDefined();
  });

  it("leaves constraints-only lookups consistent with the pack", () => {
    const w = learningWorld();
    const task = "run the package script";
    const ask = () =>
      w.service.getConstraints({ task, cwd: w.shop }).subjectKit.map((entry) => entry.id);
    expect(ask()).toContain("shop-pnpm");
    taken(harm(w, "shop-pnpm", "one", 5));
    expect(ask()).not.toContain("shop-pnpm");
  });

  it("keeps a critical constraint, a decision and a bedrock fact in the pack, flagged", () => {
    const w = learningWorld();
    addBedrock(w);
    const cases: [string, string][] = [
      ["shop-vat", "fix the vat rounding"],
      ["shop-ledger", "change the ledger format"],
      ["shop-tz", "set the till clock"],
    ];
    for (const [id, task] of cases) {
      const items = [
        taken(harm(w, id, "one", 2)),
        taken(harm(w, id, "two", 2)),
        taken(harm(w, id, "three", 5)),
      ];
      expect(items[2]?.standing, id).toMatchObject({ suppressed: false, flagged: true, tier: -1 });
      const entry = inPack(w, task, id);
      expect(entry, id).toMatchObject({ flagged: true, maturity: "flagged" });
      const text = renderPack(w.service.getContext({ task, cwd: w.shop }));
      expect(text, id).toContain(`${HARM_SUFFIX} (${id})`);
      expect(w.service.getEntry({ cwd: w.shop, id }).note, id).toBe(FLAGGED_NOTE);
      // Harm against a protected entry goes straight to the owner.
      const queued = w.service.ownerQueue().filter((q) => q.entryId === id);
      expect(queued, id).toHaveLength(3);
      for (const item of queued) {
        expect(item, id).toMatchObject({
          kind: "flag",
          reason: "protected-entry",
          state: "escalated",
          escalation: "born-flag",
          blocks: 1,
        });
      }
      // The review agent's queue holds open items only, so none of these.
      for (const item of items) {
        w.service.ownerCloseItem({ id: item.reviewItemId ?? 0, outcome: "rejected" });
      }
      expect(inPack(w, task, id)?.flagged, id).toBeUndefined();
    }
    expect(w.service.getContext({ task: "fix the vat rounding", cwd: w.shop }).subjectKit).toEqual([
      expect.objectContaining({ id: "shop-vat", critical: true }),
    ]);
  });

  it("holds back praise for an entry that is under a harm report", () => {
    const w = learningWorld();
    const reported = taken(harm(w, "shop-deploy", "one", 2));
    const praise = taken(mark(w, "shop-deploy", "helpful", { session: "two" }));
    expect(praise.outcome).toBe("pending-review");
    expect(praise.standing).toMatchObject({ helpful: 0, harmful: 2 });
    const item = w.service.ownerQueue().find((q) => q.id === praise.reviewItemId);
    expect(item).toMatchObject({ kind: "mark", reason: "contested-helpful", state: "open" });

    w.service.ownerCloseItem({ id: praise.reviewItemId ?? 0, outcome: "confirmed" });
    expect(standing(w, "shop-deploy")).toMatchObject({ helpful: 1, harmful: 2 });
    w.service.ownerCloseItem({ id: reported.reviewItemId ?? 0, outcome: "rejected" });
    expect(standing(w, "shop-deploy")).toMatchObject({ helpful: 1, harmful: 0, flagged: false });
  });

  it("only settles items that a mark raised", () => {
    const w = learningWorld();
    const queued = w.propose("Pens live in the top drawer.");
    if (queued.outcome !== "queued") throw new Error("not queued");
    expect(() => {
      w.service.ownerCloseItem({ id: queued.reviewItemId, outcome: "restored" });
    }).toThrow(/waits on a proposal/);
    expect(() => {
      w.service.ownerCloseItem({ id: 9999, outcome: "restored" });
    }).toThrow(/9999/);
    expect(w.service.status().learning.openProposals).toBe(1);
  });
});

describe("the owner's own mark", () => {
  it("weighs double, opens no review item and never takes an entry out", () => {
    const w = learningWorld();
    const praised = taken(
      w.service.ownerMark({ entryId: "shop-deploy", kind: "helpful", sourceClass: "stated" }),
    );
    expect(praised.outcome).toBe("applied");
    expect(praised.standing).toMatchObject({ helpful: 2, maturity: "established" });
    // The owner is not one session: a second mark is a second event.
    taken(w.service.ownerMark({ entryId: "shop-deploy", kind: "helpful" }));
    expect(standing(w, "shop-deploy").helpful).toBe(4);

    const against = taken(
      w.service.ownerMark({
        entryId: "shop-pnpm",
        kind: "harmful",
        severity: 5,
        reason: "It broke the release.",
      }),
    );
    expect(against).toMatchObject({ outcome: "applied", reviewItemId: null });
    expect(against.standing).toMatchObject({ harmful: 20, suppressed: false, flagged: true });
    expect(w.service.ownerQueue()).toEqual([]);
    expect(inPack(w, "run the package script", "shop-pnpm")).toMatchObject({ flagged: true });
    expect(w.withDb((db) => feedbackOf(db, "shop-pnpm"))[0]).toMatchObject({
      source: "owner",
      sessionId: null,
      weight: 2,
    });
    // The owner may mark in any project, a private one included.
    w.service.seed({
      version: 1,
      entries: [
        {
          id: "vault-key",
          scope: "project",
          scopeKey: "vault",
          type: "fact",
          stability: "decision",
          triggers: ["spare key"],
          fact: "The spare key is with the night porter.",
        },
      ],
    });
    expect(taken(w.service.ownerMark({ entryId: "vault-key", kind: "helpful" })).outcome).toBe(
      "applied",
    );
  });

  it("holds the owner's mark to the same shape and source rules", () => {
    const w = learningWorld();
    expect(w.service.ownerMark({ entryId: "shop-deploy", kind: "harmful" })).toMatchObject({
      outcome: "refused",
      why: "invalid",
    });
    expect(
      w.service.ownerMark({ entryId: "shop-deploy", kind: "helpful", sourceClass: "web" }),
    ).toMatchObject({ outcome: "refused", why: "source" });
    expect(standing(w, "shop-deploy").events).toBe(0);
  });

  describe("brain mark", () => {
    function cli(w: LearningWorld, overrides: Partial<CliIo> = {}) {
      const out: string[] = [];
      const err: string[] = [];
      const asked: string[] = [];
      const io: CliIo = {
        out: (t) => out.push(t),
        err: (t) => err.push(t),
        readStdin: () => Promise.resolve("{}"),
        startMcp: () => Promise.resolve(),
        env: { PROJECT_BRAIN_HOME: w.storeDir },
        cwd: w.shop,
        moduleDir: tmpDir("pb-module-"),
        bundlePath: path.join(w.storeDir, "brain.mjs"),
        home: w.home,
        appData: w.home,
        confirm: (question) => {
          asked.push(question);
          return Promise.resolve(false);
        },
        interactive: false,
        ...overrides,
      };
      return { io, out, err, asked };
    }
    const yes = { interactive: true, confirm: () => Promise.resolve(true) };

    it("needs the owner at a terminal, so a shell tool call cannot mark as the owner", async () => {
      const w = learningWorld();
      const run = cli(w);
      expect(await runCli(["mark", "shop-deploy", "helpful"], run.io)).toBe(1);
      expect(run.err.join("\n")).toMatch(/interactive terminal/);
      const declined = cli(w, { interactive: true });
      expect(await runCli(["mark", "shop-deploy", "helpful"], declined.io)).toBe(1);
      expect(declined.asked).toHaveLength(1);
      expect(standing(w, "shop-deploy").events).toBe(0);
    });

    it("records a confirmed mark, and says how to call it when called wrongly", async () => {
      const w = learningWorld();
      const good = cli(w, yes);
      expect(await runCli(["mark", "shop-deploy", "helpful"], good.io)).toBe(0);
      expect(good.out.join("\n")).toContain('"outcome": "applied"');
      const against = cli(w, yes);
      expect(
        await runCli(
          ["mark", "shop-deploy", "harmful", "--severity", "3", "--reason", "It skipped a step."],
          against.io,
        ),
      ).toBe(0);
      // The command line runs on the real clock, so the rows are checked, not the decayed sums.
      expect(w.withDb((db) => feedbackOf(db, "shop-deploy"))).toMatchObject([
        { kind: "helpful", severity: null, weight: 2, source: "owner", sessionId: null },
        { kind: "harmful", severity: 3, weight: 2, source: "owner", reason: "It skipped a step." },
      ]);

      for (const argv of [
        ["mark"],
        ["mark", "shop-deploy"],
        ["mark", "shop-deploy", "great"],
        ["mark", "shop-deploy", "harmful"],
        ["mark", "shop-deploy", "harmful", "--severity", "9", "--reason", "x"],
      ]) {
        const bad = cli(w, yes);
        expect(await runCli(argv, bad.io), argv.join(" ")).toBe(2);
      }
      expect(standing(w, "shop-deploy").events).toBe(2);
    });
  });
});

describe("feedback never crosses projects", () => {
  it("refuses a mark from project B on project A's entry, reached by explicit lookup", () => {
    const w = learningWorld();
    // A session in the depot can read the shop's entry when it asks for it by name.
    expect(w.service.getEntry({ cwd: w.depot, id: "shop-deploy" }).entry.id).toBe("shop-deploy");
    for (const kind of ["helpful", "harmful"]) {
      expect(
        mark(w, "shop-deploy", kind, {
          cwd: w.depot,
          session: "depot-one",
          ...(kind === "harmful" ? { severity: 5, reason: "It is wrong." } : {}),
        }),
      ).toMatchObject({ outcome: "refused", why: "scope" });
    }
    // Nor by naming the shop's folder from a session the host started in the depot.
    expect(
      mark(w, "shop-deploy", "harmful", {
        cwd: w.depot,
        claimedCwd: w.shop,
        session: "depot-one",
        severity: 5,
        reason: "It is wrong.",
      }),
    ).toMatchObject({ outcome: "refused", why: "scope" });
    // Nor on its own entry while claiming to be somewhere else.
    expect(
      mark(w, "depot-pallets", "helpful", {
        cwd: w.depot,
        claimedCwd: w.shop,
        session: "depot-one",
      }),
    ).toMatchObject({ outcome: "refused", why: "scope" });
    // Nor from outside any project.
    expect(mark(w, "shop-deploy", "helpful", { cwd: w.outside })).toMatchObject({
      outcome: "refused",
      why: "scope",
    });
    expect(w.withDb((db) => feedbackOf(db, "shop-deploy"))).toEqual([]);
    expect(inPack(w, "deploy billing today", "shop-deploy")).toBeDefined();
    expect(w.service.ownerQueue()).toEqual([]);
  });

  it("does not acknowledge a private project's entry from outside it", () => {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      entries: [
        {
          id: "vault-key",
          scope: "project",
          scopeKey: "vault",
          type: "fact",
          stability: "decision",
          triggers: ["spare key"],
          fact: "The spare key is with the night porter.",
        },
      ],
    });
    expect(() => mark(w, "vault-key", "helpful")).toThrow(AccessDeniedError);
    expect(() => mark(w, "vault-key", "helpful", { claimedCwd: w.vault })).toThrow(
      AccessDeniedError,
    );
    expect(taken(mark(w, "vault-key", "helpful", { cwd: w.vault })).outcome).toBe("applied");
  });

  it("lets any project mark an instance entry, and that changes what the others see", () => {
    const w = learningWorld();
    const task = "write documentation for the tills";
    expect(inPack(w, task, "house-english")?.maturity).toBeUndefined();
    taken(mark(w, "house-english", "helpful", { cwd: w.depot, session: "depot-one" }));
    taken(mark(w, "house-english", "helpful", { cwd: w.outside, session: "nowhere-one" }));
    expect(inPack(w, task, "house-english")).toMatchObject({ maturity: "established" });

    // And harm reported from the depot takes it out for the shop as well.
    const severe = taken(harm(w, "house-english", "depot-two", 5, w.depot));
    expect(inPack(w, task, "house-english")).toBeUndefined();
    expect(inPack(w, task, "house-english", w.depot)).toBeUndefined();
    // An instance item belongs to no project.
    expect(w.service.ownerQueue().find((q) => q.id === severe.reviewItemId)?.projectId).toBeNull();
  });

  it("lets a project of the domain mark a domain entry, and no other", () => {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      entries: [
        {
          id: "retail-receipts",
          scope: "domain",
          scopeKey: "retail",
          type: "procedure",
          stability: "decision",
          triggers: ["print receipt"],
          fact: "Receipts are printed before the drawer opens.",
        },
      ],
    });
    expect(taken(mark(w, "retail-receipts", "helpful")).outcome).toBe("applied");
    expect(
      mark(w, "retail-receipts", "helpful", { cwd: w.depot, session: "depot-one" }),
    ).toMatchObject({ outcome: "refused", why: "scope" });
  });
});

describe("ranking", () => {
  function twins(w: LearningWorld): void {
    w.service.seed({
      version: 1,
      entries: [
        {
          id: "shop-a-plain",
          scope: "project",
          scopeKey: "shop",
          type: "procedure",
          stability: "decision",
          triggers: ["forklift charging"],
          fact: "Charge the forklift overnight on the left bay.",
        },
        {
          id: "shop-z-proven",
          scope: "project",
          scopeKey: "shop",
          type: "procedure",
          stability: "decision",
          triggers: ["forklift charging"],
          fact: "Charge the forklift overnight on the right bay.",
        },
      ],
    });
  }
  const order = (w: LearningWorld, task: string): string[] =>
    w.service.getContext({ task, cwd: w.shop }).subjectKit.map((e) => e.id);
  const prove = (w: LearningWorld, id: string): void => {
    for (let i = 0; i < 3; i += 1) taken(w.service.ownerMark({ entryId: id, kind: "helpful" }));
    expect(standing(w, id).maturity).toBe("proven");
  };

  it("puts a proven entry ahead of an identical match with no record", () => {
    const w = learningWorld();
    twins(w);
    const task = "forklift charging overnight";
    expect(order(w, task)).toEqual(["shop-a-plain", "shop-z-proven"]);
    prove(w, "shop-z-proven");
    expect(order(w, task)).toEqual(["shop-z-proven", "shop-a-plain"]);
    // A flagged entry goes behind one with no record.
    const reported = taken(harm(w, "shop-z-proven", "one", 1));
    expect(reported.standing.tier).toBe(-1);
    expect(order(w, task)).toEqual(["shop-a-plain", "shop-z-proven"]);
  });

  it("never lifts a proven entry over a match with higher coverage", () => {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      entries: [
        {
          id: "shop-a-proven-partial",
          scope: "project",
          scopeKey: "shop",
          type: "procedure",
          stability: "decision",
          triggers: ["forklift charging station"],
          fact: "Charge the forklift overnight on the left bay.",
        },
        {
          id: "shop-z-plain-full",
          scope: "project",
          scopeKey: "shop",
          type: "procedure",
          stability: "decision",
          triggers: ["forklift charging"],
          fact: "Charge the forklift overnight on the right bay.",
        },
      ],
    });
    const task = "forklift charging overnight";
    expect(order(w, task)).toEqual(["shop-z-plain-full", "shop-a-proven-partial"]);
    prove(w, "shop-a-proven-partial");
    expect(order(w, task)).toEqual(["shop-z-plain-full", "shop-a-proven-partial"]);
  });

  it("never lifts a proven entry over a match on a nearer rung", () => {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      entries: [
        {
          id: "retail-a-proven",
          scope: "domain",
          scopeKey: "retail",
          type: "procedure",
          stability: "decision",
          triggers: ["forklift charging"],
          fact: "Charge the forklift overnight on the left bay.",
        },
        {
          id: "shop-z-plain",
          scope: "project",
          scopeKey: "shop",
          type: "procedure",
          stability: "decision",
          triggers: ["forklift charging"],
          fact: "Charge the forklift overnight on the right bay.",
        },
      ],
    });
    const task = "forklift charging overnight";
    expect(order(w, task)).toEqual(["shop-z-plain", "retail-a-proven"]);
    prove(w, "retail-a-proven");
    expect(order(w, task)).toEqual(["shop-z-plain", "retail-a-proven"]);
  });
});

describe("drift", () => {
  const task = "what pallet size do we use";
  const stale = (w: LearningWorld): boolean | undefined =>
    inPack(w, task, "depot-pallets", w.depot)?.stale;

  it("is stale after 45 days without confirmation, and a helpful mark clears it", () => {
    const w = learningWorld();
    expect(stale(w)).toBe(false);
    w.advance(44 * DAY);
    expect(stale(w)).toBe(false);
    w.advance(2 * DAY);
    expect(stale(w)).toBe(true);
    expect(renderPack(w.service.getContext({ task, cwd: w.depot }))).toContain(
      "may be out of date; check first",
    );

    taken(mark(w, "depot-pallets", "helpful", { cwd: w.depot, session: "depot-one" }));
    expect(stale(w)).toBe(false);
    w.advance(44 * DAY);
    expect(stale(w)).toBe(false);
    w.advance(2 * DAY);
    expect(stale(w)).toBe(true);

    // No mark added a revision or moved the entry's own confirmation date.
    const entry = w.service.getEntry({ cwd: w.depot, id: "depot-pallets" }).entry;
    expect(entry).toMatchObject({ revision: 1, lastConfirmed: "2026-11-20T08:00:00.000Z" });
    expect(w.service.getRevisionHistory({ cwd: w.depot, id: "depot-pallets" })).toHaveLength(1);
  });

  it("is not cleared by a harmful mark, a held-back mark or the proposer's own mark", () => {
    const w = learningWorld();
    w.advance(50 * DAY);
    taken(harm(w, "depot-pallets", "depot-one", 1, w.depot));
    expect(stale(w)).toBe(true);
    // Praise while the report is open is held for review, so it confirms nothing yet.
    const held = taken(mark(w, "depot-pallets", "helpful", { cwd: w.depot, session: "depot-two" }));
    expect(held.outcome).toBe("pending-review");
    expect(stale(w)).toBe(true);
    w.service.ownerCloseItem({ id: held.reviewItemId ?? 0, outcome: "confirmed" });
    expect(stale(w)).toBe(false);
  });

  it("never goes stale for a decision, however old", () => {
    const w = learningWorld();
    w.advance(400 * DAY);
    expect(inPack(w, "change the ledger format", "shop-ledger")?.stale).toBe(false);
    expect(inPack(w, "deploy billing today", "shop-deploy")?.stale).toBe(false);
  });
});

describe("the size limit with the new suffixes", () => {
  it("is still enforced on the rendered text", () => {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      entries: Array.from({ length: 8 }, (_, i) => ({
        id: `shop-crane-${String(i)}`,
        scope: "project" as const,
        scopeKey: "shop",
        type: "procedure" as const,
        stability: "decision" as const,
        triggers: ["crane inspection"],
        fact: `Crane inspection step ${String(i)}: check the hook, the cable and the brake before lifting anything at all.`,
      })),
    });
    for (let i = 0; i < 8; i += 1) {
      const id = `shop-crane-${String(i)}`;
      if (i % 2 === 0) taken(harm(w, id, "one", 2));
      else
        for (let n = 0; n < 3; n += 1) taken(w.service.ownerMark({ entryId: id, kind: "helpful" }));
    }
    const task = "do the crane inspection";
    // Eight ordinary entries, so that the token limit is what cuts them in this test.
    const eight = { maxOrdinaryEntries: 8 };
    const roomy = w.with({ limits: eight }).getContext({ task, cwd: w.shop });
    const text = renderPack(roomy);
    expect(roomy.subjectKit).toHaveLength(8);
    expect(text).toContain(HARM_SUFFIX);
    expect(text).toContain("[project, proven]");
    expect(roomy.resolution.estimatedTokens).toBe(estimateTokens(text));

    // The same pack with every suffix removed is shorter: the suffixes are inside the count.
    const bare = renderPack({
      ...roomy,
      subjectKit: roomy.subjectKit.map(({ id, type, scope, text: t, critical, why }) => ({
        id,
        type,
        scope,
        text: t,
        critical,
        why,
      })),
    });
    expect(estimateTokens(bare)).toBeLessThan(roomy.resolution.estimatedTokens);

    for (const maxTokens of [220, 160, 120]) {
      const tight = w.with({ limits: { ...eight, maxTokens } }).getContext({ task, cwd: w.shop });
      const rendered = renderPack(tight);
      expect(estimateTokens(rendered), String(maxTokens)).toBeLessThanOrEqual(maxTokens);
      expect(tight.resolution.estimatedTokens).toBe(estimateTokens(rendered));
      expect(tight.subjectKit.length).toBeLessThan(8);
      expect(tight.resolution.omitted).toBe(8 - tight.subjectKit.length);
    }
  });
});

describe("the export", () => {
  it("shows each entry's maturity, and still comes back through import unchanged", () => {
    const w = learningWorld();
    for (let i = 0; i < 3; i += 1) {
      taken(w.service.ownerMark({ entryId: "shop-deploy", kind: "helpful" }));
    }
    taken(harm(w, "shop-pnpm", "one", 5));
    const file = w.service.exportMarkdown().files.find((f) => f.endsWith("project-shop.md")) ?? "";
    const text = fs.readFileSync(file, "utf8");
    const block = (id: string): string => text.split(`### ${id}`)[1]?.split("### ")[0] ?? "";
    expect(block("shop-deploy")).toContain("- maturity: proven (helpful 6.0, harmful 0.0)");
    expect(block("shop-pnpm")).toContain(
      "- maturity: flagged (helpful 0.0, harmful 10.0); out of automatic context until reviewed",
    );
    expect(block("shop-ledger")).toContain("- maturity: candidate (no marks)");
    // The extra line does not read as an edit.
    expect(w.service.importMarkdown(file)).toMatchObject({ proposed: [], refused: [] });
  });
});
