/**
 * Constraints with a command rule: which ones a command line touches, and what happened when it
 * did. Reading a rule never runs anything and never grants anything.
 */
import { startsWithCommand, type Segment } from "../actions/command.js";
import { TUNING } from "../config/tuning.js";
import type { RuleAction } from "../domain/action.js";
import type { EntryRecord, ProjectRecord } from "../domain/entry.js";
import { standingFor } from "../learning/standing.js";
import { eligibleFor } from "../retrieval/resolve.js";
import { hasTable, text, withTransaction, type BrainDb } from "../storage/db.js";
import { audit, getEntry } from "../storage/store.js";
import { effectiveFor } from "./effective.js";

export interface RuleMatch {
  /** The entry id, or "p<n>" for a rule still waiting for approval. */
  readonly ref: string;
  readonly action: RuleAction;
  readonly text: string;
  readonly instead: string | null;
  /** False: nobody has approved it. It is only ever mentioned. */
  readonly confirmed: boolean;
}

/** The most rules one command is shown. */
export const MAX_RULES = 5;

const touches = (segments: readonly Segment[], commands: readonly string[]): boolean =>
  segments.some((segment) => commands.some((command) => startsWithCommand(segment, command)));

/** A rule that makes the owner be asked, as long as someone approved it. */
export const asks = (rule: Pick<RuleMatch, "action" | "confirmed">): boolean =>
  rule.confirmed && rule.action !== "hand-off";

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

/**
 * The rules a command line touches: critical ones first, at most `MAX_RULES`. A rule that asks
 * is never pushed out by rules that only add context.
 */
export function matchingRules(
  db: BrainDb,
  project: ProjectRecord | null,
  segments: readonly Segment[],
  now: Date,
  cwd?: string,
): RuleMatch[] {
  const hit = ruledEntries(db, project, cwd).filter((e) =>
    touches(segments, e.action?.commands ?? []),
  );
  const standing = standingFor(db, hit, now);
  const trust = effectiveFor(db, hit, standing, now);
  const found = hit
    .filter((e) => standing.get(e.id)?.suppressed !== true)
    .filter((e) => e.critical || (trust.get(e.id)?.confidence ?? e.confidence) >= TUNING.packFloor)
    .flatMap((e) =>
      e.action === null
        ? []
        : [
            {
              critical: e.critical,
              rule: {
                ref: e.id,
                action: e.action.action,
                text: e.text,
                instead: e.action.instead ?? null,
                confirmed: true,
              } satisfies RuleMatch,
            },
          ],
    )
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
  return shown;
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
