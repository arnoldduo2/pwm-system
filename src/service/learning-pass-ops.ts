import { allowlistDir, loadAllowlist } from "../config/allowlist.js";
import { ingestSpool, spoolPaths, type IngestResult } from "../observer/spool.js";
import { getSession, sessionIdFor } from "../sessions/ledger.js";
import { type BrainDb } from "../storage/db.js";
import { shellDigest } from "../storage/shell-capture.js";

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
  /** What was run in this session's project since the session began; at most a few short lines. */
  shellDigest(request: { host: string; hostSessionId: string }): string[];
}

export interface LearningPassContext {
  readonly home: string;
  /** `PROJECT_BRAIN_CAPTURE=off`. */
  readonly captureOff: boolean;
  /** Throws where the brain is disabled. */
  requireEnabled(): void;
  readIfCurrent(work: (db: BrainDb, storeDir: string) => void): void;
}

export function createLearningPassOps(ctx: LearningPassContext): LearningPassOps {
  return {
    ingestShell(): IngestResult {
      const none = { read: 0, kept: 0, dropped: 0 };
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
  };
}
