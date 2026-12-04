import { afterEach, describe, expect, it } from "vitest";
import {
  addDependency,
  closeDispute,
  dependentsOf,
  forgetMemoryRecords,
  openDispute,
  openDisputesOf,
  recordCheck,
  recordSignal,
} from "../src/memory/records.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { createEntry, saveProject } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld } from "./learning-world.js";
import path from "node:path";

afterEach(cleanup);

const TABLES = ["entry_check", "entry_signal", "entry_depends", "dispute"] as const;

function entry(db: BrainDb, id: string, projectId: string | null = null): void {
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

function rowCounts(db: BrainDb): Record<string, number> {
  return Object.fromEntries(
    TABLES.map((t) => [
      t,
      Number(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()?.["n"]),
    ]),
  );
}

function memoryStore(clock?: () => Date): BrainDb {
  const db = openDb(":memory:", clock === undefined ? {} : { now: clock });
  saveProject(db, { id: "one", name: "One", root: tmpDir("pb-one-") });
  saveProject(db, { id: "two", name: "Two", root: tmpDir("pb-two-") });
  entry(db, "inst-a");
  entry(db, "one-a", "one");
  entry(db, "one-b", "one");
  entry(db, "two-a", "two");
  return db;
}

/** One row in every new table, about entries of the shop and one instance entry. */
function fill(db: BrainDb, projectEntry: string, other: string, session: string | null): void {
  recordCheck(db, projectEntry, 1, "failed");
  recordSignal(db, {
    entryId: projectEntry,
    signal: "restated",
    sessionId: session,
    projectId: "shop",
  });
  addDependency(db, projectEntry, other);
  openDispute(db, projectEntry, other);
}

describe("memory records", () => {
  it("migrates a v16 store without changing entry or revision rows", () => {
    const file = path.join(tmpDir(), DB_FILENAME);
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 16) });
    saveProject(old, { id: "one", name: "One", root: tmpDir("pb-one-") });
    entry(old, "inst-a");
    entry(old, "one-a", "one");
    const dump = (db: BrainDb) =>
      ["entry", "entry_revision", "entry_phrase", "audit_event", "project"].map((t) =>
        db.sqlite.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all(),
      );
    const before = dump(old);
    old.close();
    const db = openDb(file);
    expect(MIGRATIONS).toHaveLength(18);
    expect(dump(db)).toEqual(before);
    expect(rowCounts(db)).toEqual({
      entry_check: 0,
      entry_signal: 0,
      entry_depends: 0,
      dispute: 0,
    });
    db.close();
  });

  it("records one identical check per day", () => {
    let now = new Date("2026-11-01T08:00:00Z");
    const db = memoryStore(() => now);
    recordCheck(db, "inst-a", 1, "passed");
    now = new Date("2026-11-01T20:00:00Z");
    recordCheck(db, "inst-a", 1, "passed");
    expect(rowCounts(db)["entry_check"]).toBe(1);
    // A different outcome is a new fact; going back keeps one identical row, now the latest.
    recordCheck(db, "inst-a", 1, "failed");
    recordCheck(db, "inst-a", 1, "passed");
    expect(db.sqlite.prepare("SELECT outcome FROM entry_check ORDER BY at, id").all()).toEqual([
      { outcome: "failed" },
      { outcome: "passed" },
    ]);
    now = new Date("2026-11-02T08:00:00Z");
    recordCheck(db, "inst-a", 1, "passed");
    expect(rowCounts(db)["entry_check"]).toBe(3);
    db.close();
  });

  it("records one signal per entry per session, and any number from the owner", () => {
    const db = memoryStore();
    const send = (entryId: string, sessionId: string | null) =>
      recordSignal(db, { entryId, signal: "restated", sessionId, projectId: null });
    expect(send("inst-a", "s1")).toBe("recorded");
    expect(send("inst-a", "s1")).toBe("already");
    expect(send("one-a", "s1")).toBe("recorded");
    expect(send("inst-a", "s2")).toBe("recorded");
    expect(send("inst-a", null)).toBe("recorded");
    expect(send("inst-a", null)).toBe("recorded");
    expect(
      db.sqlite.prepare("SELECT source, COUNT(*) AS n FROM entry_signal GROUP BY source").all(),
    ).toEqual([
      { source: "agent", n: 3 },
      { source: "owner", n: 2 },
    ]);
    db.close();
  });

  it("keeps declared dependencies and audits every write", () => {
    const db = memoryStore();
    addDependency(db, "one-a", "inst-a");
    addDependency(db, "one-a", "inst-a");
    expect(dependentsOf(db, "inst-a")).toEqual(["one-a"]);
    expect(() => {
      addDependency(db, "one-a", "one-a");
    }).toThrow();
    expect(() => {
      addDependency(db, "one-a", "two-a");
    }).toThrow(/different projects/);
    recordCheck(db, "one-a", 1, "passed");
    recordSignal(db, { entryId: "one-a", signal: "unhelpful", sessionId: null, projectId: null });
    const dispute = openDispute(db, "one-a", "inst-a");
    closeDispute(db, dispute.id, "one-a", "owner");
    expect(
      db.sqlite
        .prepare("SELECT kind FROM audit_event WHERE kind LIKE 'memory.%' ORDER BY id")
        .all()
        .map((r) => r["kind"]),
    ).toEqual([
      "memory.depends",
      "memory.check",
      "memory.signal",
      "memory.dispute.opened",
      "memory.dispute.closed",
    ]);
    db.close();
  });

  it("refuses a dispute across two projects", () => {
    const db = memoryStore();
    expect(() => openDispute(db, "one-a", "two-a")).toThrow(/different projects/);
    expect(() => openDispute(db, "one-a", "one-a")).toThrow();
    db.sqlite.prepare("UPDATE entry SET state = 'archived' WHERE id = 'one-b'").run();
    expect(() => openDispute(db, "one-a", "one-b")).toThrow(/active/);
    const first = openDispute(db, "one-a", "inst-a");
    // One open row per unordered pair.
    expect(openDispute(db, "inst-a", "one-a").id).toBe(first.id);
    expect(openDisputesOf(db, ["inst-a"])).toHaveLength(1);
    closeDispute(db, first.id, null, "retired");
    expect(openDisputesOf(db, ["inst-a"])).toEqual([]);
    expect(openDispute(db, "inst-a", "one-a").id).not.toBe(first.id);
    db.close();
  });

  it("forget removes every new row", () => {
    const db = memoryStore();
    recordCheck(db, "one-a", 1, "failed");
    recordSignal(db, { entryId: "one-a", signal: "restated", sessionId: "s1", projectId: "one" });
    addDependency(db, "one-a", "inst-a");
    addDependency(db, "one-b", "one-a");
    openDispute(db, "inst-a", "one-a");
    forgetMemoryRecords(db, ["one-a"]);
    expect(rowCounts(db)).toEqual({
      entry_check: 0,
      entry_signal: 0,
      entry_depends: 0,
      dispute: 0,
    });
    db.close();
  });

  it("privacy deletion of an entry with rows in every new table succeeds", () => {
    const w = learningWorld();
    w.withDb((db) => {
      fill(db, "shop-pnpm", "house-english", "s1");
    });
    w.service.forgetEntry({ id: "shop-pnpm" });
    w.withDb((db) => {
      expect(rowCounts(db)).toEqual({
        entry_check: 0,
        entry_signal: 0,
        entry_depends: 0,
        dispute: 0,
      });
    });
  });

  it("project remove succeeds with checks, signals, dependencies and a dispute against an instance entry", () => {
    const w = learningWorld();
    w.withDb((db) => {
      fill(db, "shop-pnpm", "house-english", "s1");
      // A signal sent from the shop about an entry that stays.
      recordSignal(db, {
        entryId: "house-english",
        signal: "restated",
        sessionId: "s2",
        projectId: "shop",
      });
      addDependency(db, "house-english", "shop-vat");
    });
    w.service.removeProject("shop");
    w.withDb((db) => {
      expect(rowCounts(db)).toEqual({
        entry_check: 0,
        entry_signal: 0,
        entry_depends: 0,
        dispute: 0,
      });
    });
  });

  it("session delete removes its signals", () => {
    const w = learningWorld();
    const session = w.service.saveSessionRecord({
      cwd: w.shop,
      hostSession: w.mcp("worker"),
      title: "Work",
      achieved: ["Did the work"],
    }).record.sessionId;
    w.withDb((db) => {
      recordSignal(db, {
        entryId: "shop-pnpm",
        signal: "restated",
        sessionId: session,
        projectId: "shop",
      });
      recordSignal(db, {
        entryId: "shop-pnpm",
        signal: "restated",
        sessionId: null,
        projectId: null,
      });
    });
    w.service.deleteSession(session);
    w.withDb((db) => {
      expect(rowCounts(db)["entry_signal"]).toBe(1);
    });
  });
});
