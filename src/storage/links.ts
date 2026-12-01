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
  /** How many steps of replacement chains have been followed so far: a measure of the work. */
  walked(): number;
}

/** An undo asked about before it is made: `result` is archived, `restored` comes back. */
export interface SupposedUndo {
  readonly result: string;
  readonly restored: string | null;
}

const NONE: ReadonlySet<string> = new Set();

/** What each undone approval created and the owner has not since put back into use. */
const UNDONE = `
  SELECT p.id AS proposal, p.result_entry_id AS id
  FROM proposal p JOIN entry e ON e.id = p.result_entry_id
  WHERE p.undone_at IS NOT NULL AND p.kind NOT IN ('revision', 'import-edit')
    AND e.state <> 'active'`;

/** The steps of replacement, undo and reinstatement, in the order they were taken. */
const HISTORY = `
  SELECT id, kind, subject,
    CASE WHEN kind = 'entry.superseded' THEN json_extract(detail, '$.by') END AS successor
  FROM audit_event
  WHERE kind IN ('entry.superseded', 'entry.restored', 'entry.reinstated', 'entry.archived',
    'proposal.undone')
  ORDER BY id`;

/** An undone result, and the entry its undo gave back, if any. */
interface Withdrawn {
  readonly id: string;
  readonly heir: string | null;
}

/**
 * The results whose declared links an undo still holds back. One the owner reinstated after the
 * undo stands for itself again, whatever happens to it later. Read in one pass over the log.
 */
function withdrawnByUndo(db: BrainDb): Withdrawn[] {
  const undone = db.sqlite.prepare(UNDONE).all();
  if (undone.length === 0) return [];
  const targets = new Set(undone.map((r) => String(r["id"])));
  const replaced = new Map<string, string[]>();
  const restored = new Map<string, number[]>();
  const reinstated = new Map<string, number>();
  const archived = new Map<string, number[]>();
  const undoneAt = new Map<string, number>();
  const push = <T>(map: Map<string, T[]>, key: string, value: T): void => {
    const found = map.get(key);
    if (found === undefined) map.set(key, [value]);
    else found.push(value);
  };
  for (const r of db.sqlite.prepare(HISTORY).iterate()) {
    const at = Number(r["id"]);
    const kind = String(r["kind"]);
    const subject = String(r["subject"]);
    if (kind === "entry.superseded") {
      const successor = r["successor"];
      if (typeof successor === "string" && targets.has(successor)) {
        push(replaced, successor, subject);
      }
    } else if (kind === "entry.restored") push(restored, subject, at);
    else if (kind === "proposal.undone") undoneAt.set(subject, at);
    else if (targets.has(subject)) {
      if (kind === "entry.reinstated") reinstated.set(subject, at);
      else push(archived, subject, at);
    }
  }
  const found: Withdrawn[] = [];
  for (const r of undone) {
    const id = String(r["id"]);
    const at = undoneAt.get(`p${String(r["proposal"])}`) ?? Number.POSITIVE_INFINITY;
    if ((reinstated.get(id) ?? 0) > at) continue;
    // The undo begins by archiving the result and then restores what it had replaced. The
    // oldest of those is the entry the approval itself replaced.
    const began = (archived.get(id) ?? []).filter((n) => n < at).at(-1) ?? 0;
    const heir = (replaced.get(id) ?? []).find((old) =>
      (restored.get(old) ?? []).some((n) => n > began && n < at),
    );
    found.push({ id, heir: heir ?? null });
  }
  return found;
}

/**
 * The entry an undo of the approval that made `result` would hand its links to: the oldest of
 * those it still stands in place of. The same choice as is read from the log afterwards.
 */
export function heirOfUndo(db: BrainDb, result: string): string | null {
  const found = db.sqlite
    .prepare(
      `SELECT a.subject AS id FROM audit_event a
         JOIN entry e ON e.id = a.subject AND e.state = 'superseded' AND e.superseded_by = ?1
       WHERE a.kind = 'entry.superseded' AND json_extract(a.detail, '$.by') = ?1
       ORDER BY a.id LIMIT 1`,
    )
    .get(result);
  return found === undefined ? null : String(found["id"]);
}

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
  const handBack = (id: string, heir: string | null): void => {
    withdrawn.add(id);
    if (heir !== null && !next.has(id)) next.set(id, heir);
  };
  for (const { id, heir } of withdrawnByUndo(db)) handBack(id, heir);
  if (supposed !== undefined) {
    if (supposed.restored !== null) next.delete(supposed.restored);
    handBack(supposed.result, supposed.restored);
  }

  /** Ends already found, so that no step of a chain is followed twice. */
  const heads = new Map<string, string>();
  let steps = 0;
  const bearer = (id: string): string => {
    const seen = new Set([id]);
    let at = id;
    let circle = false;
    for (;;) {
      const known = heads.get(at);
      if (known !== undefined) {
        at = known;
        break;
      }
      const to = next.get(at);
      if (to === undefined) break;
      if (seen.has(to)) {
        circle = true;
        break;
      }
      seen.add(to);
      at = to;
      steps += 1;
    }
    // Where a circle ends depends on where it was entered: not remembered.
    if (!circle) for (const passed of seen) heads.set(passed, at);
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
    walked: () => steps,
  };
}

/**
 * The links of one stretch of work, built when first asked for and again only after the store
 * has been written to: every change that moves a link leaves an audit row.
 */
export function cachedLinks(db: BrainDb): () => VariantLinks {
  const stamp = db.sqlite.prepare("SELECT COALESCE(MAX(id), 0) AS n FROM audit_event");
  let at = -1;
  let links: VariantLinks | null = null;
  return () => {
    const now = Number(stamp.get()?.["n"]);
    if (links === null || now !== at) {
      links = variantLinks(db);
      at = now;
    }
    return links;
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

/**
 * Whether a critical rule can be reached from an entry, asked of many entries: the same answer as
 * `criticalRelatives` gives one at a time, with each family walked once.
 */
export function criticalReach(db: BrainDb, links: VariantLinks): (id: string) => boolean {
  const critical = new Map<string, boolean>();
  for (const r of db.sqlite
    .prepare(
      `SELECT e.id AS id, r.critical AS critical FROM entry e
         JOIN entry_revision r ON r.entry_id = e.id AND r.revision = e.current_revision
       WHERE e.state = 'active'`,
    )
    .all()) {
    critical.set(String(r["id"]), Number(r["critical"]) === 1);
  }
  const families = new Map<string, { size: number; rules: number }>();
  return (id) => {
    // One that is not active is no member of a family: it is walked from on its own.
    if (!critical.has(id)) {
      const found = criticalRelatives(db, id, links);
      return found.tooLarge || found.ids.length > 0;
    }
    let family = families.get(id);
    if (family === undefined) {
      family = { size: 0, rules: 0 };
      const seen = new Set([id]);
      for (const from of seen) {
        family.size += 1;
        if (critical.get(from) === true) family.rules += 1;
        families.set(from, family);
        for (const next of links.neighbours(from)) {
          if (critical.has(next)) seen.add(next);
        }
      }
    }
    return family.size > FAMILY_LIMIT || family.rules > (critical.get(id) === true ? 1 : 0);
  };
}

/**
 * The active critical entries outside a project that its entries lead to through variant links:
 * what loses a way to it when the project is removed.
 */
export function criticalBeyondProject(
  db: BrainDb,
  projectId: string,
  links: VariantLinks = variantLinks(db),
): CriticalRelatives {
  const own = db.sqlite
    .prepare("SELECT id FROM entry WHERE project_id = ? AND state = 'active' ORDER BY id")
    .all(projectId)
    .map((r) => String(r["id"]));
  const member = db.sqlite.prepare(
    `SELECT r.critical AS critical, e.project_id AS project FROM entry e
       JOIN entry_revision r ON r.entry_id = e.id AND r.revision = e.current_revision
       WHERE e.id = ? AND e.state = 'active'`,
  );
  const seen = new Set(own);
  const found: string[] = [];
  for (const from of seen) {
    for (const next of links.neighbours(from)) {
      if (seen.has(next)) continue;
      const row = member.get(next);
      if (row === undefined) continue;
      if (seen.size >= own.length + FAMILY_LIMIT) return { ids: found.sort(), tooLarge: true };
      seen.add(next);
      if (Number(row["critical"]) === 1 && row["project"] !== projectId) found.push(next);
    }
  }
  return { ids: found.sort(), tooLarge: false };
}
