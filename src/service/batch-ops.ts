import { randomBytes } from "node:crypto";
import {
  DecisionBatchInput,
  type BatchItemResult,
  type BatchReport,
  type IntakeResult,
} from "../domain/learning.js";
import { getProposal } from "../learning/proposals.js";
import { withTransaction, type BrainDb } from "../storage/db.js";
import { createBatch, getBatch } from "../storage/decision-batch.js";
import { NotFoundError } from "../storage/store.js";
import type { SessionWhere } from "./session-ops.js";

/**
 * Phase-zero batches (wave 4): the decisions an owner stated at the start of a project, sent in
 * one call and approved together at a terminal. Kept apart from `learning-ops`.
 */

export interface BatchView {
  readonly id: string;
  readonly projectId: string;
  readonly note: string;
  readonly createdAt: string;
  readonly items: readonly {
    readonly proposalId: number;
    readonly status: string;
    readonly text: string;
  }[];
}

export interface BatchOps {
  /**
   * Any session. Each decision goes through the same checks as `propose_decision` and waits for
   * the owner; one that fails a check is refused alone. 1 to 15 decisions a call.
   */
  submitDecisionBatch(request: SessionWhere & { input: unknown }): BatchReport;
  /** The owner, at a terminal: a batch and where each of its proposals stands. */
  ownerBatch(id: string): BatchView;
}

export interface BatchContext {
  requireEnabled(): void;
  write<T>(work: (db: BrainDb, storeDir: string) => T): T;
  read<T>(work: (db: BrainDb, storeDir: string) => T, whenMissing: () => T): T;
  propose(request: SessionWhere & { input: unknown }): IntakeResult;
}

export function createBatchOps(ctx: BatchContext): BatchOps {
  return {
    submitDecisionBatch(request): BatchReport {
      ctx.requireEnabled();
      const parsed = DecisionBatchInput.safeParse(request.input);
      if (!parsed.success) {
        const why = parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
          .join("; ");
        return { batchId: null, results: [], note: `Not saved: ${why}` };
      }
      const results: BatchItemResult[] = [];
      for (const d of parsed.data.decisions) {
        const result = ctx.propose({
          cwd: request.cwd,
          hostSession: request.hostSession,
          channel: request.channel,
          claimedCwd: request.claimedCwd,
          input: {
            kind: "new-entry",
            sourceClass: "stated",
            reason: d.rationale,
            entry: {
              type: "decision",
              stability: "decision",
              text: d.text,
              triggers: d.triggers,
              ...(d.examples === undefined ? {} : { examples: d.examples }),
              ...(d.effectiveFrom === undefined ? {} : { effectiveFrom: d.effectiveFrom }),
            },
          },
        });
        results.push(
          result.outcome === "queued" || result.outcome === "conflict"
            ? { outcome: "queued", proposalId: result.proposalId }
            : { outcome: "refused", reason: result.note },
        );
      }
      const queued = results.flatMap((r) => (r.proposalId === undefined ? [] : [r.proposalId]));
      if (queued.length === 0) {
        return { batchId: null, results, note: "Not saved: no decision in the batch was kept." };
      }
      const id = `batch-${randomBytes(5).toString("hex")}`;
      ctx.write((db) => {
        withTransaction(db, () => {
          const first = getProposal(db, queued[0] ?? 0);
          if (first?.projectId == null) return;
          createBatch(db, {
            id,
            projectId: first.projectId,
            sessionId: first.sessionId,
            note: parsed.data.note ?? "",
            proposalIds: queued,
          });
        });
      });
      const kept = String(queued.length);
      return {
        batchId: id,
        results,
        note: `${kept} of ${String(results.length)} decisions are waiting for the owner as batch ${id}. Nothing is trusted until the owner approves it at a terminal.`,
      };
    },

    ownerBatch(id): BatchView {
      return ctx.read(
        (db) => {
          const batch = getBatch(db, id.trim());
          if (batch === null) throw new NotFoundError(`Batch ${id}`);
          return {
            id: batch.id,
            projectId: batch.projectId,
            note: batch.note,
            createdAt: batch.createdAt,
            items: batch.proposalIds.map((proposalId) => {
              const view = getProposal(db, proposalId);
              return {
                proposalId,
                status: view?.status ?? "missing",
                text: view?.payload.entry?.text ?? "",
              };
            }),
          };
        },
        () => {
          throw new NotFoundError(`Batch ${id}`);
        },
      );
    },
  };
}
