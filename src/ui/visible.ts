import { sha256 } from "../safety/hash.js";
import type { BrainDb } from "../storage/db.js";
import { getEntry } from "../storage/store.js";
import type { ReadDb } from "./read-db.js";
import type { Ref } from "./types.js";

/** What the owner is shown in place of a sensitive entry's words. */
export const SENSITIVE_LABEL = "sensitive entry";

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
 * A sensitive row without its words: no text, no triggers, no evidence pointers, no decision or
 * skill record, no search snippet. Any other row is returned as it is.
 */
export function placeholder<T extends { sensitive: boolean }>(row: T): T {
  if (!row.sensitive) return row;
  const bare: Record<string, unknown> = { ...row };
  for (const key of ["text", "snippet", "decision", "skill"]) {
    if (key in bare) bare[key] = null;
  }
  if ("triggers" in bare) bare["triggers"] = [];
  if (Array.isArray(bare["evidence"])) {
    bare["evidence"] = (bare["evidence"] as { kind: unknown }[]).map((e) => ({
      kind: e.kind,
      pointer: null,
    }));
  }
  if (Array.isArray(bare["revisions"])) {
    bare["revisions"] = (bare["revisions"] as object[]).map((r) => ({ ...r, reason: null }));
  }
  return bare as T;
}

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

/**
 * A pointer to an entry. `missing` when the row is gone, forgotten or only a shell left by a
 * privacy deletion. A sensitive entry is named as such, never by its words.
 */
export function refFor(db: BrainDb, id: string): Ref {
  const entry = getEntry(db, id);
  const forgotten =
    entry === null ||
    entry.state === "deleted" ||
    db.sqlite.prepare("SELECT 1 FROM tombstone WHERE entry_id = ?").get(id) !== undefined;
  if (forgotten) return { id, kind: "entry", label: id, missing: true };
  return {
    id,
    kind: "entry",
    label: entry.sensitive ? SENSITIVE_LABEL : labelOf(entry.text),
    ...(isPrivateProject(db, entry.projectId) ? { private: true as const } : {}),
  };
}
