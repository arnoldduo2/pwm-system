import { allowlistDir, loadAllowlist } from "../config/allowlist.js";
import { stopShellCapture, syncRootsFile } from "../observer/spool-files.js";
import { ingestSpool, spoolPaths, type IngestResult } from "../observer/spool.js";
import { LearnInput, type LearnItemResult } from "../domain/learning.js";
import { recordLearning } from "../learning/pass.js";
import { getSession, registerSession, sessionIdFor } from "../sessions/ledger.js";
import { withTransaction, type BrainDb } from "../storage/db.js";
import {
  approveInReview,
  editInReview,
  finishWeeklyReview,
  weeklyReminder,
  weeklySince,
  weeklyView,
  type WeeklyItem,
  type WeeklyView,
} from "../learning/weekly.js";
import { redact } from "../safety/redact.js";
import { looksSecret } from "../safety/secrets.js";
import { listLearnWrites, type LearnWrite } from "../storage/learn-write.js";
import { shellDigest } from "../storage/shell-capture.js";
import { audit, getProject, projectForPath } from "../storage/store.js";
import { adoptedSession, type SessionWhere } from "./session-ops.js";

/**
 * Service methods for learning from work (wave 4): the shell observer here, the session-end
 * pass, the weekly review and batches in the tasks that follow. Kept apart from `learning-ops`
 * so that file does not grow.
 */

export interface LearningPassOps {
  /**
   * Hook: bring the shell spool into the store, under the allowlist. Silent and harmless where
   * Project Brain is not set up, is disabled, capture is off, or the store is not current.
   */
  ingestShell(): IngestResult;
  /**
   * Keep the roots file the shell blocks read in step: emptied while capture is off or the brain
   * is disabled, else the allowlist as it is now. Never opens the store.
   */
  syncShellRoots(): void;
  /** What was run in this session's project since the session began; at most a few short lines. */
  shellDigest(request: { host: string; hostSessionId: string }): string[];
  /**
   * The session-end learning pass: up to five facts or procedures, written at once as unconfirmed
   * entries within the limits, or refused with the reason. Never a decision, a critical or
   * sensitive entry, or anything outside the session's own project.
   */
  recordLearning(request: SessionWhere & { input: unknown }): LearnReport;
  /**
   * Hook: the one-line weekly reminder, or null. Once per session, only when a review is due and
   * something waits; silent for an old schema, a disabled brain or a folder in no project.
   */
  weeklyNudge(request: { host: string; hostSessionId: string }): string | null;
  /**
   * What changed since the last weekly review. The owner at a terminal sees everything; with a
   * `cwd` (no terminal) only that folder's project and what belongs to no project.
   */
  weeklyReview(request?: { cwd: string }): WeeklyView;
  /** The owner approves an entry in the review: source stated, confidence 5, confirmed. */
  weeklyApprove(request: { entryId: string }): { entryId: string; revision: number };
  /** The owner rewrites an entry in the review; the old wording stays in its history. */
  weeklyEdit(request: { entryId: string; text: string }): { entryId: string; revision: number };
  /** The owner finished a pass: the reminder is quiet for a week. */
  weeklyFinish(): { reviewedAt: string };
  /** What the pass wrote, newest last; for `brain learned`. */
  learnedWrites(filter: { sessionId?: string; since?: string }): LearnWrite[];
}

export type { WeeklyItem, WeeklyView };

const EMPTY_WEEK: WeeklyView = {
  since: "",
  newEntries: [],
  decayed: [],
  archived: [],
  disputed: [],
  unverified: [],
};

export interface LearnReport {
  readonly results: readonly LearnItemResult[];
  readonly note: string;
}

export interface LearningPassContext {
  readonly home: string;
  /** `PROJECT_BRAIN_CAPTURE=off`. */
  readonly captureOff: boolean;
  /** Throws where the brain is disabled. */
  requireEnabled(): void;
  readIfCurrent(work: (db: BrainDb, storeDir: string) => void): void;
  write<T>(work: (db: BrainDb, storeDir: string) => T): T;
  read<T>(work: (db: BrainDb, storeDir: string) => T, whenMissing: () => T): T;
}

export function createLearningPassOps(ctx: LearningPassContext): LearningPassOps {
  function syncShellRoots(): void {
    const configDir = allowlistDir(ctx.home);
    const roots = spoolPaths(configDir).roots;
    let off = ctx.captureOff;
    try {
      ctx.requireEnabled();
    } catch {
      off = true;
    }
    if (off) stopShellCapture(roots);
    else syncRootsFile(loadAllowlist(configDir), roots);
  }

  return {
    syncShellRoots,

    ingestShell(): IngestResult {
      const none = { read: 0, kept: 0, dropped: 0 };
      // The shells are told first, so they stop writing even though nothing is read.
      syncShellRoots();
      if (ctx.captureOff) return none;
      ctx.requireEnabled();
      const configDir = allowlistDir(ctx.home);
      let result: IngestResult = none;
      ctx.readIfCurrent((db) => {
        result = ingestSpool(db, loadAllowlist(configDir), spoolPaths(configDir).spool, db.now());
      });
      return result;
    },

    shellDigest(request): string[] {
      if (ctx.captureOff) return [];
      ctx.requireEnabled();
      let lines: string[] = [];
      ctx.readIfCurrent((db) => {
        const session = getSession(db, sessionIdFor(request.host, request.hostSessionId));
        if (session === null || session.projectId === null) return;
        lines = shellDigest(db, session.projectId, session.startedAt);
      });
      return lines;
    },

    recordLearning(request): LearnReport {
      if (ctx.captureOff) {
        return {
          results: [],
          note: "Capture is off for this process (PROJECT_BRAIN_CAPTURE=off). Nothing was kept.",
        };
      }
      ctx.requireEnabled();
      const parsed = LearnInput.safeParse(request.input);
      if (!parsed.success) {
        const why = parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
          .join("; ");
        return { results: [], note: `Not saved: ${why}` };
      }
      return ctx.write((db) => {
        const host = request.hostSession;
        if (host === undefined) {
          return { results: [], note: "Not saved: the host did not say which session this is." };
        }
        const session =
          adoptedSession(db, request) ??
          registerSession(db, { host: host.host, hostSessionId: host.id, cwd: request.cwd });
        const project = session.projectId === null ? null : getProject(db, session.projectId);
        if (project === null) {
          return {
            results: [],
            note: "Not saved: this session is not inside a registered project.",
          };
        }
        const results = recordLearning(
          db,
          {
            session,
            project,
            processId: sessionIdFor(host.host, host.id),
          },
          parsed.data.items,
        );
        audit(db, "learning-pass", "learn.pass", session.id, {
          items: results.length,
          written: results.filter((r) => r.outcome === "written").length,
        });
        return {
          results,
          note: "Written entries are unconfirmed: they show as such, count for at most 3, and the owner can approve, edit or undo them (brain learned, brain undo).",
        };
      });
    },

    learnedWrites(filter): LearnWrite[] {
      return ctx.read(
        (db) => listLearnWrites(db, filter),
        () => [],
      );
    },

    weeklyNudge(request): string | null {
      if (ctx.captureOff) return null;
      ctx.requireEnabled();
      let line: string | null = null;
      ctx.readIfCurrent((db) => {
        const id = sessionIdFor(request.host, request.hostSessionId);
        const session = getSession(db, id);
        if (session?.projectId == null) return;
        line = weeklyReminder(db, id);
      });
      return line;
    },

    weeklyReview(request): WeeklyView {
      return ctx.read(
        (db) =>
          weeklyView(
            db,
            weeklySince(db),
            request === undefined
              ? undefined
              : { project: projectForPath(db, request.cwd)?.id ?? null },
          ),
        () => EMPTY_WEEK,
      );
    },

    weeklyApprove(request) {
      return ctx.write((db) =>
        withTransaction(db, () => {
          const e = approveInReview(db, request.entryId);
          return { entryId: e.id, revision: e.revision };
        }),
      );
    },

    weeklyEdit(request) {
      const wanted = request.text.trim();
      if (wanted === "" || wanted.length > 600) {
        throw new Error("The new text must be between 1 and 600 characters.");
      }
      if (looksSecret(wanted) || redact(wanted).report.total > 0) {
        throw new Error("The new text looks like it holds a credential, so it was not saved.");
      }
      return ctx.write((db) =>
        withTransaction(db, () => {
          const e = editInReview(db, request.entryId, wanted);
          return { entryId: e.id, revision: e.revision };
        }),
      );
    },

    weeklyFinish() {
      return ctx.write((db) => ({ reviewedAt: finishWeeklyReview(db) }));
    },
  };
}
