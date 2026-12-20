import { afterEach, describe, expect, it } from "vitest";
import { createEntry } from "../src/storage/store.js";
import type { SystemReply } from "../src/ui/types.js";
import { cleanup } from "./helpers.js";
import { closeServers, get, withStore, world, type World } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

const DAY = 86_400_000;
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString();

const system = (w: World) => get<SystemReply>(w.brain, "/api/system");
const host = (body: SystemReply, id: string) => {
  const found = body.hosts.find((h) => h.id === id);
  if (found === undefined) throw new Error(`no host ${id}`);
  return found;
};

function stamp(w: World, id: string, when: string): void {
  withStore(w.brain, (db) => {
    db.sqlite
      .prepare("UPDATE session SET started_at = ?, last_seen_at = ? WHERE id = ?")
      .run(when, when, id);
  });
}

describe("ui system", () => {
  it("lists the five hosts in order, with seen false for one the store never saw", async () => {
    const w = world();
    const { status, body } = await system(w);
    expect(status).toBe(200);
    expect(body.hosts.map((h) => [h.id, h.label])).toEqual([
      ["claude-code", "Claude Code"],
      ["codex", "Codex"],
      ["opencode", "OpenCode"],
      ["antigravity", "Antigravity"],
      ["mcp", "MCP"],
    ]);
    for (const h of body.hosts)
      expect(h).toMatchObject({ seen: false, lastSeenAt: null, sessions7d: 0 });
    expect(body.windowDays).toBe(7);
  });

  it("counts match the seeded data, and the 7-day window leaves out an 8-day-old session", async () => {
    const w = world();
    w.open("c1", w.shop, "claude-code");
    w.open("c2", w.shop, "claude-code");
    const old = w.open("c3", w.shop, "claude-code");
    stamp(w, old, ago(8));
    const fresh = w.open("x1", w.shop, "codex");
    const fresh_at = ago(6);
    stamp(w, fresh, fresh_at);
    const oldCodex = w.open("x2", w.vault, "codex");
    stamp(w, oldCodex, ago(30));
    w.open("o1", w.shop, "opencode");
    const only = w.open("m1", w.shop, "mcp");
    const mcp_at = ago(40);
    stamp(w, only, mcp_at);
    w.brain.service.saveSessionRecord({ cwd: w.shop, session: fresh, title: "A stretch" });
    w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop });
    withStore(w.brain, (db) => {
      createEntry(db, {
        id: "shop-old",
        type: "fact",
        scope: "project",
        scopeKey: "shop",
        text: "An old fact.",
        triggers: ["old"],
        stability: "decision",
      });
      db.sqlite.prepare("UPDATE entry SET state = 'archived' WHERE id = 'shop-old'").run();
      db.sqlite
        .prepare(
          `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
             content_hash, token_hash, status, created_at)
           VALUES (?, 'shop', ?, '{}', 'project', 'stated', 'agent', 'h', ?, ?, ?)`,
        )
        .run(1, "new-entry", "t1", "open", ago(1));
      db.sqlite
        .prepare(
          `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
             content_hash, token_hash, status, created_at)
           VALUES (?, 'shop', ?, '{}', 'project', 'stated', 'agent', 'h', ?, ?, ?)`,
        )
        .run(2, "pitfall", "t2", "open", ago(1));
      db.sqlite
        .prepare(
          `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
             content_hash, token_hash, status, created_at)
           VALUES (?, 'shop', ?, '{}', 'instance', 'stated', 'agent', 'h', ?, ?, ?)`,
        )
        .run(3, "revision", "t3", "open", ago(1));
      db.sqlite
        .prepare(
          `INSERT INTO review_item (kind, reason, project_id, proposal_id, state, outcome,
             settled_at, created_at)
           VALUES ('discovery', 'proposal', 'shop', 1, 'open', NULL, NULL, ?)`,
        )
        .run(ago(1));
      db.sqlite
        .prepare(
          `INSERT INTO review_item (kind, reason, project_id, proposal_id, state, outcome,
             settled_at, created_at)
           VALUES ('discovery', 'proposal', 'shop', 2, 'closed', 'rejected', ?, ?)`,
        )
        .run(ago(1), ago(2));
      const handoff = db.sqlite.prepare(
        `INSERT INTO handoff (project_id, host, command, reason, state, created_at, updated_at)
         VALUES ('shop', 'codex', 'x', 'y', ?, ?, ?)`,
      );
      handoff.run("open", ago(1), ago(1));
      handoff.run("open", ago(1), ago(1));
      handoff.run("done", ago(1), ago(1));
      const trace = db.sqlite.prepare(
        "INSERT INTO task_trace (id, host, instructions, opened_at) VALUES (?, 'codex', '', ?)",
      );
      trace.run("t-new-1", ago(1));
      trace.run("t-new-2", ago(6));
      trace.run("t-old", ago(8));
    });
    const { body } = await system(w);
    expect(host(body, "claude-code")).toMatchObject({ seen: true, sessions7d: 2 });
    expect(host(body, "codex")).toMatchObject({ seen: true, sessions7d: 1 });
    expect(host(body, "codex").lastSeenAt).not.toBeNull();
    expect(host(body, "mcp").lastSeenAt).toBe(mcp_at);
    expect(host(body, "opencode")).toMatchObject({ seen: true, sessions7d: 1 });
    expect(host(body, "mcp")).toMatchObject({ seen: true, sessions7d: 0 });
    expect(host(body, "antigravity")).toMatchObject({
      seen: false,
      lastSeenAt: null,
      sessions7d: 0,
    });
    expect(body.store).toEqual({
      entriesByState: { active: 3, archived: 1, superseded: 0, disputed: 0 },
      documents: 1,
      sessionRecords: 1,
      openReviewItems: 1,
      openProposals: 3,
      traces7d: 2,
    });
    expect(body.out).toEqual({ openHandoffs: 2, findingsMax: 2 });
  });

  it("counts a disputed entry as disputed, not active", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      db.sqlite
        .prepare(
          "INSERT INTO dispute (a_id, b_id, opened_at) VALUES ('shop-cents', 'shop-gone', ?)",
        )
        .run(ago(1));
    });
    const { body } = await system(w);
    expect(body.store.entriesByState).toEqual({
      active: 1,
      archived: 0,
      superseded: 0,
      disputed: 2,
    });
  });

  it("carries no word of a sensitive entry, its trigger, command rule or reason", async () => {
    const w = world();
    const WORDS = [
      "quince-text",
      "quince-trigger",
      "quince-cmd",
      "quince-instead",
      "quince-reason",
    ];
    withStore(w.brain, (db) => {
      createEntry(db, {
        id: "shop-quince",
        type: "constraint",
        scope: "project",
        scopeKey: "shop",
        text: "Never run quince-text unasked.",
        triggers: ["quince-trigger"],
        stability: "decision",
        sensitive: true,
        action: { action: "ask-first", commands: ["quince-cmd"], instead: "quince-instead" },
      });
      db.sqlite
        .prepare(
          `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
             target_entry_id, content_hash, token_hash, status, created_at)
           VALUES (9, 'shop', 'pitfall', ?, 'project', 'stated', 'agent', 'shop-quince',
             'h', 't', 'open', ?)`,
        )
        .run(JSON.stringify({ reason: "quince-reason", pitfall: "quince-text" }), ago(1));
    });
    const { status, body } = await system(w);
    expect(status).toBe(200);
    const text = JSON.stringify(body);
    for (const word of WORDS) expect(text).not.toContain(word);
    expect(body.out.findingsMax).toBe(1);
  });

  it("writes nothing: every table keeps its row count", async () => {
    const w = world();
    w.open("a", w.shop, "codex");
    const counts = (): Record<string, number> =>
      withStore(w.brain, (db) => {
        const out: Record<string, number> = {};
        for (const t of db.sqlite
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
          )
          .all()) {
          const name = String(t["name"]);
          out[name] = Number(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get()?.["n"]);
        }
        return out;
      });
    const before = counts();
    await system(w);
    await system(w);
    expect(counts()).toEqual(before);
  });
});
