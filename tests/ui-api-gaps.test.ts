import { afterEach, describe, expect, it } from "vitest";
import type { MarkResult } from "../src/domain/learning.js";
import { openDispute } from "../src/memory/records.js";
import { createEntry } from "../src/storage/store.js";
import { withRefusalNote } from "../src/ui/changes.js";
import type {
  ChangeReply,
  DisputeRow,
  EntryPage,
  FindingRow,
  PreviewReply,
  ProposalRow,
  ReviewDetailReply,
  ReviewListRow,
} from "../src/ui/types.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";
import { authed, call, closeServers, get, sessionOf, type Page } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

const SECRET = "marmalade-in-the-vault";

async function preview(
  w: LearningWorld,
  action: string,
  target: string,
  args = "",
): Promise<PreviewReply> {
  const reply = await get<PreviewReply>(
    w,
    `/api/changes/preview?action=${action}&target=${encodeURIComponent(target)}${args}`,
  );
  expect(reply.status).toBe(200);
  return reply.body;
}

async function post(w: LearningWorld, body: unknown) {
  const { ui, secret } = await sessionOf(w);
  return call(ui.port, "POST", "/api/changes", { headers: authed(ui, secret), body });
}

/** Preview, then confirm with the hash the preview gave. */
async function change(
  w: LearningWorld,
  action: string,
  target: string,
  args: Record<string, unknown> = {},
) {
  const q = Object.entries(args)
    .map(([k, v]) => `&${k}=${encodeURIComponent(String(v))}`)
    .join("");
  const shown = await preview(w, action, target, q);
  return post(w, { action, target, args, shownHash: shown.shownHash });
}

function harmItem(w: LearningWorld, entryId = "shop-deploy"): number {
  const result: MarkResult = w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp("marker"),
    entryId,
    kind: "harmful",
    severity: 2,
    reason: "Following it broke the build.",
  });
  if (result.outcome === "refused" || result.reviewItemId === null) throw new Error("no item");
  return result.reviewItemId;
}

function counts(w: LearningWorld): Record<string, number> {
  return w.withDb((db) => {
    const found: Record<string, number> = {};
    for (const r of db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()) {
      try {
        found[String(r["name"])] = Number(
          db.sqlite.prepare(`SELECT COUNT(*) AS n FROM "${String(r["name"])}"`).get()?.["n"],
        );
      } catch {
        // virtual table shadow
      }
    }
    return found;
  });
}

function addEntry(
  w: LearningWorld,
  id: string,
  extra: { sensitive?: boolean; stability?: "bedrock" | "decision" } = {},
) {
  w.withDb((db) =>
    createEntry(db, {
      id,
      scope: "project",
      scopeKey: "shop",
      type: "fact",
      text: extra.sensitive === true ? `The code is ${SECRET}.` : `Plain fact ${id}.`,
      triggers: [`trigger ${id}`],
      stability: extra.stability ?? "decision",
      ...(extra.sensitive === true ? { sensitive: true } : {}),
    }),
  );
}

describe("gap 1: close outcomes", () => {
  it("accept exactly what the owner method accepts; others are 400", async () => {
    const w = learningWorld();
    const id = String(harmItem(w));
    for (const outcome of ["approved", "withdrawn", "bogus"]) {
      const shown = await get(
        w,
        `/api/changes/preview?action=close&target=${id}&outcome=${outcome}`,
      );
      expect(shown.status).toBe(400);
      const reply = await post(w, {
        action: "close",
        target: id,
        args: { outcome },
        shownHash: "x",
      });
      expect(reply.status).toBe(400);
      expect(reply.body).toEqual({ error: "bad-request" });
    }
    for (const outcome of ["confirmed", "rejected", "restored", "retired"]) {
      expect(
        (await get(w, `/api/changes/preview?action=close&target=${id}&outcome=${outcome}`)).status,
      ).toBe(200);
    }
    const done = await change(w, "close", id, { outcome: "restored" });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ closed: Number(id), outcome: "restored" });
  });

  it("close on a proposal-backed item is a known 422 with a note", async () => {
    const w = learningWorld();
    queuedId(w.propose("A fact about gaskets."));
    const item = (await get<Page<ReviewListRow>>(w, "/api/review")).body.rows.find(
      (r) => r.proposalId !== null,
    );
    const reply = await change(w, "close", String(item?.id), { outcome: "restored" });
    expect(reply.status).toBe(422);
    const body = reply.body as { error: string; note: string };
    expect(body.error).toBe("refused");
    expect(body.note).toContain("waits on a proposal");
  });
});

describe("gap 2: refusals in two shapes", () => {
  it("a refusal the owner method returns is 200 with outcome refused and a note", async () => {
    const w = learningWorld();
    w.service.archiveEntry({ id: "depot-pallets" });
    const reply = await change(w, "mark", "depot-pallets", { kind: "helpful" });
    expect(reply.status).toBe(200);
    const body = reply.body as ChangeReply;
    expect(body).toMatchObject({ outcome: "refused" });
    expect((body as { note: string }).note.length).toBeGreaterThan(0);
  });

  it("a refusal the owner method throws is 422 with error refused and a note", async () => {
    const w = learningWorld();
    w.service.archiveEntry({ id: "depot-pallets" });
    const reply = await change(w, "archive", "depot-pallets");
    expect(reply.status).toBe(422);
    const body = reply.body as { error: string; note: string };
    expect(body.error).toBe("refused");
    expect(body.note.length).toBeGreaterThan(0);
  });

  it("a refused 200 never has an empty note", () => {
    expect(withRefusalNote({ outcome: "refused", note: "" })).toMatchObject({ outcome: "refused" });
    expect((withRefusalNote({ outcome: "refused", note: "" }) as { note: string }).note).not.toBe(
      "",
    );
    expect((withRefusalNote({ outcome: "refused" }) as unknown as { note: string }).note).not.toBe(
      "",
    );
    expect(withRefusalNote({ outcome: "refused", note: "Nope." })).toEqual({
      outcome: "refused",
      note: "Nope.",
    });
    const done = { entryId: "a", closedItems: 0, blocked: false };
    expect(withRefusalNote(done)).toBe(done);
  });
});

describe("gap 3: sensitivity without reading labels", () => {
  it("a dispute row says which side is sensitive and whether the UI can settle it", async () => {
    const w = learningWorld();
    addEntry(w, "shop-secret", { sensitive: true });
    addEntry(w, "shop-plain");
    w.withDb((db) => {
      openDispute(db, "shop-secret", "shop-plain");
      openDispute(db, "shop-deploy", "shop-ledger");
    });
    const rows = (await get<Page<DisputeRow>>(w, "/api/disputes")).body.rows;
    expect(rows).toHaveLength(2);
    const mixed = rows.find((r) => r.a.id === "shop-secret" || r.b.id === "shop-secret");
    const plain = rows.find((r) => r.a.id === "shop-deploy" || r.b.id === "shop-deploy");
    expect(mixed?.terminalOnly).toBe(true);
    expect(plain?.terminalOnly).toBe(false);
    const side = mixed?.a.id === "shop-secret" ? mixed.a : mixed?.b;
    const other = mixed?.a.id === "shop-secret" ? mixed.b : mixed?.a;
    expect(side?.sensitive).toBe(true);
    expect(other?.sensitive).toBe(false);
    expect(plain?.a.sensitive).toBe(false);
    expect(plain?.b.sensitive).toBe(false);
    expect(side?.label).toBe("sensitive entry");
    expect(JSON.stringify(rows)).not.toContain(SECRET);
  });

  it("a Ref to a sensitive entry carries sensitive: true, and others do not", async () => {
    const w = learningWorld();
    addEntry(w, "shop-secret", { sensitive: true });
    addEntry(w, "shop-plain");
    w.withDb((db) => openDispute(db, "shop-secret", "shop-plain"));
    const page = (await get<EntryPage>(w, "/api/entries/shop-plain")).body;
    expect(page.disputes).toHaveLength(1);
    expect(page.disputes[0]?.sensitive).toBe(true);
    const secretPage = (await get<EntryPage>(w, "/api/entries/shop-secret")).body;
    expect(secretPage.disputes[0]).not.toHaveProperty("sensitive");
  });
});

describe("gap 4: the reply types match what is sent", () => {
  it("review list row, detail, dispute, finding and preview carry the typed fields", async () => {
    const w = learningWorld();
    const itemId = harmItem(w);
    queuedId(w.propose("A fact about gaskets."));
    w.service.openDispute({ first: "shop-deploy", second: "shop-ledger" });
    const list = (await get<Page<ReviewListRow>>(w, "/api/review")).body.rows;
    const row: ReviewListRow | undefined = list.find((r) => r.id === itemId);
    expect(Object.keys(row ?? {}).sort()).toEqual(
      expect.arrayContaining([
        "id",
        "kind",
        "reason",
        "state",
        "escalation",
        "projectId",
        "entryId",
        "proposalId",
        "feedbackId",
        "headline",
        "blocks",
        "assessments",
        "createdAt",
        "proposal",
        "sensitive",
      ]),
    );
    const detail = (await get<ReviewDetailReply>(w, `/api/review/${String(itemId)}`)).body;
    expect(Object.keys(detail).sort()).toEqual(["allowed", "item", "proposal", "why"]);
    expect(Object.keys(detail.item).sort()).toEqual(
      [
        "assessments",
        "blocks",
        "createdAt",
        "entryId",
        "escalation",
        "feedbackId",
        "headline",
        "id",
        "kind",
        "projectId",
        "proposalId",
        "reason",
        "sensitive",
        "state",
      ].sort(),
    );
    const finding: FindingRow | undefined = (await get<Page<FindingRow>>(w, "/api/findings")).body
      .rows[0];
    expect(finding === undefined || typeof finding.proposalId === "number").toBe(true);
    const shown = await preview(w, "archive", "shop-deploy");
    expect(Object.keys(shown).sort()).toEqual(["sensitive", "shown", "shownHash", "warning"]);
  });
});

describe("gap 5: canUndo", () => {
  it("is true exactly when the undo would be accepted now", async () => {
    const w = learningWorld();
    const open = queuedId(w.propose("Open fact one about gaskets.", { triggers: ["gasket one"] }));
    const approved = queuedId(
      w.propose("Approved fact two about seals.", { triggers: ["seal two"] }),
    );
    const undone = queuedId(
      w.propose("Undone fact three about pipes.", { triggers: ["pipe three"] }),
    );
    const moved = queuedId(w.propose("Moved fact four about taps.", { triggers: ["tap four"] }));
    const blocked = queuedId(
      w.propose("Blocked fact five about hinges.", { triggers: ["hinge five"] }),
    );
    const unblocked = queuedId(
      w.propose("Unblocked fact six about locks.", { triggers: ["lock six"] }),
    );
    w.service.ownerDecide({ id: approved, action: "approve" });
    w.service.ownerDecide({ id: undone, action: "approve" });
    w.service.ownerUndo(undone);
    const m = w.service.ownerDecide({ id: moved, action: "approve" });
    if (m.outcome !== "approved") throw new Error("not approved");
    w.service.archiveEntry({ id: m.entry.id });
    w.service.ownerDecide({ id: blocked, action: "reject" });
    w.service.ownerDecide({ id: unblocked, action: "reject", block: false });
    const rows = (await get<Page<ProposalRow>>(w, "/api/proposals")).body.rows;
    const can = (id: number) => rows.find((r) => r.id === id)?.canUndo;
    expect(can(open)).toBe(false);
    expect(can(approved)).toBe(true);
    expect(can(undone)).toBe(false);
    expect(can(moved)).toBe(false);
    expect(can(blocked)).toBe(true);
    expect(can(unblocked)).toBe(false);
    // The answer agrees with the owner method itself.
    expect(w.service.ownerUndo(approved).outcome).toBe("undone");
    expect(w.service.ownerUndo(blocked).outcome).toBe("undone");
    expect(w.service.ownerUndo(open).outcome).toBe("refused");
    expect(w.service.ownerUndo(moved).outcome).toBe("refused");
    expect(w.service.ownerUndo(unblocked).outcome).toBe("refused");
    const after = (await get<Page<ProposalRow>>(w, "/api/proposals")).body.rows;
    expect(after.find((r) => r.id === approved)?.canUndo).toBe(false);
    expect(after.find((r) => r.id === blocked)?.canUndo).toBe(false);
  });
});

describe("canUndo: an earlier revision that is gone", () => {
  it("is false for a revision proposal whose earlier revision is missing", async () => {
    const w = learningWorld();
    const id = queuedId(w.propose("A fact to revise, about valves.", { triggers: ["valve"] }));
    const done = w.service.ownerDecide({ id, action: "approve" });
    if (done.outcome !== "approved") throw new Error("not approved");
    w.withDb((db) =>
      db.sqlite.prepare("UPDATE proposal SET kind = 'revision' WHERE id = ?").run(id),
    );
    const rows = (await get<Page<ProposalRow>>(w, "/api/proposals")).body.rows;
    expect(rows.find((r) => r.id === id)?.canUndo).toBe(false);
    expect(w.service.ownerUndo(id).outcome).toBe("refused");
  });
});

describe("every refusal helper gives a note", () => {
  it("for each refused shape", () => {
    for (const why of [undefined, "invalid", ""]) {
      const reply = withRefusalNote({
        outcome: "refused",
        ...(why === undefined ? {} : { why }),
        note: "  ",
      });
      expect((reply as unknown as { note: string }).note.trim()).not.toBe("");
    }
  });
});

describe("gap 6: allowed actions by state", () => {
  const allowedOf = async (w: LearningWorld, id: string) =>
    [...(await get<EntryPage>(w, `/api/entries/${id}`)).body.allowed].sort();

  it("an active entry", async () => {
    const w = learningWorld();
    expect(await allowedOf(w, "shop-deploy")).toEqual([
      "archive",
      "confirm",
      "contradict",
      "dispute",
      "mark",
    ]);
  });

  it("an archived or replaced entry can only come back", async () => {
    const w = learningWorld();
    w.service.archiveEntry({ id: "depot-pallets" });
    expect(await allowedOf(w, "depot-pallets")).toEqual(["reinstate"]);
    w.service.openDispute({ first: "shop-deploy", second: "shop-ledger" });
    w.service.settleDispute({ winner: "shop-deploy", loser: "shop-ledger" });
    expect(await allowedOf(w, "shop-ledger")).toEqual(["reinstate"]);
  });

  it("a disputed entry can also be settled", async () => {
    const w = learningWorld();
    w.service.openDispute({ first: "shop-deploy", second: "shop-ledger" });
    expect(await allowedOf(w, "shop-deploy")).toEqual([
      "archive",
      "confirm",
      "contradict",
      "dispute",
      "mark",
      "settle",
    ]);
  });

  it("a bedrock fact takes no confirm or contradict", async () => {
    const w = learningWorld();
    addEntry(w, "shop-bedrock", { stability: "bedrock" });
    expect(await allowedOf(w, "shop-bedrock")).toEqual(["archive", "dispute", "mark"]);
  });

  it("a sensitive entry still gets its list, and no words", async () => {
    const w = learningWorld();
    addEntry(w, "shop-secret", { sensitive: true });
    const page = (await get<EntryPage>(w, "/api/entries/shop-secret")).body;
    expect([...page.allowed].sort()).toEqual(["archive", "confirm", "contradict", "mark"]);
    expect(JSON.stringify(page)).not.toContain(SECRET);
  });

  it("agrees with terminalOnly: no settle when every dispute is with a sensitive entry", async () => {
    const w = learningWorld();
    addEntry(w, "shop-secret", { sensitive: true });
    addEntry(w, "shop-plain");
    w.withDb((db) => openDispute(db, "shop-plain", "shop-secret"));
    expect(await allowedOf(w, "shop-plain")).toEqual([
      "archive",
      "confirm",
      "contradict",
      "dispute",
      "mark",
    ]);
    const secretPage = (await get<EntryPage>(w, "/api/entries/shop-secret")).body;
    expect(secretPage.allowed).not.toContain("settle");
    // The route does refuse it: the preview carries no hash for a pair with a sensitive entry.
    const shown = await preview(w, "settle", "shop-plain", "&loser=shop-secret");
    expect(shown.shownHash).toBe("");
  });

  it("an entry with one ordinary dispute and one sensitive one still gets settle", async () => {
    const w = learningWorld();
    addEntry(w, "shop-secret", { sensitive: true });
    addEntry(w, "shop-plain");
    w.withDb((db) => {
      openDispute(db, "shop-plain", "shop-secret");
      openDispute(db, "shop-plain", "shop-ledger");
    });
    expect(await allowedOf(w, "shop-plain")).toContain("settle");
  });

  it("left out is right: bedrock confirm and a settle with no dispute are refused", async () => {
    const w = learningWorld();
    addEntry(w, "shop-bedrock", { stability: "bedrock" });
    expect((await change(w, "confirm", "shop-bedrock")).body).toMatchObject({ outcome: "refused" });
    expect((await change(w, "contradict", "shop-bedrock")).body).toMatchObject({
      outcome: "refused",
    });
    const shown = await preview(w, "settle", "shop-deploy", "&loser=shop-ledger");
    const reply = await post(w, {
      action: "settle",
      target: "shop-deploy",
      args: { loser: "shop-ledger" },
      shownHash: shown.shownHash,
    });
    expect(reply.status).toBe(404);
  });

  it("an action left out is one the owner route refuses; one let in is accepted", async () => {
    const w = learningWorld();
    w.service.archiveEntry({ id: "depot-pallets" });
    expect((await change(w, "archive", "depot-pallets")).status).toBe(422);
    expect((await change(w, "confirm", "depot-pallets")).body).toMatchObject({
      outcome: "refused",
    });
    expect((await change(w, "mark", "depot-pallets", { kind: "helpful" })).body).toMatchObject({
      outcome: "refused",
    });
    expect((await change(w, "reinstate", "depot-pallets")).status).toBe(200);
  });

  it("the review item detail lists them for the entry it shows", async () => {
    const w = learningWorld();
    const itemId = harmItem(w);
    const detail = (await get<ReviewDetailReply>(w, `/api/review/${String(itemId)}`)).body;
    expect([...(detail.allowed ?? [])].sort()).toEqual([
      "archive",
      "confirm",
      "contradict",
      "dispute",
      "mark",
    ]);
    queuedId(w.propose("A fact about gaskets."));
    const proposalItem = (await get<Page<ReviewListRow>>(w, "/api/review")).body.rows.find(
      (r) => r.proposalId !== null && r.entryId === null,
    );
    const page = (await get<ReviewDetailReply>(w, `/api/review/${String(proposalItem?.id)}`)).body;
    expect(page.allowed).toBeNull();
  });
});

describe("a closed review item", () => {
  it("is still served by /api/review/:id after the change closes it", async () => {
    const w = learningWorld();
    const itemId = harmItem(w);
    expect((await change(w, "close", String(itemId), { outcome: "restored" })).status).toBe(200);
    const again = await get<ReviewDetailReply>(w, `/api/review/${String(itemId)}`);
    expect(again.status).toBe(200);
    expect(again.body.item.state).toBe("closed");
    const queue = (await get<Page<ReviewListRow>>(w, "/api/review")).body.rows;
    expect(queue.some((r) => r.id === itemId)).toBe(false);
  });
});

describe("a closed review item, whatever closed it", () => {
  it.each(["approve", "reject"] as const)(
    "is still served after %s of its proposal",
    async (action) => {
      const w = learningWorld();
      queuedId(w.propose("A fact about gaskets."));
      const item = (await get<Page<ReviewListRow>>(w, "/api/review")).body.rows.find(
        (r) => r.proposalId !== null,
      );
      const done = await change(w, action, String(item?.proposalId));
      expect(done.status).toBe(200);
      const again = await get<ReviewDetailReply>(w, `/api/review/${String(item?.id)}`);
      expect(again.status).toBe(200);
      expect(again.body.item.state).toBe("closed");
    },
  );

  it("is still served after its entry is archived", async () => {
    const w = learningWorld();
    const itemId = harmItem(w);
    expect((await change(w, "archive", "shop-deploy")).status).toBe(200);
    const again = await get<ReviewDetailReply>(w, `/api/review/${String(itemId)}`);
    expect(again.status).toBe(200);
    expect(again.body.item.state).toBe("closed");
  });
});

describe("the routes touched here write nothing", () => {
  it("leave every table's row count as it was", async () => {
    const w = learningWorld();
    const itemId = harmItem(w);
    const approved = queuedId(w.propose("Approved fact about seals.", { triggers: ["seal"] }));
    w.service.ownerDecide({ id: approved, action: "approve" });
    addEntry(w, "shop-secret", { sensitive: true });
    w.service.openDispute({ first: "shop-deploy", second: "shop-ledger" });
    await get(w, "/api/status");
    const before = counts(w);
    for (const url of [
      "/api/proposals",
      "/api/proposals?status=approved",
      "/api/entries/shop-deploy",
      "/api/entries/shop-secret",
      "/api/disputes",
      `/api/review/${String(itemId)}`,
      "/api/review",
      "/api/findings",
      `/api/changes/preview?action=close&target=${String(itemId)}&outcome=restored`,
    ]) {
      expect((await get(w, url)).status).toBe(200);
    }
    expect(counts(w)).toEqual(before);
  });
});
