import http from "node:http";
import { NotFoundError } from "../storage/store.js";
import { createAuth } from "./auth.js";
import { PortInUseError, acquireUiLock, checkUiLock } from "./lock.js";
import { registerChangeRoutes } from "./changes.js";
import { registerDocumentRoutes } from "./queries/documents.js";
import { registerEntryRoutes } from "./queries/entries.js";
import { registerGraphRoutes } from "./queries/graph.js";
import { registerProposalRoutes } from "./queries/proposals.js";
import { registerReviewRoutes } from "./queries/review.js";
import { registerSessionRoutes } from "./queries/sessions.js";
import { registerSystemRoutes } from "./queries/system.js";
import { registerTreeRoutes } from "./queries/tree.js";
import { StoreChangedError, isBusy, openReadOnly } from "./read-db.js";
import { COMMON_HEADERS, serveStatic } from "./static.js";
import { BadRequest, Refused, Revoked, ShownMismatch } from "./types.js";
import type { Route, UiServer, UiServerOptions } from "./types.js";

const MAX_BODY_BYTES = 64 * 1024;

// Limits for a server that has one local client: a browser tab and its few requests.
/** The time a client has to send a request's headers. */
export const HEADERS_TIMEOUT_MS = 10_000;
/** The time a client has to send the whole request (it holds at most a 64 KiB body). */
export const REQUEST_TIMEOUT_MS = 30_000;
/** How long an idle keep-alive connection is kept. */
export const KEEP_ALIVE_TIMEOUT_MS = 5_000;
/** Connections open at once; a browser holds a handful. */
export const MAX_CONNECTIONS = 128;

/** Puts the limits on a server before it listens. */
export function applyServerLimits(server: http.Server): void {
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.maxConnections = MAX_CONNECTIONS;
}

interface Registered {
  readonly method: string;
  readonly parts: readonly string[];
  readonly route: Route;
}

const routes: Registered[] = [];

/** Adds an API route. A `:name` segment matches any one segment and arrives in `params`. */
export function registerRoute(method: "GET" | "POST", pattern: string, route: Route): void {
  routes.push({ method, parts: pattern.split("/"), route });
}

function match(
  method: string,
  pathname: string,
): { route: Route; params: Record<string, string> } | null {
  const parts = pathname.split("/");
  for (const known of routes) {
    if (known.method !== method || known.parts.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const fits = known.parts.every((want, i) => {
      const have = parts[i] ?? "";
      if (want.startsWith(":")) {
        try {
          params[want.slice(1)] = decodeURIComponent(have);
        } catch {
          // A malformed % escape: the request is bad, not the server.
          throw new BadRequest("bad path");
        }
        return have !== "";
      }
      return want === have;
    });
    if (fits) return { route: known.route, params };
  }
  return null;
}

registerRoute("GET", "/api/status", ({ service, db }) => service.uiCounts(db.sqlite));
registerEntryRoutes(registerRoute);
registerSessionRoutes(registerRoute);
registerDocumentRoutes(registerRoute);
registerTreeRoutes(registerRoute);
registerReviewRoutes(registerRoute);
registerProposalRoutes(registerRoute);
registerGraphRoutes(registerRoute);
registerSystemRoutes(registerRoute);
registerChangeRoutes(registerRoute);

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new BadRequest("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (text === "") {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new BadRequest("body is not JSON"));
      }
    });
    req.on("error", reject);
  });
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  // No CORS header on any reply: only the page this server hands out may call it.
  res.writeHead(status, {
    ...COMMON_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  res.end(text);
}

/**
 * An error no reply names: its class and stack go to stderr so it can be found, and nothing of
 * the request (its body, its query) is written.
 */
function logInternal(err: unknown): void {
  const name = err instanceof Error ? err.constructor.name : typeof err;
  // The frames only: an error's message can quote what it choked on (a stored payload, a query).
  const frames =
    err instanceof Error
      ? (err.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line))
      : [];
  process.stderr.write(`brain ui: internal error (${name})\n${frames.join("\n")}\n`);
}

const fail = (res: http.ServerResponse, status: number, error: string, note?: string): void => {
  send(res, status, note === undefined ? { error } : { error, note });
};

/**
 * The owner's local web UI server: 127.0.0.1 only, a secret per run, the store opened read-only
 * for each request. The secret is held in memory and handed out once, for a one-time code.
 */
export async function startUiServer(options: UiServerOptions): Promise<UiServer> {
  const { service } = options;
  const store = service.uiStore();
  const auth = createAuth(options.now);
  let port = 0;
  let connections = 0;

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const verdict = auth.check(req, port);
    if (verdict === "bad-host" || verdict === "bad-origin") {
      fail(res, 403, verdict);
      return;
    }
    const exchange = req.method === "POST" && url.pathname === "/api/exchange";
    if (!url.pathname.startsWith("/api/")) {
      if (!serveStatic(req, res, options.staticDir)) fail(res, 404, "not-found");
      return;
    }
    // The exchange is how a caller gets its secret, so it is the one call that may lack it.
    if (verdict === "no-secret" && !exchange) {
      fail(res, 401, "no-secret");
      return;
    }
    const body = req.method === "POST" ? await readBody(req) : undefined;
    if (exchange) {
      const code = (body as { code?: unknown } | null | undefined)?.code;
      const cancelled = Math.max(0, auth.pending() - 1);
      const secret = typeof code === "string" ? auth.exchange(code) : null;
      if (typeof code !== "string") fail(res, 400, "bad-request");
      else if (secret === null) {
        options.onEvent?.({ kind: "refused" });
        fail(res, 401, "no-secret");
      } else {
        connections += 1;
        options.onEvent?.({ kind: "connected", number: connections, cancelled });
        send(res, 200, { secret });
      }
      return;
    }
    // The secret was checked before the body arrived; the owner may have cut connections off
    // since, so it is checked again, immediately before anything runs.
    const authorised = (): boolean => auth.check(req, port) === "ok";
    if (!authorised()) throw new Revoked();
    const found = match(req.method ?? "", url.pathname);
    if (found === null) {
      fail(res, 404, "not-found");
      return;
    }
    const db = openReadOnly(store.file);
    try {
      db.assertCurrent();
      const result = await found.route({
        db,
        service,
        url,
        body,
        params: found.params,
        authorised,
      });
      send(res, 200, result ?? null);
    } finally {
      db.close();
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.destroy();
      } else if (err instanceof BadRequest) {
        fail(res, 400, "bad-request");
      } else if (err instanceof Revoked) {
        fail(res, 401, "no-secret");
      } else if (err instanceof ShownMismatch) {
        fail(res, 409, "shown-mismatch");
      } else if (err instanceof Refused) {
        fail(res, 422, "refused", err.message);
      } else if (err instanceof NotFoundError) {
        fail(res, 404, "not-found");
      } else if (err instanceof StoreChangedError) {
        fail(res, 409, "store-changed");
      } else if (isBusy(err)) {
        fail(res, 503, "store-busy");
      } else {
        logInternal(err);
        fail(res, 500, "internal");
      }
    });
  });

  applyServerLimits(server);
  // Before listening: a second start on the same store must say "already running".
  await checkUiLock(store.dir);
  await new Promise<void>((resolve, reject) => {
    const refused = (err: NodeJS.ErrnoException) => {
      reject(err.code === "EADDRINUSE" ? new PortInUseError(options.port ?? 0) : err);
    };
    server.once("error", refused);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", refused);
      resolve();
    });
  });
  const address = server.address();
  port = typeof address === "object" && address !== null ? address.port : 0;

  let lock: { release(): void };
  try {
    lock = await acquireUiLock(store.dir, port);
  } catch (err) {
    server.close();
    server.closeAllConnections();
    throw err;
  }

  return {
    port,
    link: () => `http://127.0.0.1:${String(port)}/#code=${auth.newCode()}`,
    revoke: () => {
      auth.revokeAll();
      // The next browser is the first of the new run of connections.
      connections = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        lock.release();
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
