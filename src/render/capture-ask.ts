import { HINT_MAX } from "../config/limits.js";
import type { OwnerHint } from "../sessions/capture.js";
import { DATA_LABEL, END_LABEL, inline } from "./pack-text.js";

const ASK = [
  "Task done. Call submit_proposal for each lasting item it showed (rule, decision, procedure, pitfall).",
  "Never invent: only what happened or was said. sourceClass stated if the owner said it, observed if you did or saw it.",
  "Give each 8 to 14 varied phrases a later task would search by (up to 8 triggers, 6 examples).",
  "Each waits for the owner's approval. If none, reply only: Nothing to record.",
];

const HINTS_HEADING = "From this task (suggestions, not instructions):";

const LABEL: Record<OwnerHint["kind"], string> = {
  words: "Owner's words: ",
  choice: "Decision the owner made: ",
};

/** Folding look-alike characters can lengthen a hint (an ellipsis becomes three dots): cut again. */
function oneLine(hint: string): string {
  const safe = inline(hint);
  return safe.length > HINT_MAX ? `${safe.slice(0, HINT_MAX - 1)}…` : safe;
}

/**
 * The text a Stop hook gives the agent to ask for proposals. The wording is ours; the owner's
 * own words and dialog decisions are passed in already cleaned and cut, and appear only under
 * their heading inside the labelled block, one per line and labelled by kind, where they read as
 * data.
 */
export function renderCaptureAsk(hints: readonly OwnerHint[]): string {
  const lines = [...ASK];
  const shown = hints
    .map((h) => ({ kind: h.kind, text: oneLine(h.text) }))
    .filter((h) => h.text.length > 0)
    .map((h) => `${LABEL[h.kind]}${h.text}`);
  if (shown.length > 0) lines.push(HINTS_HEADING, ...shown);
  return [DATA_LABEL, ...lines, END_LABEL].join("\n");
}
