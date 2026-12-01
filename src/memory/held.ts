/**
 * While an entry is disputed, what agents report about it is recorded but held: it never moves
 * how far the entry is trusted or when it was last confirmed, during the dispute or after it.
 * Otherwise a side could be talked up, or down, while the question is still open. What the
 * owner says, and a harmful mark, count as always.
 */
import { text, textOrNull, type BrainDb } from "../storage/db.js";

const CHUNK = 400;

/** Whether a report about an entry, made at `at`, fell within a dispute naming that entry. */
export type Held = (entryId: string, at: string) => boolean;

type Spans = ReadonlyMap<string, readonly { from: number; to: number }[]>;

function disputeSpans(db: BrainDb, ids: readonly string[]): Spans {
  const spans = new Map<string, { from: number; to: number }[]>();
  // A store opened for reading before migration 17 has no disputes.
  const stored =
    ids.length > 0 &&
    db.sqlite
      .prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'dispute'")
      .get() !== undefined;
  for (let start = 0; stored && start < ids.length; start += CHUNK) {
    const chunk = ids.slice(start, start + CHUNK);
    const list = chunk.map(() => "?").join(", ");
    const wanted = new Set(chunk);
    for (const r of db.sqlite
      .prepare(
        `SELECT a_id, b_id, opened_at, closed_at FROM dispute
         WHERE a_id IN (${list}) OR b_id IN (${list})`,
      )
      .all(...chunk, ...chunk)) {
      const closed = textOrNull(r, "closed_at");
      const span = {
        from: Date.parse(text(r, "opened_at")),
        to: closed === null ? Number.POSITIVE_INFINITY : Date.parse(closed),
      };
      // A side outside this chunk is read with its own chunk.
      for (const side of [text(r, "a_id"), text(r, "b_id")]) {
        if (!wanted.has(side)) continue;
        const found = spans.get(side);
        if (found === undefined) spans.set(side, [span]);
        else found.push(span);
      }
    }
  }
  return spans;
}

/**
 * The question for these entries. The disputes are read when it is first asked: most reads have
 * no agent report to ask about.
 */
export function heldReports(db: BrainDb, ids: readonly string[]): Held {
  let spans: Spans | null = null;
  return (entryId, at) => {
    spans ??= disputeSpans(db, ids);
    const time = Date.parse(at);
    return (spans.get(entryId) ?? []).some((s) => time >= s.from && time <= s.to);
  };
}
