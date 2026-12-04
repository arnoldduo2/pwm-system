/**
 * Constraints with a command rule: which ones a command line touches, and what happened when it
 * did. Reading a rule never runs anything and never grants anything.
 */
import * as z from "zod/v4";
import { commandFinder, type Segment } from "../actions/command.js";
import { DAY_MS } from "../config/limits.js";
import { TUNING } from "../config/tuning.js";
import { asks, CommandRule, gates, type RuleMatch } from "../domain/action.js";
import {
  projectOfScope,
  type EntryRecord,
  type ProjectRecord,
  type Scope,
} from "../domain/entry.js";
import { standingFor } from "../learning/standing.js";
import { eligibleFor } from "../retrieval/resolve.js";
import { hasTable, int, text, textOrNull, withTransaction, type BrainDb } from "../storage/db.js";
import { audit, getEntry, getProject } from "../storage/store.js";
import { effectiveFor } from "./effective.js";

export type { RuleMatch };

/** The most rules one command is shown. */
export const MAX_RULES = 5;

type Finder = ReturnType<typeof commandFinder>;

/** The first part of the command that any of these rule commands starts, or -1. */
function firstTouched(find: Finder, commands: readonly string[]): number {
  let first = -1;
  for (const command of commands) {
    const at = find(command);
    if (at !== -1 && (first === -1 || at < first)) first = at;
  }
  return first;
}

export { asks };

/** The approved constraints with a rule that this project may read. */
function ruledEntries(
  db: BrainDb,
  project: ProjectRecord | null,
  cwd: string | undefined,
): EntryRecord[] {
  if (!hasTable(db, "entry_action")) return [];
  const eligible = eligibleFor({
    target: project,
    lookup: false,
    only: ["constraint"],
    area: "unknown",
    cwd: cwd ?? "",
  });
  return db.sqlite
    .prepare(
      `SELECT e.id, e.scope, e.scope_key, e.project_id, e.type FROM entry e
       JOIN entry_revision r ON r.entry_id = e.id AND r.revision = e.current_revision
       JOIN entry_action a ON a.entry_id = e.id AND a.revision = e.current_revision
       WHERE e.state = 'active' AND r.status = 'approved' AND r.sensitive = 0
         AND e.type = 'constraint' AND (e.project_id IS NULL OR e.project_id = ?)
       ORDER BY e.id`,
    )
    .all(project?.id ?? null)
    .filter((r) => {
      const scope = text(r, "scope");
      // Without a folder, a rule of one area of this project counts for the whole project.
      if (scope === "area" && cwd === undefined) return true;
      return eligible(
        scope,
        text(r, "scope_key"),
        r["project_id"] === null ? null : text(r, "project_id"),
        text(r, "type"),
      );
    })
    .map((r) => getEntry(db, text(r, "id")))
    .filter((e): e is EntryRecord => e !== null);
}

/** How long a rule nobody has decided on is still mentioned (owner answer Q3, 2026-12-04). */
const UNCONFIRMED_DAYS = 30;

/** May a session of `project` be told of this waiting proposal? The rules of the review queue. */
function proposalReaches(
  db: BrainDb,
  project: ProjectRecord | null,
  w: { scope: Scope; scopeKey: string; raisedIn: string | null },
): boolean {
  if (w.scope === "project" || w.scope === "area") {
    return project !== null && projectOfScope(w.scope, w.scopeKey) === project.id;
  }
  if (w.raisedIn !== null && w.raisedIn !== project?.id) {
    if (getProject(db, w.raisedIn)?.visibility === "private") return false;
  }
  return w.scope === "instance" || (project?.domains.includes(w.scopeKey) ?? false);
}

function proposedRules(
  db: BrainDb,
  project: ProjectRecord | null,
  find: Finder,
  now: Date,
): RuleMatch[] {
  const since = new Date(now.getTime() - UNCONFIRMED_DAYS * DAY_MS).toISOString();
  return db.sqlite
    .prepare(
      `SELECT id, project_id, scope, scope_key, payload FROM proposal
       WHERE status = 'open' AND kind = 'new-entry' AND created_at >= ?
         AND payload LIKE '%"action"%' ORDER BY id`,
    )
    .all(since)
    .flatMap((r) => {
      const reach = {
        scope: text(r, "scope") as Scope,
        scopeKey: text(r, "scope_key"),
        raisedIn: textOrNull(r, "project_id"),
      };
      const found = waitingRule(text(r, "payload"));
      if (found === null || firstTouched(find, found.rule.commands) === -1) return [];
      if (!proposalReaches(db, project, reach)) return [];
      return [
        {
          ref: `p${String(int(r, "id"))}`,
          action: found.rule.action,
          text: found.text,
          instead: found.rule.instead ?? null,
          confirmed: false,
        },
      ];
    });
}

/** The constraint with a rule that a stored proposal holds, if it holds one. */
function waitingRule(payload: string): { rule: CommandRule; text: string } | null {
  let entry: unknown;
  try {
    entry = (JSON.parse(payload) as { entry?: unknown }).entry;
  } catch {
    return null;
  }
  const shape = WaitingConstraint.safeParse(entry);
  return shape.success ? { rule: shape.data.action, text: shape.data.text } : null;
}

const WaitingConstraint = z.object({
  type: z.literal("constraint"),
  text: z.string(),
  sensitive: z.literal(false),
  action: CommandRule,
});

/**
 * The rules a command line touches: critical ones first, at most `MAX_RULES`. A rule that asks
 * is never pushed out by rules that only add context. A rule that asks also stays when it is
 * questioned or trusted less, marked as under review: only the owner takes it away. `ruled` is
 * the first part of the command that such an asking rule names.
 */
export function matchRules(
  db: BrainDb,
  project: ProjectRecord | null,
  segments: readonly Segment[],
  now: Date,
  cwd?: string,
): { rules: RuleMatch[]; ruled: Segment | undefined } {
  const find = commandFinder(segments);
  const hit = ruledEntries(db, project, cwd).filter(
    (e) => firstTouched(find, e.action?.commands ?? []) !== -1,
  );
  const standing = standingFor(db, hit, now);
  const trust = effectiveFor(db, hit, standing, now);
  let ruled = -1;
  const found = hit
    .flatMap((e) => {
      if (e.action === null) return [];
      const state = standing.get(e.id);
      const low = (trust.get(e.id)?.confidence ?? e.confidence) < TUNING.packFloor;
      const kept = gates(e.action);
      if (!kept && (state?.suppressed === true || (low && !e.critical))) return [];
      if (kept) {
        const at = firstTouched(find, e.action.commands);
        if (ruled === -1 || at < ruled) ruled = at;
      }
      const rule: RuleMatch = {
        ref: e.id,
        action: e.action.action,
        text: e.text,
        instead: e.action.instead ?? null,
        confirmed: true,
        ...(kept && (state?.flagged === true || low) ? { underReview: true } : {}),
      };
      return [{ critical: e.critical, rule }];
    })
    .sort(
      (a, b) =>
        Number(b.critical) - Number(a.critical) ||
        Number(asks(b.rule)) - Number(asks(a.rule)) ||
        a.rule.ref.localeCompare(b.rule.ref),
    )
    .map((f) => f.rule);
  const shown = found.slice(0, MAX_RULES);
  const asking = found.find(asks);
  if (asking !== undefined && !shown.some(asks)) shown[shown.length - 1] = asking;
  // Rules still waiting for approval come last: they only ever add context.
  return {
    rules: [...shown, ...proposedRules(db, project, find, now)].slice(0, MAX_RULES),
    ruled: segments[ruled],
  };
}

/** The rules of `matchRules` alone. */
export function matchingRules(
  db: BrainDb,
  project: ProjectRecord | null,
  segments: readonly Segment[],
  now: Date,
  cwd?: string,
): RuleMatch[] {
  return matchRules(db, project, segments, now, cwd).rules;
}

export type ConstraintEventKind = "surfaced" | "blocked" | "passed" | "handoff-done";

/** One event of each kind per session; any number without a session. */
export function recordConstraintEvent(
  db: BrainDb,
  w: {
    entryId: string;
    kind: ConstraintEventKind;
    sessionId: string | null;
    projectId: string | null;
  },
): "recorded" | "already" {
  return withTransaction(db, () => {
    const added = db.sqlite
      .prepare(
        `INSERT OR IGNORE INTO constraint_event (entry_id, kind, session_id, project_id, at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(w.entryId, w.kind, w.sessionId, w.projectId, db.now().toISOString());
    if (Number(added.changes) === 0) return "already";
    audit(db, w.sessionId === null ? "system" : "agent", `constraint.${w.kind}`, w.entryId);
    return "recorded";
  });
}

/** When a command last ran into this constraint, or null. */
export function lastHit(db: BrainDb, entryId: string): string | null {
  const value = db.sqlite
    .prepare("SELECT MAX(at) AS at FROM constraint_event WHERE entry_id = ?")
    .get(entryId)?.["at"];
  return typeof value === "string" ? value : null;
}
