import { int, text, textOrNull, type BrainDb, type Row } from "../storage/db.js";
import { NotFoundError, getProject } from "../storage/store.js";

/**
 * The pilot report (Phase 5, slice 5.2.1): what the store recorded about one project's work, as
 * numbers. Read-only. It holds ids, counts and sizes only: the traces keep a digest of each task,
 * never its words, and no entry, proposal or checkpoint text is read.
 *
 * Packs are the ones served for the project: automatic ones, and a get_context that names the
 * project it is asked from (that is the same pack). Explicit lookups of another project are
 * counted apart. A session row whose host is "mcp" is an MCP server process that could not be tied
 * to one host session (for example, two Claude Code sessions open in the same folder); what it did
 * is counted under that row.
 */

export interface TokenSpread {
  readonly min: number;
  readonly median: number;
  readonly max: number;
}

export interface ProposalCounts {
  readonly raised: number;
  readonly approved: number;
  readonly rejected: number;
  readonly withdrawn: number;
  readonly open: number;
}

export interface MarkCounts {
  readonly helpful: number;
  readonly harmful: number;
}

export interface PilotSession {
  readonly id: string;
  readonly host: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly packs: number;
  readonly maxTokens: number;
  readonly byClass: Readonly<Record<string, number>>;
  readonly checkpoints: number;
  readonly records: number;
  readonly proposals: ProposalCounts;
  readonly marks: MarkCounts;
}

export interface PilotReport {
  readonly project: string;
  readonly since: string | null;
  readonly generatedAt: string;
  readonly packs: {
    readonly count: number;
    readonly tokens: TokenSpread;
    readonly overflow: number;
    readonly byClass: Readonly<Record<string, number>>;
    /** Packs no listed session was given (a command-line `brain context`, say). */
    readonly unattributed: number;
    /** Entries of another project found in this project's packs. The safety target is 0. */
    readonly foreignEntries: number;
  };
  /** Explicit lookups of other projects made from this one. */
  readonly lookups: number;
  readonly sessions: readonly PilotSession[];
  readonly proposals: ProposalCounts & {
    /** Decisions by who made them: owner-cli, owner-chat-unverified, and so on. */
    readonly decidedBy: Readonly<Record<string, number>>;
  };
  readonly marks: MarkCounts;
}

/** The middle value, rounded; 0 for none. */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value =
    sorted.length % 2 === 1
      ? (sorted[mid] ?? 0)
      : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  return Math.round(value);
}

function spread(values: readonly number[]): TokenSpread {
  return values.length === 0
    ? { min: 0, median: 0, max: 0 }
    : { min: Math.min(...values), median: median(values), max: Math.max(...values) };
}

function tally(keys: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of keys) out[k] = (out[k] ?? 0) + 1;
  return out;
}

function proposalCounts(rows: readonly Row[]): ProposalCounts {
  const t = tally(rows.map((p) => text(p, "status")));
  return {
    raised: rows.length,
    approved: t["approved"] ?? 0,
    rejected: t["rejected"] ?? 0,
    withdrawn: t["withdrawn"] ?? 0,
    open: t["open"] ?? 0,
  };
}

function markCounts(rows: readonly Row[]): MarkCounts {
  return {
    helpful: rows.filter((m) => text(m, "kind") === "helpful").length,
    harmful: rows.filter((m) => text(m, "kind") === "harmful").length,
  };
}

/**
 * A date or time the owner typed, as an ISO time. A date alone (YYYY-MM-DD) means local midnight,
 * as the owner reads it; a time without a zone is local too; a time with Z or an offset is taken
 * as given. Throws on anything else.
 */
export function parseSince(value: string): string {
  const trimmed = value.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  const time = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])).getTime()
    : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed)
      ? Date.parse(trimmed)
      : Number.NaN;
  if (Number.isNaN(time)) {
    throw new Error(
      `"${value}" is not a date. Give one as YYYY-MM-DD (local midnight), or an ISO time.`,
    );
  }
  return new Date(time).toISOString();
}

export function pilotReport(db: BrainDb, projectId: string, since?: string): PilotReport {
  const id = projectId.trim();
  if (getProject(db, id) === null) throw new NotFoundError(`Project ${id}`);
  const from = since === undefined ? null : parseSince(since);
  const after = from ?? "";
  const all = (sql: string, ...params: (string | number)[]) =>
    db.sqlite.prepare(sql).all(...params);

  const packs = all(
    `SELECT session_id, match_class, tokens, overflow, selected FROM retrieval_trace
     WHERE project_id = ? AND lookup_project_id IS NULL AND match_class NOT LIKE 'lookup:%'
       AND at >= ? ORDER BY id`,
    id,
    after,
  );
  const lookups = all(
    `SELECT COUNT(*) AS n FROM retrieval_trace
     WHERE project_id = ? AND lookup_project_id IS NOT NULL AND lookup_project_id <> ? AND at >= ?`,
    id,
    id,
    after,
  );
  const proposals = all(
    `SELECT status, decided_by, session_id, process_session_id FROM proposal
     WHERE project_id = ? AND created_at >= ?`,
    id,
    after,
  );
  const marks = all(
    `SELECT kind, session_id, process_session_id FROM feedback_event
     WHERE project_id = ? AND created_at >= ?`,
    id,
    after,
  );
  const listed = all(
    `SELECT id, host, started_at, ended_at FROM session
     WHERE project_id = ? AND (started_at >= ? OR last_seen_at >= ?) ORDER BY started_at, id`,
    id,
    after,
    after,
  );
  const ids = new Set(listed.map((s) => text(s, "id")));
  // Each proposal or mark belongs to one session: the host session it names if listed, otherwise
  // the server process that made it. Never both.
  const ownerOf = (r: Row): string | null => {
    const host = textOrNull(r, "session_id");
    if (host !== null && ids.has(host)) return host;
    const process = textOrNull(r, "process_session_id");
    return process !== null && ids.has(process) ? process : null;
  };

  // Entries of another project in this project's packs: ids only, joined to their project.
  const selected = packs.flatMap((p) => {
    try {
      const parsed: unknown = JSON.parse(text(p, "selected"));
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  const projectOf = new Map<string, string | null>();
  for (const entryId of new Set(selected)) {
    const r = db.sqlite.prepare("SELECT project_id FROM entry WHERE id = ?").get(entryId);
    projectOf.set(entryId, r === undefined ? null : textOrNull(r, "project_id"));
  }
  const foreignEntries = selected.filter((e) => {
    const owner = projectOf.get(e) ?? null;
    return owner !== null && owner !== id;
  }).length;

  const sessions = listed.map((s): PilotSession => {
    const sid = text(s, "id");
    const own = packs.filter((p) => textOrNull(p, "session_id") === sid);
    const count = (sql: string) => int(db.sqlite.prepare(sql).get(sid, after) ?? {}, "n");
    return {
      id: sid,
      host: text(s, "host"),
      startedAt: text(s, "started_at"),
      endedAt: textOrNull(s, "ended_at"),
      packs: own.length,
      maxTokens: own.length === 0 ? 0 : Math.max(...own.map((p) => int(p, "tokens"))),
      byClass: tally(own.map((p) => text(p, "match_class"))),
      checkpoints: count(
        "SELECT COUNT(*) AS n FROM checkpoint WHERE session_id = ? AND created_at >= ?",
      ),
      records: count(
        "SELECT COUNT(*) AS n FROM session_record WHERE session_id = ? AND created_at >= ?",
      ),
      proposals: proposalCounts(proposals.filter((p) => ownerOf(p) === sid)),
      marks: markCounts(marks.filter((m) => ownerOf(m) === sid)),
    };
  });

  return {
    project: id,
    since: from,
    generatedAt: db.now().toISOString(),
    packs: {
      count: packs.length,
      tokens: spread(packs.map((p) => int(p, "tokens"))),
      overflow: packs.filter((p) => int(p, "overflow") === 1).length,
      byClass: tally(packs.map((p) => text(p, "match_class"))),
      unattributed: packs.filter((p) => !ids.has(textOrNull(p, "session_id") ?? "")).length,
      foreignEntries,
    },
    lookups: int(lookups[0] ?? {}, "n"),
    sessions,
    proposals: {
      ...proposalCounts(proposals),
      decidedBy: tally(
        proposals.map((p) => textOrNull(p, "decided_by")).filter((d): d is string => d !== null),
      ),
    },
    marks: markCounts(marks),
  };
}

/** The short summary `brain pilot report` prints; `--json` prints the report itself. */
export function renderPilotReport(r: PilotReport): string[] {
  const classes = (c: Readonly<Record<string, number>>) =>
    Object.entries(c)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k} ${String(v)}`)
      .join(", ") || "none";
  const p = r.proposals;
  return [
    `Pilot report: ${r.project}${r.since === null ? "" : ` since ${r.since}`}`,
    `automatic packs ${String(r.packs.count)}: tokens min ${String(r.packs.tokens.min)}, median ${String(r.packs.tokens.median)}, max ${String(r.packs.tokens.max)}; overflow ${String(r.packs.overflow)}; not tied to a listed session ${String(r.packs.unattributed)}`,
    `match classes: ${classes(r.packs.byClass)}`,
    `entries of another project in these packs ${String(r.packs.foreignEntries)} (target 0)`,
    `lookups of other projects ${String(r.lookups)}`,
    `proposals raised ${String(p.raised)}, approved ${String(p.approved)}, rejected ${String(p.rejected)}, withdrawn ${String(p.withdrawn)}, open ${String(p.open)}; decided by: ${classes(p.decidedBy)}`,
    `marks helpful ${String(r.marks.helpful)}, harmful ${String(r.marks.harmful)}`,
    `sessions ${String(r.sessions.length)}:`,
    ...r.sessions.map(
      (s) =>
        `  ${s.id} ${s.host === "mcp" ? "mcp (an MCP server process not tied to one host session)" : s.host} ${s.startedAt.slice(0, 16)}: packs ${String(s.packs)} (max ${String(s.maxTokens)} tokens), checkpoints ${String(s.checkpoints)}, records ${String(s.records)}, proposals ${String(s.proposals.raised)}, marks ${String(s.marks.helpful + s.marks.harmful)}`,
    ),
    "What each session read besides the pack, the outcome and the time spent approving come from the owner's notes in docs/evidence/phase-5-pilot.md.",
  ];
}
