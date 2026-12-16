import { createHash } from "node:crypto";
import { isDecisionLike } from "../learning/pass.js";
import { redact } from "../safety/redact.js";
import { looksSecret } from "../safety/secrets.js";
import { withTransaction, type BrainDb } from "../storage/db.js";
import { NotFoundError, audit, createEntry, getEntry, getProject } from "../storage/store.js";

/**
 * Bootstrap (wave 4): what `brain bootstrap apply` needs of the store beyond registering
 * projects. The owner has just said yes to each fact at a terminal.
 */

export interface BootstrapFact {
  readonly projectId: string;
  readonly text: string;
  readonly triggers: readonly string[];
}

export interface BootstrapOps {
  /** Why a fact may not be taken in, or null: a credential, or a decision (those go through phase zero). */
  checkBootstrapFact(text: string): string | null;
  /** The owner's own word: each fact becomes a project entry, stated, confidence 5. Twice is once. */
  applyBootstrapFacts(facts: readonly BootstrapFact[]): { id: string; added: boolean }[];
}

export interface BootstrapContext {
  write<T>(work: (db: BrainDb, storeDir: string) => T): T;
}

export function createBootstrapOps(ctx: BootstrapContext): BootstrapOps {
  return {
    checkBootstrapFact(text): string | null {
      if (looksSecret(text) || redact(text).report.total > 0) {
        return "it looks like it holds a credential";
      }
      if (isDecisionLike(text)) {
        return "it reads as a decision or a rule; decisions go through the phase-zero batch";
      }
      return null;
    },

    applyBootstrapFacts(facts) {
      return ctx.write((db) =>
        withTransaction(db, () =>
          facts.map((f) => {
            if (getProject(db, f.projectId) === null)
              throw new NotFoundError(`Project ${f.projectId}`);
            const id = `boot-${createHash("sha256").update(`${f.projectId}\n${f.text}`).digest("hex").slice(0, 10)}`;
            if (getEntry(db, id) !== null) return { id, added: false };
            createEntry(
              db,
              {
                id,
                type: "fact",
                scope: "project",
                scopeKey: f.projectId,
                text: f.text,
                triggers: [...f.triggers],
                examples: [],
                stability: "drift",
                critical: false,
                sensitive: false,
                verify: null,
                fits: null,
                variantOf: null,
                source: "stated",
                confidence: 5,
              },
              { reason: "Bootstrap fact, approved by the owner at a terminal." },
            );
            // There is no learn_write row and so no per-write undo: the audit line is the record.
            audit(db, "owner", "bootstrap.fact", id, { project: f.projectId });
            return { id, added: true };
          }),
        ),
      );
    },
  };
}
