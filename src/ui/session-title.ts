import type { BrainDb } from "../storage/db.js";

/** The hosts the UI names, in the order the tree shows them. */
export const HOSTS: readonly (readonly [string, string])[] = [
  ["claude-code", "Claude Code"],
  ["codex", "Codex"],
  ["opencode", "OpenCode"],
  ["antigravity", "Antigravity"],
  ["mcp", "MCP"],
];

export const hostLabel = (host: string): string => HOSTS.find(([id]) => id === host)?.[1] ?? host;

/**
 * The title of the newest saved record of each session. The store keeps no title for a session, so
 * this is the one place that says what a session is called. Pass an id to read just that session.
 * Read-only.
 */
export function newestRecordTitles(db: BrainDb, sessionId?: string): ReadonlyMap<string, string> {
  const rows = db.sqlite
    .prepare(
      `SELECT r.session_id AS session_id, r.title AS title FROM session_record r
       WHERE r.seq = (SELECT MAX(seq) FROM session_record WHERE session_id = r.session_id)
       ${sessionId === undefined ? "" : "AND r.session_id = ?"}`,
    )
    .all(...(sessionId === undefined ? [] : [sessionId]));
  const titles = new Map<string, string>();
  for (const r of rows) {
    if (typeof r["session_id"] === "string" && typeof r["title"] === "string") {
      titles.set(r["session_id"], r["title"]);
    }
  }
  return titles;
}

/** A session's title: its newest record's title, else its host and the day it started. */
export function sessionTitle(
  session: { readonly host: string; readonly startedAt: string },
  newest: string | undefined,
): string {
  if (newest !== undefined && newest.trim() !== "") return newest;
  return `${hostLabel(session.host)} session, ${session.startedAt.slice(0, 10)}`;
}
