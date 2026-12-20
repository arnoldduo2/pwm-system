import type { EntryRecord } from "../domain/entry.js";
import { openDisputesOf } from "../memory/records.js";
import type { BrainDb } from "../storage/db.js";
import { getEntry } from "../storage/store.js";
import { pairIsTerminalOnly } from "./visible.js";
import type { EntryChangeAction } from "./types.js";

/**
 * The change actions the change route would not certainly refuse for one entry as it stands now.
 * Each line is the precondition of the owner method behind the action; an action is left out only
 * when that method would refuse it whatever else is given. The preview route stays the authority:
 * what is not known here (the other entry of a dispute, a mark's text) is not asked.
 *
 * `entry.state` is the stored one (active, archived, superseded): "disputed" is an active entry
 * with an open dispute.
 */
export function allowedActions(db: BrainDb, entry: EntryRecord): EntryChangeAction[] {
  const found: EntryChangeAction[] = [];
  if (entry.state === "active") {
    // ownerMark: "Not saved: <id> is <state>." unless active.
    found.push("mark");
    // ownerSignal: refused unless active, and refused for a bedrock fact.
    if (entry.stability !== "bedrock") found.push("confirm", "contradict");
    // archiveEntry: "Only an active entry can be archived."
    found.push("archive");
    // openDispute (memory/records.ts mustBeActive): both sides must be active. A sensitive entry
    // is terminal-only: the preview gives a pair with it no hash, so the UI cannot confirm.
    if (!entry.sensitive) found.push("dispute");
    // settle (memory/disputes.ts): needs an open dispute with this entry as the winner, active;
    // and one with a side the UI can confirm (neither entry sensitive).
    const settleable = openDisputesOf(db, [entry.id]).some((d) => {
      const other = getEntry(db, d.a === entry.id ? d.b : d.a);
      return !pairIsTerminalOnly(entry.sensitive, other?.sensitive === true);
    });
    if (settleable) found.push("settle");
  }
  // reinstateEntry: "Only an archived or replaced one comes back."
  if (entry.state === "archived" || entry.state === "superseded") found.push("reinstate");
  return found;
}
