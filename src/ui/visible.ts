import type { CommandRule } from "../domain/action.js";
import { sha256 } from "../safety/hash.js";
import type { BrainDb } from "../storage/db.js";
import { getArtifact, getEntry, isForgotten } from "../storage/store.js";
import type { ReadDb } from "./read-db.js";
import { SENSITIVE_LABEL, type Ref } from "./types.js";

/** What the owner is shown in place of a sensitive entry's words (named in `types.ts`). */
export { SENSITIVE_LABEL };

const LABEL_CHARS = 80;

/** The hash of exactly the text the owner was shown; a decision on it names this. */
export function shownHash(text: string): string {
  return sha256(text);
}

/** The store functions take a `BrainDb`; this wraps a read-only connection for them. */
export function viewOf(read: ReadDb, now: () => Date = () => new Date()): BrainDb {
  return { sqlite: read.sqlite, file: "", now, close: () => undefined };
}

/**
 * A command rule with its commands and its other way replaced by `word`, or dropped. A rule that
 * is absent (null or undefined) is returned as it is.
 */
export function maskRule<R extends CommandRule | null | undefined>(
  rule: R,
  word: string | null,
): R {
  const found: CommandRule | null | undefined = rule;
  if (found === null || found === undefined) return rule;
  const masked: CommandRule =
    word === null
      ? { action: found.action, commands: [] }
      : {
          action: found.action,
          commands: [word],
          ...(found.instead === undefined ? {} : { instead: word }),
        };
  return masked as R;
}

/** An entry's command rule, its commands and other way replaced by the label when it is sensitive. */
export function maskedEntryRule<E extends { sensitive: boolean; action: CommandRule | null }>(
  entry: E,
): E {
  // An absent rule has nothing to mask; a record from an older store may leave it undefined.
  if (!entry.sensitive || (entry.action as CommandRule | null | undefined) == null) return entry;
  return { ...entry, action: maskRule(entry.action, SENSITIVE_LABEL) };
}

/** Fields of a row that name no words: ids, kinds, states, numbers, flags, dates, pointers. */
export const PLACEHOLDER_KEPT: ReadonlySet<string> = new Set([
  "id",
  "type",
  "scope",
  "scopeKey",
  "projectId",
  "state",
  "supersededBy",
  "variantOf",
  "revision",
  "stability",
  "source",
  "confidence",
  "critical",
  "sensitive",
  // The shapes of a proposal's entry and patch add these three; none holds words.
  "area",
  "domain",
  "effectiveFrom",
  "createdAt",
  "lastConfirmed",
  "updatedAt",
  "unconfirmed",
  "private",
  "replaces",
  "replacedBy",
  "dependsOn",
  "disputes",
  "linkedFrom",
  "allowed",
]);

/** Fields that can quote the words, and what they become. */
export const PLACEHOLDER_BLANKED: ReadonlySet<string> = new Set([
  "text",
  "snippet",
  "decision",
  "skill",
  "triggers",
  "examples",
  "verify",
  "fits",
  "reason",
  "action",
  "evidence",
  "revisions",
  // A proposed skill's origin is free text of up to 120 characters.
  "origin",
]);

/**
 * A row's fields with the words taken out, built from the lists above: a field named in neither
 * is blanked (a list becomes empty, anything else null), so a field added later stays hidden
 * until someone names it safe. A command rule keeps its action and carries `ruleWord` (or no
 * command at all when that is null) in place of its commands and its other way.
 */
export function bareFields(
  row: object,
  ruleWord: string | null = SENSITIVE_LABEL,
): Record<string, unknown> {
  const bare: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (PLACEHOLDER_KEPT.has(key)) bare[key] = value;
    else if (key === "action") {
      bare[key] =
        value === null || value === undefined ? value : maskRule(value as CommandRule, ruleWord);
    } else if (key === "evidence" && Array.isArray(value)) {
      bare[key] = (value as { kind: unknown }[]).map((e) => ({ kind: e.kind, pointer: null }));
    } else if (key === "revisions" && Array.isArray(value)) {
      // Named keys only, as evidence is: a member added to a revision item stays hidden.
      bare[key] = (value as { revision: unknown; at: unknown }[]).map((r) => ({
        revision: r.revision,
        at: r.at,
        reason: null,
      }));
    } else bare[key] = Array.isArray(value) ? [] : null;
  }
  return bare;
}

/**
 * A sensitive row without its words: built from the fields named above. Fields stay present:
 * text null, lists empty. Any other row is returned as it is.
 */
export function placeholder<T extends { sensitive: boolean }>(row: T): T {
  if (!row.sensitive) return row;
  return bareFields(row) as T;
}

/** The revisions of an entry whose own sensitive flag was set, whatever the entry is now. */
export function sensitiveRevisions(db: BrainDb, entryId: string): ReadonlySet<number> {
  const found = db.sqlite
    .prepare("SELECT revision FROM entry_revision WHERE entry_id = ? AND sensitive = 1")
    .all(entryId);
  return new Set(found.map((r) => Number(r["revision"])));
}

/**
 * The entries, among `ids` (all of them when none are given), that have or ever had a sensitive
 * revision. One query for the lot, never one per row.
 */
export function everSensitiveIds(db: BrainDb, ids?: readonly string[]): Set<string> {
  const found = new Set<string>();
  if (ids === undefined) {
    for (const r of db.sqlite
      .prepare("SELECT DISTINCT entry_id FROM entry_revision WHERE sensitive = 1")
      .all()) {
      found.add(String(r["entry_id"]));
    }
    return found;
  }
  const wanted = [...new Set(ids)];
  for (let i = 0; i < wanted.length; i += 500) {
    const chunk = wanted.slice(i, i + 500);
    const marks = chunk.map(() => "?").join(",");
    for (const r of db.sqlite
      .prepare(
        `SELECT DISTINCT entry_id FROM entry_revision WHERE sensitive = 1 AND entry_id IN (${marks})`,
      )
      .all(...chunk)) {
      found.add(String(r["entry_id"]));
    }
  }
  return found;
}

/**
 * A change on two entries cannot be confirmed in the UI when either is sensitive: no reveal covers
 * a pair. The one rule behind the dispute preview, `DisputeRow.terminalOnly` and `allowed`.
 */
export const pairIsTerminalOnly = (first: boolean, second: boolean): boolean => first || second;

/** The first line of a text, cut to a label. */
export function labelOf(text: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0] ?? "";
  return line.length > LABEL_CHARS ? `${line.slice(0, LABEL_CHARS - 1)}…` : line;
}

/** Is this project one the owner keeps private? */
export function isPrivateProject(db: BrainDb, projectId: string | null): boolean {
  if (projectId === null) return false;
  const found = db.sqlite.prepare("SELECT visibility FROM project WHERE id = ?").get(projectId);
  return found?.["visibility"] === "private";
}

/** A pointer to a tracked document. `missing` when it is no longer tracked. */
export function documentRefFor(db: BrainDb, id: string): Ref {
  const doc = getArtifact(db, id);
  if (doc === null) return { id, kind: "document", label: id, missing: true };
  return {
    id,
    kind: "document",
    label: doc.title,
    ...(isPrivateProject(db, doc.projectId) ? { private: true as const } : {}),
  };
}

/**
 * A pointer to an entry. `missing` when the row is gone, forgotten or only a shell left by a
 * privacy deletion. A sensitive entry is named as such, never by its words.
 */
export function refFor(db: BrainDb, id: string): Ref {
  const entry = getEntry(db, id);
  if (entry === null || isForgotten(db, id, entry)) {
    return { id, kind: "entry", label: id, missing: true };
  }
  return {
    id,
    kind: "entry",
    label: entry.sensitive ? SENSITIVE_LABEL : labelOf(entry.text),
    ...(isPrivateProject(db, entry.projectId) ? { private: true as const } : {}),
    ...(entry.sensitive ? { sensitive: true as const } : {}),
  };
}
