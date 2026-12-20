import { afterEach, describe, expect, it } from "vitest";
import type { MarkResult } from "../src/domain/learning.js";
import { createEntry } from "../src/storage/store.js";
import { openDispute } from "../src/memory/records.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";
import { closeServers, get } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

const SECRET = "marmalade-in-the-vault";

function counts(w: LearningWorld): Record<string, number> {
  return w.withDb((db) => {
    const tables = db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => String(r["name"]));
    const found: Record<string, number> = {};
    for (const t of tables) {
      // Virtual-table shadow tables are covered by their parents.
      try {
        found[t] = Number(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get()?.["n"]);
      } catch {
        // not countable
      }
    }
    return found;
  });
}

function secretProposal(w: LearningWorld): number {
  const result = w.service.submitProposal({
    cwd: w.shop,
    hostSession: w.mcp("proposer"),
    input: {
      kind: "new-entry",
      sourceClass: "stated",
      reason: `about ${SECRET}`,
      entry: {
        type: "fact",
        text: `The code is ${SECRET}.`,
        triggers: ["vault code"],
        sensitive: true,
      },
    },
  });
  return queuedId(result);
}

function mark(w: LearningWorld): number {
  const r: MarkResult = w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp("marker"),
    entryId: "shop-deploy",
    kind: "harmful",
    severity: 2,
    reason: "Following it broke the build.",
  });
  if (r.outcome === "refused" || r.reviewItemId === null) throw new Error("no item");
  return r.reviewItemId;
}

interface QueueItem {
  id: number;
  headline: string;
  sensitive: boolean;
  proposal: { payload: { entry?: { text: string } } } | null;
}

describe("the review routes", () => {
  it("list the queue, filtered by project and kind", async () => {
    const w = learningWorld();
    const id = queuedId(w.propose("A fact about gaskets."));
    mark(w);
    const all = await get<{ rows: QueueItem[] }>(w, "/api/review");
    expect(all.status).toBe(200);
    expect(all.body.rows.length).toBe(2);
    const marks = await get<{ rows: QueueItem[] }>(w, "/api/review?kind=mark");
    expect(marks.body.rows.length).toBe(1);
    const shop = await get<{ rows: QueueItem[] }>(w, "/api/review?project=shop");
    expect(shop.body.rows.some((i) => i.proposal !== null)).toBe(true);
    expect((await get(w, "/api/review?project=nowhere")).status).toBe(404);
    expect((await get(w, "/api/review?kind=bogus")).status).toBe(400);
    expect(all.body.rows.find((i) => i.proposal !== null)?.proposal?.payload.entry?.text).toBe(
      "A fact about gaskets.",
    );
    expect(id).toBeGreaterThan(0);
  });

  it("never carry the words of a sensitive proposal", async () => {
    const w = learningWorld();
    const proposalId = secretProposal(w);
    const queue = await get<{ rows: QueueItem[] }>(w, "/api/review");
    const item = queue.body.rows.find((i) => i.proposal !== null);
    expect(item?.sensitive).toBe(true);
    expect(JSON.stringify(queue.body)).not.toContain(SECRET);
    const items = queue.body.rows.map((i) => i.id);
    for (const id of items) {
      const page = await get(w, `/api/review/${String(id)}`);
      expect(page.status).toBe(200);
      expect(JSON.stringify(page.body)).not.toContain(SECRET);
    }
    expect(proposalId).toBeGreaterThan(0);
  });

  it("one item comes with its why report and proposal", async () => {
    const w = learningWorld();
    const proposalId = queuedId(w.propose("A fact about washers."));
    const queue = await get<{ rows: QueueItem[] }>(w, "/api/review");
    const itemId = queue.body.rows[0]?.id ?? 0;
    const page = await get<{
      item: { id: number; proposalId: number };
      why: { kind: string; subject: string };
      proposal: { id: number };
    }>(w, `/api/review/${String(itemId)}`);
    expect(page.status).toBe(200);
    expect(page.body.item.proposalId).toBe(proposalId);
    expect(page.body.why).toMatchObject({ kind: "proposal", subject: `p${String(proposalId)}` });
    expect(page.body.proposal.id).toBe(proposalId);
    expect((await get(w, "/api/review/99999")).status).toBe(404);
    expect((await get(w, "/api/review/abc")).status).toBe(400);
  });

  it("list open disputes and the findings on the board", async () => {
    const w = learningWorld();
    w.service.openDispute({ first: "shop-deploy", second: "shop-ledger" });
    const disputes = await get<{ rows: { a: { id: string }; b: { id: string } }[] }>(
      w,
      "/api/disputes",
    );
    expect(disputes.body.rows).toHaveLength(1);
    expect([disputes.body.rows[0]?.a.id, disputes.body.rows[0]?.b.id].sort()).toEqual([
      "shop-deploy",
      "shop-ledger",
    ]);
    expect((await get<{ rows: unknown[] }>(w, "/api/disputes?project=depot")).body.rows).toEqual(
      [],
    );
    expect(
      (await get<{ rows: unknown[] }>(w, "/api/disputes?project=shop")).body.rows,
    ).toHaveLength(1);
    expect((await get(w, "/api/disputes?project=nowhere")).status).toBe(404);

    queuedId(
      w.propose("The export crashes on an empty table.", {
        session: "poster",
        sourceClass: "observed",
        triggers: ["export crash"],
      }),
    );
    // The test world's clock is fixed in the past; the server's is the real one.
    w.withDb((db) =>
      db.sqlite.prepare("UPDATE proposal SET created_at = ?").run(new Date().toISOString()),
    );
    const found = await get<{ rows: { text: string; projectId: string }[] }>(
      w,
      "/api/findings?project=shop",
    );
    expect(found.body.rows).toMatchObject([
      { text: "The export crashes on an empty table.", projectId: "shop" },
    ]);
    expect((await get<{ rows: unknown[] }>(w, "/api/findings?project=depot")).body.rows).toEqual(
      [],
    );
  });

  it("leave every table's row count as it was", async () => {
    const w = learningWorld();
    queuedId(w.propose("A fact about gaskets."));
    secretProposal(w);
    const itemId = mark(w);
    w.service.openDispute({ first: "shop-deploy", second: "shop-ledger" });
    // One call first, so the connection set-up the server does once is not counted.
    await get(w, "/api/status");
    const before = counts(w);
    for (const url of [
      "/api/review",
      "/api/review?project=shop&kind=discovery",
      `/api/review/${String(itemId)}`,
      "/api/disputes",
      "/api/findings",
      "/api/changes/preview?action=approve&target=1",
      "/api/changes/preview?action=archive&target=shop-deploy",
      `/api/changes/preview?action=close&target=${String(itemId)}&outcome=restored`,
    ]) {
      expect((await get(w, url)).status).toBe(200);
    }
    expect(counts(w)).toEqual(before);
  });

  it("page the queue, the disputes and the findings 50 at a time", async () => {
    const w = learningWorld();
    for (let i = 0; i < 52; i += 1) {
      queuedId(
        w.propose(`Finding number ${String(i)} about gasket ${String(i * 7)}.`, {
          session: `poster${String(i)}`,
          sourceClass: "observed",
          triggers: [`gasket ${String(i)}`],
        }),
      );
    }
    w.withDb((db) => {
      for (let i = 0; i < 52; i += 1) {
        for (const id of [`pa${String(i)}`, `pb${String(i)}`]) {
          createEntry(db, {
            id,
            scope: "project",
            scopeKey: "shop",
            type: "fact",
            text: `Entry ${id}.`,
            triggers: [`trigger ${id}`],
            stability: "decision",
          });
        }
        openDispute(db, `pa${String(i)}`, `pb${String(i)}`);
      }
      db.sqlite.prepare("UPDATE proposal SET created_at = ?").run(new Date().toISOString());
    });
    interface Paged {
      rows: unknown[];
      page: number;
      pages: number;
      total: number;
    }
    for (const base of ["/api/review", "/api/disputes", "/api/findings"]) {
      const first = await get<Paged>(w, base);
      expect(first.status).toBe(200);
      expect(first.body.rows).toHaveLength(50);
      expect(first.body).toMatchObject({ page: 1 });
      expect(first.body.total).toBeGreaterThanOrEqual(50);
      if (base !== "/api/findings") {
        expect(first.body.pages).toBe(2);
        const second = await get<Paged>(w, `${base}?page=2`);
        expect(second.body.rows.length).toBe(first.body.total - 50);
      }
    }
  });

  it("blanks a rejection's reason and a verification on a sensitive proposal", async () => {
    const w = learningWorld();
    const id = secretProposal(w);
    const rejected = w.service.ownerDecide({ id, action: "reject", reason: "quoted-marker-one" });
    expect(rejected.outcome).not.toBe("refused");
    const queue = await get<{ rows: QueueItem[] }>(w, "/api/review");
    const itemId = w.withDb(
      (db) => db.sqlite.prepare("SELECT id FROM review_item WHERE proposal_id = ?").get(id)?.["id"],
    );
    const page = await get(w, `/api/review/${String(itemId)}`);
    expect(page.status).toBe(200);
    expect(JSON.stringify(page.body)).not.toContain("quoted-marker-one");
    expect(JSON.stringify(queue.body)).not.toContain("quoted-marker-one");
  });
});
