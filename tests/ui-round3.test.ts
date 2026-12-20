import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createEntry, getEntry } from "../src/storage/store.js";
import { sha256 } from "../src/safety/hash.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";
import { authed, call, closeServers, get, sessionOf, withStore, world } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

// --- 1: a revoke reaches a request already in flight ---------------------------------------------

describe("revoking while a request is on its way", () => {
  it("a change whose body arrives after the revoke is a 401 and writes nothing", async () => {
    const w = world();
    const { ui, secret } = await sessionOf(w.brain);
    const shown = await call(
      ui.port,
      "GET",
      "/api/changes/preview?action=archive&target=shop-cents",
      { headers: authed(ui, secret) },
    );
    const hash = (shown.body as { shownHash: string }).shownHash;
    expect(hash).not.toBe("");
    const audits = () =>
      withStore(w.brain, (db) =>
        Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_event").get()?.["n"]),
      );
    const before = audits();
    const payload = JSON.stringify({
      action: "archive",
      target: "shop-cents",
      args: {},
      shownHash: hash,
    });
    const reply = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: ui.port,
          method: "POST",
          path: "/api/changes",
          headers: { ...authed(ui, secret), "content-length": String(Buffer.byteLength(payload)) },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
          });
        },
      );
      req.on("error", reject);
      // The headers go first; the owner types r; then the body arrives.
      req.flushHeaders();
      setTimeout(() => {
        ui.revoke();
        req.end(payload);
      }, 150);
    });
    expect([reply.status, JSON.parse(reply.body)]).toEqual([401, { error: "no-secret" }]);
    expect(audits()).toBe(before);
    expect(withStore(w.brain, (db) => getEntry(db, "shop-cents")?.state)).toBe("active");
  });

  it("the same request, not revoked, makes the change", async () => {
    const w = world();
    const { ui, secret } = await sessionOf(w.brain);
    const shown = await call(
      ui.port,
      "GET",
      "/api/changes/preview?action=archive&target=shop-cents",
      { headers: authed(ui, secret) },
    );
    const reply = await call(ui.port, "POST", "/api/changes", {
      headers: authed(ui, secret),
      body: {
        action: "archive",
        target: "shop-cents",
        args: {},
        shownHash: (shown.body as { shownHash: string }).shownHash,
      },
    });
    expect(reply.status).toBe(200);
    expect(withStore(w.brain, (db) => getEntry(db, "shop-cents")?.state)).not.toBe("active");
  });
});

// --- 3: a blind patch says only what it changes ---------------------------------------------------

function sensitiveTarget(w: LearningWorld): void {
  w.withDb((db) => {
    createEntry(db, {
      id: "shop-target",
      type: "fact",
      scope: "project",
      scopeKey: "shop",
      text: "A target held back.",
      triggers: ["target phrase"],
      stability: "decision",
      sensitive: true,
    });
  });
}

describe("the confirm text of a sensitive patch that changes no words", () => {
  it("has no New text and no Triggers line for approve, reject, undo and verify", async () => {
    const w = learningWorld();
    sensitiveTarget(w);
    const propose = (name: string, patch: Record<string, unknown>) =>
      queuedId(
        w.service.submitProposal({
          cwd: w.shop,
          hostSession: w.mcp(name),
          input: {
            kind: "revision",
            entryId: "shop-target",
            expectedRevision: 1,
            sourceClass: "stated",
            reason: "only a flag",
            patch,
          },
        }),
      );
    const open = propose("a", { critical: true });
    const rejected = propose("b", { critical: true, sensitive: true });
    w.service.ownerDecide({ id: rejected, action: "reject" });
    const urls = [
      `/api/changes/preview?action=approve&target=${String(open)}`,
      `/api/changes/preview?action=reject&target=${String(open)}`,
      `/api/changes/preview?action=undo&target=${String(rejected)}`,
      `/api/changes/preview?action=verify&target=${String(open)}&evidenceKind=file&evidencePointer=c.txt`,
    ];
    for (const url of urls) {
      const reply = await get<{ shown: string }>(w, url);
      expect(reply.status, url).toBe(200);
      expect(reply.body.shown, url).not.toMatch(/New text/);
      expect(reply.body.shown, url).not.toMatch(/Triggers/);
      expect(reply.body.shown, url).toMatch(/critical/i);
    }
  });
});

// --- 4: the replies of every change on a sensitive entry -------------------------------------------

describe("a change to a sensitive entry", () => {
  it("replies with none of its words, for each action the page can make", async () => {
    const w = learningWorld();
    const MARK = "round3-secret-words";
    w.withDb((db) => {
      createEntry(db, {
        id: "shop-vault",
        type: "fact",
        scope: "project",
        scopeKey: "shop",
        text: `Holds ${MARK}.`,
        triggers: ["vault phrase"],
        stability: "decision",
        sensitive: true,
      });
    });
    const { ui, secret } = await sessionOf(w);
    const act = async (action: string, target: string, args: Record<string, unknown> = {}) => {
      const q = new URLSearchParams({ action, target });
      for (const [k, v] of Object.entries(args)) q.set(k, String(v));
      const shown = await call(ui.port, "GET", `/api/changes/preview?${q.toString()}`, {
        headers: authed(ui, secret),
      });
      expect(shown.status, `${action} preview`).toBe(200);
      const preview = shown.body as { shown: string; shownHash: string; sensitive: boolean };
      let hash = preview.shownHash;
      if (hash === "") {
        // The entry's reveal, whatever the change names (a review item is about this entry).
        const revealed = await call(ui.port, "POST", "/api/entries/shop-vault/reveal", {
          headers: authed(ui, secret),
          body: {},
        });
        expect(revealed.status, `${action} reveal`).toBe(200);
        hash = sha256(`${preview.shown}\n${(revealed.body as { shownHash: string }).shownHash}`);
      }
      const reply = await call(ui.port, "POST", "/api/changes", {
        headers: authed(ui, secret),
        body: { action, target, args, shownHash: hash },
      });
      expect(reply.status, `${action}: ${JSON.stringify(reply.body)}`).toBe(200);
      expect(JSON.stringify(reply.body), action).not.toContain(MARK);
      expect(JSON.stringify(preview), `${action} preview`).not.toContain(MARK);
      return reply.body as Record<string, unknown>;
    };
    expect(
      (await act("mark", "shop-vault", { kind: "helpful", reason: "useful" }))["outcome"],
    ).toBeDefined();
    expect((await act("confirm", "shop-vault"))["outcome"]).toBe("recorded");
    expect((await act("contradict", "shop-vault"))["outcome"]).toBe("recorded");
    // A harmful mark by a session raises a review item the owner closes.
    const harm = w.service.markEntry({
      cwd: w.shop,
      hostSession: w.mcp("harm"),
      entryId: "shop-vault",
      kind: "harmful",
      severity: 2,
      reason: "Following it broke things.",
    });
    if (harm.outcome === "refused" || harm.reviewItemId === null) throw new Error("no item");
    expect(await act("close", String(harm.reviewItemId), { outcome: "restored" })).toMatchObject({
      closed: harm.reviewItemId,
    });
    expect(await act("archive", "shop-vault")).toHaveProperty("entryId", "shop-vault");
    expect(await act("reinstate", "shop-vault")).toHaveProperty("entryId", "shop-vault");
  });
});
