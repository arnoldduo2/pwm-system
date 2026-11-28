/**
 * The lifecycle events OpenCode delivers: the one list the installed plugin sends and the brain's
 * adapter accepts. Imports nothing, because it is bundled into the plugin.
 */
export const OPENCODE_EVENTS = [
  "session-start",
  "task-start",
  "context-refresh",
  "artifact-written",
  "task-end",
  "session-close",
] as const;

export type OpenCodeEvent = (typeof OPENCODE_EVENTS)[number];
