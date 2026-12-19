import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { STORE_SCHEMA } from "../src/service/brain-service.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { PortInUseError, UI_LOCK_FILENAME, UiRunningError } from "../src/ui/lock.js";
import { startUiServer } from "../src/ui/server.js";
import type { UiServer } from "../src/ui/types.js";
import { cleanup, testBrain, tmpDir, type TestBrain } from "./helpers.js";

const servers: UiServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  cleanup();
});

/** A store that exists and is current, served on a free port. */
async function serve(brain: TestBrain = testBrain()): Promise<{ brain: TestBrain; ui: UiServer }> {
  openDb(path.join(brain.storeDir, DB_FILENAME)).close();
  const ui = await startUiServer({
    service: brain.service,
    port: 0,
    staticDir: tmpDir("pb-static-"),
    now: () => new Date(),
  });
  servers.push(ui);
  return { brain, ui };
}

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

function call(
  port: number,
  method: string,
  url: string,
  options: { headers?: Record<string, string>; body?: unknown } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: url, headers: options.headers ?? {} },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let body: unknown = text;
          try {
            body = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(JSON.stringify(options.body));
    req.end();
  });
}

/** Trades the link's one-time code for the session secret, as the front end does. */
async function secretFor(ui: UiServer): Promise<string> {
  const code = new URL(ui.link()).hash.replace("#code=", "");
  const reply = await call(ui.port, "POST", "/api/exchange", {
    headers: { host: `127.0.0.1:${String(ui.port)}`, "content-type": "application/json" },
    body: { code },
  });
  expect(reply.status).toBe(200);
  return (reply.body as { secret: string }).secret;
}

function authed(ui: UiServer, secret: string): Record<string, string> {
  return { host: `127.0.0.1:${String(ui.port)}`, "x-brain-ui": secret };
}

function count(file: string, table: string): number {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.["n"]);
  } finally {
    db.close();
  }
}

describe("ui server", () => {
  it("serves status to a caller holding the secret", async () => {
    const { ui } = await serve();
    expect(ui.link()).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${String(ui.port)}/#code=`));
    const secret = await secretFor(ui);
    const reply = await call(ui.port, "GET", "/api/status", { headers: authed(ui, secret) });
    expect(reply.status).toBe(200);
    const body = reply.body as { schema: number; knowledge: object; learning: object };
    expect(body.schema).toBe(STORE_SCHEMA);
    expect(body.knowledge).toMatchObject({ projects: 0, entries: 0 });
    expect(body.learning).toMatchObject({ openProposals: 0 });
  });

  it("a code opens one session only", async () => {
    const { ui } = await serve();
    const code = new URL(ui.link()).hash.replace("#code=", "");
    const send = () =>
      call(ui.port, "POST", "/api/exchange", {
        headers: { host: `127.0.0.1:${String(ui.port)}` },
        body: { code },
      });
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(401);
  });

  it("answers 401 without the secret and 403 on a foreign Host or Origin", async () => {
    const { ui } = await serve();
    const secret = await secretFor(ui);
    const host = `127.0.0.1:${String(ui.port)}`;
    const none = await call(ui.port, "GET", "/api/status", { headers: { host } });
    expect([none.status, none.body]).toEqual([401, { error: "no-secret" }]);
    const foreign = await call(ui.port, "GET", "/api/status", {
      headers: { host: "evil.test:5000", "x-brain-ui": secret },
    });
    expect([foreign.status, foreign.body]).toEqual([403, { error: "bad-host" }]);
    const origin = await call(ui.port, "POST", "/api/exchange", {
      headers: { host, origin: "http://evil.test" },
      body: { code: "x" },
    });
    expect([origin.status, origin.body]).toEqual([403, { error: "bad-origin" }]);
  });

  it("answers 404 for an unknown route and 400 for a bad exchange body", async () => {
    const { ui } = await serve();
    const secret = await secretFor(ui);
    const lost = await call(ui.port, "GET", "/api/nothing", { headers: authed(ui, secret) });
    expect([lost.status, lost.body]).toEqual([404, { error: "not-found" }]);
    const page = await call(ui.port, "GET", "/", { headers: authed(ui, secret) });
    expect(page.status).toBe(404);
    const bad = await call(ui.port, "POST", "/api/exchange", {
      headers: { host: `127.0.0.1:${String(ui.port)}` },
      body: { code: 5 },
    });
    expect([bad.status, bad.body]).toEqual([400, { error: "bad-request" }]);
  });

  it("sends no CORS headers", async () => {
    const { ui } = await serve();
    const secret = await secretFor(ui);
    const host = `127.0.0.1:${String(ui.port)}`;
    const replies = [
      await call(ui.port, "GET", "/api/status", { headers: authed(ui, secret) }),
      await call(ui.port, "GET", "/api/status", { headers: { host } }),
      await call(ui.port, "GET", "/api/status", { headers: { host: "evil.test" } }),
      await call(ui.port, "OPTIONS", "/api/status", {
        headers: { host, origin: `http://${host}`, "access-control-request-method": "GET" },
      }),
    ];
    for (const reply of replies) {
      expect(reply.headers["access-control-allow-origin"]).toBeUndefined();
    }
  });

  it("does not migrate: uiStore on an old-schema store reports current false and leaves the file unchanged", () => {
    const brain = testBrain();
    const file = path.join(brain.storeDir, DB_FILENAME);
    openDb(file, { migrations: MIGRATIONS.slice(0, -1) }).close();
    const hash = () => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const before = hash();
    expect(brain.service.uiStore()).toEqual({
      file,
      dir: brain.storeDir,
      schema: STORE_SCHEMA - 1,
      current: false,
    });
    expect(hash()).toBe(before);
  });

  it("answers 409 store-changed when the schema moves under it", async () => {
    const { brain, ui } = await serve();
    const secret = await secretFor(ui);
    const other = new DatabaseSync(path.join(brain.storeDir, DB_FILENAME));
    try {
      other.exec(`PRAGMA user_version = ${String(STORE_SCHEMA + 1)}`);
    } finally {
      other.close();
    }
    const reply = await call(ui.port, "GET", "/api/status", { headers: authed(ui, secret) });
    expect([reply.status, reply.body]).toEqual([409, { error: "store-changed" }]);
    // The server stays up: with the schema back, the next request is answered.
    const back = new DatabaseSync(path.join(brain.storeDir, DB_FILENAME));
    try {
      back.exec(`PRAGMA user_version = ${String(STORE_SCHEMA)}`);
    } finally {
      back.close();
    }
    const again = await call(ui.port, "GET", "/api/status", { headers: authed(ui, secret) });
    expect(again.status).toBe(200);
  });

  it("answers 503 store-busy while another connection holds BEGIN EXCLUSIVE", async () => {
    const { brain, ui } = await serve();
    const secret = await secretFor(ui);
    // In WAL mode readers are never blocked; a store in rollback mode is the one a writer can lock out.
    const other = new DatabaseSync(path.join(brain.storeDir, DB_FILENAME));
    try {
      other.exec("PRAGMA journal_mode = DELETE");
      other.exec("BEGIN EXCLUSIVE");
      const reply = await call(ui.port, "GET", "/api/status", { headers: authed(ui, secret) });
      expect([reply.status, reply.body]).toEqual([503, { error: "store-busy" }]);
    } finally {
      other.close();
    }
    // The server stays up: with the lock released, the next request is answered.
    const again = await call(ui.port, "GET", "/api/status", { headers: authed(ui, secret) });
    expect(again.status).toBe(200);
  });

  it("a second start on the same store throws UiRunningError naming the port", async () => {
    const { brain, ui } = await serve();
    const second = startUiServer({
      service: brain.service,
      port: 0,
      staticDir: tmpDir("pb-static-"),
      now: () => new Date(),
    });
    await expect(second).rejects.toBeInstanceOf(UiRunningError);
    await expect(second).rejects.toMatchObject({ port: ui.port });
  });

  it("a lock file naming a dead pid is replaced, and closing removes it", async () => {
    const brain = testBrain();
    openDb(path.join(brain.storeDir, DB_FILENAME)).close();
    const lock = path.join(brain.storeDir, UI_LOCK_FILENAME);
    fs.writeFileSync(lock, JSON.stringify({ pid: 2147483646, port: 1, startedAt: "then" }));
    const { ui } = await serve(brain);
    const held = JSON.parse(fs.readFileSync(lock, "utf8")) as { pid: number; port: number };
    expect(held).toMatchObject({ pid: process.pid, port: ui.port });
    await ui.close();
    expect(fs.existsSync(lock)).toBe(false);
  });

  it("a status call leaves the file unchanged on a store that is not in WAL mode", async () => {
    const { brain, ui } = await serve();
    const secret = await secretFor(ui);
    const file = path.join(brain.storeDir, DB_FILENAME);
    const other = new DatabaseSync(file);
    try {
      other.exec("PRAGMA journal_mode = DELETE");
    } finally {
      other.close();
    }
    const hash = () => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const before = hash();
    const reply = await call(ui.port, "GET", "/api/status", { headers: authed(ui, secret) });
    expect(reply.status).toBe(200);
    expect(hash()).toBe(before);
    const mode = new DatabaseSync(file, { readOnly: true });
    try {
      expect(mode.prepare("PRAGMA journal_mode").get()?.["journal_mode"]).toBe("delete");
    } finally {
      mode.close();
    }
  });

  it("a lock naming a live pid whose port nothing answers is replaced", async () => {
    const brain = testBrain();
    openDb(path.join(brain.storeDir, DB_FILENAME)).close();
    const lock = path.join(brain.storeDir, UI_LOCK_FILENAME);
    // A free port: bind, note it, release.
    const probe = net.createServer();
    await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
    const free = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((r) =>
      probe.close(() => {
        r();
      }),
    );
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, port: free, startedAt: "then" }));
    const { ui } = await serve(brain);
    expect(JSON.parse(fs.readFileSync(lock, "utf8"))).toMatchObject({ port: ui.port });
  });

  it("the running error names the lock file", async () => {
    const { brain } = await serve();
    const second = startUiServer({
      service: brain.service,
      port: 0,
      staticDir: tmpDir("pb-static-"),
      now: () => new Date(),
    });
    await expect(second).rejects.toThrow(path.join(brain.storeDir, UI_LOCK_FILENAME));
  });

  it("a second start on the same fixed port says already running, not EADDRINUSE", async () => {
    const { brain, ui } = await serve();
    const second = startUiServer({
      service: brain.service,
      port: ui.port,
      staticDir: tmpDir("pb-static-"),
      now: () => new Date(),
    });
    await expect(second).rejects.toBeInstanceOf(UiRunningError);
  });

  it("a fixed port held by another program throws PortInUseError and leaves no lock", async () => {
    const brain = testBrain();
    openDb(path.join(brain.storeDir, DB_FILENAME)).close();
    const other = net.createServer();
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    const held = (other.address() as net.AddressInfo).port;
    try {
      const start = startUiServer({
        service: brain.service,
        port: held,
        staticDir: tmpDir("pb-static-"),
        now: () => new Date(),
      });
      await expect(start).rejects.toBeInstanceOf(PortInUseError);
      await expect(start).rejects.toThrow(`Port ${String(held)} is in use. Nothing was changed.`);
      expect(fs.existsSync(path.join(brain.storeDir, UI_LOCK_FILENAME))).toBe(false);
    } finally {
      await new Promise<void>((r) =>
        other.close(() => {
          r();
        }),
      );
    }
  });

  it("a read pass leaves retrieval_trace and task_trace row counts unchanged", async () => {
    const { brain, ui } = await serve();
    const secret = await secretFor(ui);
    const file = path.join(brain.storeDir, DB_FILENAME);
    const before = [count(file, "retrieval_trace"), count(file, "task_trace")];
    for (let i = 0; i < 3; i += 1) {
      const reply = await call(ui.port, "GET", "/api/status", { headers: authed(ui, secret) });
      expect(reply.status).toBe(200);
    }
    expect([count(file, "retrieval_trace"), count(file, "task_trace")]).toEqual(before);
  });
});
