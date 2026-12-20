import { afterEach, describe, expect, it } from "vitest";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";
import { authed, call, closeServers, get, sessionOf, type Page } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

const WORDS = "marmalade-words";
const TRIGGER = "marmalade-trigger";
const REASON = "marmalade-reason";

interface ProposalRow {
  id: number;
  kind: string;
  entryKind: string | null;
  status: string;
  sensitive: boolean;
  private: boolean;
  text: string | null;
  target: { id: string; kind: string; label: string } | null;
  session: { id: string; kind: string; label: string } | null;
  host: string | null;
  projectId: string | null;
  createdAt: string;
  decidedAt: string | null;
  undone: boolean;
}
interface Counts {
  open: number;
  approved: number;
  rejected: number;
  withdrawn: number;
}
type Listed = Page<ProposalRow> & { counts: Counts };

function sensitiveProposal(w: LearningWorld): number {
  return queuedId(
    w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("secretive"),
      input: {
        kind: "new-entry",
        sourceClass: "stated",
        reason: `because ${REASON}`,
        entry: {
          type: "fact",
          text: `The code is ${WORDS}.`,
          triggers: [TRIGGER],
          sensitive: true,
        },
      },
    }),
  );
}

function tableCounts(w: LearningWorld): Record<string, number> {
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

describe("GET /api/proposals", () => {
  it("pages, newest first, 50 to a page", async () => {
    const w = learningWorld();
    for (let i = 0; i < 51; i++) {
      w.advance(1000);
      queuedId(
        w.propose(`Fact number ${String(i)} about widget ${String(i * 13)}.`, {
          session: `s${String(i)}`,
          triggers: [`widget ${String(i)} alpha${String(i)}`],
        }),
      );
    }
    const first = await get<Listed>(w, "/api/proposals");
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ page: 1, pages: 2, total: 51 });
    expect(first.body.rows).toHaveLength(50);
    expect(first.body.counts).toEqual({ open: 51, approved: 0, rejected: 0, withdrawn: 0 });
    const ids = first.body.rows.map((r) => r.id);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    const second = await get<Listed>(w, "/api/proposals?page=2");
    expect(second.body.rows).toHaveLength(1);
    expect(second.body.rows[0]?.id).toBeLessThan(Math.min(...ids));
    const row = first.body.rows[0];
    expect(row).toMatchObject({
      kind: "new-entry",
      status: "open",
      sensitive: false,
      private: false,
      projectId: "shop",
      decidedAt: null,
      undone: false,
    });
    expect(row?.host).toBe("MCP");
    expect(row?.text).toContain("Fact number 50");
    expect(row?.session?.kind).toBe("session");
    expect(row?.session?.label).toContain("session");
  });

  it("filters by status; counts ignore the status filter", async () => {
    const w = learningWorld();
    const a = queuedId(w.propose("First fact about gaskets."));
    queuedId(w.propose("Second fact about washers.", { triggers: ["washer fit"] }));
    const { ui, secret } = await sessionOf(w);
    const decided = await call(
      ui.port,
      "GET",
      "/api/changes/preview?action=reject&target=" + String(a),
      {
        headers: authed(ui, secret),
      },
    );
    const hash = (decided.body as { shownHash: string }).shownHash;
    const done = await call(ui.port, "POST", "/api/changes", {
      headers: authed(ui, secret),
      body: { action: "reject", target: String(a), shownHash: hash },
    });
    expect(done.status).toBe(200);
    const rejected = await get<Listed>(w, "/api/proposals?status=rejected");
    expect(rejected.body.total).toBe(1);
    expect(rejected.body.rows[0]).toMatchObject({ id: a, status: "rejected" });
    expect(rejected.body.rows[0]?.decidedAt).not.toBeNull();
    expect(rejected.body.counts).toEqual({ open: 1, approved: 0, rejected: 1, withdrawn: 0 });
    const open = await get<Listed>(w, "/api/proposals?status=open");
    expect(open.body.total).toBe(1);
    expect(open.body.counts.rejected).toBe(1);
  });

  it("filters by project", async () => {
    const w = learningWorld();
    queuedId(w.propose("A shop fact about gaskets."));
    queuedId(w.propose("A depot fact about pallets.", { cwd: w.depot, triggers: ["pallet wrap"] }));
    const all = await get<Listed>(w, "/api/proposals");
    expect(all.body.total).toBe(2);
    const depot = await get<Listed>(w, "/api/proposals?project=depot");
    expect(depot.body.total).toBe(1);
    expect(depot.body.rows[0]?.projectId).toBe("depot");
    expect(depot.body.counts.open).toBe(1);
    expect((await get(w, "/api/proposals?project=nowhere")).status).toBe(404);
  });

  it("answers a bad status with 400 bad-request", async () => {
    const w = learningWorld();
    const reply = await get<{ error: string }>(w, "/api/proposals?status=pending");
    expect(reply.status).toBe(400);
    expect(JSON.stringify(reply.body)).toContain("bad-request");
  });

  it("never carries the words of a sensitive proposal", async () => {
    const w = learningWorld();
    const id = sensitiveProposal(w);
    const reply = await get<Listed>(w, "/api/proposals");
    const row = reply.body.rows.find((r) => r.id === id);
    expect(row).toMatchObject({ sensitive: true, text: null });
    const body = JSON.stringify(reply.body);
    for (const secret of [WORDS, TRIGGER, REASON]) expect(body).not.toContain(secret);
  });

  it("shows a proposal of a private project, marked private", async () => {
    const w = learningWorld();
    const id = queuedId(w.propose("A vault fact about locks.", { cwd: w.vault }));
    const reply = await get<Listed>(w, "/api/proposals");
    expect(reply.body.rows.find((r) => r.id === id)).toMatchObject({
      private: true,
      projectId: "vault",
    });
  });

  it("writes nothing", async () => {
    const w = learningWorld();
    sensitiveProposal(w);
    queuedId(w.propose("A plain fact about hinges."));
    const before = tableCounts(w);
    await get(w, "/api/proposals");
    await get(w, "/api/proposals?status=open&project=shop&page=2");
    await get(w, "/api/proposals?status=bogus");
    expect(tableCounts(w)).toEqual(before);
  });

  it("needs the secret", async () => {
    const w = learningWorld();
    const { ui } = await sessionOf(w);
    const reply = await call(ui.port, "GET", "/api/proposals", {
      headers: { host: `127.0.0.1:${String(ui.port)}` },
    });
    expect(reply.status).toBe(401);
  });
});

describe("GET /api/proposals, edges", () => {
  it("names the kind of entry: a new entry's, a revision's target", async () => {
    const w = learningWorld();
    const fresh = queuedId(w.propose("A decision about gaskets.", { type: "decision" }));
    const revised = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("reviser"),
        input: {
          kind: "revision",
          sourceClass: "stated",
          reason: "tidy",
          entryId: "shop-vat",
          expectedRevision: 1,
          patch: { text: "Round VAT per line, never per invoice." },
        },
      }),
    );
    const rows = (await get<Listed>(w, "/api/proposals")).body.rows;
    expect(rows.find((r) => r.id === fresh)).toMatchObject({
      kind: "new-entry",
      entryKind: "decision",
    });
    expect(rows.find((r) => r.id === revised)).toMatchObject({
      kind: "revision",
      entryKind: "constraint",
    });
  });

  it("gives text null for a proposal whose target entry is sensitive", async () => {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      projects: [],
      entries: [
        {
          id: "shop-secret",
          scope: "project",
          scopeKey: "shop",
          type: "fact",
          stability: "decision",
          sensitive: true,
          triggers: ["vault door"],
          fact: "The vault door code is marmalade.",
        },
      ],
    });
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("reviser"),
        input: {
          kind: "revision",
          sourceClass: "stated",
          reason: "tidy",
          entryId: "shop-secret",
          expectedRevision: 1,
          patch: { text: "A plainly worded replacement about doors." },
        },
      }),
    );
    const reply = await get<Listed>(w, "/api/proposals");
    const row = reply.body.rows.find((r) => r.id === id);
    expect(row).toMatchObject({ sensitive: true, text: null });
    expect(JSON.stringify(reply.body)).not.toContain("plainly worded");
  });

  it("bounds the page: never a 500", async () => {
    const w = learningWorld();
    queuedId(w.propose("A plain fact about hinges."));
    const huge = await get(w, "/api/proposals?page=99999999999999999999");
    expect(huge.status).toBe(400);
    const far = await get<Listed>(w, "/api/proposals?page=500");
    expect(far.status).toBe(200);
    expect(far.body).toMatchObject({ rows: [], total: 1, pages: 1 });
    for (const odd of ["0", "-3", "abc", ""]) {
      const reply = await get<Listed>(w, `/api/proposals?page=${odd}`);
      expect(reply.status).toBe(200);
      expect(reply.body.page).toBe(1);
    }
  });

  it("bounds the page on the other paged routes too", async () => {
    const w = learningWorld();
    for (const url of [
      "/api/entries?page=99999999999999999999",
      "/api/sessions?page=99999999999999999999",
      "/api/review?page=99999999999999999999",
      "/api/documents?page=99999999999999999999",
      "/api/search/entries?q=hinges&page=99999999999999999999",
      "/api/search/sessions?q=hinges&page=99999999999999999999",
    ]) {
      expect((await get(w, url)).status).toBe(400);
    }
  });
});
