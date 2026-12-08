/** Hard limits for one context pack. Changed only together with the benchmark fixtures. */
export interface PackLimits {
  readonly maxTokens: number;
  readonly maxEntries: number;
  /** How many of those entries may be other than critical constraints. */
  readonly maxOrdinaryEntries: number;
  readonly maxSessionItems: number;
  readonly maxArtifactPointers: number;
  readonly maxRecordPointers: number;
  readonly maxActivityNotes: number;
  /** Commands waiting for the owner, or just done by them. */
  readonly maxHandoffs: number;
  /** Findings of other sessions, still waiting for the owner. */
  readonly maxNotices: number;
}

export const DEFAULT_LIMITS: PackLimits = {
  maxTokens: 1500,
  maxEntries: 8,
  maxOrdinaryEntries: 5,
  maxSessionItems: 3,
  maxArtifactPointers: 2,
  maxRecordPointers: 2,
  maxActivityNotes: 2,
  maxHandoffs: 3,
  maxNotices: 3,
};

/**
 * After this many prompts without a saved session record, the agent is reminded to save one.
 * An owner decision (2026-11-19). Zero turns the reminder off.
 */
export const DEFAULT_NUDGE_PROMPTS = 10;
export const NUDGE_ENV = "PROJECT_BRAIN_NUDGE_PROMPTS";

/** `off`, `0` or `false` (any case) turns off only the end-of-task capture ask. */
export const CAPTURE_ENV = "PROJECT_BRAIN_CAPTURE";

/** The longest hint from the owner's own words that the capture ask carries, in characters. */
export const HINT_MAX = 160;

/** One day. Daily caps count what a session wrote in the last `DAY_MS`. */
/** One page of the memory index: what is injected at session start, or one answer of get_index. */
export const INDEX_MAX_LINES = 100;
export const INDEX_MAX_TOKENS = 1200;
/** The class card of a project, as text. */
export const CARD_MAX_TOKENS = 600;

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Setting this env var to "1" stops hooks and retrieval; the store is left untouched. */
export const DISABLE_ENV = "PROJECT_BRAIN_DISABLED";
export const STORE_ENV = "PROJECT_BRAIN_HOME";
export const VERSION = "0.1.0-alpha.2";

/** How long one hook may keep taking readings, well inside the host's 10 s hook timeout. */
export const DRAIN_MS = 4000;
/**
 * The same at session end: Claude Code gives all SessionEnd hooks about 1.5 s together, and a
 * plugin hook's timeout does not raise that.
 */
export const SESSION_END_DRAIN_MS = 700;
