/**
 * The class card: purpose, stack, where things are, the decisions in force and the constraints
 * of one project, within a fixed size. Built from approved knowledge on every request.
 */
import { CARD_MAX_TOKENS } from "../config/limits.js";
import { TUNING } from "../config/tuning.js";
import type { CardDecision, ClassCard } from "../domain/card.js";
import type { EntryRecord, ProjectRecord } from "../domain/entry.js";
import { standingFor } from "../learning/standing.js";
import { predecessorsOf } from "../memory/aging.js";
import { decisionOf } from "../memory/decisions.js";
import { effectiveFor } from "../memory/effective.js";
import { openDisputesOf } from "../memory/records.js";
import { renderClassCard } from "../render/pack-text.js";
import { hasTable, text, type BrainDb } from "../storage/db.js";
import { entriesOfScope, getEntry } from "../storage/store.js";
import { estimateTokens } from "./tokens.js";

export type { ClassCard } from "../domain/card.js";

const MAX_LOCATIONS = 5;
const MAX_DECISIONS = 8;
const MAX_CONSTRAINTS = 8;
const PATH_CHECK = /^path-exists:/;

/** The entries a card may speak of: in use, not sensitive, not suppressed, trusted enough. */
function usable(db: BrainDb, project: ProjectRecord, now: Date): EntryRecord[] {
  const entries = [
    ...entriesOfScope(db, "project", project.id),
    ...entriesOfScope(db, "domain").filter((e) => project.domains.includes(e.scopeKey)),
  ].filter((e) => e.state === "active" && !e.sensitive);
  const standing = standingFor(db, entries, now);
  const effective = effectiveFor(db, entries, standing, now);
  return entries.filter(
    (e) =>
      standing.get(e.id)?.suppressed !== true &&
      (e.critical || (effective.get(e.id)?.confidence ?? e.confidence) >= TUNING.packFloor),
  );
}

function declaredStack(db: BrainDb, project: ProjectRecord): string[] {
  if (!hasTable(db, "project_stack")) return [...project.domains];
  const own = db.sqlite
    .prepare("SELECT item FROM project_stack WHERE project_id = ? ORDER BY item")
    .all(project.id)
    .map((r) => text(r, "item"));
  return own.length > 0 ? own : [...project.domains];
}

/**
 * The decisions replaced by one that is not yet in force: until the date they are still what
 * holds. One that was itself replaced before taking effect leads further back.
 */
function stillHolding(db: BrainDb, id: string, until: string, now: Date): CardDecision[] {
  return predecessorsOf(db, id).flatMap((previous) => {
    const entry = getEntry(db, previous.id);
    if (entry === null || entry.type !== "decision" || entry.sensitive) return [];
    if (entry.state !== "superseded") return [];
    const view = decisionOf(db, entry, now);
    const date = view.effectiveAt ?? "";
    if (Date.parse(date) > now.getTime()) return stillHolding(db, entry.id, until, now);
    return [{ id: entry.id, text: entry.text, effectiveAt: date, until }];
  });
}

/** The decisions a card speaks of, the newest first; what still holds goes before its successor. */
function decisionsFor(db: BrainDb, entries: readonly EntryRecord[], now: Date): CardDecision[] {
  return entries
    .flatMap((e) => {
      const view = decisionOf(db, e, now);
      const date = view.effectiveAt ?? "";
      const own = { id: e.id, text: e.text, effectiveAt: date };
      if (view.state === "active") return [{ date, group: [own] }];
      if (view.state !== "approved") return [];
      return [{ date, group: [...stillHolding(db, e.id, date, now), { ...own, pending: true }] }];
    })
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) || (a.group[0]?.id ?? "").localeCompare(b.group[0]?.id ?? ""),
    )
    .flatMap((g) => g.group);
}

export function buildClassCard(db: BrainDb, project: ProjectRecord, now: Date): ClassCard {
  const entries = usable(db, project, now);
  const facts = entries.filter((e) => e.type === "fact" && PATH_CHECK.test(e.verify ?? ""));
  const locations = [
    ...project.roots,
    ...facts.slice(0, MAX_LOCATIONS).map((e) => `${e.text} (${e.id})`),
  ];
  const inForce = decisionsFor(
    db,
    entries.filter((e) => e.type === "decision" && e.projectId === project.id),
    now,
  );
  const rules = entries
    .filter((e) => e.type === "constraint")
    .sort((a, b) => Number(b.critical) - Number(a.critical) || a.id.localeCompare(b.id));
  const shownRules = rules.slice(0, MAX_CONSTRAINTS);
  // Said without naming the other side, which may be another project's.
  const disputed = new Set(
    openDisputesOf(
      db,
      [...inForce, ...shownRules].map((e) => e.id),
    ).flatMap((d) => [d.a, d.b]),
  );
  const questioned = (id: string) => (disputed.has(id) ? { disputed: true } : {});
  const card = {
    project: project.name,
    purpose: project.purpose.slice(0, TUNING.maxPurposeChars),
    stack: declaredStack(db, project),
    locations,
    decisions: inForce.slice(0, MAX_DECISIONS).map((d) => ({ ...d, ...questioned(d.id) })),
    constraints: shownRules.map((e) => ({
      id: e.id,
      text: e.text,
      critical: e.critical,
      ...questioned(e.id),
    })),
    omitted:
      Math.max(0, facts.length - MAX_LOCATIONS) +
      (inForce.length - Math.min(inForce.length, MAX_DECISIONS)) +
      rules.slice(MAX_CONSTRAINTS).filter((e) => !e.critical).length,
    omittedCritical: rules
      .slice(MAX_CONSTRAINTS)
      .filter((e) => e.critical)
      .map((e) => e.id),
  };
  return fitted(card);
}

/** Drop from the least important end until the card fits. A critical rule left out is named. */
function fitted(card: ClassCard): ClassCard {
  const locations = [...card.locations];
  const decisions = [...card.decisions];
  const constraints = [...card.constraints];
  const stack = [...card.stack];
  const named = [...card.omittedCritical];
  let omitted = card.omitted;
  for (;;) {
    const next = {
      ...card,
      stack,
      locations,
      decisions,
      constraints,
      omitted,
      omittedCritical: named,
    };
    if (estimateTokens(renderClassCard(next).join("\n")) <= CARD_MAX_TOKENS) return next;
    const last = constraints.at(-1);
    if (locations.length > 1) locations.pop();
    else if (decisions.pop() !== undefined) {
      // an older decision
    } else if (last !== undefined) {
      constraints.pop();
      if (last.critical) {
        named.unshift(last.id);
        continue;
      }
    } else if (stack.pop() === undefined && locations.pop() === undefined) {
      return next;
    }
    omitted += 1;
  }
}
