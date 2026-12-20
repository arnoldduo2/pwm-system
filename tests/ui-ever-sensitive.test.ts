import { afterEach, describe, expect, it } from "vitest";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";
import { authed, call, closeServers, get, sessionOf } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

// An entry made sensitive by a proposal, revised while sensitive by another, and then made
// ordinary by a third, all through the proposal path. The words of the sensitive period, and of
// every proposal that touched an entry that was ever sensitive, must leave only through reveal.

const M = {
  born: "ever-born-text",
  bornTrigger: "ever-born-trigger",
  bornReason: "ever-born-reason",
  bornEvidence: "ever-born-evidence",
  revised: "ever-revised-text",
  revisedReason: "ever-revised-reason",
  openWords: "ever-open-text",
  openReason: "ever-open-reason",
  rejectedWords: "ever-rejected-text",
  blind: "ever-blind-text",
  blindReason: "ever-blind-reason",
};
const WORDS = Object.values(M);

function leaks(label: string, body: unknown): void {
  const text = JSON.stringify(body);
  for (const word of WORDS) expect(text, `${label} leaks ${word}`).not.toContain(word);
}

function submit(w: LearningWorld, name: string, input: Record<string, unknown>): number {
  return queuedId(w.service.submitProposal({ cwd: w.shop, hostSession: w.mcp(name), input }));
}

interface Story {
  readonly entry: string;
  readonly proposals: number[];
  readonly blind: number;
}

function story(w: LearningWorld): Story {
  const born = submit(w, "a", {
    kind: "new-entry",
    sourceClass: "stated",
    reason: M.bornReason,
    evidence: [{ kind: "file", pointer: M.bornEvidence }],
    entry: {
      type: "fact",
      text: `Born holding ${M.born}.`,
      triggers: [M.bornTrigger],
      sensitive: true,
    },
  });
  const approved = w.service.ownerDecide({ id: born, action: "approve" });
  if (approved.outcome !== "approved") throw new Error("not approved");
  const entry = approved.entry.id;
  // Revised while sensitive; the patch does not mention the flag.
  const revised = submit(w, "b", {
    kind: "revision",
    entryId: entry,
    expectedRevision: 1,
    sourceClass: "stated",
    reason: M.revisedReason,
    patch: { text: `Revised holding ${M.revised}.` },
  });
  const second = w.service.ownerDecide({ id: revised, action: "approve" });
  if (second.outcome !== "approved") throw new Error("revision not approved");
  // Made ordinary: a patch that names the flag.
  const ordinary = submit(w, "c", {
    kind: "revision",
    entryId: entry,
    expectedRevision: 2,
    sourceClass: "stated",
    reason: "made it ordinary",
    patch: {
      text: "Now an ordinary fact about washers.",
      triggers: ["washer fact"],
      sensitive: false,
    },
  });
  const third = w.service.ownerDecide({ id: ordinary, action: "approve" });
  if (third.outcome !== "approved") throw new Error("ordinary not approved");
  const now = w.withDb(
    (db) =>
      db.sqlite
        .prepare(
          "SELECT sensitive FROM entry_revision WHERE entry_id = ? ORDER BY revision DESC LIMIT 1",
        )
        .get(entry)?.["sensitive"],
  );
  expect(now).toBe(0);
  // Still waiting, and one turned down, both aimed at the entry that was once sensitive.
  const open = submit(w, "d", {
    kind: "revision",
    entryId: entry,
    expectedRevision: 3,
    sourceClass: "stated",
    reason: M.openReason,
    patch: { text: `Open holding ${M.openWords}.` },
  });
  const rejected = submit(w, "e", {
    kind: "revision",
    entryId: entry,
    expectedRevision: 3,
    sourceClass: "stated",
    reason: "rejected one",
    patch: { text: `Rejected holding ${M.rejectedWords}.` },
  });
  w.service.ownerDecide({ id: rejected, action: "reject" });
  const blind = submit(w, "f", {
    kind: "new-entry",
    sourceClass: "stated",
    reason: M.blindReason,
    entry: {
      type: "fact",
      text: `Blind ${M.blind}.`,
      triggers: ["ever-blind-trigger"],
      sensitive: true,
    },
  });
  return { entry, proposals: [born, revised, ordinary, open, rejected], blind };
}

describe("an entry that was ever sensitive", () => {
  it("shows the entry's current text but none of the words of the sensitive period", async () => {
    const w = learningWorld();
    const s = story(w);
    const urls = [
      "/api/proposals",
      "/api/proposals?status=open",
      "/api/proposals?status=approved",
      "/api/proposals?status=rejected",
      "/api/proposals?status=withdrawn",
      "/api/review",
      `/api/entries/${s.entry}`,
      "/api/entries?project=shop",
      "/api/search/entries?q=ever",
      "/api/search/entries?q=washers",
      "/api/tree?project=shop&by=kind",
      "/api/graph?project=shop",
      `/api/graph?around=${s.entry}`,
    ];
    for (const url of urls) {
      const reply = await get(w, url);
      expect(reply.status, url).toBe(200);
      leaks(url, reply.body);
    }
    // The previews of every change that can name a proposal, each with arguments the route accepts.
    for (const id of [...s.proposals, s.blind]) {
      for (const action of ["undo", "approve", "reject"]) {
        const url = `/api/changes/preview?action=${action}&target=${String(id)}`;
        const reply = await get<{ shown: string }>(w, url);
        expect(reply.status, url).toBe(200);
        expect(reply.body.shown, url).not.toBe("");
        leaks(url, reply.body);
      }
      const verify = `/api/changes/preview?action=verify&target=${String(id)}&evidenceKind=file&evidencePointer=checked.txt`;
      const reply = await get<{ shown: string }>(w, verify);
      expect(reply.status, verify).toBe(200);
      expect(reply.body.shown, verify).toContain("checked.txt");
      leaks(verify, reply.body);
    }
    const page = await get<{ text: string; sensitive: boolean }>(w, `/api/entries/${s.entry}`);
    expect(page.body.sensitive).toBe(false);
    expect(page.body.text).toBe("Now an ordinary fact about washers.");
  });

  it("hides every proposal that touched it, in the list and in each review item", async () => {
    const w = learningWorld();
    const s = story(w);
    const list = await get<{ rows: { id: number; sensitive: boolean; text: string }[] }>(
      w,
      "/api/proposals",
    );
    for (const id of s.proposals) {
      const row = list.body.rows.find((r) => r.id === id);
      expect(row?.sensitive, `p${String(id)}`).toBe(true);
    }
    const items = w.withDb((db) =>
      db.sqlite
        .prepare("SELECT id FROM review_item")
        .all()
        .map((r) => Number(r["id"])),
    );
    for (const id of items) {
      const detail = await get(w, `/api/review/${String(id)}`);
      expect(detail.status).toBe(200);
      leaks(`review ${String(id)}`, detail.body);
    }
  });

  it("keeps no evidence pointer on the entry page and draws no evidence edge from it", async () => {
    const w = learningWorld();
    const s = story(w);
    w.withDb((db) =>
      db.sqlite
        .prepare(
          "INSERT INTO evidence_reference (entry_id, kind, pointer, created_at) VALUES (?, 'entry', 'shop-pnpm', ?)",
        )
        .run(s.entry, "2026-01-01T00:00:00Z"),
    );
    const page = await get<{ evidence: { kind: string; pointer: string }[] }>(
      w,
      `/api/entries/${s.entry}`,
    );
    for (const e of page.body.evidence) expect(e.pointer).toBe("");
    const graph = await get<{ edges: { kind: string; from: string }[] }>(
      w,
      "/api/graph?project=shop",
    );
    expect(
      graph.body.edges.filter((e) => e.kind === "evidence" && e.from === `entry:${s.entry}`),
    ).toEqual([]);
    // An entry that was never sensitive keeps both.
    w.withDb((db) =>
      db.sqlite
        .prepare(
          "INSERT INTO evidence_reference (entry_id, kind, pointer, created_at) VALUES ('shop-pnpm', 'entry', 'shop-deploy', ?)",
        )
        .run("2026-01-01T00:00:00Z"),
    );
    const plain = await get<{ evidence: { pointer: string }[] }>(w, "/api/entries/shop-pnpm");
    expect(plain.body.evidence.map((e) => e.pointer)).toEqual(["shop-deploy"]);
  });
});

describe("approving a sensitive proposal", () => {
  async function approveReply(w: LearningWorld, id: number) {
    const { ui, secret } = await sessionOf(w);
    const shown = await call(
      ui.port,
      "GET",
      `/api/changes/preview?action=approve&target=${String(id)}`,
      { headers: authed(ui, secret) },
    );
    const hash = (shown.body as { shownHash: string }).shownHash;
    expect(hash).not.toBe("");
    return call(ui.port, "POST", "/api/changes", {
      headers: authed(ui, secret),
      body: { action: "approve", target: String(id), args: {}, shownHash: hash },
    });
  }

  it("replies with the outcome, ids and a fixed note, and none of its words", async () => {
    const w = learningWorld();
    const s = story(w);
    const reply = await approveReply(w, s.blind);
    expect(reply.status).toBe(200);
    leaks("approve reply", reply.body);
    const body = reply.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      "entryId",
      "note",
      "outcome",
      "proposalId",
      "revision",
    ]);
    expect(body["outcome"]).toBe("approved");
    expect(body["proposalId"]).toBe(s.blind);
    expect(body["revision"]).toBe(1);
  });

  it("an ordinary approval has the same shape", async () => {
    const w = learningWorld();
    const id = queuedId(w.propose("A plain fact about gaskets.", { triggers: ["gasket fact"] }));
    const reply = await approveReply(w, id);
    expect(Object.keys(reply.body as object).sort()).toEqual([
      "entryId",
      "note",
      "outcome",
      "proposalId",
      "revision",
    ]);
  });

  it("a rejection and its undo, and a mark, carry none of the words either", async () => {
    const w = learningWorld();
    const s = story(w);
    const { ui, secret } = await sessionOf(w);
    const act = async (action: string, target: string, args: Record<string, unknown>) => {
      const q = new URLSearchParams({ action, target });
      for (const [k, v] of Object.entries(args)) q.set(k, String(v));
      const shown = await call(ui.port, "GET", `/api/changes/preview?${q.toString()}`, {
        headers: authed(ui, secret),
      });
      const hash = (shown.body as { shownHash: string }).shownHash;
      return call(ui.port, "POST", "/api/changes", {
        headers: authed(ui, secret),
        body: { action, target, args, shownHash: hash },
      });
    };
    const rejected = await act("reject", String(s.blind), { reason: "no thanks" });
    expect(rejected.status).toBe(200);
    leaks("reject reply", rejected.body);
    const undone = await act("undo", String(s.blind), {});
    expect(undone.status).toBe(200);
    leaks("undo reply", undone.body);
  });
});
