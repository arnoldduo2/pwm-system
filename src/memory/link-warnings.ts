/**
 * What the owner is told before a step that would leave a critical rule harder to reach. A
 * replacement takes over variant links by itself (see storage/links.ts); these are the cases
 * where that cannot do it: an entry taken out of use with nothing in its place, and one whose
 * place is taken by an entry that not every one of its readers can read.
 */
import type { EntryRecord, Scope } from "../domain/entry.js";
import { getProposal } from "../learning/proposals.js";
import { openItemsOfProposal } from "../learning/review.js";
import type { BrainDb } from "../storage/db.js";
import {
  criticalBeyondProject,
  criticalRelatives,
  heirOfUndo,
  variantLinks,
  type CriticalRelatives,
} from "../storage/links.js";
import { getEntry, getProject, retiredByReinstating } from "../storage/store.js";

export type LinkChange =
  | { action: "archive"; entryId: string }
  | { action: "settle"; winner: string; loser: string }
  | {
      action: "approve";
      proposalId: number;
      onConflict?: "supersede" | "keep-both" | "dispute" | undefined;
    }
  | { action: "undo"; proposalId: number }
  | { action: "reinstate"; entryId: string }
  | { action: "forget"; entryId: string }
  | { action: "remove-project"; projectId: string };

interface Place {
  readonly scope: Scope;
  readonly scopeKey: string;
  readonly sensitive: boolean;
}

/** Whether everyone led on from `from` can be led on from an entry in this place. */
function covers(db: BrainDb, to: Place, from: EntryRecord): boolean {
  if (to.sensitive && !from.sensitive) return false;
  if (to.scope === from.scope && to.scopeKey === from.scopeKey) return true;
  if (to.scope === "instance") return true;
  if (to.scope === "project") {
    return from.scope === "area" && from.scopeKey.startsWith(`${to.scopeKey}:`);
  }
  if (to.scope !== "domain" || from.projectId === null) return false;
  return getProject(db, from.projectId)?.domains.includes(to.scopeKey) ?? false;
}

/**
 * The rules by id. A sensitive one, or one of a private project other than the one the step is
 * about, is counted and not named.
 */
function named(db: BrainDb, found: CriticalRelatives, subject: string | null): string {
  const shown = found.ids.filter((id) => {
    const rule = getEntry(db, id);
    if (rule === null || rule.sensitive) return false;
    if (rule.projectId === null || rule.projectId === subject) return true;
    return getProject(db, rule.projectId)?.visibility !== "private";
  });
  const hidden = found.ids.length - shown.length;
  const more =
    hidden === 0
      ? ""
      : `${String(hidden)} more not named here (sensitive, or of another private project)`;
  const list = [shown.join(", "), more].filter((part) => part !== "").join(", and ");
  if (!found.tooLarge) return `the critical rule(s) ${list}`;
  return `critical rules, possibly more than could be listed${list === "" ? "" : `, among them ${list}`}`;
}

const any = (found: CriticalRelatives): boolean => found.ids.length > 0 || found.tooLarge;

function without(found: CriticalRelatives, ids: readonly string[]): CriticalRelatives {
  return { ids: found.ids.filter((id) => !ids.includes(id)), tooLarge: found.tooLarge };
}

/**
 * Whether the readers of a rule, who are all among those of the new place, can be led to it from
 * there. A rule of one project is no loss to readers who could never read it.
 */
function followed(db: BrainDb, to: Place, rule: string): boolean {
  const entry = getEntry(db, rule);
  return entry !== null && covers(db, to, entry);
}

/** `to` takes the place of `from`: said only when some reader of `from` cannot follow. */
function replacing(db: BrainDb, from: EntryRecord, to: Place, toId: string | null): string | null {
  if (covers(db, to, from)) return null;
  const found = criticalRelatives(db, from.id);
  const lost = without(
    found,
    found.ids.filter((rule) => rule === toId || followed(db, to, rule)),
  );
  if (!any(lost)) return null;
  const next = toId ?? "the replacement";
  return `Warning: not every reader of ${from.id} can be led on from ${next}, which is read in fewer places or is sensitive. Those readers may no longer be offered ${named(db, lost, from.projectId)}. The rules stay active.`;
}

/** An entry goes out of use with nothing in its place. */
const archiving = (
  db: BrainDb,
  from: EntryRecord,
  lost: CriticalRelatives,
  step: string,
): string | null =>
  any(lost)
    ? `Warning: ${from.id} leads to ${named(db, lost, from.projectId)} through variant links. ${step} cuts that way to them: they stay active, but may no longer be offered with this subject.`
    : null;

function removing(db: BrainDb, projectId: string): string | null {
  const lost = criticalBeyondProject(db, projectId);
  return any(lost)
    ? `Warning: entries of project ${projectId} lead to ${named(db, lost, projectId)} through variant links. Removing the project cuts that way to them: they stay active, but may no longer be offered with those subjects.`
    : null;
}

const active = (db: BrainDb, id: string): EntryRecord | null => {
  const entry = getEntry(db, id.trim());
  return entry?.state === "active" ? entry : null;
};

function approving(db: BrainDb, change: Extract<LinkChange, { action: "approve" }>): string | null {
  const view = getProposal(db, change.proposalId);
  if (view === null || view.status !== "open") return null;
  const sensitive = view.payload.entry?.sensitive === true;
  const to: Place = { scope: view.scope, scopeKey: view.scopeKey, sensitive };
  // A pitfall and a promotion keep the sensitivity, and neither narrows where it is read.
  if (view.kind === "supersede") {
    const from = view.targetEntryId === null ? null : active(db, view.targetEntryId);
    return from === null ? null : replacing(db, from, to, null);
  }
  if (view.kind !== "new-entry" || change.onConflict !== "supersede") return null;
  const conflict = openItemsOfProposal(db, view.id).find((item) => item.reason === "conflict");
  const from = conflict?.entryId == null ? null : active(db, conflict.entryId);
  return from === null ? null : replacing(db, from, to, null);
}

function undoing(db: BrainDb, proposalId: number): string | null {
  const view = getProposal(db, proposalId);
  if (view === null || view.status !== "approved" || view.undoneAt !== null) return null;
  // Undoing a revision takes no entry out of use.
  if (view.kind === "revision" || view.kind === "import-edit") return null;
  const result = view.resultEntryId === null ? null : active(db, view.resultEntryId);
  if (result === null) return null;
  const heir = heirOfUndo(db, result.id);
  const restored = heir === null ? null : getEntry(db, heir);
  const before = criticalRelatives(db, result.id);
  if (restored === null)
    return archiving(db, result, before, `Undoing proposal ${String(proposalId)}`);
  // What is reached from the restored entry once the undo is made.
  const after = criticalRelatives(
    db,
    restored.id,
    variantLinks(db, { result: result.id, restored: restored.id }),
  );
  const kept = covers(db, restored, result)
    ? [...after.ids, restored.id]
    : after.ids.filter((rule) => followed(db, restored, rule));
  return archiving(db, result, without(before, kept), `Undoing proposal ${String(proposalId)}`);
}

/** What to tell the owner before this step, or null when no critical rule gets harder to reach. */
export function linkWarning(db: BrainDb, change: LinkChange): string | null {
  switch (change.action) {
    case "archive":
    case "forget": {
      const entry = active(db, change.entryId);
      if (entry === null) return null;
      const step = change.action === "archive" ? "Archiving it" : "Forgetting it";
      return archiving(db, entry, criticalRelatives(db, entry.id), step);
    }
    case "remove-project":
      return removing(db, change.projectId.trim());
    case "settle": {
      const winner = active(db, change.winner);
      const loser = active(db, change.loser);
      return winner === null || loser === null ? null : replacing(db, loser, winner, winner.id);
    }
    case "approve":
      return approving(db, change);
    case "undo":
      return undoing(db, change.proposalId);
    case "reinstate": {
      const entry = getEntry(db, change.entryId.trim());
      // What now heads its chain is retired, and its links come to the reinstated one.
      const head = entry === null ? null : retiredByReinstating(db, entry.id);
      return entry === null || head === null ? null : replacing(db, head, entry, entry.id);
    }
  }
}
