import type { PackLimits } from "../config/limits.js";
import { TUNING } from "../config/tuning.js";
import type { EntryRecord, EntryType, ProjectRecord } from "../domain/entry.js";
import type {
  ArtifactPointer,
  ContextPack,
  CriticalReminder,
  MatchClass,
  PackEntry,
  ProjectCard,
  ProjectPointer,
  TaskFrame,
} from "../domain/pack.js";
import { isStale, standingFor, type Standing } from "../learning/standing.js";
import { predecessorsOf } from "../memory/aging.js";
import { effectiveFor, type Effective } from "../memory/effective.js";
import type { CheckOutcome } from "../memory/records.js";
import { disputeGroups, settleByChecks } from "../memory/disputes.js";
import { openDisputesOf, type Dispute } from "../memory/records.js";
import { chooseVariants, families } from "../memory/variants.js";
import { mayNameFolder, verifyOnUse } from "../memory/verify.js";
import {
  excludedArtifactIds,
  memoryRolesByArtifact,
  type MemoryRole,
} from "../artifacts/memory-files.js";
import { projectPosition } from "../artifacts/position.js";
import type { BrainDb } from "../storage/db.js";
import {
  addTraceBestEffort,
  areaKeys,
  artifactSearchText,
  criticalEntries,
  findProjects,
  getEntry,
  getProject,
  isInside,
  listArtifacts,
  normalisePath,
  projectForPath,
  relatedEntries,
  searchEntries,
  entriesOfScope,
  watermark,
} from "../storage/store.js";
import { boundTrace, briefly, traceEvent } from "../storage/trace.js";
import { skillRank, skillRecordOf, type SkillRecord } from "../memory/skills.js";
import { noticesFor } from "../learning/board.js";
import { pendingFrom } from "../memory/decisions.js";
import { knownRole, roleWords } from "./roles.js";
import { handoffsToShow, markSeen } from "../sessions/handoff.js";
import { isUnconfirmed, unconfirmedIds } from "../storage/learn-write.js";
import { cachedLinks } from "../storage/links.js";
import { isActionWord, tokenize, topicTokens, words } from "../text/tokens.js";
import { inline, reminderLines, renderPack } from "../render/pack-text.js";
import {
  askedPhase,
  matchingActivity,
  matchingRecords,
  matchingSessions,
} from "../sessions/delta.js";
import { buildTaskFrame } from "./task-frame.js";
import { estimateTokens } from "./tokens.js";

/** Tuned only against tests/fixtures/benchmark. Lives in config so the learning layer can read it. */
export { TUNING };

/** Words that mark a task as an exception to the usual way of doing something. */
const DEVIATION_WORDS = new Set([
  "but",
  "only",
  "also",
  "instead",
  "except",
  "unless",
  "although",
  "however",
  "already",
  "without",
]);

export interface ResolveRequest {
  readonly task: string;
  readonly cwd: string;
  readonly role?: string | undefined;
  /** A folder inside the project the task is about, if the caller knows it. */
  readonly area?: string | undefined;
  /** Another project the user explicitly asked about, by id, name or alias. */
  readonly lookup?: string | undefined;
  readonly limits: PackLimits;
  /** The asking session, so its own checkpoints and notes are not echoed back to it. */
  readonly sessionId?: string | null | undefined;
  /** Every identity of the asking session, so its own findings are not shown back to it. */
  readonly ownSessionIds?: readonly string[] | undefined;
  /** True when an agent's host asks: a done hand-off it is shown counts as passed on. */
  readonly passOnHandoffs?: boolean | undefined;
  /**
   * The folder the host runs in, when `cwd` may be one the agent only named: another project's
   * waiting commands are then neither shown nor marked as passed on.
   */
  readonly hostCwd?: string | undefined;
  /** Set false to skip the trace write (read-only callers). */
  readonly trace?: boolean | undefined;
  /** Only entries of these types (get_constraints asks for constraints alone). */
  readonly only?: readonly EntryType[] | undefined;
  /** Default "full". A reduced pack carries its notice inside the same size limit. */
  readonly capability?: "full" | "reduced" | undefined;
  readonly capabilityNotice?: string | null | undefined;
}

function capabilityOf(
  request: ResolveRequest,
): Pick<ContextPack, "capability" | "capabilityNotice"> {
  return request.capability === "reduced"
    ? { capability: "reduced", capabilityNotice: request.capabilityNotice ?? null }
    : { capability: "full", capabilityNotice: null };
}

interface Scored {
  readonly entry: EntryRecord;
  readonly relatedTo?: string;
  /** Brought in as the other side of a dispute with this entry. */
  readonly disputeOf?: string;
  /** Took this entry's place because a check upheld it. */
  readonly replaces?: string;
  /** Brought in for the asker's role: the task alone did not match it. */
  readonly role?: string;
  /** Every topic word of one of its phrases is in the task. */
  readonly strong: boolean;
  /** Strong, or at least two words of one phrase are in the task. */
  readonly solid: boolean;
  /** The shared words include one that says what the task is about, not just a verb. */
  readonly topical: boolean;
  readonly coverage: number;
  readonly matchedPhrase: string;
  readonly covered: ReadonlySet<string>;
  readonly textOverlap: number;
  /** The effective confidence: age, checks and signals included. */
  readonly confidence: number;
  /** A drifting fact that nothing has confirmed within `driftDays`. */
  readonly stale: boolean;
  /** When anything last confirmed it. */
  readonly confirmedAt: string;
  /** What to say about its `verify` check, if anything. */
  readonly check: CheckOutcome | null;
  /** Track record, as a four-step tiebreak between otherwise equal matches. */
  readonly tier: Standing["tier"];
  readonly standing: Standing | null;
}

const RUNG_ORDER = { area: 0, project: 1, domain: 2, instance: 3 } as const;
const SOURCE_ORDER = { stated: 0, observed: 1, inferred: 2 } as const;

/** How far an entry is trusted now, from its standing and effective confidence. */
function trustOf(
  entry: EntryRecord,
  standing: Standing | null,
  effective: Effective | undefined,
  now: Date,
  /** The outcome of a check made for this pack. */
  fresh?: CheckOutcome,
): Pick<Scored, "confidence" | "stale" | "confirmedAt" | "check" | "tier" | "standing"> {
  const confirmedAt = effective?.confirmedAt ?? entry.lastConfirmed;
  const latest = effective?.check ?? null;
  return {
    // A pass is only news in the pack that made it; a failure stands until something answers it.
    check: fresh === "passed" || latest !== "passed" ? latest : null,
    confidence: effective?.confidence ?? entry.confidence,
    stale: isStale(entry, { lastConfirmed: confirmedAt }, now),
    confirmedAt,
    tier: standing?.tier ?? 0,
    standing,
  };
}

/** Too little trusted to be offered. A critical constraint is never left out. */
function belowFloor(s: Pick<Scored, "entry" | "confidence">): boolean {
  return !s.entry.critical && s.confidence < TUNING.packFloor;
}

function pointer(project: ProjectRecord, asPrivate: boolean): ProjectPointer {
  return {
    id: project.id,
    name: project.name,
    root: asPrivate ? null : (project.roots[0] ?? null),
    purpose: asPrivate ? null : project.purpose.slice(0, TUNING.maxPurposeChars),
    private: asPrivate,
  };
}

function card(project: ProjectRecord | null, cwd: string): ProjectCard {
  if (project === null) {
    return { registered: false, id: null, name: null, root: null, cwd: normalisePath(cwd) };
  }
  return {
    registered: true,
    id: project.id,
    name: project.name,
    root: project.roots[0] ?? null,
    cwd: normalisePath(cwd),
    purpose: project.purpose.slice(0, TUNING.maxPurposeChars),
    domains: project.domains,
  };
}

function score(
  entry: EntryRecord,
  task: ReadonlySet<string>,
  now: Date,
  standing: Standing | null,
  effective: Effective | undefined,
): Scored | null {
  let best = { coverage: 0, size: 0, phrase: "", covered: new Set<string>() };
  const covered = new Set<string>();
  for (const phrase of [...entry.triggers, ...entry.examples]) {
    // A phrase matches when all of its words are in the task; verbs count like any other word.
    const topic = [...new Set(tokenize(phrase))];
    if (topic.length === 0) continue;
    const hit = topic.filter((t) => task.has(t));
    const coverage = hit.length / topic.length;
    if (coverage > 0) for (const t of tokenize(phrase)) if (task.has(t)) covered.add(t);
    if (coverage > best.coverage || (coverage === best.coverage && hit.length > best.size)) {
      best = { coverage, size: hit.length, phrase, covered: new Set(hit) };
    }
  }
  if (best.coverage < TUNING.partialCoverage) return null;
  const textTokens = new Set(tokenize(entry.text));
  return {
    entry,
    strong: best.coverage === 1,
    solid: best.coverage === 1 || best.size >= 2,
    topical: [...covered].some((t) => !isActionWord(t)),
    coverage: best.coverage,
    matchedPhrase: best.phrase,
    covered,
    textOverlap: [...task].filter((t) => textTokens.has(t)).length,
    ...trustOf(entry, standing, effective, now),
  };
}

/**
 * Match strength and the scope rung come first, then where the knowledge came from and how far it
 * is trusted. Track record (`tier`) only separates matches that are otherwise equal, so a proven
 * entry never outranks a better match.
 */
/** How many entries a role may add. */
const ROLE_ENTRIES = 3;

function comparing(
  trackOf: (entry: EntryRecord) => SkillRecord | null,
  unconfirmedOf: (entry: EntryRecord) => boolean,
) {
  return (a: Scored, b: Scored): number =>
    Number(b.strong) - Number(a.strong) ||
    RUNG_ORDER[a.entry.scope] - RUNG_ORDER[b.entry.scope] ||
    b.coverage - a.coverage ||
    // An entry the owner has not confirmed comes after confirmed ones of an equal match.
    Number(unconfirmedOf(a.entry)) - Number(unconfirmedOf(b.entry)) ||
    // A skill's record separates equal matches only: a better match still comes first.
    skillRank(trackOf(b.entry)) - skillRank(trackOf(a.entry)) ||
    b.textOverlap - a.textOverlap ||
    SOURCE_ORDER[a.entry.source] - SOURCE_ORDER[b.entry.source] ||
    b.confidence - a.confidence ||
    b.tier - a.tier ||
    b.confirmedAt.localeCompare(a.confirmedAt) ||
    a.entry.id.localeCompare(b.entry.id);
}

/** Which entries the learning pass wrote and the owner has not confirmed, read once per entry. */
function unconfirmedTracker(db: BrainDb): (entry: EntryRecord) => boolean {
  const read = new Map<string, boolean>();
  return (entry) => {
    const known = read.get(entry.id);
    if (known !== undefined) return known;
    const found = isUnconfirmed(db, entry.id);
    read.set(entry.id, found);
    return found;
  };
}

/** Skill records, read once per pack. */
function skillTracks(db: BrainDb): (entry: EntryRecord) => SkillRecord | null {
  const read = new Map<string, SkillRecord>();
  return (entry) => {
    if (entry.type !== "skill") return null;
    const record = read.get(entry.id) ?? skillRecordOf(db, entry);
    read.set(entry.id, record);
    return record;
  };
}

/** What a pack line says of a skill that has been used. */
function summaryOf(record: SkillRecord | null): Pick<PackEntry, "record"> {
  if (record === null || record.uses === 0) return {};
  const { uses, succeeded, failed, standing } = record;
  return { record: { uses, succeeded, failed, standing } };
}

function areaApplies(
  entry: EntryRecord,
  project: ProjectRecord,
  area: string,
  cwd: string,
): boolean {
  return areaKeyApplies(entry.scopeKey, project, area, cwd);
}

function areaKeyApplies(
  scopeKey: string,
  project: ProjectRecord,
  area: string,
  cwd: string,
): boolean {
  const relative = scopeKey.slice(scopeKey.indexOf(":") + 1);
  const asked = area === "unknown" ? null : area.replaceAll("\\", "/").replace(/^\.?\//, "");
  if (asked !== null) {
    const a = asked.toLowerCase();
    const r = relative.toLowerCase();
    if (a === r || a.startsWith(`${r}/`) || r.startsWith(`${a}/`) || a.endsWith(`/${r}`))
      return true;
  }
  return project.roots.some((root) => isInside(cwd, `${root}/${relative}`));
}

/** What one pack may read: its target project, lookup, type restriction and folder. */
export interface EligibleView {
  readonly target: ProjectRecord | null;
  /** True when another project was explicitly asked about: its knowledge only. */
  readonly lookup: boolean;
  readonly only: readonly EntryType[] | undefined;
  readonly area: string;
  readonly cwd: string;
}

/** The type, scope and area rules for an entry that did not come through the scoped search. */
export function eligibleFor(view: EligibleView) {
  const { target } = view;
  return (scope: string, scopeKey: string, projectId: string | null, type: string): boolean =>
    (view.only === undefined || view.only.some((allowed) => allowed === type)) &&
    (view.lookup
      ? projectId === target?.id
      : scope === "instance" ||
        (scope === "domain" && (target?.domains.includes(scopeKey) ?? false)) ||
        ((scope === "project" || scope === "area") && projectId === target?.id)) &&
    (scope !== "area" ||
      (target !== null && areaKeyApplies(scopeKey, target, view.area, view.cwd)));
}

/** Which of the target project's areas a view falls in. Equal text: the same area. */
export function areasOf(db: BrainDb, view: Pick<EligibleView, "target" | "area" | "cwd">): string {
  const { target } = view;
  if (target === null) return "";
  return areaKeys(db, target.id)
    .filter((key) => areaKeyApplies(key, target, view.area, view.cwd))
    .join("\n");
}

function whySelected(s: Scored): string {
  if (s.role !== undefined) return `for the role ${s.role}`;
  if (s.disputeOf !== undefined) return `disputed with ${s.disputeOf}`;
  if (s.replaces !== undefined) return `a check upheld it over ${s.replaces}, which it replaces`;
  if (s.relatedTo !== undefined) {
    return `variant relationship to ${s.relatedTo}; inaccessible relationships are not checked`;
  }
  const how = s.strong ? "matches" : "partly matches";
  return `${how} "${s.matchedPhrase.slice(0, 80)}"`;
}

function toPackEntry(s: Scored): PackEntry {
  return {
    id: s.entry.id,
    trust: "approved-knowledge",
    expansion: { tool: "get_entry", id: s.entry.id },
    revision: s.entry.revision,
    type: s.entry.type,
    scope: s.entry.scope,
    text: s.entry.text,
    critical: s.entry.critical,
    why: whySelected(s),
    // Brought in beside another entry, it carries that entry's strength: not its own to show.
    ...(s.strong && (s.relatedTo ?? s.disputeOf ?? s.replaces ?? s.role) === undefined
      ? { strong: true as const }
      : {}),
    projectId: s.entry.projectId,
    verify: s.entry.verify,
    ...(s.entry.action ? { action: s.entry.action } : {}),
    stale: s.stale,
    ...(s.check === null ? {} : { check: s.check }),
    // A candidate is the ordinary case and is not spelled out.
    ...(s.standing === null || s.standing.maturity === "candidate"
      ? {}
      : { maturity: s.standing.maturity }),
    ...(s.standing?.flagged === true ? { flagged: true } : {}),
  };
}

/**
 * Critical rules that apply here by scope and that the pack does not name, nearest scope first.
 * They pass every check a matched critical entry passes. Unconfirmed ones are never critical.
 */
function unnamedCritical(db: BrainDb, view: EligibleView, pack: ContextPack): EntryRecord[] {
  const entries = [...pack.instanceCard, ...pack.subjectKit];
  const named = new Set([
    ...entries.flatMap((e) => [e.id, ...(e.otherVariants ?? [])]),
    ...(pack.resolution.overflowCritical ?? []),
  ]);
  const found = criticalEntries(db, eligibleFor(view)).filter((e) => !named.has(e.id));
  const standing = standingFor(db, found, db.now());
  const unconfirmed = unconfirmedIds(
    db,
    found.map((e) => e.id),
  );
  return found
    .filter((e) => standing.get(e.id)?.suppressed !== true && !unconfirmed.has(e.id))
    .sort((a, b) => RUNG_ORDER[a.scope] - RUNG_ORDER[b.scope] || a.id.localeCompare(b.id));
}

/**
 * Add one short line for each critical rule the finished pack does not name (owner, 2026-12-22),
 * as far as the room left allows; the rest are counted. The pack is complete before this runs and
 * the count costs no room, so a reminder never displaces anything.
 */
function withReminders(db: BrainDb, view: EligibleView, pack: ContextPack): ContextPack {
  const rules = unnamedCritical(db, view, pack);
  if (rules.length === 0) return pack;
  const now = db.now();
  const reminder = (e: EntryRecord): CriticalReminder => {
    const whole = inline(e.text);
    // Never half a character at the cut.
    const text = whole.slice(0, TUNING.reminderChars).replace(/[\uD800-\uDBFF]$/, "");
    const from = e.type === "decision" ? pendingFrom(db, e.id, now) : null;
    return {
      id: e.id,
      trust: "approved-knowledge",
      expansion: { tool: "get_entry", id: e.id },
      text,
      ...(text === whole ? {} : { clipped: true as const }),
      projectId: e.projectId,
      ...(from === null ? {} : { takesEffect: from.slice(0, 10) }),
      ...(openDisputesOf(db, [e.id]).length === 0 ? {} : { disputed: true as const }),
      ...(standingFor(db, [e], now).get(e.id)?.flagged === true ? { flagged: true as const } : {}),
    };
  };
  const build = (shown: readonly CriticalReminder[]): ContextPack => {
    const omitted = rules.slice(shown.length).map((e) => e.id);
    const next: ContextPack = {
      ...pack,
      ...(shown.length === 0 ? {} : { criticalReminders: [...shown] }),
      resolution: {
        ...pack.resolution,
        ...(omitted.length === 0 ? {} : { omittedReminders: omitted }),
      },
    };
    const estimatedTokens = estimateTokens(renderPack(next));
    return { ...next, resolution: { ...next.resolution, estimatedTokens } };
  };
  let best = build([]);
  const shown: CriticalReminder[] = [];
  for (const rule of rules) {
    shown.push(reminder(rule));
    const next = build(shown);
    if (
      estimateTokens(reminderLines(next).join("\n")) <= TUNING.reminderTokens &&
      next.resolution.estimatedTokens <= pack.resolution.limits.maxTokens
    ) {
      best = next;
      // The last rule takes the place of the count line, so it is tried even one step over.
    } else if (shown.length < rules.length - 1) break;
  }
  return best;
}

/** The task frame, with the echoed task text kept short however long the prompt was. */
function boundedFrame(request: ResolveRequest): TaskFrame {
  const frame = buildTaskFrame(request);
  return { ...frame, text: frame.text.slice(0, TUNING.maxEchoChars) };
}

/**
 * What a question is about, for choosing a project's memory files by role (stage 5.3): roles in
 * the order they are preferred. Empty when the task is not one of these kinds of question.
 */
export function wantedRoles(taskText: string): MemoryRole[] {
  const t = taskText.toLowerCase().trim();
  // Only a question about the project, not a piece of work: "fix the status bar" or "plan the
  // refactor" are tasks, "what is the status" and "tell me the plan" are questions.
  const question =
    t.endsWith("?") ||
    /^(what|where|which|when|who|why|how|is|are|do|does|did|can|could|should|tell me|show me|give me|list|summari[sz]e|remind me|status of|any)\b/.test(
      t,
    );
  if (!question) return [];
  const wanted: MemoryRole[] = [];
  const add = (...roles: MemoryRole[]) => {
    for (const r of roles) if (!wanted.includes(r)) wanted.push(r);
  };
  if (
    /\b(status|progress|pending|remaining|outstanding|what'?s left|how far|where (are|is) we|next steps?|current state|so far|to-?do|open tasks?)\b/.test(
      t,
    )
  ) {
    add("status", "tasks");
  }
  if (/\b(tasks?|backlog)\b/.test(t)) add("tasks", "status");
  if (/\b(flags?|risks?|open issues?|known issues?|blockers?|gaps?|discoveries)\b/.test(t))
    add("flags");
  if (/\b(decisions?|decided|why did we|owner q&a)\b/.test(t)) add("decisions");
  if (/\b(plans?|roadmap|milestones?)\b/.test(t)) add("plan");
  if (/\b(rules?|conventions?|guidelines?|binding|agents\.md|claude\.md)\b/.test(t)) add("rules");
  if (/\b(spec|specification|requirements|design doc)\b/.test(t)) add("spec");
  return wanted;
}

function findArtifacts(
  db: BrainDb,
  project: ProjectRecord,
  task: readonly string[],
  limit: number,
  taskText = "",
): ArtifactPointer[] {
  const topic = new Set(topicTokens([...task]));
  const asked = askedPhase(task);
  const roles = memoryRolesByArtifact(db, project.id);
  const excluded = excludedArtifactIds(db, project.id);
  const all = listArtifacts(db, project.id).filter((a) => !excluded.has(a.id));
  const wanted = wantedRoles(taskText);
  const byRole = wanted.flatMap((role) => all.filter((a) => roles.get(a.id)?.role === role));
  // Memory files for the kind of question first, newest change first within a role.
  const roleRank = (id: string) => wanted.indexOf(roles.get(id)?.role ?? "reference");
  const picked = [...byRole]
    .sort(
      (a, b) =>
        roleRank(a.id) - roleRank(b.id) ||
        (roles.get(b.id)?.changedAt ?? "").localeCompare(roles.get(a.id)?.changedAt ?? "") ||
        a.id.localeCompare(b.id),
    )
    .filter((a, i, all) => all.findIndex((x) => x.id === a.id) === i);
  // The newest file of each wanted role first (a status question gets the log and the task
  // list), then further files of those roles.
  const firstOfRole = picked.filter(
    (a, i) => picked.findIndex((x) => roles.get(x.id)?.role === roles.get(a.id)?.role) === i,
  );
  const byRoleOrder = [...firstOfRole, ...picked.filter((a) => !firstOfRole.includes(a))].slice(
    0,
    limit,
  );
  const scored = all
    .map((artifact) => {
      const search = artifactSearchText(db, artifact.id);
      const title = new Set(tokenize(search.title));
      const headings = new Set(tokenize(search.headings));
      const inTitle = [...topic].filter((t) => title.has(t)).length;
      const inHeadings = [...topic].filter((t) => !title.has(t) && headings.has(t)).length;
      const phase = asked !== null && phaseCovers(artifact.phase, asked) ? 1 : 0;
      return { artifact, phase, inTitle, total: inTitle + inHeadings };
    })
    .filter((x) => x.inTitle >= 1 && x.total >= TUNING.artifactMinWords)
    .sort(
      (a, b) =>
        b.phase - a.phase ||
        b.inTitle - a.inTitle ||
        b.total - a.total ||
        a.artifact.id.localeCompare(b.artifact.id),
    );
  // The best title match keeps one of the slots, so a role never crowds out what was asked by name.
  const titled = scored
    .map((x) => x.artifact)
    .filter((a) => !byRoleOrder.some((p) => p.id === a.id));
  const roleSlots = titled.length > 0 ? Math.max(0, limit - 1) : limit;
  const chosen = [...byRoleOrder.slice(0, roleSlots), ...titled].slice(0, limit);
  return chosen.map((artifact) => ({
    id: artifact.id,
    kind: artifact.kind,
    title: artifact.title,
    phase: artifact.phase,
    path:
      artifact.status === "archived" && artifact.latestSnapshot !== null
        ? artifact.latestSnapshot
        : artifact.originPath,
    status: artifact.status,
    projectId: artifact.projectId,
    ...(roles.has(artifact.id)
      ? {
          role: roles.get(artifact.id)?.role,
          summary: roles.get(artifact.id)?.summary ?? "",
          changedAt: roles.get(artifact.id)?.changedAt ?? null,
        }
      : {}),
  }));
}

/** Whether an artifact labelled "Phase 1" or "Phase 0-2" covers the phase asked about. */
function phaseCovers(label: string | null, asked: number): boolean {
  const numbers = (label?.match(/\d+/g) ?? []).map(Number);
  const first = numbers[0];
  const last = numbers.at(-1);
  if (first === undefined || last === undefined) return false;
  return asked >= Math.min(first, last) && asked <= Math.max(first, last);
}

const PROJECT_WORDS = new Set(["project", "projects", "repo", "repository", "app", "codebase"]);

function mentioned(db: BrainDb, task: string, exclude: ReadonlySet<string>): ProjectPointer[] {
  const asksAboutProjects = words(task).some((w) => PROJECT_WORDS.has(w));
  const found = findProjects(db, task).filter((m) => !exclude.has(m.project.id));
  // Only the best kind of match counts: a project named outright rules out look-alikes.
  const best = Math.max(0, ...found.map((m) => m.strength));
  return found
    .filter((m) => m.strength === best && (m.strength >= 2 || asksAboutProjects))
    .slice(0, 2)
    .map((m) => pointer(m.project, m.project.visibility === "private"));
}

function emptyPack(
  request: ResolveRequest,
  project: ProjectRecord | null,
  notice: string,
): ContextPack {
  const frame = boundedFrame(request);
  return {
    kind: "context-pack",
    version: 1,
    notice,
    ...capabilityOf(request),
    instanceCard: [],
    projectCard: card(project, request.cwd),
    subjectKit: [],
    sessionDelta: [],
    artifacts: [],
    resolution: {
      taskFrame: frame,
      matchClass: "novel",
      revisionWatermark: 0,
      omitted: 0,
      expansionHandle: null,
      estimatedTokens: TUNING.baseTokens,
      limits: request.limits,
      overflow: false,
      overflowCritical: [],
      unresolved: [],
    },
    mentionedProjects: [],
    lookup: null,
    denied: null,
  };
}

export const NOTHING_KNOWN =
  "Project Brain matched nothing by wording. Matching is by wording, so this does not prove that nothing applies: if the task touches this project's decisions, constraints or procedures, call search_memory with other words before acting. Otherwise work normally.";
export const NO_STORE =
  "Project Brain is connected but holds no knowledge yet, so nothing is known about this task. Work normally.";

/** The pack for a store that does not exist yet. */
export function packWithoutStore(request: ResolveRequest): ContextPack {
  return emptyPack(request, null, NO_STORE);
}

/**
 * Resolve a task into a bounded context pack.
 *
 * Automatic use (no `lookup`): knowledge of the session's own project, its domains and the
 * instance. Another project's knowledge is never included, though a project the task names
 * may be pointed to by a directory card.
 *
 * Explicit lookup: knowledge of the named project only, if that project allows it.
 */
export function resolveContext(db: BrainDb, request: ResolveRequest): ContextPack {
  const current = projectForPath(db, request.cwd);
  let target = current;
  let lookup: ProjectPointer | null = null;

  if (request.lookup !== undefined && request.lookup.trim() !== "") {
    const wanted = request.lookup.trim();
    const found =
      getProject(db, wanted) ?? findProjects(db, wanted).find((m) => m.strength >= 2)?.project;
    if (found === undefined) {
      return {
        ...emptyPack(request, current, `No registered project matches "${wanted}".`),
        denied: "unknown-project",
      };
    }
    if (found.visibility === "private" && found.id !== current?.id) {
      return {
        ...emptyPack(
          request,
          current,
          `The project "${found.name}" is private. Its knowledge is only available from inside it.`,
        ),
        lookup: pointer(found, true),
        denied: "private-project",
      };
    }
    target = found;
    lookup = found.id === current?.id ? null : pointer(found, false);
  }

  const frame = boundedFrame(request);
  const taskTokens = tokenize(request.task);
  const taskSet = new Set(taskTokens);
  const now = db.now();
  // Taken before the first search, so a write made while searching shows as a later change.
  let stamp = watermark(db);

  // Scoring is cheap and in memory, so the candidate limit is generous: the right entry must not
  // be cut by the full-text rank before phrase coverage has looked at it.
  const ordinaryCandidates = searchEntries(db, request.task, { project: target }, 500);
  // Keep critical candidates independent of the ordinary FTS rank cap. Both searches use
  // the same canonical state, approval and scope filters; scoring still decides relevance.
  // Every critical match is scored: no limit, so none can be dropped unseen.
  const criticalCandidates = searchEntries(
    db,
    request.task,
    { project: target },
    -1,
    true,
    (scope, scopeKey, projectId, type) =>
      (request.only === undefined || request.only.some((allowed) => allowed === type)) &&
      (lookup === null || projectId === target?.id) &&
      (scope !== "area" ||
        (target !== null && areaKeyApplies(scopeKey, target, frame.area, request.cwd))),
  );
  const candidates = [
    ...new Map([...ordinaryCandidates, ...criticalCandidates].map((e) => [e.id, e])).values(),
  ]
    .filter((e) => !e.sensitive)
    .filter((e) => request.only === undefined || request.only.includes(e.type))
    .filter((e) => lookup === null || e.projectId === target?.id)
    .filter(
      (e) =>
        e.scope !== "area" || (target !== null && areaApplies(e, target, frame.area, request.cwd)),
    );
  // Feedback is read once per pack and never written here. An entry whose harmful marks are
  // still waiting for review is left out of the pack; it stays readable through get_entry.
  const standing = standingFor(db, candidates, now);
  const before = effectiveFor(db, candidates, standing, now);
  const suppressed: string[] = [];
  const trackOf = skillTracks(db);
  const unconfirmedOf = unconfirmedTracker(db);
  const compare = comparing(trackOf, unconfirmedOf);
  // Ids of entries trusted too little to offer: traced, never listed as omitted for size.
  const floored: string[] = [];
  const offered = candidates
    .map((e) => score(e, taskSet, now, standing.get(e.id) ?? null, before.get(e.id)))
    .filter((s): s is Scored => s !== null)
    .filter((s) => {
      if (s.standing?.suppressed !== true) return true;
      suppressed.push(s.entry.id);
      return false;
    })
    .sort(compare);
  const view: EligibleView = {
    target,
    lookup: lookup !== null,
    only: request.only,
    area: frame.area,
    cwd: request.cwd,
  };
  const eligible = eligibleFor(view);
  // The other side of a dispute is read by scope alone: the type asked for does not hide it.
  const eligibleSide = eligibleFor({ ...view, only: undefined });
  /** The other side of a dispute, when it may be offered here. */
  const sideOf = (id: string): EntryRecord | null => {
    const e = getEntry(db, id);
    if (e === null || e.state !== "active" || e.sensitive) return null;
    if (!eligibleSide(e.scope, e.scopeKey, e.projectId, e.type)) return null;
    return standingFor(db, [e], now).get(e.id)?.suppressed === true ? null : e;
  };
  const disputes = openDisputesOf(
    db,
    offered.map((s) => s.entry.id),
  );
  const alreadyOffered = new Set(offered.map((s) => s.entry.id));
  const counterparts: EntryRecord[] = [];
  for (const id of new Set(disputes.flatMap((d) => [d.a, d.b]))) {
    if (alreadyOffered.has(id)) continue;
    const found = sideOf(id);
    if (found !== null) counterparts.push(found);
  }
  const moveStamp = (from: number, to: number): void => {
    if (from === stamp) stamp = to;
  };
  // Drives and folders that are not there: said once, whatever depended on them.
  const missing = new Set<string>();
  const variantsNow = cachedLinks(db);
  // What matches is checked before it is judged, critical rules first: a check can restore a
  // fact that had faded. The check's own audit rows are not a change the caller needs to hear of.
  const checks = verifyOnUse(
    db,
    [
      ...[
        ...offered.filter((s) => s.entry.critical),
        ...offered.filter((s) => !s.entry.critical),
      ].map((s) => s.entry),
      ...counterparts,
    ],
    moveStamp,
    (base) => {
      if (mayNameFolder(db, base, current?.id ?? null)) missing.add(base);
    },
  );
  // What a check just ruled against is gone; the side it upheld takes its place.
  for (const { winner, loser } of settleByChecks(db, disputes, checks, moveStamp, variantsNow)) {
    const index = offered.findIndex((s) => s.entry.id === loser);
    const [gone] = index < 0 ? [] : offered.splice(index, 1);
    const kept = counterparts.find((e) => e.id === winner);
    if (gone === undefined || kept === undefined) continue;
    const state = standingFor(db, [kept], now).get(kept.id) ?? null;
    offered.push({ ...gone, entry: kept, standing: state, replaces: loser });
  }
  const after = effectiveFor(
    db,
    offered.map((s) => s.entry),
    standing,
    now,
    checks,
  );
  const judged = offered.map((s) => ({
    ...s,
    ...trustOf(s.entry, s.standing, after.get(s.entry.id), now, checks.get(s.entry.id)),
  }));
  const matched = judged
    .filter((s) => {
      if (!belowFloor(s)) return true;
      floored.push(s.entry.id);
      return false;
    })
    .sort(compare);

  /** Up to three entries a known role reads about, when the task and the role cover a phrase. */
  function forRole(taken: readonly Scored[]): Scored[] {
    const role = knownRole(request.role);
    if (role === null || target === null) return [];
    const wider = new Set([...taskSet, ...tokenize(roleWords(role).join(" "))]);
    const known = new Set([...taken.map((s) => s.entry.id), ...suppressed, ...floored]);
    const pool = [
      ...entriesOfScope(db, "project", target.id),
      ...entriesOfScope(db, "domain").filter((e) => target.domains.includes(e.scopeKey)),
    ].filter(
      (e) =>
        e.state === "active" &&
        !e.critical &&
        !e.sensitive &&
        e.variantOf === null &&
        !known.has(e.id) &&
        eligible(e.scope, e.scopeKey, e.projectId, e.type),
    );
    const states = standingFor(db, pool, now);
    const effective = effectiveFor(db, pool, states, now);
    const disputed = new Set(
      openDisputesOf(
        db,
        pool.map((e) => e.id),
      ).flatMap((d) => [d.a, d.b]),
    );
    return pool
      .filter((e) => states.get(e.id)?.suppressed !== true && !disputed.has(e.id))
      .flatMap((e) => {
        const s = score(e, wider, now, states.get(e.id) ?? null, effective.get(e.id));
        return s === null || !s.strong || belowFloor(s) ? [] : [{ ...s, role }];
      })
      .sort(compare)
      .slice(0, ROLE_ENTRIES);
  }

  // A single shared word is weak evidence. When something matches properly, weak matches are
  // noise and are dropped, except critical constraints, which are kept to be safe. When nothing
  // matches properly, a few weak matches are offered as anchors and the task is "related".
  const anySolid = matched.some((s) => s.solid);
  const scored = anySolid
    ? matched.filter((s) => s.solid || (s.entry.critical && s.topical))
    : [
        ...matched.filter((s) => s.topical && s.entry.critical),
        ...matched.filter((s) => s.topical && !s.entry.critical).slice(0, TUNING.maxAnchors),
      ];

  // Trusted too little to be offered, a match still leads to its relatives: a critical rule is
  // never lost because the entry that names it has faded.
  const anyMatchSolid = judged.some((s) => s.solid);
  const faded = judged.filter((s) => belowFloor(s) && (anyMatchSolid ? s.solid : s.topical));

  // Expand a matched variant family only after checking every member's governance and scope.
  const queue = [...scored, ...faded];
  const seen = new Set(queue.map((s) => s.entry.id));
  const visited = new Set<string>();
  let variantTraversalIncomplete = false;
  let relatedCount = 0;
  // Followed as they stand now: a replacement has the links of what it replaced.
  const variants = variantsNow();
  let hasRelationship = queue.some((s) => variants.parents(s.entry.id).size > 0);
  while (queue.length > 0) {
    const match = queue.shift();
    if (match === undefined || visited.has(match.entry.id)) continue;
    visited.add(match.entry.id);
    let neighbors = 0;
    for (const e of relatedEntries(db, match.entry.id, variants, eligible)) {
      hasRelationship = true;
      if (++neighbors > 128) {
        variantTraversalIncomplete = true;
        break;
      }
      if (seen.has(e.id) || e.sensitive || !eligible(e.scope, e.scopeKey, e.projectId, e.type))
        continue;
      const states = standingFor(db, [e], now);
      const state = states.get(e.id) ?? null;
      if (state?.suppressed === true) continue;
      if (relatedCount >= 128) {
        variantTraversalIncomplete = true;
        break;
      }
      seen.add(e.id);
      relatedCount += 1;
      const trust = trustOf(e, state, effectiveFor(db, [e], states, now).get(e.id), now);
      const related = { ...match, entry: e, relatedTo: match.entry.id, ...trust };
      // Left out of the pack below the floor, but still a step towards its own relatives.
      queue.push(related);
      if (belowFloor(related)) floored.push(e.id);
      else scored.push(related);
    }
    if (variantTraversalIncomplete) break;
  }

  // Of each family of variants, the ones that fit this task are offered and the rest named.
  const found = [...scored];
  const direct = new Set(found.filter((s) => s.relatedTo === undefined).map((s) => s.entry.id));
  const kept = new Set<string>();
  const otherVariants = new Map<string, readonly string[]>();
  // Left out in favour of a variant: traced, never listed as omitted for size.
  const passedOver: string[] = [];
  for (const family of families(found, (entry) => variants.parents(entry.id))) {
    const { keep, others } = chooseVariants(family, taskSet, direct);
    for (const s of keep) kept.add(s.entry.id);
    passedOver.push(...others);
    const first = keep.find((s) => s.entry.critical) ?? keep[0];
    if (first !== undefined && others.length > 0) otherVariants.set(first.entry.id, others);
  }
  scored.splice(0, scored.length, ...found.filter((s) => kept.has(s.entry.id)));

  // A disputed entry brings its other side, whatever the other side's own standing: a pair is
  // read together or not at all.
  const links: Dispute[] = [];
  const unreadable = new Set<string>();
  const inPack = new Map(scored.map((s) => [s.entry.id, s]));
  let frontier = [...inPack.keys()];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const d of openDisputesOf(db, frontier)) {
      if (links.some((known) => known.id === d.id)) continue;
      const here = inPack.get(d.a) ?? inPack.get(d.b);
      if (here === undefined) continue;
      const otherId = here.entry.id === d.a ? d.b : d.a;
      if (!inPack.has(otherId)) {
        const other = sideOf(otherId);
        if (other === null) {
          unreadable.add(here.entry.id);
          continue;
        }
        const states = standingFor(db, [other], now);
        const state = states.get(other.id) ?? null;
        const effective = effectiveFor(db, [other], states, now, checks).get(other.id);
        const added: Scored = judged.find((s) => s.entry.id === otherId) ?? {
          ...here,
          entry: other,
          ...trustOf(other, state, effective, now, checks.get(other.id)),
        };
        const brought: Scored = { ...added, disputeOf: here.entry.id };
        inPack.set(otherId, brought);
        scored.push(brought);
        next.push(otherId);
      }
      links.push(d);
    }
    frontier = next;
  }
  for (const list of [floored, passedOver]) {
    list.splice(0, list.length, ...list.filter((id) => !inPack.has(id)));
  }
  for (const [id, others] of otherVariants) {
    const left = others.filter((other) => !inPack.has(other));
    if (left.length === 0) otherVariants.delete(id);
    else otherVariants.set(id, left);
  }
  const groupOf = disputeGroups(scored, links);
  /** Critical itself, or placed with something critical: handled as critical either way. */
  const heldCritical = (id: string): boolean =>
    groupOf.get(id)?.some((member) => member.entry.critical) === true;

  // Critical constraints go first so they are the last thing a tight budget can squeeze out.
  const ordered = [
    ...scored.filter((s) => s.entry.critical),
    ...scored.filter((s) => !s.entry.critical),
  ];
  // A role's own entries come after everything the task matched, inside the same limits. They
  // are no part of what the task matched, so they change neither the class nor the scope.
  ordered.push(...forRole(ordered));
  const instanceCard: PackEntry[] = [];
  const subjectKit: PackEntry[] = [];
  const overflowCritical: string[] = [];
  const rejected: string[] = [];
  /** A decision still waiting for its date is offered with the one in force until then. */
  const datedFrom = (entry: EntryRecord): Pick<PackEntry, "takesEffect"> => {
    if (entry.type !== "decision") return {};
    const date = pendingFrom(db, entry.id, now);
    if (date === null) return {};
    const earlier = predecessorsOf(db, entry.id).find(({ id }) => {
      const found = getEntry(db, id);
      if (found === null || found.sensitive) return false;
      return eligible(found.scope, found.scopeKey, found.projectId, found.type);
    });
    return { takesEffect: { date: date.slice(0, 10), until: earlier?.id ?? null } };
  };
  // An entry in doubt comes with the version it replaced, if that one may be read here.
  const offer = (s: Scored): PackEntry => {
    const others = otherVariants.get(s.entry.id);
    const sides = links.flatMap((d) =>
      d.a === s.entry.id ? [d.b] : d.b === s.entry.id ? [d.a] : [],
    );
    const unconfirmed = unconfirmedOf(s.entry);
    const packed: PackEntry = {
      ...toPackEntry(s),
      // A pack never shows an entry nobody confirmed as critical.
      ...(unconfirmed ? { unconfirmed: true as const, critical: false } : {}),
      ...summaryOf(trackOf(s.entry)),
      ...datedFrom(s.entry),
      ...(others === undefined ? {} : { otherVariants: others }),
      ...(sides.length === 0 ? {} : { disputedWith: sides }),
      ...(unreadable.has(s.entry.id) ? { disputedUnreadable: true } : {}),
    };
    if (packed.flagged !== true && packed.check !== "failed") return packed;
    for (const earlier of predecessorsOf(db, s.entry.id)) {
      const found = getEntry(db, earlier.id);
      if (found === null || found.sensitive) continue;
      if (!eligible(found.scope, found.scopeKey, found.projectId, found.type)) continue;
      return { ...packed, fallback: earlier };
    }
    return packed;
  };
  let ordinaryPlaced = 0;
  const handled = new Set<string>();
  for (const s of ordered) {
    if (handled.has(s.entry.id)) continue;
    const group = groupOf.get(s.entry.id) ?? [s];
    const ids = group.map((member) => member.entry.id);
    for (const id of ids) handled.add(id);
    const critical = heldCritical(s.entry.id);
    const full =
      instanceCard.length + subjectKit.length + group.length > request.limits.maxEntries ||
      (!critical && ordinaryPlaced + group.length > request.limits.maxOrdinaryEntries);
    if (full) {
      (critical ? overflowCritical : rejected).push(...ids);
      continue;
    }
    if (!critical) ordinaryPlaced += group.length;
    for (const member of group) {
      (member.entry.scope === "instance" ? instanceCard : subjectKit).push(offer(member));
    }
  }

  const artifacts: ArtifactPointer[] =
    target === null
      ? []
      : findArtifacts(db, target, taskTokens, request.limits.maxArtifactPointers, request.task);

  // A status or progress question always gets where the project stands. `target` is the
  // session's own project, or one named in an allowed lookup: never any other.
  let position =
    target !== null && request.only === undefined && wantedRoles(request.task).includes("status")
      ? projectPosition(db, target)
      : null;

  // Working memory: what other sessions are doing, what earlier stretches recorded, and recent
  // topics. All of it is scoped like knowledge and none of it is trusted knowledge.
  const own = request.sessionId ?? null;
  const sessionDelta = matchingSessions(
    db,
    target,
    taskTokens,
    own,
    request.limits.maxSessionItems,
  );
  const sessionRecords = matchingRecords(db, target, taskTokens, request.limits.maxRecordPointers, {
    recent: wantedRoles(request.task).includes("status"),
  });
  const recentActivity = matchingActivity(
    db,
    target?.id ?? null,
    taskTokens,
    own,
    request.limits.maxActivityNotes,
  );

  // Only in the project the session is in: another project's queue is not this task's business.
  const hosted =
    request.hostCwd === undefined || projectForPath(db, request.hostCwd)?.id === current?.id;
  const handoffs =
    hosted && current !== null && lookup === null && request.only === undefined
      ? handoffsToShow(db, current.id, request.limits.maxHandoffs)
      : [];

  // The board is of the session's own project too, and no part of what the task matched.
  const notices =
    current !== null && lookup === null && request.only === undefined
      ? noticesFor(
          db,
          current,
          [...taskSet],
          request.ownSessionIds ?? [request.sessionId ?? ""],
          request.limits.maxNotices,
        )
      : [];

  const exclude = new Set([current?.id ?? "", target?.id ?? ""]);
  const mentionedProjects = lookup === null ? mentioned(db, request.task, exclude) : [];
  // Read before the list is trimmed for size.
  const namesProject = mentionedProjects.length > 0;

  // Classification: what is covered by matched phrases, and what is left over.
  const covered = new Set<string>();
  for (const s of found) for (const t of s.covered) covered.add(t);
  if (lookup !== null || mentionedProjects.length > 0) {
    const named = [target, ...mentionedProjects.map((m) => getProject(db, m.id))];
    for (const p of named) {
      if (p === null) continue;
      for (const name of [p.id, p.name, ...p.aliases])
        for (const t of tokenize(name)) covered.add(t);
    }
  }
  const topic = [...new Set(taskTokens)];
  const unresolved = topic.filter((t) => !covered.has(t));
  const anyStrong = found.some((s) => s.strong);
  let matchClass: MatchClass;
  if (anyStrong) {
    // Two cheap signs that the task departs from the known pattern: most of it is uncovered,
    // or the user words it as an exception ("but only", "also", "instead", "already").
    const mostlyUncovered =
      unresolved.length >= TUNING.deltaMinWords &&
      unresolved.length / Math.max(1, topic.length) > TUNING.deltaShare;
    const statedException = words(request.task).some((w) => DEVIATION_WORDS.has(w));
    const isDelta = unresolved.length > 0 && (mostlyUncovered || statedException);
    matchClass = isDelta ? "known-with-delta" : "known";
  } else if (found.length > 0) {
    matchClass = "related-but-novel";
  } else if (artifacts.length > 0 || mentionedProjects.length > 0 || position !== null) {
    // Session records and activity notes are unverified, so they never raise the class.
    matchClass = "known";
  } else {
    matchClass = "novel";
  }

  const shownUnresolved = unresolved
    .slice(0, TUNING.maxUnresolved)
    .map((t) => t.slice(0, TUNING.maxWordLength));
  const build = (estimatedTokens: number): ContextPack => {
    const overflow = overflowCritical.length > 0;
    const hasAnything =
      instanceCard.length +
        subjectKit.length +
        artifacts.length +
        mentionedProjects.length +
        sessionDelta.length +
        sessionRecords.length +
        recentActivity.length +
        handoffs.length +
        notices.length >
        0 ||
      position !== null ||
      overflow;
    return {
      kind: "context-pack",
      version: 1,
      notice:
        [
          variantTraversalIncomplete
            ? "Variant relationship scan incomplete; inspect related entries before acting."
            : "",
          overflow
            ? `${String(overflowCritical.length)} critical constraint(s) apply but did not fit the size limit, and a result may list only some of their ids. If any are not listed, call continue_context until it is complete. Read each id with get_entry before acting.`
            : "",
        ]
          .filter(Boolean)
          .join(" ") || (hasAnything ? null : NOTHING_KNOWN),
      ...(missing.size === 0 ? {} : { missing: [...missing] }),
      // The notice is part of the rendered text measured below, so the budget left for
      // knowledge is the limit minus the notice.
      ...capabilityOf(request),
      instanceCard: [...instanceCard],
      projectCard: card(current, request.cwd),
      subjectKit: [...subjectKit],
      sessionDelta: [...sessionDelta],
      artifacts: [...artifacts],
      position,
      sessionRecords: [...sessionRecords],
      recentActivity: [...recentActivity],
      ...(handoffs.length === 0 ? {} : { handoffs: [...handoffs] }),
      ...(notices.length === 0 ? {} : { notices: [...notices] }),
      resolution: {
        taskFrame: frame,
        matchClass,
        revisionWatermark: stamp,
        omitted: rejected.length,
        expansionHandle: rejected.length > 0 ? `entries:${rejected.slice(0, 20).join(",")}` : null,
        estimatedTokens,
        limits: request.limits,
        overflow,
        overflowCritical: [...overflowCritical],
        variantTraversalIncomplete,
        variantScanPerformed: hasRelationship,
        unresolved: shownUnresolved,
        ...(namesProject ? { namesProject: true as const } : {}),
      },
      mentionedProjects: [...mentionedProjects],
      lookup,
      denied: null,
    };
  };

  // The limit is enforced on the text a host would actually inject, not on an estimate of the
  // parts. While it is too long, the least important thing goes: directory cards, then document
  // pointers, then ordinary entries, then the project's position, and last of all critical
  // constraints, which are named.
  // An entry goes with everything it is disputed with. Returns the ids that left.
  const dropLast = (list: PackEntry[], critical: boolean): string[] | undefined => {
    const victim = list.findLast((e) => heldCritical(e.id) === critical);
    if (victim === undefined) return undefined;
    const ids = groupOf.get(victim.id)?.map((member) => member.entry.id) ?? [victim.id];
    for (const from of [subjectKit, instanceCard]) {
      from.splice(0, from.length, ...from.filter((e) => !ids.includes(e.id)));
    }
    return ids;
  };
  let pack = build(0);
  for (;;) {
    const size = estimateTokens(renderPack(pack));
    if (size <= request.limits.maxTokens) {
      pack = build(size);
      break;
    }
    if (mentionedProjects.pop() !== undefined) {
      // dropped a directory card
    } else if (recentActivity.pop() !== undefined) {
      // dropped a recent-activity note
    } else if (notices.pop() !== undefined) {
      // dropped a finding from the notice board
    } else if (sessionDelta.pop() !== undefined) {
      // dropped another session's checkpoint
    } else if (sessionRecords.pop() !== undefined) {
      // dropped a session record pointer
    } else if (artifacts.pop() !== undefined) {
      // dropped a document pointer
    } else {
      const ordinary = dropLast(subjectKit, false) ?? dropLast(instanceCard, false);
      if (ordinary !== undefined) rejected.push(...ordinary);
      else if (handoffs.pop() !== undefined) {
        // The queue can still be read, and it never displaces a critical constraint.
      } else if (position !== null) {
        // The position never displaces a critical constraint.
        position = null;
      } else if (missing.size > 0) {
        // Nor does the word that a folder is gone.
        missing.clear();
      } else {
        const critical = dropLast(subjectKit, true) ?? dropLast(instanceCard, true);
        if (critical !== undefined) overflowCritical.push(...critical);
        else {
          // Nothing left to drop: only the framing and the names of what overflowed remain.
          pack = build(size);
          break;
        }
      }
    }
    pack = build(0);
  }

  // Another project's rules do not bind this session: a lookup of one carries no reminders.
  if (lookup === null) pack = withReminders(db, view, pack);

  if (request.passOnHandoffs === true) {
    try {
      markSeen(db, pack.handoffs ?? []);
    } catch {
      // A busy store: it is shown again next time.
    }
  }

  if (request.trace !== false) {
    const row = addTraceBestEffort(db, {
      projectId: current?.id ?? null,
      lookupProjectId: lookup?.id ?? null,
      sessionId: own,
      taskText: request.task,
      matchClass,
      selected: [...pack.instanceCard, ...pack.subjectKit].map((e) => e.id),
      rejected: [...rejected, ...overflowCritical, ...suppressed, ...floored, ...passedOver],
      tokens: pack.resolution.estimatedTokens,
      overflow: pack.resolution.overflow,
    });
    const trace = boundTrace(db);
    if (row !== null && trace !== null) {
      briefly(db, () => {
        const reminded = (pack.criticalReminders ?? []).map((r) => r.id);
        traceEvent(db, trace, "retrieval", String(row), reminded.length === 0 ? {} : { reminded });
      });
    }
  }
  return pack;
}
