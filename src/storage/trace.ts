import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { VERSION } from "../config/limits.js";
import type { Lane, RouteReason } from "../domain/pack.js";
import { int, text, type BrainDb } from "./db.js";

/**
 * One id over what a task did: what was retrieved, which tools ran and what was written (wave
 * 5a). A trace holds ids, tool names and a command's first words, never prompt text, arguments,
 * paths or values. It is a record beside the work: nothing here may fail a hook or a write.
 */

/** `route`: the lane of the task, in `ref`, with fixed reason words (wave 5b). */
export type TraceKind = "retrieval" | "route" | "tool" | "write";

export interface TraceOwner {
  readonly sessionId: string | null;
  readonly projectId: string | null;
  readonly host: string;
}

/** How long a trace write waits for another writer before it is given up. */
const WAIT_MS = 100;

/** Run `work` without ever getting in the way: a short wait for a writer, and null on any fault. */
export function briefly<T>(db: BrainDb, work: () => T): T | null {
  const before = int(db.sqlite.prepare("PRAGMA busy_timeout").get() ?? {}, "timeout");
  try {
    db.sqlite.exec(`PRAGMA busy_timeout = ${String(WAIT_MS)}`);
    return work();
  } catch {
    // The trace is a record, not part of the answer.
    return null;
  } finally {
    try {
      db.sqlite.exec(`PRAGMA busy_timeout = ${String(before)}`);
    } catch {
      // The connection is about to be closed anyway.
    }
  }
}

/** A new trace. Returns its id. */
export function openTrace(db: BrainDb, owner: TraceOwner): string {
  const id = `tr-${crypto.randomBytes(6).toString("hex")}`;
  db.sqlite
    .prepare(
      `INSERT INTO task_trace (id, session_id, project_id, host, instructions, opened_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      owner.sessionId,
      owner.projectId,
      owner.host.slice(0, 40),
      VERSION,
      db.now().toISOString(),
    );
  return id;
}

/** The trace of the task a session is on: the newest one it opened, or null. */
export function currentTrace(db: BrainDb, sessionId: string): string | null {
  const r = db.sqlite
    .prepare(
      "SELECT id FROM task_trace WHERE session_id = ? ORDER BY opened_at DESC, rowid DESC LIMIT 1",
    )
    .get(sessionId);
  return r === undefined ? null : text(r, "id");
}

const bound = new WeakMap<DatabaseSync, string>();

/**
 * The trace of the request this connection is serving. While one is bound, every audit row the
 * connection writes is also a `write` event on it. A connection serves one request.
 */
export function bindTrace(db: BrainDb, traceId: string | null): void {
  if (traceId === null) bound.delete(db.sqlite);
  else bound.set(db.sqlite, traceId);
}

export function boundTrace(db: BrainDb): string | null {
  return bound.get(db.sqlite) ?? null;
}

/** Called by `audit`: a fault here leaves the write and its audit row as they are. */
export function noteWrite(db: BrainDb, auditId: number | bigint): void {
  const trace = boundTrace(db);
  if (trace === null) return;
  try {
    traceEvent(db, trace, "write", String(auditId));
  } catch {
    // The trace is a record, not part of the write.
  }
}

export function traceEvent(
  db: BrainDb,
  traceId: string,
  kind: TraceKind,
  ref: string | null,
  detail: Readonly<Record<string, unknown>> = {},
): void {
  db.sqlite
    .prepare("INSERT INTO trace_event (trace_id, kind, ref, detail, at) VALUES (?, ?, ?, ?, ?)")
    .run(traceId, kind, ref, JSON.stringify(detail), db.now().toISOString());
}

/** The first route on a trace stands: one that already has a route gets no other. */
export function addRoute(
  db: BrainDb,
  traceId: string,
  lane: Lane,
  reasons: readonly RouteReason[],
): void {
  db.sqlite
    .prepare(
      `INSERT INTO trace_event (trace_id, kind, ref, detail, at)
       SELECT ?1, 'route', ?2, ?3, ?4
       WHERE NOT EXISTS (SELECT 1 FROM trace_event WHERE trace_id = ?1 AND kind = 'route')`,
    )
    .run(traceId, lane, JSON.stringify({ reasons }), db.now().toISOString());
}

/** The entries the trace's retrievals selected. */
export function selectedOnTrace(db: BrainDb, traceId: string): ReadonlySet<string> {
  const rows = db.sqlite
    .prepare(
      `SELECT s.value AS id FROM trace_event e
       JOIN retrieval_trace r ON r.id = CAST(e.ref AS INTEGER)
       JOIN json_each(r.selected) s
       WHERE e.trace_id = ? AND e.kind = 'retrieval'`,
    )
    .all(traceId);
  return new Set(rows.map((r) => text(r, "id")));
}

/**
 * Hand the task up one lane after a surprise, and return the lane it now has. Once a task: a
 * trace with no route, with two, or already full gets nothing and returns null. One statement,
 * so two hooks at once cannot both raise it.
 */
export function raiseRoute(db: BrainDb, traceId: string, reason: RouteReason): Lane | null {
  const raised = db.sqlite
    .prepare(
      `INSERT INTO trace_event (trace_id, kind, ref, detail, at)
       SELECT ?1, 'route', CASE ref WHEN 'reflex' THEN 'routine' ELSE 'full' END,
         json_object('from', ref, 'reasons', json_array(?2)), ?3
       FROM trace_event
       WHERE trace_id = ?1 AND kind = 'route' AND ref <> 'full'
         AND (SELECT COUNT(*) FROM trace_event WHERE trace_id = ?1 AND kind = 'route') = 1
       RETURNING ref`,
    )
    .get(traceId, reason, db.now().toISOString());
  return raised === undefined ? null : (text(raised, "ref") as Lane);
}

// ---------------------------------------------------------------------------------------------
// Removal. Events go with their trace (ON DELETE CASCADE).
// ---------------------------------------------------------------------------------------------

export function deleteSessionTraces(db: BrainDb, sessionIds: readonly string[]): void {
  const remove = db.sqlite.prepare("DELETE FROM task_trace WHERE session_id = ?");
  for (const id of sessionIds) remove.run(id);
}

/**
 * A removed project's traces and those of its sessions, and, on other traces, the events that
 * point at its retrieval rows. Call before those rows are deleted.
 */
export function deleteProjectTraces(
  db: BrainDb,
  projectId: string,
  sessionIds: readonly string[],
): void {
  db.sqlite
    .prepare(
      `DELETE FROM trace_event WHERE kind = 'retrieval' AND ref IN (
         SELECT CAST(id AS TEXT) FROM retrieval_trace
         WHERE project_id = ?1 OR lookup_project_id = ?1)`,
    )
    .run(projectId);
  db.sqlite.prepare("DELETE FROM task_trace WHERE project_id = ?").run(projectId);
  deleteSessionTraces(db, sessionIds);
}

/** Remove the write events whose audit row is about one of `subjects`. */
export function forgetWriteEvents(db: BrainDb, subjects: readonly string[]): void {
  const remove = db.sqlite.prepare(
    `DELETE FROM trace_event WHERE kind = 'write' AND ref IN (
       SELECT CAST(id AS TEXT) FROM audit_event WHERE subject = ?)`,
  );
  for (const subject of subjects) remove.run(subject);
}

/**
 * Events older than `before` go, and then every trace that old with nothing left on it. It runs
 * when a session registers, so a fault is left for the next time rather than raised.
 */
export function pruneTraces(db: BrainDb, before: string): void {
  try {
    db.sqlite.prepare("DELETE FROM trace_event WHERE at < ?").run(before);
    db.sqlite
      .prepare(
        `DELETE FROM task_trace WHERE opened_at < ?
           AND id NOT IN (SELECT trace_id FROM trace_event)`,
      )
      .run(before);
  } catch {
    // Tried again at the next registration.
  }
}
