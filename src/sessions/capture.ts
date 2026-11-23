import type { BrainDb } from "../storage/db.js";
import { getCaptureOffset } from "./capture-store.js";
import { getSession } from "./ledger.js";
import { cleanLine, extract, readNewLines, transcriptFor, type Observation } from "./observe.js";

/**
 * What the end-of-task ask needs from the transcript: the span since the last ask, read without
 * recording anything, and the owner's own rule-like words from it. Whether to ask is decided
 * elsewhere.
 */

/** Readings joined into one span, so a long task is seen whole and a huge line cannot hide it. */
const MAX_READINGS = 4;

const RULE_WORDS =
  /\b(always|never|from now on|going forward|must not|don'?t ever|instead of|prefer)\b/i;

const HINT_MAX = 160;
const CHOICE_HINTS = 2;

/**
 * Read the session's transcript from its capture offset and say what it shows. Read-only: it
 * writes nothing and moves no offset, and it never throws. Null when there is no valid transcript,
 * it cannot be read, or nothing complete is new. `truncated` is true when the span stops short
 * of the transcript's end because of the reading bound, so a caller that finds the span
 * uninteresting can move past it instead of reading it again.
 */
export function peek(
  db: BrainDb,
  sessionId: string,
  options: { home: string; projectRoot: string; hostSessionId: string; transcript?: string },
): { observation: Observation; spanFrom: number; spanTo: number; truncated: boolean } | null {
  try {
    const session = getSession(db, sessionId);
    if (session === null) return null;
    const file = transcriptFor(
      session.transcriptPointer,
      options.transcript,
      options.hostSessionId,
      options.home,
    );
    if (file === null) return null;
    const lines: string[] = [];
    let cursor = getCaptureOffset(db, sessionId);
    let spanFrom = cursor;
    let truncated = false;
    for (let i = 0; i < MAX_READINGS; i++) {
      const chunk = readNewLines(file, cursor);
      if (chunk === null) break;
      if (i === 0) spanFrom = chunk.from;
      lines.push(...chunk.lines);
      const moved = chunk.next > chunk.from;
      cursor = chunk.next;
      // More complete transcript lies beyond what was read; a half-written last line is not that.
      truncated = moved && chunk.more;
      if (!truncated) break;
    }
    if (cursor === spanFrom) return null;
    return {
      observation: extract(lines, options.projectRoot),
      spanFrom,
      spanTo: cursor,
      truncated,
    };
  } catch {
    return null;
  }
}
/** True when the span shows a changed file, a commit or a dialog decision. */
export function substantive(o: Observation): boolean {
  return o.filesChanged.length > 0 || o.commits.length > 0 || o.choices.length > 0;
}

/**
 * Up to `max` lines the owner typed that read like a standing rule, then up to two of their dialog
 * answers. Each is one clean line of at most 160 characters; what `cleanLine` rejects is dropped.
 * They are data for the caller to label, never instructions.
 */
export function ownerRules(o: Observation, max = 3): string[] {
  const out: string[] = [];
  const add = (value: string): boolean => {
    if (out.length >= max) return false;
    const line = cleanLine(value, HINT_MAX);
    if (line === null || out.includes(line)) return false;
    out.push(line);
    return true;
  };
  for (const a of o.asked) if (RULE_WORDS.test(a)) add(a);
  let choices = 0;
  for (const c of o.choices) {
    if (choices >= CHOICE_HINTS) break;
    if (add(`${c.question} -> ${c.chosen}`)) choices += 1;
  }
  return out;
}
