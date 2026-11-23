/**
 * A project's memory files (Phase 5, stage 5.3): the shapes shared by the store code and the
 * transports. Nothing here reads files or the store.
 */

export const MEMORY_ROLES = [
  "rules",
  "status",
  "tasks",
  "plan",
  "decisions",
  "flags",
  "spec",
  "reference",
] as const;
export type MemoryRole = (typeof MEMORY_ROLES)[number];
export type FileRole = MemoryRole | "skipped";

export interface MemoryFileRow {
  readonly projectId: string;
  readonly path: string;
  readonly role: FileRole;
  readonly reason: string;
  readonly override: "include" | "exclude" | null;
  readonly summary: string;
  readonly artifactId: string | null;
  readonly changedAt: string | null;
  readonly checkedAt: string;
  readonly missing: boolean;
}

export interface RefreshResult {
  readonly project: string;
  readonly candidates: number;
  readonly memory: Readonly<Record<string, number>>;
  readonly skipped: number;
  /** Files read this time because they were new or changed. */
  readonly read: number;
  /** Files whose content changed (a new version was kept). */
  readonly changed: number;
  readonly archived: number;
  /** False when the time budget ran out; the next refresh carries on. */
  readonly complete: boolean;
}
