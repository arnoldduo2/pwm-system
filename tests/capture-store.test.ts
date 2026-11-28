import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pruneWorkingMemory } from "../src/sessions/ledger.js";
import {
  getCaptureMark,
  getCaptureOffset,
  recordAsk,
  savedSince,
  setCaptureMark,
  setCaptureOffset,
} from "../src/sessions/capture-store.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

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

function movedAt(db: BrainDb, id: string): unknown {
  return db.sqlite.prepare("SELECT capture_moved_at AS at FROM session WHERE id = ?").get(id)?.[
    "at"
  ];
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

  it("a fresh session has no capture mark, and setCaptureMark stores it", () => {
    const db = store();
    addSession(db, "s1");
    expect(getCaptureMark(db, "s1")).toBeNull();
    expect(getCaptureMark(db, "unknown")).toBeNull();
    expect(() => {
      setCaptureMark(db, "s1", "mark-1");
    }).not.toThrow();
    expect(getCaptureMark(db, "s1")).toBe("mark-1");
    // Replacing keeps the latest, never throws.
    expect(() => {
      setCaptureMark(db, "s1", "mark-2");
    }).not.toThrow();
    expect(getCaptureMark(db, "s1")).toBe("mark-2");
    db.close();
  });

  it("recordAsk stores the span and moves the offset in one step", () => {
    const db = store();
    db.sqlite
      .prepare(
        "INSERT INTO project (id, name, visibility, created_at) VALUES ('p', 'P', 'shared-on-request', ?)",
      )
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
        outcome: "asked",
      },
    ]);

    // A failing insert must leave the offset where it was.
    expect(() => {
      recordAsk(db, { sessionId: "s1", projectId: "p", spanFrom: 400, spanTo: 900, hints: -1 });
    }).toThrow();
    expect(getCaptureOffset(db, "s1")).toBe(400);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_capture").get()).toEqual({ n: 1 });

    recordAsk(db, { sessionId: "s1", projectId: null, spanFrom: 400, spanTo: 900, hints: 0 });
    expect(getCaptureOffset(db, "s1")).toBe(900);
    db.close();
  });

  it("the offset never moves back, by an ask or by setCaptureOffset", () => {
    const db = store();
    addSession(db, "s1");
    recordAsk(db, { sessionId: "s1", projectId: null, spanFrom: 0, spanTo: 400, hints: 0 });
    // A smaller transcript replaced the first: its ask must not pull the offset back.
    recordAsk(db, { sessionId: "s1", projectId: null, spanFrom: 0, spanTo: 90, hints: 0 });
    expect(getCaptureOffset(db, "s1")).toBe(400);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_capture").get()).toEqual({ n: 2 });

    setCaptureOffset(db, "s1", 50);
    expect(getCaptureOffset(db, "s1")).toBe(400);
    setCaptureOffset(db, "s1", 700);
    expect(getCaptureOffset(db, "s1")).toBe(700);
    setCaptureOffset(db, "nobody", 10);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_capture").get()).toEqual({ n: 2 });
    db.close();
  });

  it("capture_moved_at is set when the offset moves forward, not when the guard keeps it", () => {
    const at = { value: T1 };
    const db = openDb(path.join(tmpDir(), DB_FILENAME), { now: () => new Date(at.value) });
    addSession(db, "s1");
    expect(movedAt(db, "s1")).toBeNull();

    recordAsk(db, { sessionId: "s1", projectId: null, spanFrom: 0, spanTo: 400, hints: 0 });
    expect(movedAt(db, "s1")).toBe(T1);

    at.value = T2;
    setCaptureOffset(db, "s1", 50);
    recordAsk(db, { sessionId: "s1", projectId: null, spanFrom: 0, spanTo: 400, hints: 0 });
    expect(movedAt(db, "s1")).toBe(T1);

    setCaptureOffset(db, "s1", 700);
    expect(movedAt(db, "s1")).toBe(T2);
    setCaptureOffset(db, "nobody", 10);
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

  it("migration v12 upgrades a v11 store and keeps its sessions", () => {
    const file = path.join(tmpDir(), DB_FILENAME);
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 11) });
    addSession(old, "s1");
    old.sqlite.prepare("UPDATE session SET capture_offset = 250 WHERE id = 's1'").run();
    old.sqlite
      .prepare(
        `INSERT INTO task_capture (session_id, project_id, asked_at, span_from, span_to, hints)
         VALUES ('s1', NULL, ?, 0, 250, 1)`,
      )
      .run(T0);
    old.close();
    const db = openDb(file);
    expect(getCaptureOffset(db, "s1")).toBe(250);
    expect(movedAt(db, "s1")).toBeNull();
    expect(db.sqlite.prepare("SELECT id, host_session_id FROM session").all()).toEqual([
      { id: "s1", host_session_id: "s1" },
    ]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_capture").get()).toEqual({ n: 1 });
    db.close();
  });

  it("migration v13 marks every earlier row as an ask and accepts only asked or saved", () => {
    const file = path.join(tmpDir(), DB_FILENAME);
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 12) });
    addSession(old, "s1");
    old.sqlite
      .prepare(
        `INSERT INTO task_capture (session_id, project_id, asked_at, span_from, span_to, hints)
         VALUES ('s1', NULL, ?, 0, 250, 1)`,
      )
      .run(T0);
    old.close();
    const db = openDb(file);
    expect(MIGRATIONS).toHaveLength(15);
    expect(db.sqlite.prepare("SELECT outcome FROM task_capture").all()).toEqual([
      { outcome: "asked" },
    ]);
    expect(() =>
      db.sqlite
        .prepare(
          `INSERT INTO task_capture (session_id, asked_at, span_from, span_to, hints, outcome)
           VALUES ('s1', ?, 250, 300, 0, 'skipped')`,
        )
        .run(T1),
    ).toThrow();
    db.close();
  });

  it("migration v14 appends a capture_mark column without touching shipped columns", () => {
    const file = path.join(tmpDir(), DB_FILENAME);
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 13) });
    addSession(old, "s1");
    old.sqlite.prepare("UPDATE session SET capture_offset = 250 WHERE id = 's1'").run();
    old.close();
    const db = openDb(file);
    expect(MIGRATIONS).toHaveLength(15);
    expect(getCaptureOffset(db, "s1")).toBe(250);
    expect(getCaptureMark(db, "s1")).toBeNull();
    expect(db.sqlite.prepare("SELECT id, capture_offset FROM session").all()).toEqual([
      { id: "s1", capture_offset: 250 },
    ]);
    setCaptureMark(db, "s1", "m-1");
    expect(getCaptureMark(db, "s1")).toBe("m-1");
    db.close();
  });

  it("recordAsk can record a task the agent saved for, without an ask", () => {
    const db = store();
    addSession(db, "s1");
    recordAsk(db, {
      sessionId: "s1",
      projectId: null,
      spanFrom: 0,
      spanTo: 400,
      hints: 0,
      outcome: "saved",
    });
    expect(getCaptureOffset(db, "s1")).toBe(400);
    expect(db.sqlite.prepare("SELECT outcome, hints FROM task_capture").all()).toEqual([
      { outcome: "saved", hints: 0 },
    ]);
    db.close();
  });
});

/** An open shop session with one ask recorded against it. */
function askedSession(w: LearningWorld, hostId: string) {
  const opened = w.service.openSession({ host: "claude-code", hostSessionId: hostId, cwd: w.shop });
  if (opened === null) throw new Error("no session");
  w.withDb((db) => {
    recordAsk(db, {
      sessionId: opened.id,
      projectId: "shop",
      spanFrom: 0,
      spanTo: 100,
      hints: 1,
    });
    // A later task the agent saved for: its row must go with the session too.
    recordAsk(db, {
      sessionId: opened.id,
      projectId: "shop",
      spanFrom: 100,
      spanTo: 200,
      hints: 0,
      outcome: "saved",
    });
  });
  return opened.id;
}

function asks(w: LearningWorld): number {
  return w.withDb((db) =>
    Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_capture").get()?.["n"]),
  );
}

describe("capture state is cleaned up with its session and project", () => {
  it("deleting a session removes its asks", () => {
    const w = learningWorld();
    const id = askedSession(w, "ask-1");
    expect(asks(w)).toBe(2);
    w.service.deleteSession(id);
    expect(asks(w)).toBe(0);
  });

  it("pruning an idle session removes it with its asks and keeps a recent one", () => {
    const w = learningWorld();
    const idle = askedSession(w, "ask-idle");
    w.advance(40 * 24 * 60 * 60 * 1000);
    const recent = askedSession(w, "ask-recent");
    w.withDb((db) => {
      pruneWorkingMemory(db);
    });
    expect(
      w.withDb((db) =>
        db.sqlite
          .prepare("SELECT id FROM session")
          .all()
          .map((r) => r["id"]),
      ),
    ).toEqual([recent]);
    expect(idle).not.toBe(recent);
    expect(asks(w)).toBe(2);
  });

  it("removing the project removes its asks", () => {
    const w = learningWorld();
    askedSession(w, "ask-2");
    w.service.removeProject("shop");
    expect(asks(w)).toBe(0);
  });
});
