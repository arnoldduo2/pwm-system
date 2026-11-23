import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getCaptureOffset, recordAsk, savedSince } from "../src/sessions/capture-store.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { cleanup, tmpDir } from "./helpers.js";

afterEach(cleanup);

const T0 = "2026-11-23T08:00:00.000Z";
const T1 = "2026-11-23T09:00:00.000Z";
const T2 = "2026-11-23T10:00:00.000Z";

function store(): BrainDb {
  return openDb(path.join(tmpDir(), DB_FILENAME), { now: () => new Date(T1) });
}

function addSession(db: BrainDb, id: string, projectId: string | null = null): void {
  db.sqlite
    .prepare(
      `INSERT INTO session (id, host, host_session_id, project_id, cwd, started_at, last_seen_at)
       VALUES (?, 'claude-code', ?, ?, '/x', ?, ?)`,
    )
    .run(id, id, projectId, T0, T0);
}

function addRecord(db: BrainDb, sessionId: string, seq: number, trigger: string, at: string): void {
  db.sqlite
    .prepare(
      `INSERT INTO session_record (id, session_id, seq, trigger, status, title, body, created_at)
       VALUES (?, ?, ?, ?, 'completed', 't', '{}', ?)`,
    )
    .run(`${sessionId}-${String(seq)}`, sessionId, seq, trigger, at);
}

function addProposal(db: BrainDb, sessionId: string | null, at: string): void {
  db.sqlite
    .prepare(
      `INSERT INTO proposal (kind, payload, scope, source_class, origin, session_id,
         content_hash, token_hash, status, created_at)
       VALUES ('new-entry', '{}', 'project', 'stated', 'agent', ?, 'h', 't', 'open', ?)`,
    )
    .run(sessionId, at);
}

describe("capture store", () => {
  it("a fresh session has capture offset 0", () => {
    const db = store();
    addSession(db, "s1");
    expect(getCaptureOffset(db, "s1")).toBe(0);
    expect(getCaptureOffset(db, "unknown")).toBe(0);
    db.close();
  });

  it("recordAsk stores the span and moves the offset in one step", () => {
    const db = store();
    db.sqlite
      .prepare("INSERT INTO project (id, name, visibility, created_at) VALUES ('p', 'P', 'shared-on-request', ?)")
      .run(T0);
    addSession(db, "s1", "p");
    recordAsk(db, { sessionId: "s1", projectId: "p", spanFrom: 0, spanTo: 400, hints: 2 });
    expect(getCaptureOffset(db, "s1")).toBe(400);
    expect(db.sqlite.prepare("SELECT * FROM task_capture").all()).toEqual([
      {
        id: 1,
        session_id: "s1",
        project_id: "p",
        asked_at: T1,
        span_from: 0,
        span_to: 400,
        hints: 2,
      },
    ]);

    // A failing insert must leave the offset where it was.
    expect(() =>
      recordAsk(db, { sessionId: "s1", projectId: "p", spanFrom: 400, spanTo: 900, hints: -1 }),
    ).toThrow();
    expect(getCaptureOffset(db, "s1")).toBe(400);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_capture").get()).toEqual({ n: 1 });

    recordAsk(db, { sessionId: "s1", projectId: null, spanFrom: 400, spanTo: 900, hints: 0 });
    expect(getCaptureOffset(db, "s1")).toBe(900);
    db.close();
  });

  it("savedSince ignores observed records and counts agent records and this session's proposals", () => {
    const db = store();
    addSession(db, "s1");
    addSession(db, "s2");
    expect(savedSince(db, "s1", T0)).toBe(false);

    addRecord(db, "s1", 1, "observed", T1);
    expect(savedSince(db, "s1", T0)).toBe(false);

    addRecord(db, "s1", 2, "stopping-point", T0);
    expect(savedSince(db, "s1", T1)).toBe(false); // before the cutoff
    expect(savedSince(db, "s1", T0)).toBe(true); // at the cutoff
    expect(savedSince(db, "s2", T0)).toBe(false);

    addProposal(db, "s2", T2);
    expect(savedSince(db, "s1", T0)).toBe(true);
    expect(savedSince(db, "s2", T2)).toBe(true);
    expect(savedSince(db, "s2", "2026-11-23T10:00:00.001Z")).toBe(false);

    addProposal(db, null, T2);
    addSession(db, "s3");
    expect(savedSince(db, "s3", T0)).toBe(false);
    db.close();
  });

  it("migration v11 keeps existing session rows", () => {
    const file = path.join(tmpDir(), DB_FILENAME);
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 10) });
    addSession(old, "s1");
    old.close();
    const db = openDb(file);
    expect(getCaptureOffset(db, "s1")).toBe(0);
    expect(db.sqlite.prepare("SELECT id, host_session_id FROM session").all()).toEqual([
      { id: "s1", host_session_id: "s1" },
    ]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_capture").get()).toEqual({ n: 0 });
    db.close();
  });
});
