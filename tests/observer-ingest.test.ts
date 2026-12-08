import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALLOWLIST_FILE, allowlistDir } from "../src/config/allowlist.js";
import { spoolPaths } from "../src/observer/spool.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// The spool reaches the store through the service and the Claude Code hooks, and only when the
// owner has allowed it.

afterEach(cleanup);

const TAB = String.fromCharCode(9);
const NL = String.fromCharCode(10);

function allow(w: LearningWorld, body: unknown): void {
  const dir = allowlistDir(w.home);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ALLOWLIST_FILE), JSON.stringify(body));
}

function spool(w: LearningWorld, lines: string[]): string {
  const file = spoolPaths(allowlistDir(w.home)).spool;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join(NL) + NL);
  return file;
}

function line(w: LearningWorld, folder: string, program = "pnpm", sub = "test", code = "0") {
  const at = String(Math.floor(w.clock().getTime() / 1000) - 30);
  return ["v1", "bash", at, code, program, sub, folder].join(TAB);
}

const count = (w: LearningWorld) =>
  w.withDb((db) =>
    Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM shell_capture").get()?.["n"]),
  );

describe("ingest through the service", () => {
  it("takes the spool when the allowlist allows shell capture", () => {
    const w = learningWorld();
    allow(w, { version: 1, roots: [w.shop], observe: { shell: true } });
    const file = spool(w, [line(w, w.shop), line(w, w.outside)]);
    expect(w.service.ingestShell()).toEqual({ read: 2, kept: 1, dropped: 1 });
    expect(count(w)).toBe(1);
    expect(fs.existsSync(file)).toBe(false);
    // The roots copy the shells read now lists the root.
    const roots = fs.readFileSync(spoolPaths(allowlistDir(w.home)).roots, "utf8");
    expect(roots).toContain(w.shop);
  });

  it("with no allowlist file, shell capture is off: the spool is deleted unread", () => {
    const w = learningWorld();
    const file = spool(w, [line(w, w.shop)]);
    expect(w.service.ingestShell().kept).toBe(0);
    expect(count(w)).toBe(0);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("with shell switched off in the allowlist, nothing is taken and the roots copy empties", () => {
    const w = learningWorld();
    allow(w, { version: 1, roots: [w.shop], observe: { shell: true } });
    w.service.ingestShell();
    allow(w, { version: 1, roots: [w.shop], observe: { shell: false } });
    spool(w, [line(w, w.shop)]);
    w.service.ingestShell();
    expect(count(w)).toBe(0);
    expect(fs.readFileSync(spoolPaths(allowlistDir(w.home)).roots, "utf8")).toBe("");
  });

  it("PROJECT_BRAIN_CAPTURE=off turns ingest off and leaves the spool alone", () => {
    const w = learningWorld();
    allow(w, { version: 1, roots: [w.shop], observe: { shell: true } });
    const file = spool(w, [line(w, w.shop)]);
    const off = w.with({ env: { PROJECT_BRAIN_CAPTURE: "off" } });
    expect(off.ingestShell()).toEqual({ read: 0, kept: 0, dropped: 0 });
    expect(fs.existsSync(file)).toBe(true);
    expect(count(w)).toBe(0);
  });

  it("the kill switch turns ingest off and leaves the spool alone", () => {
    const w = learningWorld();
    allow(w, { version: 1, roots: [w.shop], observe: { shell: true } });
    const file = spool(w, [line(w, w.shop)]);
    const off = w.with({ env: { PROJECT_BRAIN_DISABLED: "1" } });
    expect(() => off.ingestShell()).toThrow();
    expect(fs.existsSync(file)).toBe(true);
    expect(count(w)).toBe(0);
  });
});

describe("ingest from the hooks", () => {
  it("session start and the end of a task bring the spool in, and say nothing about it", () => {
    const w = learningWorld();
    allow(w, { version: 1, roots: [w.shop], observe: { shell: true } });
    const adapter = createClaudeCodeAdapter(w.service, w.shop, { home: w.home });
    spool(w, [line(w, w.shop)]);
    const start = adapter.handle(
      "session-start",
      JSON.stringify({ session_id: "ing-1", cwd: w.shop }),
    );
    expect(start).not.toMatch(/spool|shell capture|ran d+ time/i);
    expect(count(w)).toBe(1);
    spool(w, [line(w, w.shop, "git", "status", "1")]);
    adapter.handle("stop", JSON.stringify({ session_id: "ing-1", cwd: w.shop }));
    expect(count(w)).toBe(2);
  });

  it("a hook never fails the session when the allowlist is broken", () => {
    const w = learningWorld();
    const dir = allowlistDir(w.home);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, ALLOWLIST_FILE), "{ nope");
    const adapter = createClaudeCodeAdapter(w.service, w.shop, { home: w.home });
    expect(() =>
      adapter.handle("session-start", JSON.stringify({ session_id: "ing-2", cwd: w.shop })),
    ).not.toThrow();
  });
});

describe("the digest", () => {
  it("is for the session's own project and window", () => {
    const w = learningWorld();
    allow(w, { version: 1, roots: [w.shop, w.depot], observe: { shell: true } });
    const adapter = createClaudeCodeAdapter(w.service, w.shop, { home: w.home });
    adapter.handle("session-start", JSON.stringify({ session_id: "dig-1", cwd: w.shop }));
    w.advance(60_000);
    spool(w, [
      line(w, w.shop, "pnpm", "test", "1"),
      line(w, w.shop, "pnpm", "test", "0"),
      line(w, w.depot, "make", "", "0"),
    ]);
    w.service.ingestShell();
    expect(w.service.shellDigest({ host: "claude-code", hostSessionId: "dig-1" })).toEqual([
      "pnpm test ran 2 times, 1 failed (exit 1)",
    ]);
    expect(w.service.shellDigest({ host: "claude-code", hostSessionId: "nobody" })).toEqual([]);
  });
});
