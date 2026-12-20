import { afterEach, describe, expect, it } from "vitest";
import type { MarkResult, ProposalView } from "../src/domain/learning.js";
import { createEntry, reviseEntry } from "../src/storage/store.js";
import { bareProposal } from "../src/ui/queries/review.js";
import { PLACEHOLDER_BLANKED, PLACEHOLDER_KEPT } from "../src/ui/visible.js";
import type { GraphReply } from "../src/ui/types.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";
import { closeServers, get, withStore, world } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

// --- A1: a sensitive proposal's words ----------------------------------------------------------

const P = {
  text: "pm-text",
  trig: "pm-trigger",
  cmd: "pm-command",
  instead: "pm-instead",
  example: "pm-example",
  verify: "pm-verify",
  fits: "pm-fits",
  reason: "pm-reason",
  evidence: "pm-evidence",
  pitfall: "pm-pitfall",
  decision: "pm-decision",
};
const P_WORDS = Object.values(P);

function absent(label: string, body: unknown, words: readonly string[]): void {
  const text = JSON.stringify(body);
  for (const word of words) expect(text, `${label} leaks ${word}`).not.toContain(word);
}

function submit(w: LearningWorld, name: string, input: Record<string, unknown>): number {
  return queuedId(w.service.submitProposal({ cwd: w.shop, hostSession: w.mcp(name), input }));
}

const common = {
  sourceClass: "stated",
  reason: P.reason,
  evidence: [{ kind: "file", pointer: P.evidence }],
};

/** A sensitive entry the revision proposals aim at. */
function sensitiveTarget(w: LearningWorld): void {
  w.withDb((db) => {
    createEntry(db, {
      id: "shop-target",
      type: "constraint",
      scope: "project",
      scopeKey: "shop",
      text: "A target held back.",
      triggers: ["target phrase"],
      stability: "decision",
      sensitive: true,
      action: { action: "ask-first", commands: ["old-command"] },
    });
  });
}

function freeEntry(): Record<string, unknown> {
  return {
    type: "constraint",
    text: `Never run ${P.text} unasked.`,
    triggers: [P.trig],
    examples: [P.example],
    sensitive: true,
    verify: P.verify,
    fits: P.fits,
    action: { action: "ask-first", commands: [P.cmd], instead: P.instead },
  };
}

function freePatch(): Record<string, unknown> {
  return {
    text: `Never run ${P.text} unasked.`,
    triggers: [P.trig],
    examples: [P.example],
    verify: P.verify,
    fits: P.fits,
    sensitive: true,
    action: { action: "ask-first", commands: [P.cmd], instead: P.instead },
  };
}

/** One sensitive proposal of each kind that carries a payload. */
function sensitiveProposals(w: LearningWorld): Record<string, number> {
  sensitiveTarget(w);
  const ids: Record<string, number> = {};
  ids["new-entry"] = submit(w, "a", { kind: "new-entry", ...common, entry: freeEntry() });
  // A revision whose patch itself sets sensitive on an ordinary entry.
  ids["revision"] = submit(w, "b", {
    kind: "revision",
    entryId: "shop-vat",
    expectedRevision: 1,
    patch: freePatch(),
    ...common,
  });
  // A revision aimed at a sensitive entry, with a patch that does not say so itself.
  const plainPatch = freePatch();
  delete plainPatch["sensitive"];
  ids["revision-of-sensitive"] = submit(w, "c", {
    kind: "revision",
    entryId: "shop-target",
    expectedRevision: 1,
    patch: plainPatch,
    ...common,
  });
  ids["supersede"] = submit(w, "d", {
    kind: "supersede",
    entryId: "shop-ledger",
    replacement: freeEntry(),
    ...common,
  });
  ids["pitfall"] = submit(w, "e", {
    kind: "pitfall",
    entryId: "shop-target",
    pitfall: `Do not ${P.pitfall}.`,
    instead: `Rather ${P.decision}.`,
    ...common,
  });
  // An import-edit has the revision shape; the store holds it under its own kind.
  const edit = submit(w, "f", {
    kind: "revision",
    entryId: "shop-pnpm",
    expectedRevision: 1,
    patch: freePatch(),
    ...common,
  });
  w.withDb((db) => {
    db.sqlite.prepare("UPDATE proposal SET kind = 'import-edit' WHERE id = ?").run(edit);
  });
  ids["import-edit"] = edit;
  return ids;
}

interface Row {
  id: number;
  proposalId: number | null;
}

async function everyReply(w: LearningWorld, ids: Record<string, number>): Promise<void> {
  const queue = await get<{ rows: Row[] }>(w, "/api/review");
  expect(queue.status).toBe(200);
  absent("/api/review", queue.body, P_WORDS);
  for (const [kind, id] of Object.entries(ids)) {
    const item = queue.body.rows.find((r) => r.proposalId === id);
    expect(item, `an item for ${kind}`).toBeDefined();
    const detail = await get(w, `/api/review/${String(item?.id)}`);
    expect(detail.status, kind).toBe(200);
    absent(`/api/review/:id (${kind})`, detail.body, P_WORDS);
    for (const action of ["approve", "reject", "undo", "verify"]) {
      const q = new URLSearchParams({ action, target: String(id) });
      if (action === "verify") {
        q.set("evidenceKind", "file");
        q.set("evidencePointer", "x.ts");
      }
      const shown = await get(w, `/api/changes/preview?${q.toString()}`);
      expect(shown.status, `${kind} ${action}`).toBe(200);
      absent(`preview ${action} (${kind})`, shown.body, P_WORDS);
    }
  }
  for (const url of [
    "/api/proposals",
    "/api/proposals?status=open",
    "/api/tree?project=shop&by=kind",
    "/api/tree?project=shop&by=source",
    "/api/graph?project=shop",
    ...Object.values(ids).map((id) => `/api/graph?around=proposal:${String(id)}`),
    ...Object.values(ids).map((id) => `/api/graph?around=proposal:${String(id)}&depth=1`),
  ]) {
    const reply = await get(w, url);
    expect(reply.status, url).toBe(200);
    absent(url, reply.body, P_WORDS);
  }
}

describe("a sensitive proposal's words", () => {
  it("leave no reply that carries a proposal, whatever the kind", async () => {
    const w = learningWorld();
    const ids = sensitiveProposals(w);
    await everyReply(w, ids);
  });

  it("stay out of the replies after the proposal is decided", async () => {
    const w = learningWorld();
    const ids = sensitiveProposals(w);
    w.service.ownerDecide({
      id: ids["new-entry"] ?? 0,
      action: "reject",
      reason: "pm-decision-reason",
    });
    w.service.ownerDecide({ id: ids["supersede"] ?? 0, action: "approve" });
    const queue = await get<{ rows: Row[] }>(w, "/api/review");
    absent("queue", queue.body, [...P_WORDS, "pm-decision-reason"]);
    for (const r of queue.body.rows) {
      absent(`item ${String(r.id)}`, (await get(w, `/api/review/${String(r.id)}`)).body, [
        ...P_WORDS,
        "pm-decision-reason",
      ]);
    }
  });

  it("are blanked by an allowlist: a field no list names comes out blank", () => {
    const view = {
      id: 1,
      projectId: "shop",
      kind: "new-entry",
      payload: {
        reason: "pm-reason",
        entry: {
          type: "fact",
          scope: "project",
          text: "pm-text",
          triggers: ["pm-trigger"],
          examples: ["pm-example"],
          stability: "decision",
          critical: false,
          sensitive: true,
          verify: "pm-verify",
          fits: "pm-fits",
          variantOf: null,
          origin: "pm-origin",
          brandNew: "pm-new",
          brandNewList: ["pm-new"],
        },
        patch: {
          text: "pm-text",
          examples: ["pm-example"],
          verify: "pm-verify",
          fits: "pm-fits",
          sensitive: true,
          brandNew: "pm-new",
        },
        pitfall: "pm-pitfall",
        instead: "pm-instead",
      },
      scope: "project",
      scopeKey: "shop",
      targetEntryId: null,
      targetRevision: null,
      sourceClass: "stated",
      origin: "agent",
      sessionId: null,
      processSessionId: null,
      contentHash: "0123abcd",
      status: "open",
      assessment: null,
      decidedBy: null,
      decidedGrant: null,
      decidedSessionId: null,
      decidedAt: null,
      decisionReason: "pm-reason",
      resultEntryId: null,
      resultRevision: null,
      undoneAt: null,
      createdAt: "2026-01-01T00:00:00Z",
      evidence: [{ id: 1, kind: "file", pointer: "pm-evidence", digest: null, createdAt: "x" }],
    } as unknown as ProposalView;
    const bare = bareProposal(view);
    const text = JSON.stringify(bare);
    for (const word of ["pm-"]) expect(text).not.toContain(word);
    const entry = bare.payload.entry as unknown as Record<string, unknown>;
    expect(entry["brandNew"]).toBeNull();
    expect(entry["brandNewList"]).toEqual([]);
    expect(entry["verify"]).toBeNull();
    expect(entry["fits"]).toBeNull();
    expect(entry["examples"]).toEqual([]);
    expect(entry).toMatchObject({
      type: "fact",
      scope: "project",
      stability: "decision",
      sensitive: true,
    });
    expect(bare.contentHash).toBe("");
  });

  it("name every field the proposal payload shapes can carry", () => {
    const named = new Set([...PLACEHOLDER_KEPT, ...PLACEHOLDER_BLANKED]);
    for (const key of [
      "id",
      "type",
      "scope",
      "area",
      "domain",
      "text",
      "triggers",
      "examples",
      "stability",
      "critical",
      "sensitive",
      "verify",
      "fits",
      "variantOf",
      "action",
      "effectiveFrom",
      "origin",
    ]) {
      expect(named.has(key), key).toBe(true);
    }
  });
});

// --- A2: wording of a revision that was sensitive then ----------------------------------------

const O = {
  text: "old-text",
  trig: "old-trigger",
  example: "old-example",
  cmd: "old-cmd",
  verify: "old-verify",
  create: "old-create",
  reason: "old-reason",
  mark: "old-mark",
};
const O_WORDS = Object.values(O);

/** Created sensitive, revised once still sensitive, then made ordinary with other words. */
function wasSensitive(w: LearningWorld): void {
  w.withDb((db) => {
    createEntry(db, {
      id: "shop-once",
      type: "constraint",
      scope: "project",
      scopeKey: "shop",
      text: `Never run ${O.text}.`,
      triggers: [O.trig],
      examples: [O.example],
      stability: "decision",
      sensitive: true,
      verify: O.verify,
      action: { action: "ask-first", commands: [O.cmd] },
    });
    reviseEntry(db, "shop-once", 1, { text: `Still never run ${O.text}.` }, `${O.reason}-two`);
  });
  const marked: MarkResult = w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp("marker"),
    entryId: "shop-once",
    kind: "harmful",
    severity: 2,
    reason: `It broke ${O.mark}.`,
  });
  if (marked.outcome === "refused") throw new Error("no mark");
  w.withDb((db) => {
    reviseEntry(
      db,
      "shop-once",
      2,
      {
        text: "An ordinary replacement.",
        triggers: ["ordinary phrase"],
        examples: ["ordinary example"],
        verify: null,
        action: { action: "ask-first", commands: ["fresh-cmd"] },
        sensitive: false,
      },
      "made ordinary",
    );
  });
}

describe("wording of a revision that was sensitive", () => {
  it("is in no reply once the entry is ordinary again", async () => {
    const w = learningWorld();
    wasSensitive(w);
    const itemId = w.withDb(
      (db) =>
        db.sqlite.prepare("SELECT id FROM review_item WHERE entry_id = 'shop-once'").get()?.["id"],
    );
    expect(itemId).toBeDefined();
    const entry = await get<Record<string, unknown>>(w, "/api/entries/shop-once");
    expect(entry.body["sensitive"]).toBe(false);
    expect(entry.body["text"]).toBe("An ordinary replacement.");
    for (const url of [
      "/api/entries/shop-once",
      "/api/entries?project=shop",
      `/api/review/${String(itemId)}`,
      "/api/review",
      "/api/proposals",
      "/api/proposals?status=approved",
      "/api/search/entries?q=old",
      "/api/search/entries?q=never",
      "/api/search/entries?q=ordinary",
      "/api/graph?project=shop",
      "/api/graph?around=shop-once",
      "/api/tree?project=shop&by=kind",
    ]) {
      const reply = await get(w, url);
      expect(reply.status, url).toBe(200);
      absent(url, reply.body, O_WORDS);
    }
  });

  it("keeps the revision list of the entry page, with no reason for a revision that was sensitive", async () => {
    const w = learningWorld();
    wasSensitive(w);
    const page = await get<{ revisions: { revision: number; reason: string | null }[] }>(
      w,
      "/api/entries/shop-once",
    );
    expect(page.body.revisions.map((r) => r.revision)).toEqual([1, 2, 3]);
    expect(page.body.revisions.map((r) => r.reason)).toEqual([null, null, "made ordinary"]);
  });

  it("builds the why reply from named fields, with no hash of a sensitive revision", async () => {
    const w = learningWorld();
    wasSensitive(w);
    const itemId = w.withDb(
      (db) =>
        db.sqlite.prepare("SELECT id FROM review_item WHERE entry_id = 'shop-once'").get()?.["id"],
    );
    const detail = await get<{
      why: {
        revisions: Record<string, unknown>[];
        audit: { detail: string }[];
        marks: { reason: string }[];
        proposals: { decisionReason: string | null }[];
      };
    }>(w, `/api/review/${String(itemId)}`);
    expect(detail.status).toBe(200);
    const revisions = detail.body.why.revisions;
    expect(revisions.map((r) => r["revision"])).toEqual([1, 2, 3]);
    for (const r of revisions.slice(0, 2)) {
      expect(r["text"]).toBe("");
      expect(r["reason"]).toBeNull();
      expect(r["contentHash"]).toBe("");
    }
    // The revision that is ordinary keeps its own words.
    expect(revisions[2]).toMatchObject({
      text: "An ordinary replacement.",
      reason: "made ordinary",
    });
    expect(String(revisions[2]?.["contentHash"])).toMatch(/^[0-9a-f]{64}$/);
    for (const a of detail.body.why.audit) expect(a.detail).toBe("{}");
    for (const m of detail.body.why.marks) expect(m.reason).toBe("");
  });

  it("leaves the history of an entry that was never sensitive as it was", async () => {
    const w = learningWorld();
    w.withDb((db) => {
      reviseEntry(db, "shop-ledger", 1, { text: "The ledger is kept in rows." }, "tidied");
    });
    const page = await get<{ revisions: { revision: number; reason: string | null }[] }>(
      w,
      "/api/entries/shop-ledger",
    );
    expect(page.body.revisions.map((r) => r.reason)).toEqual([null, "tidied"]);
    const mark = w.service.markEntry({
      cwd: w.shop,
      hostSession: w.mcp("marker2"),
      entryId: "shop-ledger",
      kind: "harmful",
      severity: 2,
      reason: "It was stale.",
    });
    if (mark.outcome === "refused" || mark.reviewItemId === null) throw new Error("no item");
    const detail = await get<{
      why: { revisions: { text: string; contentHash: string }[]; marks: { reason: string }[] };
    }>(w, `/api/review/${String(mark.reviewItemId)}`);
    expect(detail.body.why.revisions.map((r) => r.text)).toEqual([
      "The ledger is kept as append-only rows, one per posting.",
      "The ledger is kept in rows.",
    ]);
    expect(detail.body.why.revisions.every((r) => /^[0-9a-f]{64}$/.test(r.contentHash))).toBe(true);
    expect(detail.body.why.marks.map((m) => m.reason)).toEqual(["It was stale."]);
  });
});

// --- A3: the graph -----------------------------------------------------------------------------

describe("the graph and a sensitive entry", () => {
  it("draws no evidence edge from it, resolved or not, and marks its node", async () => {
    const w = world();
    const doc = w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop }).artifact.id;
    withStore(w.brain, (db) => {
      const ev = db.sqlite.prepare(
        "INSERT INTO evidence_reference (entry_id, kind, pointer, created_at) VALUES (?, ?, ?, ?)",
      );
      ev.run("shop-secret", "artifact", doc, "2026-01-01T00:00:00Z");
      ev.run("shop-secret", "entry", "shop-cents", "2026-01-01T00:00:00Z");
      ev.run("shop-cents", "artifact", doc, "2026-01-01T00:00:00Z");
    });
    for (const q of ["project=shop", "around=shop-secret", "around=entry:shop-secret&depth=2"]) {
      const { status, body } = await get<GraphReply>(w.brain, `/api/graph?${q}`);
      expect(status, q).toBe(200);
      expect(
        body.edges.filter((e) => e.from === "entry:shop-secret" && e.kind === "evidence"),
        q,
      ).toEqual([]);
    }
    const shop = (await get<GraphReply>(w.brain, "/api/graph?project=shop")).body;
    // The ordinary entry keeps its resolved evidence edge.
    expect(shop.edges).toContainEqual({
      from: "entry:shop-cents",
      to: `document:${doc}`,
      kind: "evidence",
    });
    const secret = shop.nodes.find((n) => n.id === "entry:shop-secret");
    expect(secret).toMatchObject({
      sensitive: true,
      label: "sensitive entry",
      sub: "sensitive entry",
    });
    expect(secret).not.toHaveProperty("entryType");
    expect(secret).not.toHaveProperty("state");
    const plain = shop.nodes.find((n) => n.id === "entry:shop-cents");
    expect(plain).toMatchObject({
      entryType: "constraint",
      state: "active",
      sub: "constraint, active",
    });
    expect(plain).not.toHaveProperty("sensitive");
    // Other node kinds carry neither.
    const project = shop.nodes.find((n) => n.id === "project:shop");
    expect(project).not.toHaveProperty("entryType");
  });
});
