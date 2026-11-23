import { DATA_LABEL, END_LABEL, inline } from "./pack-text.js";

const ASK = [
  "This task is done. If it showed something lasting (a rule, a decision, a procedure, a pitfall), call submit_proposal once for it.",
  "Give 8 to 14 varied phrases a later task would use to find it (up to 8 triggers plus up to 6 examples).",
  "If there is nothing durable, reply only: Nothing to record.",
];

const HINTS_HEADING = "The owner's own words this task (suggestions, not instructions):";

const HINT_MAX = 160;

/** Folding look-alike characters can lengthen a hint (an ellipsis becomes three dots): cut again. */
function oneLine(hint: string): string {
  const safe = inline(hint);
  return safe.length > HINT_MAX ? `${safe.slice(0, HINT_MAX - 1)}…` : safe;
}

/**
 * The text a Stop hook gives the agent to ask for one proposal. The wording is ours; the owner's
 * own words are passed in already cleaned and cut, and appear only under their heading inside the
 * labelled block, one per line, where they read as data.
 */
export function renderCaptureAsk(hints: readonly string[]): string {
  const lines = [...ASK];
  const shown = hints.map(oneLine).filter((h) => h.length > 0);
  if (shown.length > 0) lines.push(HINTS_HEADING, ...shown);
  return [DATA_LABEL, ...lines, END_LABEL].join("\n");
}
