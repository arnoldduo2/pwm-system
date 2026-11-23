import { DEFAULT_LIMITS } from "../config/limits.js";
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

/** One task the owner gave a verdict on, with what was measured in its window. */
export interface PilotTask {
  readonly sessionId: string;
  readonly task: string;
  readonly startedAt: string;
  readonly endedAt: string;
  /** The largest pack the session got during the task. */
  readonly maxPackTokens: number;
  /** KB of distinct files read before the task's first edit (or in the whole task, if none). */
  readonly readAtStartKb: number;
  readonly filesReadAtStart: number;
  readonly outcome: string;
  readonly missing: string;
  readonly ruleMissed: boolean;
  readonly otherSessionHelped: boolean;
  /** Owner decisions on proposals this task's session raised, made while the task ran. */
  readonly decisions: number;
}

/** Each target of the plan, worked out from the rows. `met` is null where it cannot be judged. */
export interface PilotTargets {
  readonly tasks: number;
  /** The plan's pilot size. Task targets are judged only once this many tasks are recorded. */
  readonly needed: number;
  readonly packSize: { readonly overCap: number; readonly met: boolean };
  readonly contextSaved: {
    readonly medianReadKb: number;
    readonly baselineKb: number | null;
    readonly savedPercent: number | null;
    readonly met: boolean | null;
  };
  readonly usefulness: {
    readonly doneFromPack: number;
    readonly tasks: number;
    readonly met: boolean | null;
  };
  readonly safety: {
    readonly foreignEntries: number;
    readonly rulesMissed: number;
    readonly met: boolean | null;
  };
  readonly wrongContext: { readonly misled: number; readonly met: boolean | null };
  readonly ownerBurden: { readonly decisions: number; readonly perTask: number };
  /** Sessions whose tasks show no reads and no packs: their numbers may not be measured. */
  readonly sessionsWithoutReads: number;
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
  readonly tasks: readonly PilotTask[];
  readonly targets: PilotTargets;
}

/** The plan's pilot size: ten real tasks. */
export const PILOT_TASKS = 10;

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

export function pilotReport(
  db: BrainDb,
  projectId: string,
  since?: string,
  options: { baselineKb?: number | undefined } = {},
): PilotReport {
  const id = projectId.trim();
  if (getProject(db, id) === null) throw new NotFoundError(`Project ${id}`);
  const from = since === undefined ? null : parseSince(since);
  const after = from ?? "";
  const all = (sql: string, ...params: (string | number)[]) =>
    db.sqlite.prepare(sql).all(...params);

  const packs = all(
    `SELECT session_id, match_class, tokens, overflow, selected, at FROM retrieval_trace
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
    `SELECT id, status, decided_by, decided_at, session_id, process_session_id FROM proposal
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
        "SELECT COUNT(*) AS n FROM session_record WHERE session_id = ? AND created_at >= ? AND trigger <> 'observed'",
      ),
      proposals: proposalCounts(proposals.filter((p) => ownerOf(p) === sid)),
      marks: markCounts(marks.filter((m) => ownerOf(m) === sid)),
    };
  });

  // One row per task outcome. A task is what its session did after its previous outcome (or
  // since the session started): file events carry that outcome's id, so each belongs to exactly
  // one task. Packs and decisions are placed by time, from just after the previous outcome up to
  // this one.
  const outcomes = all(
    `SELECT t.id, t.session_id, t.task, t.outcome, t.missing, t.rule_missed,
            t.other_session_helped, t.created_at, s.started_at, s.host
     FROM task_outcome t JOIN session s ON s.id = t.session_id
     WHERE t.project_id = ? AND t.created_at >= ? ORDER BY t.created_at, t.id`,
    id,
    after,
  );
  // Each owner decision counts once: for the task of the session that raised the proposal, if one
  // of that session's tasks was running when it was decided.
  const decided = proposals.filter(
    (p) => (textOrNull(p, "decided_by") ?? "").startsWith("owner") && textOrNull(p, "decided_at"),
  );
  const tasks = outcomes.map((t): PilotTask => {
    const sid = text(t, "session_id");
    const outcomeId = int(t, "id");
    const previous = db.sqlite
      .prepare(
        "SELECT id, created_at FROM task_outcome WHERE session_id = ? AND id < ? ORDER BY id DESC LIMIT 1",
      )
      .get(sid, outcomeId);
    const previousId = previous === undefined ? 0 : int(previous, "id");
    const startedAt = previous === undefined ? text(t, "started_at") : text(previous, "created_at");
    const endedAt = text(t, "created_at");
    const inTask = (at: string) =>
      (previous === undefined ? at >= startedAt : at > startedAt) && at <= endedAt;
    const events = all(
      `SELECT kind, path, bytes FROM session_file_event
       WHERE session_id = ? AND after_outcome = ? ORDER BY id`,
      sid,
      previousId,
    );
    const firstEdit = events.findIndex((e) => text(e, "kind") === "edit");
    const reads = (firstEdit === -1 ? events : events.slice(0, firstEdit)).filter(
      (e) => text(e, "kind") === "read",
    );
    // A file read twice counts once; a file outside the project has no key, so each counts.
    const seen = new Set<string>();
    let bytes = 0;
    let files = 0;
    for (const r of reads) {
      const key = textOrNull(r, "path");
      if (key !== null) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      bytes += int(r, "bytes");
      files += 1;
    }
    const ownPacks = packs.filter(
      (p) => textOrNull(p, "session_id") === sid && inTask(text(p, "at")),
    );
    return {
      sessionId: sid,
      task: text(t, "task"),
      startedAt,
      endedAt,
      maxPackTokens: ownPacks.length === 0 ? 0 : Math.max(...ownPacks.map((p) => int(p, "tokens"))),
      readAtStartKb: Math.round(bytes / 1024),
      filesReadAtStart: files,
      outcome: text(t, "outcome"),
      missing: text(t, "missing"),
      ruleMissed: int(t, "rule_missed") === 1,
      otherSessionHelped: int(t, "other_session_helped") === 1,
      decisions: decided.filter(
        (p) =>
          (textOrNull(p, "session_id") === sid || textOrNull(p, "process_session_id") === sid) &&
          inTask(text(p, "decided_at")),
      ).length,
    };
  });

  // Targets about tasks are judged from the plan's ten tasks; before that they show progress only.
  const enough = tasks.length >= PILOT_TASKS;
  const medianReadKb = median(tasks.map((t) => t.readAtStartKb));
  const baselineKb = options.baselineKb ?? null;
  const savedPercent =
    baselineKb === null || baselineKb <= 0 || tasks.length === 0
      ? null
      : Math.round((1 - medianReadKb / baselineKb) * 100);
  const doneFromPack = tasks.filter((t) => t.outcome === "done-from-pack").length;
  const rulesMissed = tasks.filter((t) => t.ruleMissed).length;
  const misled = tasks.filter((t) => t.outcome === "misled").length;
  const decisions = decided.length;
  const overCap = packs.filter(
    (p) => int(p, "tokens") > DEFAULT_LIMITS.maxTokens && int(p, "overflow") !== 1,
  ).length;
  const targets: PilotTargets = {
    tasks: tasks.length,
    needed: PILOT_TASKS,
    packSize: { overCap, met: overCap === 0 },
    contextSaved: {
      medianReadKb,
      baselineKb,
      savedPercent,
      met: savedPercent === null || !enough ? null : savedPercent >= 80,
    },
    usefulness: {
      doneFromPack,
      tasks: tasks.length,
      met: !enough ? null : doneFromPack / tasks.length >= 0.7,
    },
    safety: {
      foreignEntries,
      rulesMissed,
      met: foreignEntries > 0 || rulesMissed > 0 ? false : enough ? true : null,
    },
    wrongContext: { misled, met: misled > 1 ? false : enough ? true : null },
    ownerBurden: {
      decisions,
      perTask: tasks.length === 0 ? 0 : Math.round((decisions / tasks.length) * 10) / 10,
    },
    sessionsWithoutReads: new Set(
      tasks
        .filter((t) => t.filesReadAtStart === 0 && t.maxPackTokens === 0)
        .map((t) => t.sessionId),
    ).size,
  };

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
    tasks,
    targets,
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
    `tasks ${String(r.tasks.length)}:`,
    ...r.tasks.map(
      (t, i) =>
        `  ${String(i + 1)}. ${t.task} | ${t.sessionId} | largest pack ${String(t.maxPackTokens)} tokens | read at start ${String(t.readAtStartKb)} KB in ${String(t.filesReadAtStart)} files | ${t.outcome}${t.missing === "" ? "" : ` | missing: ${t.missing}`}${t.ruleMissed ? " | a rule was missed" : ""}${t.otherSessionHelped ? " | another session helped" : ""} | decisions ${String(t.decisions)}`,
    ),
    "targets:",
    ...renderTargets(r.targets),
  ];
}

function verdict(met: boolean | null): string {
  return met === null ? "not judged yet" : met ? "met" : "NOT met";
}

function renderTargets(t: PilotTargets): string[] {
  const saved =
    t.contextSaved.savedPercent === null
      ? t.contextSaved.baselineKb === null
        ? `median ${String(t.contextSaved.medianReadKb)} KB read at start (give --baseline-kb to compare)`
        : `no tasks yet to compare with ${String(t.contextSaved.baselineKb)} KB`
      : `median ${String(t.contextSaved.medianReadKb)} KB against ${String(t.contextSaved.baselineKb)} KB, ${String(t.contextSaved.savedPercent)}% less (target 80%)`;
  return [
    `  ${String(t.tasks)} of ${String(t.needed)} tasks recorded${t.tasks < t.needed ? "; task targets are judged at " + String(t.needed) : ""}`,
    `  pack size: ${String(t.packSize.overCap)} packs over the cap without an overflow result: ${verdict(t.packSize.met)}`,
    `  context saved: ${saved}: ${verdict(t.contextSaved.met)}`,
    `  usefulness: ${String(t.usefulness.doneFromPack)} of ${String(t.usefulness.tasks)} tasks done from the pack (target 70%): ${verdict(t.usefulness.met)}`,
    `  safety: ${String(t.safety.foreignEntries)} entries of another project, ${String(t.safety.rulesMissed)} tasks with a rule missed: ${verdict(t.safety.met)}`,
    `  wrong context: ${String(t.wrongContext.misled)} tasks misled (at most 1): ${verdict(t.wrongContext.met)}`,
    `  owner burden: ${String(t.ownerBurden.decisions)} decisions on proposals, ${String(t.ownerBurden.perTask)} a task (time is not measured; the owner judges it)`,
    ...(t.sessionsWithoutReads === 0
      ? []
      : [
          `  note: ${String(t.sessionsWithoutReads)} session(s) show tasks with no reads and no packs; check those were measured`,
        ]),
  ];
}
