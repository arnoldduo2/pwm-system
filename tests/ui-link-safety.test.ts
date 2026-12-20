import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTerminal, LINK_HELP, REFUSED_LINE_GAP_MS } from "../src/ui/announce.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { startUiServer } from "../src/ui/server.js";
import type { UiEvent, UiServer } from "../src/ui/types.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";
import { authed, call, closeServers, servers } from "./ui-helpers.js";

afterEach(async () => {
  vi.useRealTimers();
  await closeServers();
  cleanup();
});

async function start(): Promise<{ ui: UiServer; events: UiEvent[] }> {
  const brain = testBrain();
  openDb(path.join(brain.storeDir, DB_FILENAME)).close();
  const events: UiEvent[] = [];
  const ui = await startUiServer({
    service: brain.service,
    port: 0,
    staticDir: tmpDir("pb-static-"),
    now: () => new Date(),
    onEvent: (e) => events.push(e),
  });
  servers.push(ui);
  return { ui, events };
}

const codeOf = (ui: UiServer): string => new URL(ui.link()).hash.replace("#code=", "");

function exchange(ui: UiServer, code: string) {
  return call(ui.port, "POST", "/api/exchange", {
    headers: { host: `127.0.0.1:${String(ui.port)}` },
    body: { code },
  });
}

const status = (ui: UiServer, secret: string) =>
  call(ui.port, "GET", "/api/status", { headers: authed(ui, secret) });

describe("browser connections", () => {
  it("the first exchange succeeds and is announced with a number", async () => {
    const { ui, events } = await start();
    const reply = await exchange(ui, codeOf(ui));
    expect(reply.status).toBe(200);
    expect(events).toEqual([{ kind: "connected", number: 1, cancelled: 0 }]);
  });

  it("a code minted before the first exchange is dead after it", async () => {
    const { ui, events } = await start();
    const first = codeOf(ui);
    const second = codeOf(ui);
    expect((await exchange(ui, first)).status).toBe(200);
    expect((await exchange(ui, second)).status).toBe(401);
    expect(events).toEqual([{ kind: "connected", number: 1, cancelled: 1 }, { kind: "refused" }]);
  });

  it("a second connection works only after the owner asks for a link", async () => {
    const { ui, events } = await start();
    expect((await exchange(ui, codeOf(ui))).status).toBe(200);
    // Nothing the first browser or anyone else holds opens a second.
    expect((await exchange(ui, "guess")).status).toBe(401);
    const afterOwner = await exchange(ui, codeOf(ui));
    expect(afterOwner.status).toBe(200);
    expect(events.map((e) => e.kind)).toEqual(["connected", "refused", "connected"]);
  });

  it("each exchange has its own secret and both authenticate", async () => {
    const { ui } = await start();
    const one = ((await exchange(ui, codeOf(ui))).body as { secret: string }).secret;
    const two = ((await exchange(ui, codeOf(ui))).body as { secret: string }).secret;
    expect(one).not.toBe(two);
    expect((await status(ui, one)).status).toBe(200);
    expect((await status(ui, two)).status).toBe(200);
  });

  it("revoking kills every secret and every code, and a new link works", async () => {
    const { ui } = await start();
    const one = ((await exchange(ui, codeOf(ui))).body as { secret: string }).secret;
    const two = ((await exchange(ui, codeOf(ui))).body as { secret: string }).secret;
    const pending = codeOf(ui);
    ui.revoke();
    for (const secret of [one, two]) {
      const reply = await status(ui, secret);
      expect([reply.status, reply.body]).toEqual([401, { error: "no-secret" }]);
    }
    expect((await exchange(ui, pending)).status).toBe(401);
    const fresh = ((await exchange(ui, codeOf(ui))).body as { secret: string }).secret;
    expect((await status(ui, fresh)).status).toBe(200);
  });
});

describe("the terminal lines", () => {
  function terminal(at: { now: number }) {
    const lines: string[] = [];
    const calls: string[] = [];
    let n = 0;
    const t = createTerminal(
      {
        link: () => {
          n += 1;
          calls.push("link");
          return `http://127.0.0.1:1/#code=CODE${String(n)}`;
        },
        revoke: () => {
          calls.push("revoke");
        },
      },
      (line) => lines.push(line),
      () => new Date(at.now),
    );
    return { t, lines, calls };
  }
  const T0 = Date.parse("2026-12-20T10:00:00Z");

  it("announces a connection, says how to cut it off, and says it once", () => {
    const at = { now: T0 };
    const { t, lines } = terminal(at);
    t.onEvent({ kind: "connected", number: 1, cancelled: 0 });
    t.onEvent({ kind: "connected", number: 2, cancelled: 2 });
    expect(lines).toEqual([
      "10:00:00 UTC Browser connection 1 opened. Not you? Type r and press Enter to cut every connection off and print a new link.",
      LINK_HELP,
      "10:00:00 UTC Browser connection 2 opened. Not you? Type r and press Enter to cut every connection off and print a new link. 2 unused link(s) were cancelled by it; press Enter for a new one.",
    ]);
  });

  it("announces refused attempts, at most one line in each gap", () => {
    const at = { now: T0 };
    const { t, lines } = terminal(at);
    for (let i = 0; i < 5; i += 1) t.onEvent({ kind: "refused" });
    expect(lines).toEqual([
      "10:00:00 UTC A connection attempt was refused (a code that is unknown, used or out of time).",
    ]);
    at.now = T0 + REFUSED_LINE_GAP_MS;
    t.onEvent({ kind: "refused" });
    expect(lines[1]).toBe(
      "10:00:10 UTC A connection attempt was refused (a code that is unknown, used or out of time). 4 more were not shown.",
    );
    expect(lines).toHaveLength(2);
  });

  it("Enter asks for a link, saying so when a browser is already connected; r cuts off", () => {
    const at = { now: T0 };
    const { t, lines, calls } = terminal(at);
    t.onLine("");
    expect(lines).toEqual(["http://127.0.0.1:1/#code=CODE1"]);
    t.onEvent({ kind: "connected", number: 1, cancelled: 0 });
    lines.length = 0;
    t.onLine("");
    expect(lines).toEqual([
      "A browser is already connected. This link lets another browser in:",
      "http://127.0.0.1:1/#code=CODE2",
    ]);
    lines.length = 0;
    t.onLine(" R ");
    expect(calls).toEqual(["link", "link", "revoke", "link"]);
    expect(lines).toEqual([
      "Every connection was cut off. A browser that was open must be given this new link:",
      "http://127.0.0.1:1/#code=CODE3",
    ]);
  });

  it("prints neither a code nor a secret for a real connection", async () => {
    const { ui, events } = await start();
    const lines: string[] = [];
    const t = createTerminal(ui, (l) => lines.push(l));
    const code = codeOf(ui);
    const reply = await exchange(ui, code);
    const secret = (reply.body as { secret: string }).secret;
    await exchange(ui, "wrong-code-value");
    for (const e of events) t.onEvent(e);
    const printed = lines.join("\n") + JSON.stringify(events);
    expect(printed).not.toContain(code);
    expect(printed).not.toContain(secret);
    expect(printed).not.toContain("wrong-code-value");
    expect(lines.length).toBeGreaterThan(0);
  });
});

describe("held refusals and the connection number", () => {
  it("the held count is said when the gap is over, with no further attempt", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T10:00:00Z"));
    const lines: string[] = [];
    const t = createTerminal({ link: () => "L", revoke: () => undefined }, (l) => lines.push(l));
    for (let i = 0; i < 3; i += 1) t.onEvent({ kind: "refused" });
    expect(lines).toHaveLength(1);
    vi.advanceTimersByTime(REFUSED_LINE_GAP_MS);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe(
      "10:00:10 UTC A connection attempt was refused (a code that is unknown, used or out of time). 2 more were not shown.",
    );
    // Nothing is held now, so nothing more is said.
    vi.advanceTimersByTime(60_000);
    expect(lines).toHaveLength(2);
  });

  it("closing the terminal cancels the timer", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T10:00:00Z"));
    const lines: string[] = [];
    const t = createTerminal({ link: () => "L", revoke: () => undefined }, (l) => lines.push(l));
    t.onEvent({ kind: "refused" });
    t.onEvent({ kind: "refused" });
    t.close();
    vi.advanceTimersByTime(60_000);
    expect(lines).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("after a revoke the next browser is connection 1 again", async () => {
    const { ui, events } = await start();
    await exchange(ui, codeOf(ui));
    await exchange(ui, codeOf(ui));
    ui.revoke();
    await exchange(ui, codeOf(ui));
    expect(events.flatMap((e) => (e.kind === "connected" ? [e.number] : []))).toEqual([1, 2, 1]);
  });

  it("a connection says how many unused links it cancelled", async () => {
    const { ui, events } = await start();
    codeOf(ui);
    codeOf(ui);
    await exchange(ui, codeOf(ui));
    expect(events).toEqual([{ kind: "connected", number: 1, cancelled: 2 }]);
  });
});
