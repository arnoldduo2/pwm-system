/**
 * Ageing out: a drifting fact whose effective confidence has reached 0 is archived, unless a
 * check finds that it still holds. Archiving is the one change made here, it keeps the history,
 * and the owner undoes it with `brain reinstate`.
 */
import type { EntryRecord } from "../domain/entry.js";
import { retireItemsOfEntry } from "../learning/review.js";
import { standingFor } from "../learning/standing.js";
import type { BrainDb } from "../storage/db.js";
import { activeDriftingEntries, archiveEntry, getEntry } from "../storage/store.js";
import { decays, effectiveFor } from "./effective.js";
import { bestEffort, recordCheck, type CheckOutcome } from "./records.js";
import { asksForCheck, checkEntry } from "./verify.js";

/** How long one sweep spends looking at paths. What is left waits for the next one. */
const CHECK_BUDGET_MS = 1000;

/** The active entries that have faded to nothing. */
export function decayedEntries(db: BrainDb): EntryRecord[] {
  const drifting = activeDriftingEntries(db).filter(decays);
  const now = db.now();
  const effective = effectiveFor(db, drifting, standingFor(db, drifting, now), now);
  return drifting.filter((e) => effective.get(e.id)?.confidence === 0);
}

/**
 * What the next sweep would do, without writing anything. `unchecked` are those whose drive or
 * project folder is not there: the sweep leaves them.
 */
export function previewSweep(db: BrainDb): {
  archive: EntryRecord[];
  saved: EntryRecord[];
  unchecked: EntryRecord[];
} {
  const archive: EntryRecord[] = [];
  const saved: EntryRecord[] = [];
  const unchecked: EntryRecord[] = [];
  for (const entry of decayedEntries(db)) {
    const { outcome, missing } = checkEntry(db, entry);
    if (missing !== null) unchecked.push(entry);
    else (outcome === "passed" ? saved : archive).push(entry);
  }
  return { archive, saved, unchecked };
}

/**
 * Check the faded entries and archive those no check saves. Returns the ids archived. A store
 * that is busy or read-only is left as it is, for the next time.
 */
export function sweepDecayed(db: BrainDb): string[] {
  const due = decayedEntries(db);
  if (due.length === 0) return [];
  // Paths are looked at before the write begins, so no one waits on the file system.
  const started = Date.now();
  const outcomes = new Map<string, CheckOutcome | null>();
  for (const entry of due) {
    if (!asksForCheck(entry.verify)) outcomes.set(entry.id, null);
    else if (Date.now() - started <= CHECK_BUDGET_MS) {
      const { outcome, missing } = checkEntry(db, entry);
      // With nowhere to look there is no result: the entry stays as it is.
      if (missing === null) outcomes.set(entry.id, outcome);
    }
  }
  const archived: string[] = [];
  const written = bestEffort(db, () => {
    // Asked again inside the write: someone may have confirmed or changed an entry meanwhile.
    for (const entry of decayedEntries(db)) {
      const outcome = outcomes.get(entry.id);
      if (outcome === undefined) continue;
      if (outcome !== null) recordCheck(db, entry.id, entry.revision, outcome);
      if (outcome === "passed") continue;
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
