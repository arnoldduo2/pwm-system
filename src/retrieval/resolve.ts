import type { PackLimits } from "../config/limits.js";
import { TUNING } from "../config/tuning.js";
import type { EntryRecord, EntryType, ProjectRecord } from "../domain/entry.js";
import type {
  ArtifactPointer,
  ContextPack,
  MatchClass,
  PackEntry,
  ProjectCard,
  ProjectPointer,
  TaskFrame,
} from "../domain/pack.js";
import { isStale, standingFor, type Standing } from "../learning/standing.js";
import type { BrainDb } from "../storage/db.js";
import {
  addTraceBestEffort,
  artifactSearchText,
  findProjects,
  getProject,
  isInside,
  listArtifacts,
  normalisePath,
  projectForPath,
  searchEntries,
  watermark,
} from "../storage/store.js";
import { isActionWord, tokenize, topicTokens, words } from "../text/tokens.js";
import { renderPack } from "../render/pack-text.js";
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
  /** The stored confidence. Time does not change it. */
  readonly confidence: number;
  /** A drifting fact that nothing has confirmed within `driftDays`. */
  readonly stale: boolean;
  /** Track record, as a four-step tiebreak between otherwise equal matches. */
  readonly tier: Standing["tier"];
  readonly standing: Standing | null;
}

const RUNG_ORDER = { area: 0, project: 1, domain: 2, instance: 3 } as const;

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
    confidence: entry.confidence,
    stale: isStale(entry, standing ?? { lastConfirmed: entry.lastConfirmed }, now),
    tier: standing?.tier ?? 0,
    standing,
  };
}

/**
 * Match strength and the scope rung come first. Track record (`tier`) only separates matches
 * that are otherwise equal, so a proven entry never outranks a better match.
 */
function compare(a: Scored, b: Scored): number {
  return (
    Number(b.strong) - Number(a.strong) ||
    RUNG_ORDER[a.entry.scope] - RUNG_ORDER[b.entry.scope] ||
    b.coverage - a.coverage ||
    b.textOverlap - a.textOverlap ||
    b.tier - a.tier ||
    b.confidence - a.confidence ||
    b.entry.lastConfirmed.localeCompare(a.entry.lastConfirmed) ||
    a.entry.id.localeCompare(b.entry.id)
  );
}

function areaApplies(
  entry: EntryRecord,
  project: ProjectRecord,
  area: string,
  cwd: string,
): boolean {
  const relative = entry.scopeKey.slice(entry.scopeKey.indexOf(":") + 1);
  const asked = area === "unknown" ? null : area.replaceAll("\\", "/").replace(/^\.?\//, "");
  if (asked !== null) {
    const a = asked.toLowerCase();
    const r = relative.toLowerCase();
    if (a === r || a.startsWith(`${r}/`) || r.startsWith(`${a}/`) || a.endsWith(`/${r}`))
      return true;
  }
  return project.roots.some((root) => isInside(cwd, `${root}/${relative}`));
}

function toPackEntry(s: Scored): PackEntry {
  const how = s.strong ? "matches" : "partly matches";
  return {
    id: s.entry.id,
    type: s.entry.type,
    scope: s.entry.scope,
    text: s.entry.text,
    critical: s.entry.critical,
    why: `${how} "${s.matchedPhrase.slice(0, 80)}"`,
    projectId: s.entry.projectId,
    verify: s.entry.verify,
    stale: s.stale,
    // A candidate is the ordinary case and is not spelled out.
    ...(s.standing === null || s.standing.maturity === "candidate"
      ? {}
      : { maturity: s.standing.maturity }),
    ...(s.standing?.flagged === true ? { flagged: true } : {}),
  };
}

/** The task frame, with the echoed task text kept short however long the prompt was. */
function boundedFrame(request: ResolveRequest): TaskFrame {
  const frame = buildTaskFrame(request);
  return { ...frame, text: frame.text.slice(0, TUNING.maxEchoChars) };
}

function findArtifacts(
  db: BrainDb,
  project: ProjectRecord,
  task: readonly string[],
  limit: number,
): ArtifactPointer[] {
  const topic = new Set(topicTokens([...task]));
  const asked = askedPhase(task);
  const scored = listArtifacts(db, project.id)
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
  return scored.slice(0, limit).map(({ artifact }) => ({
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

export const NOTHING_KNOWN = "Project Brain holds nothing that matches this task. Work normally.";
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

  const candidates = searchEntries(db, request.task, { project: target })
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
  const suppressed: string[] = [];
  const matched = candidates
    .map((e) => score(e, taskSet, now, standing.get(e.id) ?? null))
    .filter((s): s is Scored => s !== null)
    .filter((s) => {
      if (s.standing?.suppressed !== true) return true;
      suppressed.push(s.entry.id);
      return false;
    })
    .sort(compare);

  // A single shared word is weak evidence. When something matches properly, weak matches are
  // noise and are dropped, except critical constraints, which are kept to be safe. When nothing
  // matches properly, a few weak matches are offered as anchors and the task is "related".
  const anySolid = matched.some((s) => s.solid);
  const scored = anySolid
    ? matched.filter((s) => s.solid || (s.entry.critical && s.topical))
    : matched.filter((s) => s.topical).slice(0, TUNING.maxAnchors);

  // Critical constraints go first so they are the last thing a tight budget can squeeze out.
  const ordered = [
    ...scored.filter((s) => s.entry.critical),
    ...scored.filter((s) => !s.entry.critical),
  ];
  const instanceCard: PackEntry[] = [];
  const subjectKit: PackEntry[] = [];
  const overflowCritical: string[] = [];
  const rejected: string[] = [];
  for (const s of ordered) {
    if (instanceCard.length + subjectKit.length >= request.limits.maxEntries) {
      (s.entry.critical ? overflowCritical : rejected).push(s.entry.id);
      continue;
    }
    (s.entry.scope === "instance" ? instanceCard : subjectKit).push(toPackEntry(s));
  }

  const artifacts: ArtifactPointer[] =
    target === null
      ? []
      : findArtifacts(db, target, taskTokens, request.limits.maxArtifactPointers);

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
  const sessionRecords = matchingRecords(db, target, taskTokens, request.limits.maxRecordPointers);
  const recentActivity = matchingActivity(
    db,
    target?.id ?? null,
    taskTokens,
    own,
    request.limits.maxActivityNotes,
  );

  const exclude = new Set([current?.id ?? "", target?.id ?? ""]);
  const mentionedProjects = lookup === null ? mentioned(db, request.task, exclude) : [];

  // Classification: what is covered by matched phrases, and what is left over.
  const covered = new Set<string>();
  for (const s of scored) for (const t of s.covered) covered.add(t);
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
  const anyStrong = scored.some((s) => s.strong);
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
  } else if (scored.length > 0) {
    matchClass = "related-but-novel";
  } else if (artifacts.length > 0 || mentionedProjects.length > 0) {
    // Session records and activity notes are unverified, so they never raise the class.
    matchClass = "known";
  } else {
    matchClass = "novel";
  }

  const shownUnresolved = unresolved
    .slice(0, TUNING.maxUnresolved)
    .map((t) => t.slice(0, TUNING.maxWordLength));
  const stamp = watermark(db);
  const build = (estimatedTokens: number): ContextPack => {
    const overflow = overflowCritical.length > 0;
    const hasAnything =
      instanceCard.length +
        subjectKit.length +
        artifacts.length +
        mentionedProjects.length +
        sessionDelta.length +
        sessionRecords.length +
        recentActivity.length >
        0 || overflow;
    return {
      kind: "context-pack",
      version: 1,
      notice: overflow
        ? `${String(overflowCritical.length)} critical constraint(s) apply but did not fit the size limit. Read them with get_entry before acting.`
        : hasAnything
          ? null
          : NOTHING_KNOWN,
      // The notice is part of the rendered text measured below, so the budget left for
      // knowledge is the limit minus the notice.
      ...capabilityOf(request),
      instanceCard: [...instanceCard],
      projectCard: card(current, request.cwd),
      subjectKit: [...subjectKit],
      sessionDelta: [...sessionDelta],
      artifacts: [...artifacts],
      sessionRecords: [...sessionRecords],
      recentActivity: [...recentActivity],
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
        unresolved: shownUnresolved,
      },
      mentionedProjects: [...mentionedProjects],
      lookup,
      denied: null,
    };
  };

  // The limit is enforced on the text a host would actually inject, not on an estimate of the
  // parts. While it is too long, the least important thing goes: directory cards, then document
  // pointers, then ordinary entries, and last of all critical constraints, which are named.
  const dropLast = (list: PackEntry[], critical: boolean): PackEntry | undefined => {
    const index = list.findLastIndex((e) => e.critical === critical);
    return index < 0 ? undefined : list.splice(index, 1)[0];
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
    } else if (sessionDelta.pop() !== undefined) {
      // dropped another session's checkpoint
    } else if (sessionRecords.pop() !== undefined) {
      // dropped a session record pointer
    } else if (artifacts.pop() !== undefined) {
      // dropped a document pointer
    } else {
      const ordinary = dropLast(subjectKit, false) ?? dropLast(instanceCard, false);
      const critical =
        ordinary === undefined
          ? (dropLast(subjectKit, true) ?? dropLast(instanceCard, true))
          : undefined;
      if (ordinary !== undefined) rejected.push(ordinary.id);
      else if (critical !== undefined) overflowCritical.push(critical.id);
      else {
        // Nothing left to drop: only the framing and the names of what overflowed remain.
        pack = build(size);
        break;
      }
    }
    pack = build(0);
  }

  if (request.trace !== false) {
    addTraceBestEffort(db, {
      projectId: current?.id ?? null,
      lookupProjectId: lookup?.id ?? null,
      sessionId: own,
      taskText: request.task,
      matchClass,
      selected: [...pack.instanceCard, ...pack.subjectKit].map((e) => e.id),
      rejected: [...rejected, ...overflowCritical, ...suppressed],
      tokens: pack.resolution.estimatedTokens,
      overflow: pack.resolution.overflow,
    });
  }
  return pack;
}
