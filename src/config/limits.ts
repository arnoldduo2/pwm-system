/** Hard limits for one context pack. Changed only together with the benchmark fixtures. */
export interface PackLimits {
  readonly maxTokens: number;
  readonly maxEntries: number;
  readonly maxSessionItems: number;
  readonly maxArtifactPointers: number;
}

export const DEFAULT_LIMITS: PackLimits = {
  maxTokens: 1500,
  maxEntries: 8,
  maxSessionItems: 3,
  maxArtifactPointers: 2,
};

/** Setting this env var to "1" stops hooks and retrieval; the store is left untouched. */
export const DISABLE_ENV = "PROJECT_BRAIN_DISABLED";
export const STORE_ENV = "PROJECT_BRAIN_HOME";
export const VERSION = "0.1.0";
