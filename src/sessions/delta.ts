import type { ProjectRecord } from "../domain/entry.js";
import type { ActivityItem, RecordPointer, SessionItem } from "../domain/pack.js";
import type { BrainDb } from "../storage/db.js";
import { tokenize, topicTokens } from "../text/tokens.js";
import {
  latestCheckpoint,
  listSessions,
  recentActivity,
  recordSearchText,
  recordsOfProject,
} from "./ledger.js";

/** Tuned only against tests/fixtures/benchmark. */
export const SESSION_TUNING = {
  /** Another session is relevant when its latest checkpoint shares this many topic words. */
  sessionMinWords: 2,
  /** A session record is offered when this many topic words of the task appear in it. */
  recordMinWords: 2,
  /** An activity note is offered when at least this share of its topic is in the task. */
  activityCoverage: 0.5,
  /** How many past records of a project are considered. */
  recordWindow: 200,
} as const;

function shared(task: ReadonlySet<string>, text: string): number {
  return new Set(tokenize(text).filter((t) => task.has(t))).size;
}

function topicSet(taskTokens: readonly string[]): Set<string> {
  return new Set(topicTokens([...taskTokens]));
}

/**
 * Other sessions on the same project whose latest checkpoint is about the same thing.
 * Never the asking session itself, never an expired session, never another project's.
 */
export function matchingSessions(
  db: BrainDb,
  project: ProjectRecord | null,
  taskTokens: readonly string[],
  ownSessionId: string | null,
  limit: number,
): SessionItem[] {
  if (project === null || limit <= 0) return [];
  const topic = topicSet(taskTokens);
  const scored: { item: SessionItem; score: number; at: string }[] = [];
  for (const session of listSessions(db, project.id, 50)) {
    if (session.id === ownSessionId) continue;
    const checkpoint = latestCheckpoint(db, session.id);
    if (checkpoint === null) continue;
    const score = shared(topic, `${checkpoint.summary} ${checkpoint.area}`);
    if (score < SESSION_TUNING.sessionMinWords) continue;
    scored.push({
      score,
      at: checkpoint.createdAt,
      item: {
        trust: "unverified-working-note",
        expansion: { tool: "get_session", id: session.id },
        sessionId: session.id,
        status: `${session.state}, ${checkpoint.kind}`,
        summary: checkpoint.summary,
        host: session.host,
        area: checkpoint.area === "" ? null : checkpoint.area,
        when: checkpoint.createdAt,
      },
    });
  }
  return scored
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.at.localeCompare(a.at) ||
        a.item.sessionId.localeCompare(b.item.sessionId),
    )
    .slice(0, limit)
    .map((s) => s.item);
}

/** Other sessions on the project, live or in the last day, for the note shown at session start. */
export function otherLiveSessions(
  db: BrainDb,
  project: ProjectRecord | null,
  ownSessionId: string | null,
  limit: number,
): SessionItem[] {
  if (project === null) return [];
  const items: SessionItem[] = [];
  for (const session of listSessions(db, project.id, 50)) {
    if (session.id === ownSessionId) continue;
    const checkpoint = latestCheckpoint(db, session.id);
    if (checkpoint === null) continue;
    items.push({
      trust: "unverified-working-note",
      expansion: { tool: "get_session", id: session.id },
      sessionId: session.id,
      status: `${session.state}, ${checkpoint.kind}`,
      summary: checkpoint.summary,
      host: session.host,
      area: checkpoint.area === "" ? null : checkpoint.area,
      when: checkpoint.createdAt,
    });
    if (items.length >= limit) break;
  }
  return items;
}

function numbers(text: string): number[] {
  return (text.match(/\d+/g) ?? []).map(Number);
}

/** Whether a span such as "P0 to P1" or "Phase 2" covers the phase a task asks about. */
function spanCovers(span: string, asked: number): boolean {
  const found = numbers(span);
  const first = found[0];
  const last = found.at(-1);
  if (first === undefined || last === undefined) return false;
  return asked >= Math.min(first, last) && asked <= Math.max(first, last);
}

/** The phase number a task asks about ("phase 1"), if it names one. */
export function askedPhase(taskTokens: readonly string[]): number | null {
  const at = taskTokens.indexOf("phas");
  const next = at < 0 ? undefined : taskTokens[at + 1];
  return next !== undefined && /^\d+$/.test(next) ? Number(next) : null;
}

/** Pointers to the session records of a project that are about the task. Bodies are not read. */
export function matchingRecords(
  db: BrainDb,
  project: ProjectRecord | null,
  taskTokens: readonly string[],
  limit: number,
  options: { recent?: boolean } = {},
): RecordPointer[] {
  if (limit <= 0) return [];
  // A question about where the project stands: the latest records, observed or written.
  if (options.recent === true) {
    return recordsOfProject(db, project?.id ?? null, SESSION_TUNING.recordWindow)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .slice(0, limit)
      .map((record) => ({
        trust: "unverified-episode" as const,
        expansion: { tool: "get_session" as const, id: record.id },
        id: record.id,
        sessionId: record.sessionId,
        title: record.title,
        span: record.span === "" ? null : record.span,
        status: record.status,
        when: record.createdAt,
        projectId: record.projectId,
      }));
  }
  const topic = topicSet(taskTokens);
  const asked = askedPhase(taskTokens);
  const scored = recordsOfProject(db, project?.id ?? null, SESSION_TUNING.recordWindow)
    .map((record) => {
      const search = recordSearchText(db, record.id);
      const inTitle = shared(topic, search.title);
      const titleTokens = new Set(tokenize(search.title));
      const inText = new Set(
        tokenize(search.text).filter((t) => topic.has(t) && !titleTokens.has(t)),
      ).size;
      const phase = asked !== null && spanCovers(record.span, asked) ? 1 : 0;
      return { record, phase, inTitle, total: inTitle + inText };
    })
    .filter((x) => x.total >= SESSION_TUNING.recordMinWords)
    .sort(
      (a, b) =>
        b.phase - a.phase ||
        b.total - a.total ||
        b.inTitle - a.inTitle ||
        b.record.createdAt.localeCompare(a.record.createdAt) ||
        a.record.id.localeCompare(b.record.id),
    );
  return scored.slice(0, limit).map(({ record }) => ({
    trust: "unverified-episode" as const,
    expansion: { tool: "get_session" as const, id: record.id },
    id: record.id,
    sessionId: record.sessionId,
    title: record.title,
    span: record.span === "" ? null : record.span,
    status: record.status,
    when: record.createdAt,
    projectId: record.projectId,
  }));
}

/**
 * Recent topics from other sessions that the task appears to follow up on. Notes made outside
 * any project are visible everywhere; a project's notes only inside that project.
 */
export function matchingActivity(
  db: BrainDb,
  projectId: string | null,
  taskTokens: readonly string[],
  ownSessionId: string | null,
  limit: number,
): ActivityItem[] {
  if (limit <= 0) return [];
  const task = new Set(taskTokens);
  const scored: { item: ActivityItem; coverage: number; hits: number }[] = [];
  const seen = new Set<string>();
  for (const note of recentActivity(db, projectId)) {
    if (note.sessionId === ownSessionId) continue;
    const topic = topicTokens([...new Set(tokenize(note.topic))]);
    if (topic.length === 0) continue;
    const hits = topic.filter((t) => task.has(t)).length;
    const coverage = hits / topic.length;
    if (hits === 0 || coverage < SESSION_TUNING.activityCoverage) continue;
    const key = note.topic.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    scored.push({
      hits,
      coverage,
      item: {
        trust: "unverified-working-note",
        provenance: { tool: "get_session", id: note.sessionId },
        id: note.id,
        topic: note.topic,
        asked: note.asked,
        resultPointer: note.resultPointer === "" ? null : note.resultPointer,
        host: note.host,
        when: note.createdAt,
        sessionId: note.sessionId,
      },
    });
  }
  return scored
    .sort((a, b) => b.hits - a.hits || b.coverage - a.coverage || b.item.id - a.item.id)
    .slice(0, limit)
    .map((s) => s.item);
}
