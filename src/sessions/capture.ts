import fs from "node:fs";
import { HINT_MAX } from "../config/limits.js";
import { withTransaction, type BrainDb } from "../storage/db.js";
import { audit } from "../storage/store.js";
import {
  getCaptureMark,
  getCaptureOffset,
  captureMovedAt,
  coveredByTask,
  placeCapture,
  resetCaptureOffset,
  recordAsk,
  saveWindowStart,
  savedSince,
  setCaptureMark,
  setCaptureOffset,
} from "./capture-store.js";
import { getSession } from "./ledger.js";
import { lastLineId, sliceAfterMark } from "./lines.js";
import {
  cleanLine,
  extract,
  isHostTranscript,
  latestPrompts,
  linesBefore,
  readNewLines,
  transcriptFor,
  type Observation,
} from "./observe.js";

/**
 * What the end-of-task ask needs from the transcript: the span since the last ask, read without
 * recording anything, and the owner's own rule-like words from it. Whether to ask is decided
 * elsewhere.
 */

/** Readings joined into one span, so a long task is seen whole and a huge line cannot hide it. */
const MAX_READINGS = 4;

const RULE_WORDS =
  /\b(always|never|from now on|going forward|must not|don'?t ever|instead of|prefer|i(?:'|’)?(?:ll| will) (?:run|do) (?:that|this|it|those)(?: one)? (?:my ?self))\b/i;

const CHOICE_HINTS = 2;

/** One hint for the ask: a rule-like line the owner typed, or an answer they gave in a dialog. */
export interface OwnerHint {
  readonly kind: "words" | "choice";
  readonly text: string;
}

/**
 * Give a newly registered session its capture place: the end of what its transcript already holds,
 * so a resumed or forked one is not asked about its history, and a new one is read whole, an
 * interrupted first turn included. A resumed or forked transcript that is not there yet gets no
 * place; neither does a file outside the host's folder. Never throws.
 */
export function placeNewSession(
  db: BrainDb,
  sessionId: string,
  options: { transcript: string; home: string; source?: string | undefined },
): void {
  try {
    let size = 0;
    if (fs.existsSync(options.transcript)) {
      if (!isHostTranscript(options.transcript, options.home)) return;
      size = fs.statSync(options.transcript).size;
    }
    if (size === 0 && (options.source === "resume" || options.source === "fork")) return;
    placeCapture(db, sessionId, size);
  } catch {
    // Without a place the first Stop starts at the owner's latest prompt.
  }
}

/**
 * Read the session's transcript from its capture offset and say what it shows. Read-only: it
 * writes nothing and moves no offset, and it never throws. Null when there is no valid transcript,
 * it cannot be read, or nothing complete is new.
 *
 * A session with no capture place, or whose transcript is now smaller than it (`replaced`), starts
 * at the owner's latest prompt, so earlier work is not taken for this task. A replaced transcript
 * gives a span even when it holds nothing yet, so the old place can be dropped. `stored` is the
 * offset the span was read against. `truncated` is true when the span stops short of the
 * transcript's end because of the reading bound. `carried` is what the owner typed in their last
 * two messages that lies before the span and no stored task covers: for hints only.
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
  stored?: number;
  replaced?: boolean;
  carried?: readonly string[];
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
    const stored = getCaptureOffset(db, sessionId);
    const replaced = fs.statSync(file).size < stored;
    const unplaced = replaced || (stored === 0 && captureMovedAt(db, sessionId) === null);
    let cursor = unplaced ? (latestPrompts(file, 1)[0]?.at ?? 0) : stored;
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
    if (cursor === spanFrom && !replaced) return null;
    const observation = extract(lines, options.projectRoot, linesBefore(file, spanFrom));
    // The owner's previous message may hold the rule this task followed. Only an ask uses it.
    const earlier = substantive(observation)
      ? latestPrompts(file, 2)
          .filter((p) => p.at < spanFrom && !coveredByTask(db, sessionId, p.at))
          .reverse()
      : [];
    return {
      observation,
      carried: extract(
        earlier.map((p) => p.line),
        options.projectRoot,
      ).asked,
      spanFrom,
      spanTo: cursor,
      truncated,
      stored,
      replaced,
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
 * dialog answers, the newest of each kept. When there is a dialog answer, one slot is kept for it,
 * so rule-like prose cannot crowd out every decision. Each is one clean line of at most `HINT_MAX`
 * characters; what `cleanLine` rejects is dropped. They are data for the caller to label, never
 * instructions.
 */
export function ownerRules(o: Observation, max = 3): OwnerHint[] {
  const collect = (values: Iterable<string>, limit: number): string[] => {
    const out: string[] = [];
    for (const value of [...values].reverse()) {
      if (out.length >= limit) break;
      const line = cleanLine(value, HINT_MAX);
      if (line !== null && !out.includes(line)) out.unshift(line);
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
      .slice(Math.max(0, choices.length - Math.max(0, max - words.length)))
      .map((text) => ({ kind: "choice" as const, text })),
  ];
}

/**
 * Decide and write for one peeked span: store the ask and move the offset, or store the task as
 * one the agent saved for and move past it without asking, or only move past it (nothing of
 * interest, or `mayAsk` false), so no span is judged twice. Returns the hints to put in the ask,
 * or null when none is to be made.
 *
 * The span was peeked outside this call; the offset is read again here, under the write lock, and
 * the span is dropped unless it still starts exactly there. So a second Stop for the same session
 * (a hook registered twice) that peeked the same span finds the offset already moved and makes no
 * second ask. For a replaced, smaller transcript the old offset is dropped first.
 */
export function commitAsk(
  db: BrainDb,
  session: { id: string; projectId: string | null; startedAt: string },
  span: {
    observation: Observation;
    spanFrom: number;
    spanTo: number;
    truncated: boolean;
    stored?: number;
    replaced?: boolean;
    carried?: readonly string[];
    mark?: string;
    /** Lines source: the mark stored when the span was cut; it must still be the stored one. */
    storedMark?: string | null;
  },
  mayAsk = true,
  /** Called when another Stop moved the session's place since the span was peeked. */
  lost: () => void = () => undefined,
): { hints: OwnerHint[] } | null {
  return withTransaction(db, () => {
    if (span.mark !== undefined) {
      // Lines+mark source (OpenCode): the stored mark is the cursor. A repeated or already-committed
      // mark means nothing new; a new mark proceeds and is moved forward below.
      const stored = getCaptureMark(db, session.id);
      if (stored === span.mark) return null;
      if (span.storedMark !== undefined && stored !== span.storedMark) {
        lost();
        return null;
      }
    } else {
      // Transcript+offset source (Claude Code): proceed only when the stored offset is still the
      // one the span was read against.
      if (getCaptureOffset(db, session.id) !== (span.stored ?? span.spanFrom)) {
        lost();
        return null;
      }
      if (span.replaced === true) resetCaptureOffset(db, session.id);
    }
    if (!mayAsk || !substantive(span.observation)) {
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
    const hints = ownerRules({
      ...span.observation,
      asked: [...(span.carried ?? []), ...span.observation.asked],
    });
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

/** A host's message id kept as a mark is never longer than this. */
export const MARK_MAX = 200;

/**
 * The end-of-task decision for a host that reports lines: cut the span after the stored mark, then
 * decide and move the mark through `commitAsk`. Returns the hints of the ask, or null for none.
 */
export function askFromLines(
  db: BrainDb,
  session: { id: string; projectId: string | null; startedAt: string },
  options: {
    home: string;
    projectRoot: string;
    hostSessionId: string;
    lines: readonly string[];
    mark: string | undefined;
    fork?: boolean | undefined;
  },
): OwnerHint[] | null {
  const mark = options.mark ?? lastLineId(options.lines);
  if (mark === undefined || mark.length > MARK_MAX) return null;
  const storedMark = getCaptureMark(db, session.id);
  if (storedMark === mark) return null;
  const slice = sliceAfterMark(options.lines, storedMark, { fork: options.fork });
  if (slice.lost !== null) {
    setCaptureMark(db, session.id, mark);
    const why = slice.lost === "mark-lost" ? "capture.mark_lost" : "capture.no_start";
    audit(db, "system", why, session.id);
    return null;
  }
  const span = peek(db, session.id, {
    home: options.home,
    projectRoot: options.projectRoot,
    hostSessionId: options.hostSessionId,
    lines: [...slice.lines],
    mark,
  });
  if (span === null) return null;
  return commitAsk(db, session, { ...span, storedMark })?.hints ?? null;
}
