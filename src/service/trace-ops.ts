import type { EntryRecord } from "../domain/entry.js";
import { advertisementOf } from "../install/hosts.js";
import { standingOf } from "../learning/standing.js";
import { openDisputesOf } from "../memory/records.js";
import { getSession } from "../sessions/ledger.js";
import { int, text, textOrNull, type BrainDb, type Row } from "../storage/db.js";
import { getEntry, NotFoundError } from "../storage/store.js";
import type { Where } from "./brain-service.js";

/** What a host's hooks never report, so that its absence from a trace means nothing. */
function notRecorded(host: string): string {
  const { events } = advertisementOf(host);
  return [
    ...(events["tool-result"] === "hook" ? [] : ["shell commands"]),
    ...(events["artifact-written"] === "hook" ? [] : ["file writes"]),
    "file reads",
    "tools the hooks do not report",
  ].join(", ");
}

/** The table whose row says which project an audit subject belongs to, by kind of audit row. */
const SUBJECT_TABLES: readonly (readonly [RegExp, string])[] = [
  [/^handoff\./, "handoff"],
  [/^artifact\./, "artifact"],
  [/^session\.record$/, "session_record"],
  [/^(session|capture)\./, "session"],
  [/^project\./, "project"],
];

/**
 * Reading traces back (wave 5a): what a task retrieved, which tools ran and what was written,
 * and a hint at where to look when it went wrong. Nothing here writes. What belongs to a private
 * project is shown only from inside it.
 */

export interface TraceSummary {
  readonly id: string;
  readonly openedAt: string;
  readonly host: string;
  readonly sessionId: string | null;
  readonly projectId: string | null;
  readonly retrievals: number;
  readonly tools: number;
  readonly failedTools: number;
  readonly writes: number;
}

export interface TraceStep {
  readonly at: string;
  readonly kind: "retrieval" | "route" | "tool" | "write";
  readonly text: string;
}

export type CauseKind = "memory" | "tool" | "prompt-or-model";

export interface TraceCause {
  readonly kind: CauseKind;
  readonly reasons: readonly string[];
}

export interface TraceReport {
  readonly id: string;
  readonly openedAt: string;
  readonly host: string;
  /** The host's own session id, when the session is still on record. */
  readonly hostSessionId: string | null;
  readonly sessionId: string | null;
  readonly projectId: string | null;
  readonly instructions: string;
  readonly steps: readonly TraceStep[];
  readonly cause: TraceCause;
  /** What else was asked about an expected entry and is not a cause. */
  readonly notes: readonly string[];
  /** Records left out because this folder may not read them. */
  readonly hidden: number;
}

export interface TraceOps {
  /** Newest first. */
  listTraces(request: Where & { sessionId?: string; limit?: number }): TraceSummary[];
  /** One trace with its timeline and likely cause. `expected`: an entry that should have come. */
  showTrace(request: Where & { traceId: string; expected?: string }): TraceReport;
}

export interface TraceContext {
  requireEnabled(): void;
  read<T>(work: (db: BrainDb, storeDir: string) => T, whenMissing: () => T): T;
  sessionCwd(db: BrainDb, where: Where): string;
  assertReadable(db: BrainDb, cwd: string, projectId: string | null): void;
}

const DEFAULT_LIMIT = 20;

interface Retrieval {
  readonly id: number;
  readonly matchClass: string;
  readonly selected: readonly string[];
  readonly rejected: readonly string[];
  /** Critical rules it only named in a reminder line: neither selected nor matched. */
  readonly reminded: readonly string[];
}

export function createTraceOps(ctx: TraceContext): TraceOps {
  const readable = (db: BrainDb, cwd: string, projectId: string | null): boolean => {
    try {
      ctx.assertReadable(db, cwd, projectId);
      return true;
    } catch {
      return false;
    }
  };

  /** An entry this folder may be told about, or null. */
  const shown = (db: BrainDb, cwd: string, id: string): EntryRecord | null => {
    const entry = getEntry(db, id);
    return entry === null || entry.sensitive || !readable(db, cwd, entry.projectId) ? null : entry;
  };

  /** What has happened to an entry since it was served; empty when nothing has. */
  const troubles = (db: BrainDb, cwd: string, entry: EntryRecord): string[] => {
    const found: string[] = [];
    if (entry.state === "superseded") {
      const next = entry.supersededBy;
      const name = next !== null && shown(db, cwd, next) !== null ? ` by ${next}` : "";
      found.push(`is now superseded${name}`);
    } else if (entry.state !== "active") {
      found.push(`is now ${entry.state}`);
    }
    if (openDisputesOf(db, [entry.id]).length > 0) found.push("is disputed");
    if (entry.state === "active") {
      const standing = standingOf(db, entry);
      if (standing.flagged || standing.suppressed) found.push("is marked harmful");
    }
    return found;
  };

  const strings = (value: string): string[] => {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  };

  /** The retrieval behind an event: null when gone, "hidden" when this folder may not see it. */
  const retrievalOf = (
    db: BrainDb,
    cwd: string,
    ref: string,
    detail: string,
  ): Retrieval | "hidden" | null => {
    const r = db.sqlite.prepare("SELECT * FROM retrieval_trace WHERE id = ?").get(Number(ref));
    if (r === undefined) return null;
    if (
      !readable(db, cwd, textOrNull(r, "project_id")) ||
      !readable(db, cwd, textOrNull(r, "lookup_project_id"))
    ) {
      return "hidden";
    }
    return {
      id: int(r, "id"),
      matchClass: text(r, "match_class"),
      selected: strings(text(r, "selected")),
      rejected: strings(text(r, "rejected")),
      reminded: strings(
        JSON.stringify((JSON.parse(detail) as { reminded?: unknown }).reminded ?? []),
      ),
    };
  };

  /**
   * The project of the row an audit subject names: null for one that belongs to no project,
   * undefined when there is no such row.
   */
  const projectOf = (db: BrainDb, table: string, id: string): string | null | undefined => {
    const column = table === "project" ? "id" : "project_id";
    const r = db.sqlite.prepare(`SELECT ${column} AS p FROM ${table} WHERE id = ?`).get(id);
    return r === undefined ? undefined : textOrNull(r, "p");
  };

  /** Whether an audit subject may be named here: only when its row is readable from here. */
  const nameable = (db: BrainDb, cwd: string, kind: string, subject: string): boolean => {
    let table = SUBJECT_TABLES.find(([kinds]) => kinds.test(kind))?.[1];
    let id = subject;
    if (table === undefined) {
      if (subject === "-" || subject === "evidence") return true;
      const numbered = /^([pr])(\d+)$/.exec(subject);
      if (getEntry(db, subject) !== null) return shown(db, cwd, subject) !== null;
      if (numbered === null) return false;
      table = numbered[1] === "p" ? "proposal" : "review_item";
      id = numbered[2] ?? "";
    }
    const project = projectOf(db, table, id);
    return project !== undefined && readable(db, cwd, project);
  };

  /** The line of a write, or null when what it is about may not be named here. */
  const writeText = (db: BrainDb, cwd: string, ref: string): string | null => {
    const r = db.sqlite
      .prepare("SELECT actor, kind, subject FROM audit_event WHERE id = ?")
      .get(Number(ref));
    if (r === undefined) return "the audit row is gone";
    const kind = text(r, "kind");
    // A grant is named by what the owner called it, which may name a project: the kind will do.
    if (kind.startsWith("grant.")) return `${kind} by ${text(r, "actor")}`;
    const subject = text(r, "subject");
    if (!nameable(db, cwd, kind, subject)) return null;
    return `${kind} ${subject} by ${text(r, "actor")}`;
  };

  const toolText = (detail: string): { text: string; ok: boolean } => {
    const d = JSON.parse(detail) as {
      tool?: string;
      program?: string;
      subcommand?: string;
      ok?: boolean;
    };
    const ok = d.ok !== false;
    const words = [d.tool ?? "other", d.program, d.subcommand].filter((w) => w !== undefined);
    return { text: `${words.join(" ")}${ok ? ", ok" : " failed"}`, ok };
  };

  const routeText = (lane: string, detail: string): string => {
    const d = JSON.parse(detail) as { from?: string; reasons?: string[] };
    const why = (d.reasons ?? []).join(", ");
    const up = d.from === undefined ? "" : `, handed up from ${d.from}`;
    return `route ${lane}${up}${why === "" ? "" : ` (${why})`}`;
  };

  const summary = (db: BrainDb, r: Row): TraceSummary => {
    const events = db.sqlite
      .prepare("SELECT kind, detail FROM trace_event WHERE trace_id = ? ORDER BY id")
      .all(text(r, "id"));
    const of = (kind: string) => events.filter((e) => text(e, "kind") === kind);
    return {
      id: text(r, "id"),
      openedAt: text(r, "opened_at"),
      host: text(r, "host"),
      sessionId: textOrNull(r, "session_id"),
      projectId: textOrNull(r, "project_id"),
      retrievals: of("retrieval").length,
      tools: of("tool").length,
      failedTools: of("tool").filter((e) => !toolText(text(e, "detail")).ok).length,
      writes: of("write").length,
    };
  };

  /** Why the expected entry was not there: a cause, or a note that it was served after all. */
  const expectation = (
    db: BrainDb,
    cwd: string,
    id: string,
    retrievals: readonly Retrieval[],
  ): { reason?: string; note?: string } => {
    const entry = getEntry(db, id);
    if (entry === null) return { reason: `${id} is not stored` };
    ctx.assertReadable(db, cwd, entry.projectId);
    const served = retrievals.find((r) => r.selected.includes(id));
    if (served !== undefined) {
      return { note: `${id} was served by retrieval ${String(served.id)}` };
    }
    if (entry.sensitive) return { reason: `${id} is marked sensitive, so it is never served` };
    const now = troubles(db, cwd, entry);
    const state = now.length === 0 ? "" : `; it ${now.join(" and ")}`;
    const left = retrievals.find((r) => r.rejected.includes(id));
    if (left !== undefined) {
      return {
        reason: `${id} was considered and left out by retrieval ${String(left.id)} (${left.matchClass})${state}`,
      };
    }
    const named = retrievals.find((r) => r.reminded.includes(id));
    const how =
      named === undefined ? "" : `, only named in a reminder line by retrieval ${String(named.id)}`;
    return { reason: `${id} was never matched by this task${how}${state}` };
  };

  return {
    listTraces(request): TraceSummary[] {
      ctx.requireEnabled();
      return ctx.read(
        (db) => {
          const cwd = ctx.sessionCwd(db, request);
          const limit = request.limit ?? DEFAULT_LIMIT;
          const wanted = request.sessionId ?? null;
          const found: TraceSummary[] = [];
          const all = db.sqlite.prepare(
            `SELECT * FROM task_trace WHERE ?1 IS NULL OR session_id = ?1
             ORDER BY opened_at DESC, rowid DESC`,
          );
          for (const r of all.all(wanted)) {
            if (found.length >= limit) break;
            if (readable(db, cwd, textOrNull(r, "project_id"))) found.push(summary(db, r));
          }
          return found;
        },
        () => [],
      );
    },

    showTrace(request): TraceReport {
      ctx.requireEnabled();
      const unknown = () => new NotFoundError(`Trace ${request.traceId}`);
      return ctx.read(
        (db) => {
          const cwd = ctx.sessionCwd(db, request);
          const trace = db.sqlite
            .prepare("SELECT * FROM task_trace WHERE id = ?")
            .get(request.traceId);
          if (trace === undefined) throw unknown();
          ctx.assertReadable(db, cwd, textOrNull(trace, "project_id"));

          let hidden = 0;
          const steps: TraceStep[] = [];
          const retrievals: Retrieval[] = [];
          const failed: string[] = [];
          const events = db.sqlite
            .prepare("SELECT * FROM trace_event WHERE trace_id = ? ORDER BY id")
            .all(request.traceId);
          for (const e of events) {
            const at = text(e, "at");
            const kind = text(e, "kind") as TraceStep["kind"];
            const ref = textOrNull(e, "ref") ?? "";
            let line: string | null;
            if (kind === "retrieval") {
              const found = retrievalOf(db, cwd, ref, text(e, "detail"));
              if (found === "hidden") line = null;
              else if (found === null) line = `retrieval ${ref}: the record is gone`;
              else {
                retrievals.push(found);
                const ids = found.selected.filter((id) => shown(db, cwd, id) !== null);
                const reminded = found.reminded.filter((id) => shown(db, cwd, id) !== null);
                hidden += found.selected.length - ids.length;
                hidden += found.reminded.length - reminded.length;
                line =
                  `retrieval ${String(found.id)} (${found.matchClass}): served ` +
                  `${ids.length === 0 ? "nothing" : ids.join(", ")}; ` +
                  `left out ${String(found.rejected.length)}` +
                  (reminded.length === 0 ? "" : `; reminded of ${reminded.join(", ")}`);
              }
            } else if (kind === "tool") {
              const tool = toolText(text(e, "detail"));
              if (!tool.ok) failed.push(tool.text);
              line = `tool ${tool.text}`;
            } else if (kind === "write") {
              const written = writeText(db, cwd, ref);
              line = written === null ? null : `write ${written}`;
            } else {
              line = routeText(ref, text(e, "detail"));
            }
            if (line === null) hidden += 1;
            else steps.push({ at, kind, text: line });
          }

          const memory: string[] = [];
          const notes: string[] = [];
          for (const id of new Set(retrievals.flatMap((r) => r.selected))) {
            const entry = shown(db, cwd, id);
            if (entry === null) continue;
            for (const trouble of troubles(db, cwd, entry)) {
              memory.push(`${id} was served and ${trouble}`);
            }
          }
          if (request.expected !== undefined) {
            const about = expectation(db, cwd, request.expected, retrievals);
            if (about.reason !== undefined) memory.unshift(about.reason);
            if (about.note !== undefined) notes.push(about.note);
          }

          const sessionId = textOrNull(trace, "session_id");
          const session = sessionId === null ? null : getSession(db, sessionId);
          const host = text(trace, "host");
          const hostSessionId = session?.hostSessionId ?? null;
          const cause: TraceCause =
            memory.length > 0
              ? { kind: "memory", reasons: memory }
              : failed.length > 0
                ? { kind: "tool", reasons: failed }
                : {
                    kind: "prompt-or-model",
                    reasons: [
                      `Not recorded for ${host}: ${notRecorded(host)}. The text is in the ` +
                        `transcript of ${host}, host session ${hostSessionId ?? "not on record"}.`,
                    ],
                  };
          return {
            id: text(trace, "id"),
            openedAt: text(trace, "opened_at"),
            host,
            hostSessionId,
            sessionId,
            projectId: textOrNull(trace, "project_id"),
            instructions: text(trace, "instructions"),
            steps,
            cause,
            notes,
            hidden,
          };
        },
        () => {
          throw unknown();
        },
      );
    },
  };
}
