/**
 * Settling disagreements between two entries. The owner settles any of them. A check settles one
 * on its own only where nothing can be lost: it found one side to hold and the other not, and
 * the side that gives way is an ordinary drifting fact of the same scope, which
 * `brain reinstate` brings back.
 */
import { TUNING } from "../config/tuning.js";
import { standingFor } from "../learning/standing.js";
import { withTransaction, type BrainDb } from "../storage/db.js";
import { cachedLinks, type VariantLinks } from "../storage/links.js";
import {
  getEntry,
  leadsToCritical,
  NotFoundError,
  supersedeByExisting,
  watermark,
} from "../storage/store.js";
import { effectiveFor } from "./effective.js";
import {
  bestEffort,
  closeDispute,
  openDisputesOf,
  type CheckOutcome,
  type Dispute,
} from "./records.js";

/** Who is recorded when a check settles a dispute. */
const CHECKER = "brain-check";

export interface Settled {
  readonly winner: string;
  readonly loser: string;
}

/** Mark the loser replaced by the winner. Their dispute is closed in the winner's favour. */
export function settle(db: BrainDb, winner: string, loser: string, actor = "owner"): void {
  withTransaction(db, () => {
    const open = openDisputesOf(db, [loser]).find((d) => d.a === winner || d.b === winner);
    if (open === undefined) {
      throw new NotFoundError(`An open dispute between ${winner} and ${loser}`);
    }
    const kept = getEntry(db, winner);
    if (kept?.state !== "active") {
      throw new Error(`Entry ${winner} is ${kept?.state ?? "gone"}; only an active entry can win.`);
    }
    // Closed first: replacing the loser would otherwise close it as retired.
    closeDispute(db, open.id, winner, actor === CHECKER ? "check" : "owner");
    supersedeByExisting(db, loser, winner, "settled a dispute", actor);
  });
}

/** Which side a check upheld and which it did not, or null when it did not tell them apart. */
function verdict(dispute: Dispute, outcomes: ReadonlyMap<string, CheckOutcome>): Settled | null {
  const a = outcomes.get(dispute.a);
  const b = outcomes.get(dispute.b);
  if (a === "passed" && b === "failed") return { winner: dispute.a, loser: dispute.b };
  if (b === "passed" && a === "failed") return { winner: dispute.b, loser: dispute.a };
  return null;
}

/**
 * Settle a dispute from what checks just found, or return null and leave it for the owner. The
 * loser must be drifting, not critical, not a decision, not sensitive and no way to a critical
 * rule through its variants, and the winner trusted enough to be offered.
 */
export function autoSettle(
  db: BrainDb,
  dispute: Dispute,
  outcomes: ReadonlyMap<string, CheckOutcome>,
  /** The links of the caller's read, so they are not built again for each dispute. */
  links: () => VariantLinks = cachedLinks(db),
): Settled | null {
  const found = dispute.closedAt === null ? verdict(dispute, outcomes) : null;
  if (found === null) return null;
  const kept = getEntry(db, found.winner);
  const gone = getEntry(db, found.loser);
  if (kept?.state !== "active" || gone?.state !== "active") return null;
  if (gone.stability !== "drift" || gone.type === "decision") return null;
  if (gone.critical || gone.sensitive || leadsToCritical(db, gone.id, links())) return null;
  // A fact of a narrower scope never takes the place of a wider one: others still read that one.
  if (kept.scope !== gone.scope || kept.scopeKey !== gone.scopeKey) return null;
  // Nor does one too little trusted to be offered: that would leave neither to be read.
  const now = db.now();
  const standing = standingFor(db, [kept], now);
  const trusted = effectiveFor(db, [kept], standing, now, outcomes).get(kept.id)?.confidence;
  if ((trusted ?? 0) < TUNING.packFloor) return null;
  settle(db, found.winner, found.loser, CHECKER);
  return found;
}

/**
 * Settle what the checks of one read can settle. A store that is busy or read-only leaves the
 * dispute open, to be shown as one. `onWrite` is told the audit watermark before and after.
 */
export function settleByChecks(
  db: BrainDb,
  disputes: readonly Dispute[],
  outcomes: ReadonlyMap<string, CheckOutcome>,
  onWrite?: (before: number, after: number) => void,
  links: () => VariantLinks = cachedLinks(db),
): Settled[] {
  const done: Settled[] = [];
  for (const dispute of disputes) {
    // Looked at first, so a read takes the write lock only when there is something to settle.
    if (verdict(dispute, outcomes) === null) continue;
    let before = 0;
    let after = 0;
    let result: Settled | null = null;
    const written = bestEffort(db, () => {
      before = watermark(db);
      // Asked again inside the write: an earlier settlement may have closed this one.
      const current = openDisputesOf(db, [dispute.a]).find((d) => d.id === dispute.id);
      result = current === undefined ? null : autoSettle(db, current, outcomes, links);
      after = watermark(db);
    });
    const settled = result as Settled | null;
    if (!written || settled === null) continue;
    done.push(settled);
    onWrite?.(before, after);
  }
  return done;
}

/**
 * Which entries a pack must place together: those joined by open disputes, directly or through
 * one another. Each id maps to its whole group, in the order given.
 */
export function disputeGroups<T extends { entry: { id: string } }>(
  members: readonly T[],
  disputes: readonly Dispute[],
): ReadonlyMap<string, readonly T[]> {
  const groups = new Map<string, T[]>(members.map((m) => [m.entry.id, [m]]));
  for (const { a, b } of disputes) {
    const first = groups.get(a);
    const second = groups.get(b);
    if (first === undefined || second === undefined || first === second) continue;
    const joined = members.filter((m) => first.includes(m) || second.includes(m));
    for (const m of joined) groups.set(m.entry.id, joined);
  }
  return groups;
}
