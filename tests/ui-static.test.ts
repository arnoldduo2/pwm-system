import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, DB_FILENAME } from "../src/storage/db.js";
import { startUiServer } from "../src/ui/server.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";
import { call, closeServers, servers } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

async function serveStatic(files: Record<string, string>): Promise<{ port: number; dir: string }> {
  const brain = testBrain();
  openDb(path.join(brain.storeDir, DB_FILENAME)).close();
  const dir = tmpDir("pb-static-");
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const ui = await startUiServer({
    service: brain.service,
    port: 0,
    staticDir: dir,
    now: () => new Date(),
  });
  servers.push(ui);
  return { port: ui.port, dir };
}

const host = (port: number) => ({ host: `127.0.0.1:${String(port)}` });

describe("ui static files", () => {
  it("serves index.html at / with the strict headers", async () => {
    const { port } = await serveStatic({ "index.html": "<!doctype html><title>x</title>" });
    const reply = await call(port, "GET", "/", { headers: host(port) });
    expect(reply.status).toBe(200);
    expect(reply.body).toContain("<title>x</title>");
    expect(reply.headers["content-security-policy"]).toBe(CSP);
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.headers["referrer-policy"]).toBe("no-referrer");
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect(reply.headers["content-type"]).toContain("text/html");
  });

  it("serves an asset with its type and the same headers", async () => {
    const { port } = await serveStatic({
      "index.html": "<!doctype html>",
      "assets/app.js": "console.log(1)",
      "assets/app.css": "body{}",
    });
    const js = await call(port, "GET", "/assets/app.js", { headers: host(port) });
    expect(js.status).toBe(200);
    expect(js.headers["content-type"]).toContain("text/javascript");
    expect(js.headers["content-security-policy"]).toBe(CSP);
    const css = await call(port, "GET", "/assets/app.css", { headers: host(port) });
    expect(css.headers["content-type"]).toContain("text/css");
  });

  it("answers 404 to a path that climbs out of the folder", async () => {
    const { port } = await serveStatic({ "index.html": "<!doctype html>" });
    for (const url of ["/../package.json", "/%2e%2e/package.json", "/..%2fpackage.json"]) {
      const reply = await call(port, "GET", url, { headers: host(port) });
      expect(reply.status, url).toBe(404);
    }
  });

  it("does not serve a file beside the folder", async () => {
    const { port, dir } = await serveStatic({ "index.html": "<!doctype html>" });
    fs.writeFileSync(path.join(path.dirname(dir), "outside.txt"), "private");
    const reply = await call(port, "GET", `/..%2f${path.basename(dir)}%2f..%2foutside.txt`, {
      headers: host(port),
    });
    expect(reply.status).toBe(404);
  });

  it("answers 503 with a message when the build is missing", async () => {
    const { port } = await serveStatic({});
    const reply = await call(port, "GET", "/", { headers: host(port) });
    expect(reply.status).toBe(503);
    expect(String(reply.body)).toBe('The page files are missing. Run "pnpm build:ui".');
  });

  it("gives index.html for an unknown page path", async () => {
    const { port } = await serveStatic({ "index.html": "<!doctype html><p>shell</p>" });
    const reply = await call(port, "GET", "/vault/x", { headers: host(port) });
    expect(reply.status).toBe(200);
    expect(reply.body).toContain("shell");
  });

  it("keeps 404 JSON for an unknown /api path and for other methods", async () => {
    const { port } = await serveStatic({ "index.html": "<!doctype html>" });
    const api = await call(port, "GET", "/api/nope", { headers: host(port) });
    expect(api.status).toBe(401);
    const post = await call(port, "POST", "/vault/x", { headers: host(port) });
    expect(post.status).toBe(404);
  });

  it("refuses a missing asset instead of serving index.html for it", async () => {
    const { port } = await serveStatic({ "index.html": "<!doctype html>" });
    const reply = await call(port, "GET", "/assets/missing.js", { headers: host(port) });
    expect(reply.status).toBe(404);
  });

  it("serves through a linked folder, but refuses a link inside it that leaves it", async () => {
    const { dir } = await serveStatic({ "index.html": "<!doctype html><p>linked</p>" });
    const outside = tmpDir("pb-outside-");
    fs.writeFileSync(path.join(outside, "secret.txt"), "private");
    fs.symlinkSync(outside, path.join(dir, "escape"), "junction");
    const holder = tmpDir("pb-link-");
    const link = path.join(holder, "ui");
    fs.symlinkSync(dir, link, "junction");

    const brain = testBrain();
    openDb(path.join(brain.storeDir, DB_FILENAME)).close();
    const ui = await startUiServer({
      service: brain.service,
      port: 0,
      staticDir: link,
      now: () => new Date(),
    });
    servers.push(ui);

    const page = await call(ui.port, "GET", "/", { headers: host(ui.port) });
    expect(page.status).toBe(200);
    expect(page.body).toContain("linked");
    const escaped = await call(ui.port, "GET", "/escape/secret.txt", { headers: host(ui.port) });
    expect(escaped.status).toBe(404);
  });
});
