import { TUNING } from "../config/tuning.js";
import type { ProjectRecord, Scope } from "../domain/entry.js";
import { sha256 } from "../safety/hash.js";
import { plain } from "../safety/text.js";
import { int, text, type BrainDb } from "../storage/db.js";
import { audit, searchEntries } from "../storage/store.js";
import { tokenize, words } from "../text/tokens.js";

/**
 * Deduplication at intake. Deliberately lexical and deterministic: an exact hash, then word
 * overlap, and never a merge of two statements that point in opposite directions.
 */

export type Polarity = "do" | "do-not";

/** Words that turn a statement round. An odd number of them means "do not". */
const CUES = new Set([
  "never",
  "not",
  "no",
  "avoid",
  "stop",
  "without",
  "forbid",
  "forbidden",
  "prohibit",
  "prohibited",
  "ban",
  "banned",
  "disallow",
  "refuse",
  "neither",
  "nor",
]);
/** Words that only say how firmly; they carry no content of their own. */
const MODALS = new Set(["always", "must", "should", "shall", "ensure", "require"]);

/** The words of a statement with contractions opened up, so "don't" reads as "do not". */
function expanded(input: string): string[] {
  return words(
    plain(input)
      .toLowerCase()
      .replace(/n['’]t\b/g, " not")
      .replace(/\bcannot\b/g, "can not"),
  );
}

export function contentHash(input: string): string {
  return sha256(words(plain(input)).join(" "));
}

export function polarity(input: string): Polarity {
  const list = expanded(input);
  let cues = 0;
  list.forEach((word, index) => {
    if (!CUES.has(word)) return;
    // "not only X but also Y" affirms.
    if (word === "not" && list[index + 1] === "only") return;
    cues += 1;
  });
  return cues % 2 === 1 ? "do-not" : "do";
}

/** Content tokens with the cue and modal words taken out, so only the subject is left. */
export function coreTokens(input: string): string[] {
  return tokenize(
    expanded(input)
      .filter((w) => !CUES.has(w) && !MODALS.has(w))
      .join(" "),
  );
}

/**
 * The ordered pairs of neighbouring content words. Two statements with the same words in a
 * different order ("npm instead of pnpm", "pnpm instead of npm") share their words but not
 * their pairs, so it is the pairs that say whether they say the same thing.
 */
export function bigrams(input: string): string[] {
  const tokens = coreTokens(input);
  const pairs = new Set<string>();
  for (let i = 1; i < tokens.length; i += 1) pairs.add(`${tokens[i - 1] ?? ""} ${tokens[i] ?? ""}`);
  return [...pairs];
}

/**
 * Direction plus the ordered word pairs. Empty when there is too little subject to tell
 * statements apart, so that two short unrelated statements never share a hash. The same words
 * in another order give another hash.
 */
export function tokenHash(input: string): string {
  if (new Set(coreTokens(input)).size < 2) return "";
  return sha256(`${polarity(input)}:${bigrams(input).sort().join("|")}`);
}

/** Whether two statements put their shared words in the same order, near enough. */
function sameOrder(a: string, b: string): boolean {
  const left = bigrams(a);
  const right = bigrams(b);
  if (left.length === 0 && right.length === 0) return true;
  return overlap(left, right) >= TUNING.dedupOrder;
}

/** Jaccard overlap of two sets of tokens. */
export function overlap(a: readonly string[], b: readonly string[]): number {
  const left = new Set(a);
  const right = new Set(b);
  if (left.size === 0 || right.size === 0) return 0;
  const shared = [...left].filter((t) => right.has(t)).length;
  return shared / (left.size + right.size - shared);
}

export type DedupVerdict =
  | { readonly kind: "none"; readonly similarTo: string | null }
  | { readonly kind: "blocked" }
  | { readonly kind: "duplicate"; readonly entryId: string; readonly sure: boolean }
  | { readonly kind: "conflict"; readonly entryId: string }
  | { readonly kind: "open-duplicate"; readonly proposalId: number };

/** Compare one statement with existing ones. Pure: no storage, the same answer every time. */
export function classifyAgainst(
  input: string,
  candidates: readonly { id: string; text: string }[],
): DedupVerdict {
  const hash = contentHash(input);
  const tokens = [...new Set(coreTokens(input))];
  const direction = polarity(input);
  let sure: { id: string; j: number } | null = null;
  let conflict: { id: string; j: number } | null = null;
  let unsure: { id: string; j: number } | null = null;
  let similar: { id: string; j: number } | null = null;
  const better = (now: { id: string; j: number } | null, id: string, j: number) =>
    now === null || j > now.j ? { id, j } : now;

  for (const candidate of candidates) {
    if (contentHash(candidate.text) === hash)
      return { kind: "duplicate", entryId: candidate.id, sure: true };
    const other = [...new Set(coreTokens(candidate.text))];
    const shared = tokens.filter((t) => other.includes(t)).length;
    const needed = Math.min(TUNING.dedupMinShared, Math.min(tokens.length, other.length));
    if (shared === 0 || shared < needed) continue;
    const j = overlap(tokens, other);
    const same = polarity(candidate.text) === direction;
    // The same words are a sure restatement only in the same order; reordered, a reviewer looks.
    if (same && j >= TUNING.dedupSure && sameOrder(input, candidate.text)) {
      sure = better(sure, candidate.id, j);
    } else if (same && j >= TUNING.dedupSure) unsure = better(unsure, candidate.id, j);
    else if (same && j >= TUNING.dedupOverlap) unsure = better(unsure, candidate.id, j);
    else if (!same && j >= TUNING.conflictOverlap) conflict = better(conflict, candidate.id, j);
    if (j >= TUNING.similarHint) similar = better(similar, candidate.id, j);
  }
  if (sure !== null) return { kind: "duplicate", entryId: sure.id, sure: true };
  if (conflict !== null) return { kind: "conflict", entryId: conflict.id };
  if (unsure !== null) return { kind: "duplicate", entryId: unsure.id, sure: false };
  return { kind: "none", similarTo: similar?.id ?? null };
}

export interface DedupScope {
  readonly scope: Scope;
  readonly scopeKey: string;
  /** The project whose knowledge the proposing session may read; null outside any project. */
  readonly project: ProjectRecord | null;
}

/** Whether this text was rejected or removed before, in this scope or everywhere. */
export function isBlocked(db: BrainDb, input: string, scope: DedupScope): boolean {
  const tokens = tokenHash(input);
  const found = db.sqlite
    .prepare(
      `SELECT 1 AS x FROM blocked_content
       WHERE (content_hash = ? OR (? <> '' AND token_hash = ?))
         AND (scope = 'everywhere' OR (scope = ? AND scope_key = ?)) LIMIT 1`,
    )
    .get(contentHash(input), tokens, tokens, scope.scope, scope.scopeKey);
  return found !== undefined;
}

/**
 * Where a proposed text stands against what is already there, in the order: block list, an open
 * proposal with the same text, then the active entries the session may read.
 */
export function findSimilar(
  db: BrainDb,
  input: string,
  scope: DedupScope,
  skipEntryId: string | null = null,
): DedupVerdict {
  if (isBlocked(db, input, scope)) return { kind: "blocked" };
  const open = db.sqlite
    .prepare(
      `SELECT id FROM proposal WHERE status = 'open' AND content_hash = ? AND scope = ?
         AND scope_key = ? ORDER BY id LIMIT 1`,
    )
    .get(contentHash(input), scope.scope, scope.scopeKey);
  if (open !== undefined) return { kind: "open-duplicate", proposalId: int(open, "id") };
  // Sensitive entries are compared like any other; their text is never quoted back.
  const candidates = searchEntries(db, input, { project: scope.project })
    .filter((e) => e.id !== skipEntryId)
    .map((e) => ({ id: e.id, text: e.text }));
  return classifyAgainst(input, candidates);
}

export type BlockReason = "rejected-proposal" | "archived-entry" | "forgotten-entry";

/** Remember a text by its hashes only, so it is not learned again. The text is never stored. */
export function addBlock(
  db: BrainDb,
  block: {
    text: string;
    scope: Scope | "everywhere";
    scopeKey: string;
    reason: BlockReason;
    proposalId?: number | null;
    entryId?: string | null;
  },
  actor: string,
): void {
  db.sqlite
    .prepare(
      `INSERT OR IGNORE INTO blocked_content (content_hash, token_hash, scope, scope_key, reason,
         proposal_id, entry_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      contentHash(block.text),
      tokenHash(block.text),
      block.scope,
      block.scopeKey,
      block.reason,
      block.proposalId ?? null,
      block.entryId ?? null,
      db.now().toISOString(),
    );
  audit(db, actor, "block.added", block.entryId ?? `p${String(block.proposalId ?? 0)}`, {
    reason: block.reason,
    scope: block.scope,
  });
}

/** Did a rejection leave a block that `liftBlock` would lift? Reads only. */
export function hasBlockToLift(db: BrainDb, proposalId: number): boolean {
  return (
    db.sqlite
      .prepare(
        "SELECT 1 AS x FROM blocked_content WHERE proposal_id = ? AND reason = 'rejected-proposal'",
      )
      .get(proposalId) !== undefined
  );
}

/** Lift the block a rejected proposal left. Returns how many rows went. */
export function liftBlock(db: BrainDb, proposalId: number, actor: string): number {
  const rows = db.sqlite
    .prepare(
      "SELECT id FROM blocked_content WHERE proposal_id = ? AND reason = 'rejected-proposal'",
    )
    .all(proposalId);
  if (rows.length === 0) return 0;
  db.sqlite
    .prepare("DELETE FROM blocked_content WHERE proposal_id = ? AND reason = 'rejected-proposal'")
    .run(proposalId);
  audit(db, actor, "block.lifted", `p${String(proposalId)}`, { rows: rows.length });
  return rows.length;
}

/** For tests and `brain why`: the scopes a text is blocked in. */
export function blocksOf(db: BrainDb, input: string): string[] {
  return db.sqlite
    .prepare("SELECT scope FROM blocked_content WHERE content_hash = ? ORDER BY id")
    .all(contentHash(input))
    .map((r) => text(r, "scope"));
}
