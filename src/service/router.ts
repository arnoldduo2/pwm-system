/**
 * The lane of a task, read off the context pack that retrieval built (wave 5b). It executes
 * nothing and calls nothing: this module imports types and the tuned numbers only. The first
 * rule that applies wins. A lane is advice; it grants nothing and changes no check.
 */
import { TUNING } from "../config/tuning.js";
import type { ContextPack, Lane, PackEntry, RouteReason } from "../domain/pack.js";

export interface Route {
  readonly lane: Lane;
  readonly reasons: readonly RouteReason[];
}

/** A skill that may be followed without a second look: proven, and in no kind of doubt. */
const sure = (e: PackEntry): boolean =>
  e.type === "skill" &&
  e.record?.standing === "proven" &&
  e.flagged !== true &&
  e.stale !== true &&
  e.unconfirmed !== true &&
  e.disputedWith === undefined &&
  e.disputedUnreadable !== true &&
  e.check !== "failed" &&
  e.fallback === undefined &&
  e.takesEffect === undefined;

/** A procedure has no run record, so it is never poor. */
const usable = (e: PackEntry): boolean =>
  (e.type === "procedure" || e.type === "skill") && e.record?.standing !== "poor";

export function route(pack: ContextPack): Route {
  const { matchClass, unresolved, overflow, variantTraversalIncomplete } = pack.resolution;
  const care: RouteReason[] = [];
  if (matchClass === "novel" || matchClass === "related-but-novel") care.push(matchClass);
  if (pack.lookup) care.push("lookup");
  if (pack.denied) care.push("refused");
  if (overflow) care.push("critical-overflow");
  if (variantTraversalIncomplete === true) care.push("variants-incomplete");
  if (care.length > 0) return { lane: "full", reasons: care };

  const strong = [...pack.instanceCard, ...pack.subjectKit].filter((e) => e.strong === true);
  const covered = (unresolved?.length ?? 0) <= TUNING.routeReflexMaxUncovered;
  // Words that name another project count as covered, though nothing stored answers them.
  const elsewhere = pack.resolution.namesProject === true;
  if (matchClass === "known" && covered && !elsewhere && strong.some(sure)) {
    return { lane: "reflex", reasons: ["proven-skill"] };
  }
  return strong.some(usable)
    ? { lane: "routine", reasons: ["strong-match"] }
    : { lane: "full", reasons: ["no-strong-match"] };
}
