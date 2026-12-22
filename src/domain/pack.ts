import type { PackLimits } from "../config/limits.js";
import type { CommandRule, Handoff } from "./action.js";
import type { SkillSummary } from "./skill.js";

/** How well the store knows the task. See the design, section 5.2. */
export type MatchClass = "known" | "known-with-delta" | "related-but-novel" | "novel";

export type ScopeRung = "instance" | "domain" | "project" | "area";

/** Structured reading of the task. A field the resolver cannot determine stays "unknown". */
export interface TaskFrame {
  readonly goal: string;
  readonly object: string;
  readonly area: string;
  readonly role: string;
  readonly text: string;
}

export interface ProjectCard {
  readonly registered: boolean;
  readonly id: string | null;
  readonly name: string | null;
  readonly root: string | null;
  readonly cwd: string;
  readonly purpose?: string;
  readonly domains?: readonly string[];
}

/** One finding on the notice board. */
export interface Notice {
  readonly proposalId: number;
  readonly type: "fact" | "decision" | "procedure" | "constraint" | "skill";
  readonly text: string;
  readonly host: string;
  readonly when: string;
  /** Checked by someone else with evidence. Still not approved. */
  readonly verified: boolean;
  /** The entry it was found to disagree with. */
  readonly contradicts: string | null;
}

/** How much care a task gets (wave 5b). Advice from stored matches: a lane grants nothing. */
export type Lane = "reflex" | "routine" | "full";

/** Why a lane was chosen, or raised. Fixed words only: no id and no text from a task or entry. */
export type RouteReason =
  | "proven-skill"
  | "strong-match"
  | "no-strong-match"
  | "novel"
  | "related-but-novel"
  | "lookup"
  | "refused"
  | "critical-overflow"
  | "variants-incomplete"
  | "tool-failed"
  | "rule-unexpected";

export interface PackEntry {
  readonly trust?: "approved-knowledge";
  readonly expansion?: { readonly tool: "get_entry"; readonly id: string };
  readonly revision?: number;
  readonly id: string;
  readonly type: "fact" | "decision" | "procedure" | "constraint" | "skill";
  readonly scope: ScopeRung;
  readonly text: string;
  readonly critical: boolean;
  /** Why it was selected, in plain words. */
  readonly why: string;
  /** Set when the task itself held every word of one of its phrases. */
  readonly strong?: true;
  /** The project it belongs to, when it is project knowledge. */
  readonly projectId?: string | null;
  /** Set when the fact should be checked before it is relied on. */
  readonly verify?: string | null;
  /** A decision accepted for a later date, and the one to follow until then. */
  readonly takesEffect?: { readonly date: string; readonly until: string | null };
  /** How a skill's recent uses went, once it has been used. */
  readonly record?: SkillSummary;
  /** The command rule of a constraint that has one. */
  readonly action?: CommandRule;
  /** True when a drifting fact has gone unconfirmed long enough to lose confidence. */
  readonly stale?: boolean;
  /**
   * "passed": checked just now. "failed": the last check of this version found nothing.
   * "recheck": something it rests on has changed.
   */
  readonly check?: "passed" | "failed" | "recheck";
  /** The version this one replaced, offered when this one is reported harmful or fails a check. */
  readonly fallback?: { readonly id: string; readonly reason: string };
  /** Variants for other situations that were left out. Read one with get_entry. */
  readonly otherVariants?: readonly string[];
  /** Entries that disagree with this one, in an open dispute. They are offered beside it. */
  readonly disputedWith?: readonly string[];
  /** Set when a side of an open dispute cannot be read here. It is not named. */
  readonly disputedUnreadable?: boolean;
  /** Track record from feedback. Left out for a candidate, the ordinary case. */
  readonly maturity?: "established" | "proven" | "flagged";
  /** True when it has been reported harmful and that is not settled yet. */
  readonly flagged?: boolean;
  /** Written by the session-end learning pass and not yet confirmed by the owner. */
  readonly unconfirmed?: true;
}

/**
 * One short line for a critical rule that applies here by scope and that the task did not match.
 * A pointer, not a match: it changes neither the match class nor what was selected.
 */
export interface CriticalReminder {
  readonly trust?: "approved-knowledge";
  readonly expansion?: { readonly tool: "get_entry"; readonly id: string };
  readonly id: string;
  /** The start of the rule, on one line. */
  readonly text: string;
  /** Set when `text` is not the whole rule. */
  readonly clipped?: true;
  readonly projectId: string | null;
  /** A decision accepted for a later date: the date. */
  readonly takesEffect?: string;
  readonly disputed?: true;
  readonly flagged?: true;
}

/** One line of the memory index: task phrases and the entries they point at. */
export interface IndexLine {
  readonly triggers: readonly string[];
  readonly ids: readonly string[];
  /** Every entry on the line is unconfirmed (the line shows "?" before its first phrase). */
  readonly unconfirmed?: true;
}

/** One page of the memory index. It holds pointers only. */
export interface MemoryIndex {
  readonly page: number;
  readonly pages: number;
  readonly lines: readonly IndexLine[];
  /** Entries that are not on page 1. */
  readonly demoted: number;
  /** How many of those are critical. */
  readonly criticalDemoted: number;
}

/** What another session on the same project is doing, from its latest checkpoint. */
export interface SessionItem {
  readonly trust?: "unverified-working-note";
  readonly expansion?: { readonly tool: "get_session"; readonly id: string };
  readonly sessionId: string;
  readonly status: string;
  readonly summary: string;
  readonly host?: string;
  readonly area?: string | null;
  readonly when?: string;
}

/** A pointer to the saved record of one stretch of a session. The body is read on request. */
export interface RecordPointer {
  readonly trust?: "unverified-episode";
  readonly expansion?: { readonly tool: "get_session"; readonly id: string };
  readonly id: string;
  readonly sessionId: string;
  readonly title: string;
  readonly span: string | null;
  readonly status: string;
  readonly when: string;
  readonly projectId: string | null;
}

/** A recent topic from another session that the task may be following up on. Unverified. */
export interface ActivityItem {
  readonly trust?: "unverified-working-note";
  readonly provenance?: { readonly tool: "get_session"; readonly id: string };
  readonly id: number;
  readonly topic: string;
  readonly asked: string;
  readonly resultPointer: string | null;
  readonly host: string;
  readonly when: string;
  readonly sessionId: string;
}

export interface ArtifactPointer {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly phase: string | null;
  /** Where to read it: the live file, or the archived copy when the original is gone. */
  readonly path: string;
  readonly status?: string;
  readonly projectId?: string;
  /** For a project's memory file (stage 5.3): its role, what it holds now, and when it changed. */
  readonly role?: string;
  readonly summary?: string;
  readonly changedAt?: string | null;
}

/** A directory card for a project the task mentions. A private project shows its name only. */
export interface ProjectPointer {
  readonly id: string;
  readonly name: string;
  readonly root: string | null;
  readonly purpose: string | null;
  readonly private: boolean;
}

export interface Resolution {
  /**
   * The task names another project: those words count as covered, so the router may not choose
   * reflex. Kept when the directory card is trimmed for size. Read in process only (`publicPack`).
   */
  readonly namesProject?: true;
  readonly variantTraversalIncomplete?: boolean;
  readonly variantScanPerformed?: boolean;
  readonly taskFrame: TaskFrame;
  readonly matchClass: MatchClass;
  readonly revisionWatermark: number;
  readonly omitted: number;
  readonly expansionHandle: string | null;
  /** Opaque handle for continuing a bounded critical-result page, when available. */
  readonly continuationHandle?: string | null;
  readonly estimatedTokens: number;
  readonly limits: PackLimits;
  readonly overflow: boolean;
  /** Critical constraints that apply but did not fit. Named so they are never silently lost. */
  readonly overflowCritical?: readonly string[];
  /** How many did not fit. Set where a model reads the result and the list above is cut. */
  readonly overflowCriticalCount?: number;
  /** Critical rules in scope that the task did not match and that got no reminder line. */
  readonly omittedReminders?: readonly string[];
  /** How many got none. Set where a model reads the result and the list above is cut. */
  readonly omittedRemindersCount?: number;
  /** Parts of the task that nothing in the store covers. */
  readonly unresolved?: readonly string[];
}

/**
 * Where a project stands (owner decision 2026-11-29): task counts in fixed status words from its
 * tasks.json. No text from any file. Data, never knowledge.
 */
export interface ProjectPosition {
  /** The counted task list, when it is a tracked document; null when none was counted. */
  readonly artifactId: string | null;
  readonly changedAt: string | null;
  /** Numbers and fixed words only. */
  readonly text: string;
}

/** The bounded answer to "what should this agent know before starting this task?". */
export interface ContextPack {
  readonly kind: "context-pack";
  readonly version: 1;
  /** Explains an empty or refused pack; null when the pack speaks for itself. */
  readonly notice: string | null;
  /**
   * "reduced" when the host that asked misses part of the lifecycle (no automatic context, no
   * plan capture, ...). Additive: the pack version stays 1.
   */
  readonly capability: "full" | "reduced";
  /** One line naming what the host misses, shown inside the labelled block. Null when full. */
  readonly capabilityNotice: string | null;
  /** Drives or project folders that a check needed and did not find. */
  readonly missing?: readonly string[];
  readonly instanceCard: readonly PackEntry[];
  readonly projectCard: ProjectCard;
  readonly subjectKit: readonly PackEntry[];
  /** Critical rules in scope that did not match the task, one short line each. */
  readonly criticalReminders?: readonly CriticalReminder[];
  readonly sessionDelta: readonly SessionItem[];
  readonly artifacts: readonly ArtifactPointer[];
  /** Set for a status or progress question, when the project's memory files say anything. */
  readonly position?: ProjectPosition | null;
  /** Saved records of earlier session stretches that are about this task. Pointers only. */
  readonly sessionRecords?: readonly RecordPointer[];
  /** Recent topics from other sessions. Working memory, never trusted knowledge. */
  readonly recentActivity?: readonly ActivityItem[];
  /** Commands waiting for the owner to run, and ones just done, in the session's own project. */
  readonly handoffs?: readonly Handoff[];
  /** Findings other sessions have queued here. Not approved knowledge. */
  readonly notices?: readonly Notice[];
  readonly resolution: Resolution;
  /** Other projects the task names, as directory cards (never their knowledge). */
  readonly mentionedProjects?: readonly ProjectPointer[];
  /** The other project this pack was explicitly asked about, if any. */
  readonly lookup?: ProjectPointer | null;
  /** Set when an explicit lookup was refused; the pack then carries no knowledge. */
  readonly denied?: string | null;
}

export function packHasContent(pack: ContextPack): boolean {
  return (
    pack.instanceCard.length > 0 ||
    pack.subjectKit.length > 0 ||
    (pack.criticalReminders?.length ?? 0) > 0 ||
    (pack.resolution.omittedReminders?.length ?? 0) > 0 ||
    pack.sessionDelta.length > 0 ||
    pack.artifacts.length > 0 ||
    (pack.position ?? null) !== null ||
    (pack.sessionRecords?.length ?? 0) > 0 ||
    (pack.recentActivity?.length ?? 0) > 0 ||
    (pack.handoffs?.length ?? 0) > 0 ||
    (pack.notices?.length ?? 0) > 0 ||
    (pack.missing?.length ?? 0) > 0 ||
    (pack.mentionedProjects?.length ?? 0) > 0 ||
    (pack.resolution.overflowCritical?.length ?? 0) > 0 ||
    pack.resolution.variantTraversalIncomplete === true
  );
}

/**
 * The pack as it leaves the process (MCP, CLI). What only the router reads is left out: routes are
 * recorded and agents see nothing of them (owner, 2026-12-16).
 */
export function publicPack(pack: ContextPack): ContextPack {
  const bare = (entry: PackEntry): PackEntry => {
    const copy: { -readonly [K in keyof PackEntry]: PackEntry[K] } = { ...entry };
    delete copy.strong;
    return copy;
  };
  const resolution: { -readonly [K in keyof Resolution]: Resolution[K] } = { ...pack.resolution };
  delete resolution.namesProject;
  return {
    ...pack,
    resolution,
    instanceCard: pack.instanceCard.map(bare),
    subjectKit: pack.subjectKit.map(bare),
  };
}
