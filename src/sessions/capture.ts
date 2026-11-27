import { HINT_MAX } from "../config/limits.js";
import { withTransaction, type BrainDb } from "../storage/db.js";
import {
  getCaptureMark,
  getCaptureOffset,
  recordAsk,
  saveWindowStart,
  savedSince,
  setCaptureMark,
  setCaptureOffset,
} from "./capture-store.js";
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

const CHOICE_HINTS = 2;

/** One hint for the ask: a rule-like line the owner typed, or an answer they gave in a dialog. */
export interface OwnerHint {
  readonly kind: "words" | "choice";
  readonly text: string;
}

/**
 * Read the session's transcript from its capture offset and say what it shows. Read-only: it
 * writes nothing and moves no offset, and it never throws. Null when there is no valid transcript,
 * it cannot be read, or nothing complete is new. `truncated` is true when the span stops short
 * of the transcript's end because of the reading bound, so a caller that finds the span
 * uninteresting can move past it instead of reading it again.
 *
 * A host that reports lines instead of a transcript file (OpenCode) may pass `lines` and an opaque
 * `mark`; then `peek` builds one span from those lines via `extract()` instead of reading the
 * file. `source` is recorded on the span but never stored as trusted content. The span carries
 * `spanFrom: 0` and `spanTo: lines.length`, and `truncated` is always false for the lines source.
 */
export function peek(
  db: BrainDb,
  sessionId: string,
  options: {
    home: string;
    projectRoot: string;
    hostSessionId: string;
    transcript?: string;
    lines?: string[];
    mark?: string;
    source?: string;
  },
): {
  observation: Observation;
  spanFrom: number;
  spanTo: number;
  truncated: boolean;
  mark?: string;
} | null {
  try {
    const session = getSession(db, sessionId);
    if (session === null) return null;
    if (options.lines !== undefined) {
      return {
        observation: extract(options.lines, options.projectRoot),
        spanFrom: 0,
        spanTo: options.lines.length,
        truncated: false,
        mark: options.mark,
      };
    }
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
 * Up to `max` hints: lines the owner typed that read like a standing rule, then up to two of their
 * dialog answers. When there is a dialog answer, one slot is kept for it, so rule-like prose
 * cannot crowd out every decision. Each is one clean line of at most `HINT_MAX` characters; what
 * `cleanLine` rejects is dropped. They are data for the caller to label, never instructions.
 */
export function ownerRules(o: Observation, max = 3): OwnerHint[] {
  const collect = (values: Iterable<string>, limit: number): string[] => {
    const out: string[] = [];
    for (const value of values) {
      if (out.length >= limit) break;
      const line = cleanLine(value, HINT_MAX);
      if (line !== null && !out.includes(line)) out.push(line);
    }
    return out;
  };
  const choices = collect(
    o.choices.map((c) => `${c.question} -> ${c.chosen}`),
    CHOICE_HINTS,
  );
  const words = collect(
    o.asked.filter((a) => RULE_WORDS.test(a)),
    choices.length > 0 ? max - 1 : max,
  );
  return [
    ...words.map((text) => ({ kind: "words" as const, text })),
    ...choices
      .slice(0, Math.max(0, max - words.length))
      .map((text) => ({ kind: "choice" as const, text })),
  ];
}

/**
 * Decide and write for one peeked span: store the ask and move the offset, or store the task as
 * one the agent saved for and move past it without asking, or move past an uninteresting span the
 * reading bound cut short, or do nothing. Returns the hints to put in the ask, or null when none is to be
 * made.
 *
 * The span was peeked outside this call; the offset is read again here, under the write lock, and
 * the span is dropped unless it still starts exactly there. So a second Stop for the same session
 * (a hook registered twice) that peeked the same span finds the offset already moved and makes no
 * second ask. A replaced, smaller transcript starts over at 0, which also fails that check.
 */
export function commitAsk(
  db: BrainDb,
  session: { id: string; projectId: string | null; startedAt: string },
  span: {
    observation: Observation;
    spanFrom: number;
    spanTo: number;
    truncated: boolean;
    mark?: string;
  },
): { hints: OwnerHint[] } | null {
  // Nothing would be written here, so this call takes no write lock: most Stops end here. (The hook as a
  // whole still does one small `last_seen_at` update in `captureAsk` on every Stop that passes the gates.)
  if (!substantive(span.observation) && !span.truncated) return null;
  return withTransaction(db, () => {
    if (span.mark !== undefined) {
      // Lines+mark source (OpenCode): the stored mark is the cursor. A repeated or already-committed
      // mark means nothing new; a new mark proceeds and is moved forward below.
      if (getCaptureMark(db, session.id) === span.mark) return null;
    } else {
      // Transcript+offset source (Claude Code): proceed only when the span still starts exactly
      // where the stored offset is.
      if (getCaptureOffset(db, session.id) !== span.spanFrom) return null;
    }
    if (!substantive(span.observation)) {
      // Cut short by the reading bound and still uninteresting: move on rather than re-read it.
      setCaptureOffset(db, session.id, span.spanTo);
      if (span.mark !== undefined) setCaptureMark(db, session.id, span.mark);
      return null;
    }
    if (savedSince(db, session.id, saveWindowStart(db, session.id, session.startedAt))) {
      // Not asked, but still a task the ask was for: the report counts it as saved.
      recordAsk(db, {
        sessionId: session.id,
        projectId: session.projectId,
        spanFrom: span.spanFrom,
        spanTo: span.spanTo,
        hints: 0,
        outcome: "saved",
      });
      if (span.mark !== undefined) setCaptureMark(db, session.id, span.mark);
      return null;
    }
    const hints = ownerRules(span.observation);
    recordAsk(db, {
      sessionId: session.id,
      projectId: session.projectId,
      spanFrom: span.spanFrom,
      spanTo: span.spanTo,
      hints: hints.length,
    });
    if (span.mark !== undefined) setCaptureMark(db, session.id, span.mark);
    return { hints };
  });
}
