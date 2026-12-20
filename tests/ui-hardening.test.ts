import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MARK_OUTCOMES as SERVER_OUTCOMES,
  OWNER_QUEUE_LIMIT,
} from "../src/service/learning-ops.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import {
  HEADERS_TIMEOUT_MS,
  KEEP_ALIVE_TIMEOUT_MS,
  MAX_CONNECTIONS,
  REQUEST_TIMEOUT_MS,
  applyServerLimits,
} from "../src/ui/server.js";
import { PageFilesMissingError, assertPageFiles } from "../src/ui/static.js";
import {
  DOCUMENT_CONTENT_LIMIT,
  FINDINGS_LIMIT,
  MARK_OUTCOMES,
  REVIEW_QUEUE_LIMIT,
  SESSION_CHECKPOINT_LIMIT,
} from "../src/ui/types.js";
import { UI_LOCK_FILENAME, UiRunningError, acquireUiLock } from "../src/ui/lock.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";
import { learningWorld, queuedId } from "./learning-world.js";
import { authed, call, closeServers, get, serve, sessionOf, world } from "./ui-helpers.js";

afterEach(async () => {
  vi.restoreAllMocks();
  await closeServers();
  cleanup();
});

// --- A5: headers ---------------------------------------------------------------------------------

const COMMON = {
  "x-content-type-options": "nosniff",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};

describe("headers on every reply", () => {
  it("the page carries form-action 'none', COOP and CORP", async () => {
    const dir = tmpDir("pb-static-");
    fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>x</title>");
    const { ui } = await serve(testBrain(), dir);
    const host = `127.0.0.1:${String(ui.port)}`;
    const page = await call(ui.port, "GET", "/", { headers: { host } });
    expect(page.status).toBe(200);
    expect(page.headers["content-security-policy"]).toContain("form-action 'none'");
    for (const [name, value] of Object.entries(COMMON))
      expect(page.headers[name], name).toBe(value);
  });

  it("an API reply, a 401 and a 404 carry them and no-store", async () => {
    const w = world();
    const { ui, secret } = await sessionOf(w.brain);
    const host = `127.0.0.1:${String(ui.port)}`;
    const replies = [
      await call(ui.port, "GET", "/api/status", { headers: authed(ui, secret) }),
      await call(ui.port, "GET", "/api/status", { headers: { host } }),
      await call(ui.port, "GET", "/api/nope", { headers: authed(ui, secret) }),
      await call(ui.port, "GET", "/api/entries/nope", { headers: authed(ui, secret) }),
      await call(ui.port, "GET", "/api/entries?sort=__proto__", { headers: authed(ui, secret) }),
    ];
    expect(replies.map((r) => r.status)).toEqual([200, 401, 404, 404, 400]);
    for (const reply of replies) {
      for (const [name, value] of Object.entries(COMMON)) {
        expect(reply.headers[name], `${String(reply.status)} ${name}`).toBe(value);
      }
      expect(reply.headers["cache-control"], String(reply.status)).toBe("no-store");
    }
  });

  it("a static 404 and a refused host carry them too", async () => {
    const dir = tmpDir("pb-static-");
    fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html>");
    const { ui } = await serve(testBrain(), dir);
    const missing = await call(ui.port, "GET", "/assets/none.js", {
      headers: { host: `127.0.0.1:${String(ui.port)}` },
    });
    const foreign = await call(ui.port, "GET", "/api/status", { headers: { host: "evil.test" } });
    expect(missing.status).toBeGreaterThanOrEqual(400);
    expect(foreign.status).toBe(403);
    for (const reply of [missing, foreign]) {
      for (const [name, value] of Object.entries(COMMON))
        expect(reply.headers[name], name).toBe(value);
    }
  });
});

// --- A6: limits ------------------------------------------------------------------------------------

describe("server limits", () => {
  it("are named constants applied to the server", () => {
    const server = http.createServer();
    applyServerLimits(server);
    expect(server.headersTimeout).toBe(HEADERS_TIMEOUT_MS);
    expect(server.requestTimeout).toBe(REQUEST_TIMEOUT_MS);
    expect(server.keepAliveTimeout).toBe(KEEP_ALIVE_TIMEOUT_MS);
    expect(server.maxConnections).toBe(MAX_CONNECTIONS);
    expect(HEADERS_TIMEOUT_MS).toBeLessThanOrEqual(REQUEST_TIMEOUT_MS);
    server.close();
  });
});

// --- B3: truncated ---------------------------------------------------------------------------------

describe("lists that were cut say so", () => {
  it("a document over 60,000 characters says its content was cut", async () => {
    const w = world();
    fs.writeFileSync(w.plan, `# Plan\n${"word ".repeat(15000)}\n`);
    const doc = w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop }).artifact.id;
    const big = await get<{ content: string; truncated: boolean }>(
      w.brain,
      `/api/documents/${doc}`,
    );
    expect(big.body.truncated).toBe(true);
    expect(big.body.content.length).toBeLessThanOrEqual(60000);
  });

  it("a short document, an empty queue and a short session say they were not", async () => {
    const w = world();
    const doc = w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop }).artifact.id;
    expect(
      (await get<{ truncated: boolean }>(w.brain, `/api/documents/${doc}`)).body.truncated,
    ).toBe(false);
    expect((await get<{ truncated: boolean }>(w.brain, "/api/review")).body.truncated).toBe(false);
    expect((await get<{ truncated: boolean }>(w.brain, "/api/findings")).body.truncated).toBe(
      false,
    );
    const id = w.open("a", w.shop);
    expect((await get<{ truncated: boolean }>(w.brain, `/api/sessions/${id}`)).body.truncated).toBe(
      false,
    );
  });

  it("the review queue is cut at the service's limit, which the reply is told about", () => {
    expect(OWNER_QUEUE_LIMIT).toBe(200);
    expect(REVIEW_QUEUE_LIMIT).toBe(OWNER_QUEUE_LIMIT);
    expect([DOCUMENT_CONTENT_LIMIT, SESSION_CHECKPOINT_LIMIT, FINDINGS_LIMIT]).toEqual([
      60000, 1000, 50,
    ]);
  });

  it("findings are cut at 50 and say so", async () => {
    const w = learningWorld();
    for (let i = 0; i < 52; i += 1) {
      w.propose(`Finding number ${String(i)} about gaskets.`, {
        triggers: [`gasket ${String(i)}`],
        session: `p${String(i)}`,
        sourceClass: "observed",
      });
    }
    // The test world's clock is fixed in the past; the server's is the real one.
    w.withDb((db) =>
      db.sqlite.prepare("UPDATE proposal SET created_at = ?").run(new Date().toISOString()),
    );
    const reply = await get<{ rows: unknown[]; truncated: boolean }>(
      w,
      "/api/findings?project=shop",
    );
    expect(reply.body.rows.length).toBe(50);
    expect(reply.body.truncated).toBe(true);
  });

  it("a session with more than 1000 checkpoints lists 1000 and says so", async () => {
    const w = world();
    const id = w.open("a", w.shop);
    w.brain.service.reportCheckpoint({ cwd: w.shop, session: id, kind: "start", summary: "go" });
    withRows(w.brain.storeDir, id, 1001);
    const reply = await get<{ checkpoints: unknown[]; truncated: boolean }>(
      w.brain,
      `/api/sessions/${id}`,
    );
    expect(reply.body.checkpoints.length).toBe(1000);
    expect(reply.body.truncated).toBe(true);
  });
});

/** Copies the session's first checkpoint row until it has n of them. */
function withRows(storeDir: string, session: string, n: number): void {
  const db = openDb(path.join(storeDir, DB_FILENAME));
  try {
    const cols = db.sqlite
      .prepare("SELECT name FROM pragma_table_info('checkpoint') WHERE name <> 'id'")
      .all()
      .map((r) => String(r["name"]));
    const list = cols.join(", ");
    for (let i = 0; i < n; i += 1) {
      db.sqlite
        .prepare(
          `INSERT INTO checkpoint (${list}) SELECT ${list} FROM checkpoint WHERE session_id = ? LIMIT 1`,
        )
        .run(session);
    }
  } finally {
    db.close();
  }
}

// --- B4: arguments --------------------------------------------------------------------------------

describe("preview arguments", () => {
  it("a reason typed as true or 3 stays text; severity is a number", async () => {
    const w = learningWorld();
    const id = queuedId(w.propose("A fact about washers.", { triggers: ["washer fact"] }));
    const { ui, secret } = await sessionOf(w);
    const asked = (reason: string) =>
      call(
        ui.port,
        "GET",
        `/api/changes/preview?action=reject&target=${String(id)}&reason=${reason}`,
        { headers: authed(ui, secret) },
      );
    expect(((await asked("true")).body as { shown: string }).shown).toContain('Reason: "true"');
    expect(((await asked("3")).body as { shown: string }).shown).toContain('Reason: "3"');
  });
});

// --- B5: edge cases ---------------------------------------------------------------------------------

describe("route edge cases", () => {
  it("a sort named after an Object property is a 400, a known sort works", async () => {
    const w = world();
    for (const url of ["/api/entries", "/api/documents"]) {
      for (const bad of ["__proto__", "constructor", "toString", "nope"]) {
        expect((await get<unknown>(w.brain, `${url}?sort=${bad}`)).status, `${url} ${bad}`).toBe(
          400,
        );
      }
    }
    expect((await get<unknown>(w.brain, "/api/entries?sort=kind")).status).toBe(200);
    expect((await get<unknown>(w.brain, "/api/entries")).status).toBe(200);
  });

  it("a malformed % escape in a route parameter is a 400, not a 500", async () => {
    const w = world();
    const reply = await get<{ error: string }>(w.brain, "/api/entries/%E0%A4%A");
    expect(reply.status).toBe(400);
  });

  it("a 500 logs its class and stack to stderr, never the request", async () => {
    const w = world();
    const { ui, secret } = await sessionOf(w.brain);
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    // Break the store under the server so a read throws something no route names.
    const file = path.join(w.brain.storeDir, DB_FILENAME);
    const original = fs.readFileSync(file);
    try {
      for (const f of fs.readdirSync(w.brain.storeDir).filter((n) => n.startsWith(DB_FILENAME))) {
        fs.writeFileSync(
          path.join(w.brain.storeDir, f),
          Buffer.from("not a database at all".repeat(50)),
        );
      }
      const reply = await call(ui.port, "GET", "/api/entries?q=needle-in-the-query", {
        headers: authed(ui, secret),
      });
      expect(reply.status).toBeGreaterThanOrEqual(500);
    } finally {
      fs.writeFileSync(file, original);
    }
    const text = written.join("");
    expect(text).toMatch(/brain ui: internal error \(\w+\)/);
    expect(text).not.toContain("needle-in-the-query");
  });
});

// --- B6: brain ui --------------------------------------------------------------------------------

describe("brain ui start-up checks", () => {
  it("missing page files are named, with the build command", () => {
    const empty = tmpDir("pb-nopage-");
    expect(() => {
      assertPageFiles(empty);
    }).toThrow(PageFilesMissingError);
    expect(() => {
      assertPageFiles(empty);
    }).toThrow(/pnpm build:ui/);
    expect(() => {
      assertPageFiles(path.join(empty, "does-not-exist"));
    }).toThrow(/pnpm build:ui/);
    fs.writeFileSync(path.join(empty, "index.html"), "x");
    expect(() => {
      assertPageFiles(empty);
    }).not.toThrow();
  });
});

// --- B9 --------------------------------------------------------------------------------------------

describe("shared constants", () => {
  it("the page's mark outcomes are the service's", () => {
    expect([...MARK_OUTCOMES]).toEqual([...SERVER_OUTCOMES]);
  });
});

// --- B10: the lock ----------------------------------------------------------------------------------

describe("the one-server lock", () => {
  it("a second start is refused while the first is live", async () => {
    const dir = tmpDir("pb-lock-");
    const live = net.createServer();
    await new Promise<void>((r) => live.listen(0, "127.0.0.1", r));
    const port = (live.address() as net.AddressInfo).port;
    try {
      const first = await acquireUiLock(dir, port);
      await expect(acquireUiLock(dir, port)).rejects.toBeInstanceOf(UiRunningError);
      first.release();
      expect(fs.existsSync(path.join(dir, UI_LOCK_FILENAME))).toBe(false);
    } finally {
      await new Promise<void>((r) =>
        live.close(() => {
          r();
        }),
      );
    }
  });

  it("a corrupt or stale lock is replaced", async () => {
    const dir = tmpDir("pb-lock-");
    const file = path.join(dir, UI_LOCK_FILENAME);
    for (const text of [
      "not json",
      "[]",
      JSON.stringify({ pid: "x", port: 1 }),
      JSON.stringify({ pid: 2147483646, port: 1, startedAt: "then" }),
    ]) {
      fs.writeFileSync(file, text);
      const lock = await acquireUiLock(dir, 4242);
      expect(JSON.parse(fs.readFileSync(file, "utf8"))).toMatchObject({
        pid: process.pid,
        port: 4242,
      });
      lock.release();
    }
  });

  it("release leaves another process's lock alone", async () => {
    const dir = tmpDir("pb-lock-");
    const file = path.join(dir, UI_LOCK_FILENAME);
    const lock = await acquireUiLock(dir, 4242);
    const theirs = JSON.stringify({ pid: process.pid + 1, port: 4243, startedAt: "now" });
    fs.writeFileSync(file, theirs);
    lock.release();
    expect(fs.readFileSync(file, "utf8")).toBe(theirs);
    // The same pid on another port is not ours either.
    const other = JSON.stringify({ pid: process.pid, port: 9999, startedAt: "now" });
    fs.writeFileSync(file, other);
    lock.release();
    expect(fs.readFileSync(file, "utf8")).toBe(other);
  });
});
