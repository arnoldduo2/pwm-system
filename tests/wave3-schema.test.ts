import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deleteSession } from "../src/sessions/ledger.js";
import { DB_FILENAME, openDb, schemaVersion, type BrainDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { createEntry, privacyDelete, saveProject } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld } from "./learning-world.js";

// Schema 18: the wave 3 tables, beside the entries. Nothing that exists is rewritten.

afterEach(cleanup);

const T0 = "2026-12-01T08:00:00.000Z";

const NEW_TABLES = [
  "entry_action",
  "constraint_event",
  "handoff",
  "skill_record",
  "skill_outcome",
  "finding_verification",
  "decision_record",
  "project_stack",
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
    `INSERT INTO entry_action (entry_id, revision, action, commands, instead)
     VALUES (?, 1, 'hand-off', '["netsh"]', 'ask the owner')`,
    entryId,
  );
  exec(
    db,
    `INSERT INTO constraint_event (entry_id, kind, session_id, project_id, at)
     VALUES (?, 'surfaced', ?, ?, ?)`,
    entryId,
    sessionId,
    projectId,
    T0,
  );
  exec(
    db,
    `INSERT INTO handoff (project_id, session_id, host, command, reason, entry_id, state, note,
       created_at, updated_at)
     VALUES (?, ?, 'claude-code', 'netsh quokka', 'quokka reason', ?, 'open', 'quokka note', ?, ?)`,
    projectId,
    sessionId,
    entryId,
    T0,
    T0,
  );
  exec(db, "INSERT INTO skill_record (entry_id, origin, notes) VALUES (?, 'built', 'n')", entryId);
  exec(
    db,
    `INSERT INTO skill_outcome (entry_id, revision, outcome, note, session_id, project_id, source, at)
     VALUES (?, 1, 'failed', 'quokka', ?, ?, 'agent', ?)`,
    entryId,
    sessionId,
    projectId,
    T0,
  );
  exec(
    db,
    `INSERT INTO finding_verification (proposal_id, session_id, source, kind, pointer, at)
     VALUES (?, ?, 'agent', 'file', 'src/quokka.ts', ?)`,
    p,
    sessionId,
    T0,
  );
  exec(
    db,
    "INSERT INTO decision_record (entry_id, effective_at) VALUES (?, ?)",
    entryId,
    "2027-01-01",
  );
  exec(db, "INSERT OR IGNORE INTO project_stack (project_id, item) VALUES (?, 'node')", projectId);
  return p;
}

function reviewRows(db: BrainDb): void {
  const p = proposal(db, "one");
  exec(
    db,
    `INSERT INTO review_item (id, kind, reason, project_id, proposal_id, state, created_at)
     VALUES (7, 'discovery', 'proposal', 'one', ?, 'open', ?)`,
    p,
    T0,
  );
  exec(
    db,
    `INSERT INTO review_item (id, kind, reason, project_id, entry_id, state, escalation, created_at)
     VALUES (9, 'flag', 'conflict', 'one', 'one-a', 'escalated', 'born-flag', ?)`,
    T0,
  );
  exec(
    db,
    `INSERT INTO review_assessment (item_id, verdict, reasoning, assessor, created_at)
     VALUES (9, 'confirm', 'looks right', 'owner', ?)`,
    T0,
  );
  // An id handed out and since removed must never be handed out again.
  exec(
    db,
    `INSERT INTO review_item (id, kind, reason, entry_id, state, escalation, created_at)
     VALUES (30, 'flag', 'conflict', 'inst-a', 'escalated', 'born-flag', ?)`,
    T0,
  );
  exec(db, "DELETE FROM review_item WHERE id = 30");
}

function v17(): { file: string } {
  const file = path.join(tmpDir(), DB_FILENAME);
  const old = openDb(file, { migrations: MIGRATIONS.slice(0, 17) });
  saveProject(old, { id: "one", name: "One", root: tmpDir("pb-one-") });
  entry(old, "inst-a", null);
  entry(old, "one-a", "one");
  session(old, "s1", "one");
  reviewRows(old);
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

describe("schema 18", () => {
  it("migrates a v17 store changing no existing row", () => {
    const { file } = v17();
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 17) });
    const tables = tableNames(old).filter((t) => t !== "sqlite_sequence");
    const before = dump(old, tables);
    old.close();
    const db = openDb(file);
    expect(MIGRATIONS).toHaveLength(18);
    expect(schemaVersion(db)).toBe(18);
    expect(dump(db, tables)).toEqual(before);
    for (const t of NEW_TABLES) expect(count(db, `SELECT COUNT(*) AS n FROM ${t}`)).toBe(0);
    db.close();
  });

  it("keeps review items and their assessments through the rebuild", () => {
    const { file } = v17();
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 17) });
    const indexes = (db: BrainDb) =>
      db.sqlite
        .prepare(
          `SELECT name, tbl_name, sql FROM sqlite_master
           WHERE type = 'index' AND tbl_name IN ('review_item', 'review_assessment') ORDER BY name`,
        )
        .all();
    const columns = (db: BrainDb) => db.sqlite.prepare("PRAGMA table_info(review_item)").all();
    const before = { indexes: indexes(old), columns: columns(old) };
    old.close();
    const db = openDb(file);
    expect(indexes(db)).toEqual(before.indexes);
    expect(columns(db)).toEqual(before.columns);
    expect(db.sqlite.prepare("SELECT id FROM review_item ORDER BY id").all()).toEqual([
      { id: 7 },
      { id: 9 },
    ]);
    expect(
      db.sqlite
        .prepare(
          `SELECT r.id FROM review_assessment a JOIN review_item r ON r.id = a.item_id`,
        )
        .all(),
    ).toEqual([{ id: 9 }]);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(
      db.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = 'review_assessment'").get()?.[
        "sql"
      ],
    ).toContain("review_item(id)");
    const next = db.sqlite
      .prepare(
        `INSERT INTO review_item (kind, reason, entry_id, state, escalation, created_at)
         VALUES ('flag', 'conflict', 'inst-a', 'escalated', 'born-flag', ?)`,
      )
      .run(T0).lastInsertRowid;
    expect(Number(next)).toBe(31);
    db.close();
  });

  it("accepts the two new reasons and refuses an unknown one", () => {
    const db = openDb(":memory:");
    entry(db, "inst-a", null);
    const insert = (reason: string) => {
      exec(
        db,
        `INSERT INTO review_item (kind, reason, entry_id, state, escalation, created_at)
         VALUES ('flag', ?, 'inst-a', 'escalated', 'born-flag', ?)`,
        reason,
        T0,
      );
    };
    insert("poor-skill");
    insert("constraint-passed");
    expect(() => {
      insert("something-else");
    }).toThrow();
    db.close();
  });

  it("forgetting an entry removes its action, events, skill and decision rows and empties hand-offs that name it", () => {
    const db = openDb(":memory:");
    saveProject(db, { id: "one", name: "One", root: tmpDir("pb-one-") });
    entry(db, "one-a", "one");
    entry(db, "one-b", "one");
    session(db, "s1", "one");
    fill(db, "one-a", "one", "s1");
    fill(db, "one-b", "one", "s1");
    privacyDelete(db, "one-a", "owner", "test");
    for (const t of [
      "entry_action",
      "constraint_event",
      "skill_record",
      "skill_outcome",
      "decision_record",
    ]) {
      expect(count(db, `SELECT COUNT(*) AS n FROM ${t} WHERE entry_id = ?`, "one-a"), t).toBe(0);
      expect(count(db, `SELECT COUNT(*) AS n FROM ${t} WHERE entry_id = ?`, "one-b"), t).toBe(1);
    }
    expect(
      db.sqlite.prepare("SELECT command, reason, note, entry_id, state FROM handoff ORDER BY id").all(),
    ).toEqual([
      { command: "", reason: "", note: "", entry_id: null, state: "cancelled" },
      {
        command: "netsh quokka",
        reason: "quokka reason",
        note: "quokka note",
        entry_id: "one-b",
        state: "open",
      },
    ]);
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
        `INSERT INTO constraint_event (entry_id, kind, session_id, project_id, at)
         VALUES ('house-english', 'blocked', 's-shop', 'shop', ?)`,
        T0,
      );
      exec(
        db,
        `INSERT INTO skill_outcome (entry_id, revision, outcome, session_id, project_id, source, at)
         VALUES ('house-english', 1, 'success', 's-shop', 'shop', 'agent', ?)`,
        T0,
      );
    });
    w.service.removeProject("shop");
    w.withDb((db) => {
      for (const t of NEW_TABLES) expect(count(db, `SELECT COUNT(*) AS n FROM ${t}`), t).toBe(1);
      expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    });
  });

  it("session delete leaves no row naming the session", () => {
    const db = openDb(":memory:");
    saveProject(db, { id: "one", name: "One", root: tmpDir("pb-one-") });
    entry(db, "one-a", "one");
    session(db, "s1", "one");
    fill(db, "one-a", "one", "s1");
    deleteSession(db, "s1");
    for (const t of ["constraint_event", "skill_outcome", "finding_verification", "handoff"]) {
      expect(count(db, `SELECT COUNT(*) AS n FROM ${t} WHERE session_id = ?`, "s1"), t).toBe(0);
    }
    for (const t of ["constraint_event", "skill_outcome", "finding_verification"]) {
      expect(count(db, `SELECT COUNT(*) AS n FROM ${t}`), t).toBe(1);
    }
    expect(count(db, "SELECT COUNT(*) AS n FROM handoff")).toBe(0);
    db.close();
  });
});
