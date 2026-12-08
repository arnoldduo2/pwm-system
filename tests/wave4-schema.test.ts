import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TUNING } from "../src/config/tuning.js";
import { deleteSession } from "../src/sessions/ledger.js";
import { DB_FILENAME, openDb, schemaVersion, type BrainDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { createEntry, privacyDelete, saveProject } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld } from "./learning-world.js";

// Schema 19: the wave 4 tables, beside the entries. Nothing that exists is rewritten.

afterEach(cleanup);

const T0 = "2026-12-09T08:00:00.000Z";

const NEW_TABLES = [
  "shell_capture",
  "learn_write",
  "review_state",
  "decision_batch",
  "decision_batch_item",
] as const;

function exec(db: BrainDb, sql: string, ...params: (string | number | null)[]): void {
  db.sqlite.prepare(sql).run(...params);
}

function count(db: BrainDb, sql: string, ...params: string[]): number {
  return Number(db.sqlite.prepare(sql).get(...params)?.["n"] ?? 0);
}

function entry(db: BrainDb, id: string, projectId: string | null): void {
  createEntry(db, {
    id,
    type: "fact",
    scope: projectId === null ? "instance" : "project",
    scopeKey: projectId ?? "",
    text: `The fact called ${id}.`,
    triggers: [id],
    stability: "drift",
  });
}

function session(db: BrainDb, id: string, projectId: string): void {
  exec(
    db,
    `INSERT INTO session (id, host, host_session_id, project_id, cwd, started_at, last_seen_at)
     VALUES (?, 'claude-code', ?, ?, '/x', ?, ?)`,
    id,
    id,
    projectId,
    T0,
    T0,
  );
}

function proposal(db: BrainDb, projectId: string): number {
  return Number(
    db.sqlite
      .prepare(
        `INSERT INTO proposal (project_id, kind, payload, scope, scope_key, source_class, origin,
           content_hash, token_hash, status, created_at)
         VALUES (?, 'new-entry', '{}', 'project', ?, 'observed', 'agent', 'h', 't', 'open', ?)`,
      )
      .run(projectId, projectId, T0).lastInsertRowid,
  );
}

/** One row in every new table about `entryId`, written in `projectId` by `sessionId`. */
function fill(db: BrainDb, entryId: string, projectId: string, sessionId: string): number {
  const p = proposal(db, projectId);
  exec(
    db,
    `INSERT INTO shell_capture (project_id, root, folder, program, subcommand, exit_code, shell, at)
     VALUES (?, '/r', '/r/app', 'pnpm', 'test', 1, 'bash', ?)`,
    projectId,
    T0,
  );
  exec(
    db,
    `INSERT INTO learn_write (entry_id, kind, proposal_id, session_id, project_id, at)
     VALUES (?, 'new', ?, ?, ?, ?)`,
    entryId,
    p,
    sessionId,
    projectId,
    T0,
  );
  exec(
    db,
    "INSERT OR REPLACE INTO review_state (key, value, at) VALUES ('weekly_nudge_session', ?, ?)",
    sessionId,
    T0,
  );
  exec(
    db,
    `INSERT INTO decision_batch (id, project_id, session_id, note, created_at)
     VALUES (?, ?, ?, 'quokka', ?)`,
    `b-${projectId}`,
    projectId,
    sessionId,
    T0,
  );
  exec(
    db,
    "INSERT INTO decision_batch_item (batch_id, proposal_id) VALUES (?, ?)",
    `b-${projectId}`,
    p,
  );
  return p;
}

function v18(): { file: string } {
  const file = path.join(tmpDir(), DB_FILENAME);
  const old = openDb(file, { migrations: MIGRATIONS.slice(0, 18) });
  saveProject(old, { id: "one", name: "One", root: tmpDir("pb-one-") });
  entry(old, "inst-a", null);
  entry(old, "one-a", "one");
  session(old, "s1", "one");
  proposal(old, "one");
  old.close();
  return { file };
}

function tableNames(db: BrainDb): string[] {
  return db.sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((r) => String(r["name"]));
}

function dump(db: BrainDb, tables: readonly string[]): Record<string, unknown[]> {
  return Object.fromEntries(
    tables.map((t) => [t, db.sqlite.prepare(`SELECT * FROM "${t}"`).all()]),
  );
}

describe("schema 19", () => {
  it("migrates a v18 store changing no existing row", () => {
    const { file } = v18();
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 18) });
    const tables = tableNames(old).filter((t) => t !== "sqlite_sequence");
    const before = dump(old, tables);
    old.close();
    const db = openDb(file);
    expect(MIGRATIONS).toHaveLength(19);
    expect(schemaVersion(db)).toBe(19);
    expect(dump(db, tables)).toEqual(before);
    for (const t of NEW_TABLES) expect(count(db, `SELECT COUNT(*) AS n FROM ${t}`)).toBe(0);
    db.close();
  });

  it("forgetting an entry removes its learn_write rows", () => {
    const db = openDb(":memory:");
    saveProject(db, { id: "one", name: "One", root: tmpDir("pb-one-") });
    entry(db, "one-a", "one");
    entry(db, "one-b", "one");
    session(db, "s1", "one");
    exec(
      db,
      `INSERT INTO learn_write (entry_id, kind, session_id, project_id, at)
       VALUES ('one-a', 'new', 's1', 'one', ?), ('one-b', 'bump', 's1', 'one', ?)`,
      T0,
      T0,
    );
    privacyDelete(db, "one-a", "owner", "test");
    expect(count(db, "SELECT COUNT(*) AS n FROM learn_write WHERE entry_id = ?", "one-a")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM learn_write WHERE entry_id = ?", "one-b")).toBe(1);
    db.close();
  });

  it("project remove succeeds with a row in every new table", () => {
    const w = learningWorld();
    w.withDb((db) => {
      session(db, "s-shop", "shop");
      session(db, "s-depot", "depot");
      fill(db, "shop-pnpm", "shop", "s-shop");
      fill(db, "depot-pallets", "depot", "s-depot");
      // Written from the shop about an entry that stays.
      exec(
        db,
        `INSERT INTO learn_write (entry_id, kind, session_id, project_id, at)
         VALUES ('house-english', 'bump', 's-shop', 'shop', ?)`,
        T0,
      );
    });
    w.service.removeProject("shop");
    w.withDb((db) => {
      expect(count(db, "SELECT COUNT(*) AS n FROM shell_capture"), "shell_capture").toBe(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM learn_write"), "learn_write").toBe(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM decision_batch"), "decision_batch").toBe(1);
      expect(count(db, "SELECT COUNT(*) AS n FROM decision_batch_item"), "item").toBe(1);
      expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    });
  });

  it("session delete sets session_id to NULL on learn_write and deletes the session's batches", () => {
    const db = openDb(":memory:");
    saveProject(db, { id: "one", name: "One", root: tmpDir("pb-one-") });
    entry(db, "one-a", "one");
    session(db, "s1", "one");
    fill(db, "one-a", "one", "s1");
    deleteSession(db, "s1");
    expect(count(db, "SELECT COUNT(*) AS n FROM learn_write WHERE session_id = ?", "s1")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM learn_write")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM decision_batch")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM decision_batch_item")).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS n FROM review_state WHERE value = ?", "s1")).toBe(0);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.close();
  });

  it("refuses an unknown shell and an unknown kind", () => {
    const db = openDb(":memory:");
    saveProject(db, { id: "one", name: "One", root: tmpDir("pb-one-") });
    entry(db, "one-a", "one");
    expect(() => {
      exec(
        db,
        `INSERT INTO shell_capture (project_id, root, folder, program, exit_code, shell, at)
         VALUES ('one', '/r', '/r', 'pnpm', 0, 'zsh', ?)`,
        T0,
      );
    }).toThrow();
    expect(() => {
      exec(db, "INSERT INTO learn_write (entry_id, kind, at) VALUES ('one-a', 'rewrite', ?)", T0);
    }).toThrow();
    db.close();
  });

  it("adds the wave 4 limits", () => {
    expect(TUNING).toMatchObject({
      learnNewPerSession: 5,
      learnNewPerDay: 20,
      learnBumpPerSession: 20,
      learnMaxConfidence: 3,
      weeklyNudgeDays: 7,
      shellRetentionDays: 30,
      shellDigestLines: 8,
      shellSpoolMaxBytes: 1_048_576,
      batchMax: 15,
    });
  });
});
