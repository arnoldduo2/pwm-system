import http from "node:http";
import path from "node:path";
import { expect } from "vitest";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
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
): Promise<{ brain: TestBrain; ui: UiServer }> {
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
