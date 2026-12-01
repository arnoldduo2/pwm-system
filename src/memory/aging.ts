/**
 * Ageing out: a drifting fact whose effective confidence has reached 0 is archived, unless a
 * check finds that it still holds or its variants lead to a critical rule. Archiving is the one change made here, it keeps the history,
 * and the owner undoes it with `brain reinstate`.
 */
import { TUNING } from "../config/tuning.js";
import type { EntryRecord } from "../domain/entry.js";
import { retireItemsOfEntry } from "../learning/review.js";
import { standingFor } from "../learning/standing.js";
import type { BrainDb } from "../storage/db.js";
import { cachedLinks, criticalReach, variantLinks } from "../storage/links.js";
import {
  activeDriftingEntries,
  activeEntries,
  archiveEntry,
  getEntry,
  watermark,
} from "../storage/store.js";
import { decays, effectiveFor } from "./effective.js";
import { bestEffort, recordCheck, type CheckOutcome } from "./records.js";
import { asksForCheck, budget, checkEntry, type Probe } from "./verify.js";

/** The active entries that have faded to nothing, of all of them or of those named. */
export function decayedEntries(db: BrainDb, only?: ReadonlySet<string>): EntryRecord[] {
  const drifting = activeDriftingEntries(db).filter(
    (e) => decays(e) && (only === undefined || only.has(e.id)),
  );
  const now = db.now();
  const effective = effectiveFor(db, drifting, standingFor(db, drifting, now), now);
  return drifting.filter((e) => effective.get(e.id)?.confidence === 0);
}

/**
 * The other active entries too little trusted to be offered, critical ones aside. A check that
 * passes now counts, as it would at the read that made it.
 */
function leftOut(db: BrainDb, listed: ReadonlySet<string>): EntryRecord[] {
  const rest = activeEntries(db).filter((e) => !e.critical && !listed.has(e.id));
  const now = db.now();
  const standing = standingFor(db, rest, now);
  const stored = effectiveFor(db, rest, standing, now);
  const low = rest.filter((e) => (stored.get(e.id)?.confidence ?? 0) < TUNING.packFloor);
  const passing = new Map<string, CheckOutcome>();
  for (const entry of low) {
    if (!entry.sensitive && checkEntry(db, entry).outcome === "passed") {
      passing.set(entry.id, "passed");
    }
  }
  const checked = effectiveFor(db, low, standing, now, passing);
  return low.filter((e) => (checked.get(e.id)?.confidence ?? 0) < TUNING.packFloor);
}

/**
 * What the next sweep would do, without writing anything. `unchecked` are those whose drive or
 * project folder is not there: the sweep leaves them. `belowFloor` are entries it does not
 * touch that packs leave out all the same, and `heldBack` those it would archive but for the
 * critical rule their variants lead to.
 */
export function previewSweep(db: BrainDb): {
  archive: EntryRecord[];
  saved: EntryRecord[];
  unchecked: EntryRecord[];
  belowFloor: EntryRecord[];
  heldBack: EntryRecord[];
} {
  const archive: EntryRecord[] = [];
  const saved: EntryRecord[] = [];
  const unchecked: EntryRecord[] = [];
  const heldBack: EntryRecord[] = [];
  const leads = criticalReach(db, variantLinks(db));
  for (const entry of decayedEntries(db)) {
    const { outcome, missing } = checkEntry(db, entry);
    if (missing !== null) unchecked.push(entry);
    else if (outcome === "passed") saved.push(entry);
    else (leads(entry.id) ? heldBack : archive).push(entry);
  }
  const listed = new Set([...archive, ...saved, ...unchecked, ...heldBack].map((e) => e.id));
  return { archive, saved, unchecked, belowFloor: leftOut(db, listed), heldBack };
}

/**
 * Check the faded entries and archive those no check saves. Returns the ids archived. A store
 * that is busy or read-only is left as it is, for the next time, and so is what a sweep does not
 * reach within its time: it runs where a session waits for it.
 */
export function sweepDecayed(db: BrainDb, probe: Probe = {}): string[] {
  const clock = probe.clock ?? Date.now;
  const started = clock();
  const late = (): boolean => clock() - started > TUNING.sweepBudgetMs;
  const due = decayedEntries(db);
  if (due.length === 0) return [];
  // Paths are looked at before the write begins, so no one waits on the file system.
  const spent = budget(probe.clock);
  const outcomes = new Map<string, CheckOutcome | null>();
  for (const entry of due) {
    if (!asksForCheck(entry.verify)) outcomes.set(entry.id, null);
    else if (!spent()) {
      const { outcome, missing } = checkEntry(db, entry);
      // With nowhere to look there is no result: the entry stays as it is.
      if (missing === null) outcomes.set(entry.id, outcome);
    }
  }
  // So are the variant links followed, once, before anyone has to wait for them.
  const links = cachedLinks(db);
  const reach = (): ((id: string) => boolean) => criticalReach(db, links());
  const stamp = watermark(db);
  let leads = reach();
  const archived: string[] = [];
  const written = bestEffort(db, () => {
    // Followed again only if someone wrote meanwhile. What this sweep archives leads to no
    // rule, so its own writes change no answer.
    if (watermark(db) !== stamp) leads = reach();
    let settled = false;
    // Asked again inside the write: someone may have confirmed or changed an entry meanwhile.
    for (const entry of decayedEntries(db, new Set(outcomes.keys()))) {
      const outcome = outcomes.get(entry.id);
      if (outcome === undefined) continue;
      // The way to a critical rule is only ever cut by the owner.
      const keep = outcome === "passed" || leads(entry.id);
      if (outcome === null && keep) continue;
      // Not before one entry has left the faded ones, so that every sweep gets somewhere.
      if (settled && late()) break;
      if (outcome !== null) recordCheck(db, entry.id, entry.revision, outcome);
      settled ||= outcome === "passed" || !keep;
      if (keep) continue;
      archiveEntry(db, entry.id, "decay");
      retireItemsOfEntry(db, entry.id, "system");
      archived.push(entry.id);
    }
  });
  return written ? archived : [];
}

/**
 * The entries this one replaced, newest replacement first, with why. Sensitive ones are
 * included: who may be told about them is the caller's rule.
 */
export function predecessorsOf(db: BrainDb, id: string): { id: string; reason: string }[] {
  const found = db.sqlite
    .prepare(
      `SELECT e.id AS id,
         (SELECT a.id FROM audit_event a WHERE a.kind = 'entry.superseded' AND a.subject = e.id
            AND json_extract(a.detail, '$.by') = ?1 ORDER BY a.id DESC LIMIT 1) AS event
       FROM entry e WHERE e.superseded_by = ?1 AND e.state = 'superseded'
       ORDER BY event DESC, e.id`,
    )
    .all(id);
  const successor = getEntry(db, id);
  return found.map((r) => {
    const event = r["event"];
    const detail =
      event === null || event === undefined
        ? undefined
        : db.sqlite
            .prepare(
              "SELECT json_extract(detail, '$.reason') AS reason FROM audit_event WHERE id = ?",
            )
            .get(event)?.["reason"];
    return {
      id: String(r["id"]),
      reason: typeof detail === "string" ? detail : (successor?.reason ?? ""),
    };
  });
}
