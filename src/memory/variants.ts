/**
 * Choosing among variants: entries that answer the same need for different situations. Each may
 * say what it `fits`; the task's words pick between them.
 */
import type { EntryRecord } from "../domain/entry.js";
import { tokenize } from "../text/tokens.js";

/** The share of an entry's `fits` words that the task uses. 0 when it says nothing. */
function fitShare(entry: EntryRecord, task: ReadonlySet<string>): number {
  const wanted = [...new Set(tokenize(entry.fits ?? ""))];
  if (wanted.length === 0) return 0;
  return wanted.filter((t) => task.has(t)).length / wanted.length;
}

/**
 * Which members of one family are offered. Every critical member is. Of the others, those whose
 * `fits` the task covers best; when the task covers none of them, those the task matched
 * directly. The ids of the rest are returned, so they can still be read.
 */
export function chooseVariants<T extends { entry: EntryRecord }>(
  family: readonly T[],
  task: ReadonlySet<string>,
  direct: ReadonlySet<string>,
): { keep: T[]; others: string[] } {
  const shares = new Map(family.map((m) => [m.entry.id, fitShare(m.entry, task)]));
  const best = Math.max(
    0,
    ...family.filter((m) => !m.entry.critical).map((m) => shares.get(m.entry.id) ?? 0),
  );
  const chosen = (m: T): boolean =>
    m.entry.critical || (best > 0 ? shares.get(m.entry.id) === best : direct.has(m.entry.id));
  return {
    keep: family.filter(chosen),
    others: family.filter((m) => !chosen(m)).map((m) => m.entry.id),
  };
}

/**
 * Group entries into families: those linked as variants, directly or through one another,
 * including two variants of an entry that is not itself in the list. Order is kept. `parentsOf`
 * gives what an entry is followed to as a variant of; as stored, its `variantOf`.
 */
export function families<T extends { entry: EntryRecord }>(
  members: readonly T[],
  parentsOf: (entry: EntryRecord) => Iterable<string> = (entry) =>
    entry.variantOf === null ? [] : [entry.variantOf],
): T[][] {
  const parent = new Map<string, string>();
  const rootOf = (id: string): string => {
    let at = id;
    for (let next = parent.get(at); next !== undefined; next = parent.get(at)) at = next;
    if (at !== id) parent.set(id, at);
    return at;
  };
  for (const { entry } of members) {
    for (const above of parentsOf(entry)) {
      const a = rootOf(entry.id);
      const b = rootOf(above);
      if (a !== b) parent.set(a, b);
    }
  }
  const groups = new Map<string, T[]>();
  for (const member of members) {
    const key = rootOf(member.entry.id);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [member]);
    else group.push(member);
  }
  return [...groups.values()];
}
