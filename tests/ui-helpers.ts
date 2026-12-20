import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { expect } from "vitest";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { startUiServer } from "../src/ui/server.js";
import type { UiServer } from "../src/ui/types.js";
import { testBrain, tmpDir, type TestBrain } from "./helpers.js";

export const servers: UiServer[] = [];
/** Closes every server a test started. */
export async function closeServers(): Promise<void> {
  for (const s of servers.splice(0)) await s.close();
}

/** A store that exists and is current, served on a free port. */
export async function serve(
  brain: TestBrain = testBrain(),
  staticDir: string = tmpDir("pb-static-"),
): Promise<{ brain: TestBrain; ui: UiServer }> {
  openDb(path.join(brain.storeDir, DB_FILENAME)).close();
  const ui = await startUiServer({
    service: brain.service,
    port: 0,
    staticDir,
    now: () => new Date(),
  });
  servers.push(ui);
  return { brain, ui };
}

export interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

export function call(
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
export async function secretFor(ui: UiServer): Promise<string> {
  const code = new URL(ui.link()).hash.replace("#code=", "");
  const reply = await call(ui.port, "POST", "/api/exchange", {
    headers: { host: `127.0.0.1:${String(ui.port)}`, "content-type": "application/json" },
    body: { code },
  });
  expect(reply.status).toBe(200);
  return (reply.body as { secret: string }).secret;
}

export function authed(ui: UiServer, secret: string): Record<string, string> {
  return { host: `127.0.0.1:${String(ui.port)}`, "x-brain-ui": secret };
}

export const PLAN = `# Phase 1 implementation plan

## Storage
Use SQLite with immutable revisions.
`;

export interface World {
  readonly brain: TestBrain;
  readonly shop: string;
  readonly vault: string;
  readonly plan: string;
  open(id: string, cwd: string, host?: string): string;
}

/** A store with a shared project, a private one, and a plan file a host would keep. */
export function world(): World {
  const brain = testBrain();
  const shop = tmpDir("pb-shop-");
  const vault = tmpDir("pb-vault-");
  brain.service.seed({
    version: 1,
    projects: [
      { id: "shop", name: "Shop", root: shop },
      { id: "vault", name: "Vault", root: vault, visibility: "private" },
    ],
    entries: [
      {
        id: "shop-cents",
        scope: "project",
        scopeKey: "shop",
        type: "constraint",
        stability: "decision",
        triggers: ["cart totals"],
        fact: "Cart totals are computed in cents.",
      },
      {
        id: "shop-gone",
        scope: "project",
        scopeKey: "shop",
        type: "fact",
        stability: "decision",
        triggers: ["gone soon"],
        fact: "This one will be deleted.",
      },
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
  const plans = path.join(brain.home, ".claude", "plans");
  fs.mkdirSync(plans, { recursive: true });
  const plan = path.join(plans, "sharded-tide.md");
  fs.writeFileSync(plan, PLAN);
  return {
    brain,
    shop,
    vault,
    plan,
    open(id, cwd, host = "claude-code") {
      const s = brain.service.openSession({ host, hostSessionId: id, cwd });
      if (s === null) throw new Error("no store");
      return s.id;
    },
  };
}

export function withStore<T>(brain: TestBrain, work: (db: BrainDb) => T): T {
  const db = openDb(path.join(brain.storeDir, DB_FILENAME));
  try {
    return work(db);
  } finally {
    db.close();
  }
}

const sessions = new WeakMap<TestBrain, Promise<{ ui: UiServer; secret: string }>>();

export function sessionOf(brain: TestBrain): Promise<{ ui: UiServer; secret: string }> {
  let found = sessions.get(brain);
  if (found === undefined) {
    found = serve(brain).then(async ({ ui }) => ({ ui, secret: await secretFor(ui) }));
    sessions.set(brain, found);
  }
  return found;
}

// The caller names the reply's shape; the server's JSON is not typed here.
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
export async function get<T>(brain: TestBrain, url: string): Promise<{ status: number; body: T }> {
  const { ui, secret } = await sessionOf(brain);
  const reply = await call(ui.port, "GET", url, { headers: authed(ui, secret) });
  return { status: reply.status, body: reply.body as T };
}

export interface Page<R> {
  rows: R[];
  page: number;
  pages: number;
  total: number;
}
