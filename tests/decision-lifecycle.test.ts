import { afterEach, describe, expect, it } from "vitest";
import { createMcpServer } from "../src/mcp/server.js";
import { renderPack } from "../src/render/pack-text.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

// A decision is proposed, accepted, in force, replaced or reversed. Only the owner reverses one.

afterEach(cleanup);

const DAY = 24 * 60 * 60 * 1000;

function decide(w: LearningWorld, extra: Record<string, unknown> = {}, session = "poster"): number {
  return queuedId(
    w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp(session),
      input: {
        kind: "new-entry",
        sourceClass: "stated",
        reason: "The auditors asked for it.",
        entry: {
          type: "decision",
          text: "Invoices are numbered per branch.",
          triggers: ["invoice numbering"],
          ...extra,
        },
      },
    }),
  );
}

function approve(w: LearningWorld, id: number): string {
  const done = w.service.ownerDecide({ id, action: "approve" });
  return done.outcome === "approved" ? done.entry.id : "";
}

const view = (w: LearningWorld, id: string) =>
  w.service.getEntry({ cwd: w.shop, id }).decision ?? null;

const listed = (w: LearningWorld) => w.service.decisions({ cwd: w.shop });

const states = (w: LearningWorld) => new Map(listed(w).map((d) => [d.ref, d.state]));

const records = (w: LearningWorld) =>
  w.withDb((db) => db.sqlite.prepare("SELECT * FROM decision_record").all());

describe("states", () => {
  it("is proposed, rejected, active, superseded or reversed", () => {
    const w = learningWorld();
    const waiting = decide(w);
    expect(states(w).get(`p${String(waiting)}`)).toBe("proposed");
    const refused = decide(w, { text: "Invoices are numbered by hand." }, "other");
    w.service.ownerDecide({ id: refused, action: "reject", reason: "No." });
    expect(states(w).get(`p${String(refused)}`)).toBe("rejected");
    const id = approve(w, waiting);
    expect(view(w, id)).toMatchObject({
      state: "active",
      rationale: "The auditors asked for it.",
      effectiveAt: "2026-11-20T08:00:00.000Z",
    });
    const next = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("third"),
      input: {
        kind: "supersede",
        entryId: id,
        sourceClass: "stated",
        reason: "One sequence is simpler.",
        replacement: {
          type: "decision",
          text: "Invoices share one sequence.",
          triggers: ["invoice numbering"],
        },
      },
    });
    const newer = approve(w, queuedId(next));
    expect(view(w, id)?.state).toBe("superseded");
    expect(view(w, newer)?.state).toBe("active");
    w.service.reverseDecision({ entryId: newer, reason: "The law changed." });
    expect(view(w, newer)).toMatchObject({ state: "reversed" });
    expect(w.service.getEntry({ cwd: w.shop, id: newer }).entry.state).toBe("archived");
    w.service.reinstate({ id: newer });
    expect(view(w, newer)?.state).toBe("active");
  });

  it("shows rationale and date for a decision that has no record", () => {
    const w = learningWorld();
    expect(records(w)).toEqual([]);
    expect(view(w, "shop-ledger")).toMatchObject({
      state: "active",
      effectiveAt: "2026-11-20T08:00:00.000Z",
    });
    expect(listed(w).map((d) => d.ref)).toContain("shop-ledger");
  });
});

describe("a date in the future", () => {
  it("is accepted but names the decision to follow until then", () => {
    const w = learningWorld();
    const old = approve(w, decide(w));
    const next = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("third"),
      input: {
        kind: "supersede",
        entryId: old,
        sourceClass: "stated",
        reason: "From the new year.",
        replacement: {
          type: "decision",
          text: "Invoices share one sequence.",
          triggers: ["invoice numbering"],
          effectiveFrom: "2026-12-01",
        },
      },
    });
    const prompt = w.service.ownerQueue()[0]?.proposal?.payload.entry?.effectiveFrom;
    expect(prompt).toBe("2026-12-01");
    const id = approve(w, queuedId(next));
    expect(view(w, id)?.state).toBe("approved");
    const text = () => renderPack(w.service.getContext({ task: "invoice numbering", cwd: w.shop }));
    expect(text()).toContain(`takes effect 2026-12-01; until then follow ${old}`);
    w.advance(12 * DAY);
    expect(view(w, id)?.state).toBe("active");
    expect(text()).not.toContain("takes effect");
    expect(text()).not.toContain("until then follow");
  });

  it("is only for a decision, and only a real date", () => {
    const w = learningWorld();
    const bad = (extra: Record<string, unknown>) =>
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("x"),
        input: {
          kind: "new-entry",
          sourceClass: "stated",
          reason: "r",
          entry: { type: "fact", text: "A fact.", triggers: ["a fact"], ...extra },
        },
      });
    expect(bad({ effectiveFrom: "2026-12-01" })).toMatchObject({ outcome: "refused" });
    expect(bad({ type: "decision", effectiveFrom: "soon" })).toMatchObject({ outcome: "refused" });
  });

  it("loses its record when the approval is undone", () => {
    const w = learningWorld();
    const proposal = decide(w, { effectiveFrom: "2027-01-01" });
    approve(w, proposal);
    expect(records(w)).toHaveLength(1);
    w.service.ownerUndo(proposal);
    expect(records(w)).toEqual([]);
  });
});

describe("reversal", () => {
  it("needs a reason, and only a decision in use can be reversed", () => {
    const w = learningWorld();
    expect(() => w.service.reverseDecision({ entryId: "shop-ledger", reason: " " })).toThrow();
    expect(() => w.service.reverseDecision({ entryId: "shop-pnpm", reason: "No." })).toThrow();
    expect(view(w, "shop-ledger")?.state).toBe("active");
  });

  it("is not something an agent's tools can do", () => {
    const w = learningWorld();
    const server = createMcpServer(w.service, w.shop);
    const names = Object.keys(
      (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools,
    );
    expect(names.filter((n) => /revers/i.test(n))).toEqual([]);
  });
});
