import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { VERSION } from "../src/config/limits.js";
import { KEEP_MS, deleteSession, pruneWorkingMemory } from "../src/sessions/ledger.js";
import { DB_FILENAME, openDb, schemaVersion, type BrainDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { removeProject } from "../src/storage/remove-project.js";
import { addTrace, createEntry, privacyDelete, saveProject } from "../src/storage/store.js";
import { currentTrace, openTrace, traceEvent } from "../src/storage/trace.js";
import { cleanup, tmpDir } from "./helpers.js";

// Schema 20: one trace per task and its events, beside everything else.

afterEach(cleanup);

const T0 = "2026-12-16T08:00:00.000Z";

function exec(db: BrainDb, sql: string, ...params: (string | number | null)[]): number {
  return Number(db.sqlite.prepare(sql).run(...params).lastInsertRowid);
}

function count(db: BrainDb, sql: string, ...params: (string | number)[]): number {
  return Number(db.sqlite.prepare(sql).get(...params)?.["n"] ?? 0);
}

const traces = (db: BrainDb) => count(db, "SELECT COUNT(*) AS n FROM task_trace");
const events = (db: BrainDb) => count(db, "SELECT COUNT(*) AS n FROM trace_event");
const noOrphans = (db: BrainDb) => {
  expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(
    count(
      db,
      "SELECT COUNT(*) AS n FROM trace_event WHERE trace_id NOT IN (SELECT id FROM task_trace)",
    ),
  ).toBe(0);
};

function entry(db: BrainDb, id: string, projectId: string): void {
  createEntry(db, {
    id,
    type: "fact",
    scope: "project",
    scopeKey: projectId,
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

function world(now: () => Date = () => new Date(T0)): BrainDb {
  const db = openDb(":memory:", { now });
  saveProject(db, { id: "one", name: "One", root: tmpDir("pb-one-") });
  saveProject(db, { id: "two", name: "Two", root: tmpDir("pb-two-") });
  session(db, "s1", "one");
  session(db, "s2", "two");
  return db;
}

function retrieval(db: BrainDb, projectId: string, lookupProjectId: string | null): string {
  return String(
    addTrace(db, {
      projectId,
      lookupProjectId,
      sessionId: null,
      taskText: "a task",
      matchClass: "related-but-novel",
      selected: [],
      rejected: [],
      tokens: 0,
      overflow: false,
    }),
  );
}

describe("schema 20", () => {
  it("migrates a v19 store changing no existing row", () => {
    const file = path.join(tmpDir(), DB_FILENAME);
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 19) });
    saveProject(old, { id: "one", name: "One", root: tmpDir("pb-one-") });
    entry(old, "one-a", "one");
    session(old, "s1", "one");
    retrieval(old, "one", null);
    const tables = old.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'sqlite_sequence'")
      .all()
      .map((r) => String(r["name"]));
    const dump = (db: BrainDb) =>
      Object.fromEntries(
        tables.map((t) => [t, db.sqlite.prepare(`SELECT * FROM "${t}"`).all()]),
      );
    const before = dump(old);
    old.close();

    const db = openDb(file);
    expect(MIGRATIONS).toHaveLength(20);
    expect(schemaVersion(db)).toBe(20);
    expect(dump(db)).toEqual(before);
    expect(traces(db)).toBe(0);
    expect(events(db)).toBe(0);
    db.close();
  });

  it("opens a trace with a random id and the bundle version, and finds the newest", () => {
    let now = new Date(T0);
    const db = world(() => now);
    expect(currentTrace(db, "s1")).toBeNull();
    const first = openTrace(db, { sessionId: "s1", projectId: "one", host: "claude-code" });
    expect(first).toMatch(/^tr-[0-9a-f]{12}$/);
    // Two in the same millisecond: the later one is the current one.
    const second = openTrace(db, { sessionId: "s1", projectId: "one", host: "claude-code" });
    expect(currentTrace(db, "s1")).toBe(second);
    now = new Date("2026-12-16T09:00:00.000Z");
    openTrace(db, { sessionId: "s2", projectId: "two", host: "opencode" });
    expect(currentTrace(db, "s1")).toBe(second);
    expect(db.sqlite.prepare("SELECT * FROM task_trace WHERE id = ?").get(first)).toMatchObject({
      session_id: "s1",
      project_id: "one",
      host: "claude-code",
      instructions: VERSION,
      opened_at: T0,
    });
    db.close();
  });

  it("refuses an unknown kind and an event without a trace", () => {
    const db = world();
    const id = openTrace(db, { sessionId: "s1", projectId: "one", host: "claude-code" });
    for (const kind of ["retrieval", "route", "tool", "write"] as const) {
      traceEvent(db, id, kind, null);
    }
    expect(events(db)).toBe(4);
    expect(() => {
      exec(db, "INSERT INTO trace_event (trace_id, kind, at) VALUES (?, 'prompt', ?)", id, T0);
    }).toThrow();
    expect(() => {
      traceEvent(db, "tr-000000000000", "tool", null);
    }).toThrow();
    db.close();
  });

  it("session delete removes the session's traces and only those", () => {
    const db = world();
    const mine = openTrace(db, { sessionId: "s1", projectId: "one", host: "claude-code" });
    const other = openTrace(db, { sessionId: "s2", projectId: "two", host: "claude-code" });
    traceEvent(db, mine, "tool", null, { tool: "Bash", ok: true });
    traceEvent(db, other, "tool", null, { tool: "Bash", ok: true });
    deleteSession(db, "s1");
    expect(traces(db)).toBe(1);
    expect(events(db)).toBe(1);
    expect(currentTrace(db, "s2")).toBe(other);
    noOrphans(db);
    db.close();
  });

  it("project remove takes its traces, and events about its retrievals on other traces", () => {
    const db = world();
    const gone = openTrace(db, { sessionId: "s1", projectId: "one", host: "claude-code" });
    // Filed under the other project but opened by this project's session.
    const strayed = openTrace(db, { sessionId: "s1", projectId: null, host: "claude-code" });
    const kept = openTrace(db, { sessionId: "s2", projectId: "two", host: "claude-code" });
    traceEvent(db, gone, "retrieval", retrieval(db, "one", null));
    traceEvent(db, strayed, "tool", null);
    traceEvent(db, kept, "retrieval", retrieval(db, "two", "one"));
    const own = retrieval(db, "two", null);
    traceEvent(db, kept, "retrieval", own);
    removeProject(db, tmpDir("pb-store-"), "one");
    expect(traces(db)).toBe(1);
    expect(db.sqlite.prepare("SELECT trace_id, ref FROM trace_event").all()).toEqual([
      { trace_id: kept, ref: own },
    ]);
    noOrphans(db);
    db.close();
  });

  it("privacy delete removes the write events about the entry and its proposals", () => {
    const db = world();
    entry(db, "one-a", "one");
    entry(db, "one-b", "one");
    const proposal = exec(
      db,
      `INSERT INTO proposal (project_id, kind, payload, scope, scope_key, source_class, origin,
         content_hash, token_hash, status, created_at, decided_at, decided_by, result_entry_id)
       VALUES ('one', 'new-entry', '{}', 'project', 'one', 'observed', 'agent', 'h', 't',
         'approved', ?, ?, 'owner-cli', 'one-a')`,
      T0,
      T0,
    );
    const id = openTrace(db, { sessionId: "s1", projectId: "one", host: "claude-code" });
    for (const subject of ["one-a", `p${String(proposal)}`, "one-b"]) {
      const audit = exec(
        db,
        "INSERT INTO audit_event (at, actor, kind, subject, detail) VALUES (?, 'agent', 'x', ?, '{}')",
        T0,
        subject,
      );
      traceEvent(db, id, "write", String(audit));
    }
    privacyDelete(db, "one-a", "owner", "test");
    const left = db.sqlite
      .prepare(
        `SELECT a.subject FROM trace_event t JOIN audit_event a ON a.id = CAST(t.ref AS INTEGER)
         WHERE t.kind = 'write' AND a.kind = 'x'`,
      )
      .all();
    expect(left).toEqual([{ subject: "one-b" }]);
    noOrphans(db);
    db.close();
  });

  it("prunes events after 90 days, and a trace once nothing of it is left", () => {
    let now = new Date(T0);
    const db = world(() => now);
    const old = openTrace(db, { sessionId: "s1", projectId: "one", host: "claude-code" });
    const long = openTrace(db, { sessionId: "s2", projectId: "two", host: "claude-code" });
    traceEvent(db, old, "tool", null);
    traceEvent(db, long, "tool", null);
    now = new Date(Date.parse(T0) + KEEP_MS.trace - 1000);
    traceEvent(db, long, "tool", "later");
    pruneWorkingMemory(db);
    expect(traces(db)).toBe(2);
    now = new Date(Date.parse(T0) + KEEP_MS.trace + 1000);
    pruneWorkingMemory(db);
    expect(db.sqlite.prepare("SELECT id FROM task_trace").all()).toEqual([{ id: long }]);
    expect(db.sqlite.prepare("SELECT ref FROM trace_event").all()).toEqual([{ ref: "later" }]);
    noOrphans(db);
    db.close();
  });
});
