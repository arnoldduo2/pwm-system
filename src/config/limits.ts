/** Hard limits for one context pack. Changed only together with the benchmark fixtures. */
export interface PackLimits {
  readonly maxTokens: number;
  readonly maxEntries: number;
  readonly maxSessionItems: number;
  readonly maxArtifactPointers: number;
  readonly maxRecordPointers: number;
  readonly maxActivityNotes: number;
}

export const DEFAULT_LIMITS: PackLimits = {
  maxTokens: 1500,
  maxEntries: 8,
  maxSessionItems: 3,
  maxArtifactPointers: 2,
  maxRecordPointers: 2,
  maxActivityNotes: 2,
};

/**
 * After this many prompts without a saved session record, the agent is reminded to save one.
 * An owner decision (2026-11-19). Zero turns the reminder off.
 */
export const DEFAULT_NUDGE_PROMPTS = 10;
export const NUDGE_ENV = "PROJECT_BRAIN_NUDGE_PROMPTS";

/** Setting this env var to "1" stops hooks and retrieval; the store is left untouched. */
export const DISABLE_ENV = "PROJECT_BRAIN_DISABLED";
export const STORE_ENV = "PROJECT_BRAIN_HOME";
export const VERSION = "0.1.0";
