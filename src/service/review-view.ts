import type { ReviewItemDetail } from "../domain/learning.js";
import { DATA_LABEL, END_LABEL, inline } from "../render/pack-text.js";

/**
 * How a review item is shown: to a reviewing agent (bounded, as a tool result) and to the owner
 * at the terminal (a labelled block). Everything in an item was written by some session, so it
 * is data: every stored string goes through `inline()`, which keeps it on one line and unable to
 * close or open a data label.
 */

/** How much stored text one review item may put in front of a model. */
export const ITEM_TEXT_BUDGET = 4000;

const WITHHELD_FROM_AGENT =
  "(sensitive: not shown here; read it with get_entry if the task needs it)";
const WITHHELD_AT_TERMINAL = "(sensitive: not shown here; read it with brain entry)";

/**
 * The same item with every stored string defused and cut so that the whole item stays inside
 * the budget. What a reviewer checks first is spent first: the mark, the proposal, the entry,
 * earlier assessments, then evidence, other marks and history.
 */
export function boundedItem(detail: ReviewItemDetail): ReviewItemDetail {
  let left = ITEM_TEXT_BUDGET;
  const take = (value: string, max: number): string => {
    const room = Math.max(0, Math.min(max, left));
    if (room === 0) return "";
    const flat = inline(value);
    const shown = flat.length > room ? `${flat.slice(0, room - 1)}…` : flat;
    left -= shown.length;
    return shown;
  };
  const orNull = (value: string | null, max: number): string | null =>
    value === null ? null : take(value, max);
  const hidden = detail.entry?.sensitive === true;

  const mark =
    detail.mark === null ? null : { ...detail.mark, reason: take(detail.mark.reason, 300) };

  const view = detail.proposal;
  const proposal =
    view === null
      ? null
      : {
          ...view,
          payload: {
            ...(view.payload.entry === undefined
              ? {}
              : {
                  entry: {
                    ...view.payload.entry,
                    text: view.payload.entry.sensitive
                      ? WITHHELD_FROM_AGENT
                      : take(view.payload.entry.text, 600),
                    triggers: view.payload.entry.triggers.map((t) => take(t, 120)),
                    examples: view.payload.entry.examples.map((t) => take(t, 160)),
                    verify: orNull(view.payload.entry.verify, 200),
                    fits: orNull(view.payload.entry.fits, 200),
                  },
                }),
            ...(view.payload.patch === undefined
              ? {}
              : {
                  patch: {
                    ...view.payload.patch,
                    ...(view.payload.patch.text === undefined
                      ? {}
                      : { text: take(view.payload.patch.text, 600) }),
                    ...(view.payload.patch.triggers === undefined
                      ? {}
                      : { triggers: view.payload.patch.triggers.map((t) => take(t, 120)) }),
                    ...(view.payload.patch.examples === undefined
                      ? {}
                      : { examples: view.payload.patch.examples.map((t) => take(t, 160)) }),
                    ...(view.payload.patch.verify === undefined
                      ? {}
                      : { verify: orNull(view.payload.patch.verify, 200) }),
                    ...(view.payload.patch.fits === undefined
                      ? {}
                      : { fits: orNull(view.payload.patch.fits, 200) }),
                  },
                }),
            ...(view.payload.pitfall === undefined
              ? {}
              : { pitfall: take(view.payload.pitfall, 400) }),
            ...(view.payload.instead === undefined
              ? {}
              : { instead: take(view.payload.instead, 300) }),
            ...(view.payload.toScope === undefined ? {} : { toScope: view.payload.toScope }),
            reason: take(view.payload.reason, 300),
          },
          decisionReason: orNull(view.decisionReason, 300),
          evidence: view.evidence.slice(0, 6).map((e) => ({ ...e, pointer: take(e.pointer, 200) })),
        };

  const entry =
    detail.entry === null
      ? null
      : {
          ...detail.entry,
          text: hidden ? WITHHELD_FROM_AGENT : take(detail.entry.text, 600),
          triggers: detail.entry.triggers.map((t) => take(t, 120)),
          examples: detail.entry.examples.map((t) => take(t, 160)),
          verify: orNull(detail.entry.verify, 200),
          fits: orNull(detail.entry.fits, 200),
          reason: orNull(detail.entry.reason, 300),
        };
  const assessments = detail.assessments
    .slice(-5)
    .map((a) => ({ ...a, reasoning: take(a.reasoning, 300) }));
  const evidence = detail.evidence
    .slice(0, 6)
    .map((e) => ({ ...e, pointer: take(e.pointer, 200) }));
  const feedback = detail.feedback.slice(-8).map((f) => ({ ...f, reason: take(f.reason, 200) }));
  const history = detail.history.slice(-4).map((r) => ({
    ...r,
    text: hidden ? WITHHELD_FROM_AGENT : take(r.text, 300),
    reason: orNull(r.reason, 200),
  }));
  return {
    ...detail,
    headline: hidden
      ? `${detail.reason} on ${inline(detail.entryId ?? "")}`
      : take(detail.headline, 160),
    proposal,
    mark,
    entry,
    evidence,
    history,
    feedback,
    assessments,
  };
}

/** One review item as the owner reads it at the terminal: labelled data in a single block. */
export function itemBlock(detail: ReviewItemDetail): string {
  const holds =
    detail.blocks === 2
      ? "; the entry is out of automatic context until this is settled"
      : detail.blocks === 1
        ? "; a critical or protected entry"
        : "";
  const lines: string[] = [
    `Review item ${String(detail.id)}: ${inline(detail.reason)} (${inline(detail.kind)}, ${inline(detail.state)}${detail.escalation === null ? "" : `, ${inline(detail.escalation)}`})${holds}.`,
  ];
  const entry = detail.entry;
  if (entry !== null) {
    const where = entry.projectId === null ? entry.scope : `${entry.scope} ${entry.projectId}`;
    lines.push(
      `Entry ${inline(entry.id)} (${inline(entry.type)}, ${inline(where)}, ${inline(entry.state)}${entry.critical ? ", critical" : ""}): ${entry.sensitive ? WITHHELD_AT_TERMINAL : `"${inline(entry.text)}"`}`,
    );
  }
  const mark = detail.mark;
  if (mark !== null) {
    const from = mark.sessionId === null ? "the owner" : `session ${inline(mark.sessionId)}`;
    lines.push(
      `Mark: ${inline(mark.kind)}${mark.severity === null ? "" : `, severity ${String(mark.severity)}`}, ${inline(mark.status)}, from ${from} on ${inline(mark.createdAt.slice(0, 10))}${mark.reason === "" ? "" : `: "${inline(mark.reason)}"`}`,
    );
  }
  if (detail.standing !== null) {
    const s = detail.standing;
    lines.push(
      `Standing: ${inline(s.maturity)}; helpful ${s.helpful.toFixed(1)}, harmful ${s.harmful.toFixed(1)}${s.suppressed ? "; out of automatic context" : ""}.`,
    );
  }
  for (const a of detail.assessments) {
    const who =
      a.assessor === "owner"
        ? "the owner"
        : `a reviewing agent${a.sessionId === null ? "" : ` (session ${inline(a.sessionId)})`}`;
    lines.push(`Assessment by ${who}: ${inline(a.verdict)}. "${inline(a.reasoning)}"`);
  }
  return [DATA_LABEL, ...lines, END_LABEL].join("\n");
}
