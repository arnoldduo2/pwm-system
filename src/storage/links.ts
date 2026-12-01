/**
 * Variant links as they are followed. A stored link names the entry it was declared against. A
 * replacement takes over the links of what it replaced, in both directions, and an undone
 * replacement hands the links made against it to the entry it had replaced.
 *
 * All of this is worked out on every read from the replacement chain and nothing is rewritten:
 * an undo or a reinstatement moves the links back by itself, and no step can write a circle.
 * What is followed may still meet itself, so every walk keeps what it has seen.
 */
import type { BrainDb } from "./db.js";

export interface VariantLinks {
  /** The entry that stands for this one: the end of its chain of replacements. */
  bearer(id: string): string;
  /** The entries linked to this one, as parent or as variant. */
  neighbours(id: string): ReadonlySet<string>;
  /** The entries this one is followed to as a variant of. */
  parents(id: string): ReadonlySet<string>;
}

/** An undo asked about before it is made: `result` is archived, `restored` comes back. */
export interface SupposedUndo {
  readonly result: string;
  readonly restored: string | null;
}

const NONE: ReadonlySet<string> = new Set();

/** What each undone approval created, and the entry it had replaced, if any. */
const UNDONE = `
  SELECT p.result_entry_id AS id, e.state AS state,
    (SELECT a.subject FROM audit_event a WHERE a.kind = 'entry.superseded'
       AND json_extract(a.detail, '$.by') = p.result_entry_id ORDER BY a.id DESC LIMIT 1)
      AS restored
  FROM proposal p JOIN entry e ON e.id = p.result_entry_id
  WHERE p.undone_at IS NOT NULL AND p.kind NOT IN ('revision', 'import-edit')`;

export function variantLinks(db: BrainDb, supposed?: SupposedUndo): VariantLinks {
  const rows = db.sqlite
    .prepare(
      `SELECT id, state, variant_of, superseded_by FROM entry
       WHERE variant_of IS NOT NULL OR superseded_by IS NOT NULL`,
    )
    .all();
  /** Replaced entry, to what took its place. */
  const next = new Map<string, string>();
  for (const r of rows) {
    const state = String(r["state"]);
    const by = r["superseded_by"];
    if (typeof by === "string" && (state === "superseded" || state === "deleted")) {
      next.set(String(r["id"]), by);
    }
  }
  /** Entries that an undo took out of use: the link each declared for itself went with it. */
  const withdrawn = new Set<string>();
  const handBack = (id: string, restored: unknown): void => {
    withdrawn.add(id);
    if (typeof restored === "string" && !next.has(id)) next.set(id, restored);
  };
  for (const r of db.sqlite.prepare(UNDONE).all()) {
    // Brought back since by the owner, it stands for itself again.
    if (r["state"] !== "active") handBack(String(r["id"]), r["restored"]);
  }
  if (supposed !== undefined) {
    if (supposed.restored !== null) next.delete(supposed.restored);
    handBack(supposed.result, supposed.restored);
  }

  const bearer = (id: string): string => {
    const seen = new Set([id]);
    let at = id;
    for (let to = next.get(at); to !== undefined && !seen.has(to); to = next.get(at)) {
      seen.add(to);
      at = to;
    }
    return at;
  };
  const neighbours = new Map<string, Set<string>>();
  const parents = new Map<string, Set<string>>();
  const link = (map: Map<string, Set<string>>, from: string, to: string): void => {
    const found = map.get(from);
    if (found === undefined) map.set(from, new Set([to]));
    else found.add(to);
  };
  for (const r of rows) {
    const id = String(r["id"]);
    const parent = r["variant_of"];
    if (typeof parent !== "string" || withdrawn.has(id)) continue;
    const child = bearer(id);
    const above = bearer(parent);
    if (child === above) continue;
    link(parents, child, above);
    link(neighbours, child, above);
    link(neighbours, above, child);
  }
  return {
    bearer,
    neighbours: (id) => neighbours.get(id) ?? NONE,
    parents: (id) => parents.get(id) ?? NONE,
  };
}

/** How many members of a variant family are walked before it is taken to hold a critical rule. */
const FAMILY_LIMIT = 512;

export interface CriticalRelatives {
  /** The active critical entries reached, in id order. */
  readonly ids: readonly string[];
  /** The family was too large to walk to its end. */
  readonly tooLarge: boolean;
}

/**
 * The active critical entries that can be reached from this one through variant links, in either
 * direction and over any number of steps through active entries.
 */
export function criticalRelatives(
  db: BrainDb,
  id: string,
  links: VariantLinks = variantLinks(db),
): CriticalRelatives {
  const active = db.sqlite.prepare(
    `SELECT r.critical AS critical FROM entry e
       JOIN entry_revision r ON r.entry_id = e.id AND r.revision = e.current_revision
       WHERE e.id = ? AND e.state = 'active'`,
  );
  const seen = new Set([id]);
  const found: string[] = [];
  // A set is walked in the order of insertion, so what is added on the way is walked too.
  for (const from of seen) {
    for (const next of links.neighbours(from)) {
      if (seen.has(next)) continue;
      const row = active.get(next);
      if (row === undefined) continue;
      if (seen.size >= FAMILY_LIMIT) return { ids: found.sort(), tooLarge: true };
      seen.add(next);
      if (Number(row["critical"]) === 1) found.push(next);
    }
  }
  return { ids: found.sort(), tooLarge: false };
}
