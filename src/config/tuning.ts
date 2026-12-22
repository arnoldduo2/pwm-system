/**
 * Every tuned number in one place, so retrieval and the learning layer read the same values
 * without importing each other. Changed only together with a benchmark case that shows why.
 */
export const TUNING = {
  /** A phrase counts as partly matched when at least this share of its topic words is in the task. */
  partialCoverage: 0.5,
  /** With a full match, the task is "known with delta" when more than this share of it is uncovered. */
  deltaShare: 0.5,
  /** ...and at least this many topic words are uncovered. */
  deltaMinWords: 3,
  /** A drifting fact is stale when nothing has confirmed it for more than this many days. */
  driftDays: 45,
  /** A non-critical entry below this effective confidence is left out of packs and the index. */
  packFloor: 2,
  /** An agent's report step lowers confidence no further than this. Age is subtracted afterwards. */
  contradictFloor: 2,
  /** How many `verify` paths one retrieval checks at most. */
  maxChecks: 16,
  /** How long one run of checks spends looking at paths, well inside the 10 s prompt hook. */
  checkBudgetMs: 1000,
  /** How long one sweep of faded entries goes on archiving; the rest waits for the next. */
  sweepBudgetMs: 3000,
  /** Fixed allowance for the pack's own framing lines. */
  baseTokens: 40,
  /** An artifact is offered when at least this many topic words of the task name it. */
  artifactMinWords: 2,
  /** How many weak matches to offer as anchors when nothing matches properly. */
  maxAnchors: 3,
  /** How many uncovered words of the task are listed, and how long each may be. */
  maxUnresolved: 12,
  maxWordLength: 40,
  /** How much of the task text and of a project purpose is echoed back. */
  maxEchoChars: 240,
  maxPurposeChars: 160,
  /** How many omitted critical ids a tool result lists; the continuation covers all of them. */
  maxOverflowIds: 20,
  /**
   * Reminder lines for critical rules in scope that the task did not match (owner, 2026-12-22):
   * how much of a rule's text one shows, and what all of them may cost together, heading included.
   */
  reminderChars: 100,
  reminderTokens: 300,

  // --- Learning (Phase 3). Provisional: see the design note of 2026-11-20, section C4. ---
  /** The weight of a feedback event halves every this many days. */
  feedbackHalfLifeDays: 90,
  /** Base weight of one mark, by who made it. */
  markWeight: { agent: 1, owner: 2, "review-agent": 1 },
  /** Multiplier of a harmful mark, by severity 1 to 5. */
  harmSeverityWeight: [1, 2, 4, 6, 10],
  establishedHelpful: 2,
  provenHelpful: 6,
  provenMaxHarmShare: 0.1,
  flaggedMinHarm: 4,
  flaggedHarmShare: 0.4,
  harmSessionsToSuppress: 3,
  suppressSeverity: 5,
  /** Same direction and at least this word overlap: a restatement, counted as a helpful mark. */
  dedupSure: 0.95,
  /** Same direction and at least this overlap: probably a restatement; a reviewer decides. */
  dedupOverlap: 0.85,
  /** Opposite direction and at least this overlap: a conflict for the owner. */
  conflictOverlap: 0.75,
  /** At least this overlap: named to the owner as similar, nothing more. */
  similarHint: 0.6,
  /** Overlap is only considered when at least this many words are shared. */
  dedupMinShared: 3,
  /**
   * A sure restatement also needs at least this share of its ordered word pairs in common, so
   * "npm instead of pnpm" is never taken for "pnpm instead of npm". A clause moved to the front
   * ("In this repository, use pnpm...") changes one or two pairs and still counts.
   */
  dedupOrder: 0.5,

  // --- Skill records (wave 3). Provisional. ---
  /** Fewer runs than this say nothing about a skill. */
  skillMinRuns: 3,
  /** At least this share of successes: proven. */
  skillProven: 0.8,
  /** Under this share of successes: poor. */
  skillPoor: 0.5,
  /** Only this many of the latest runs are judged. */
  skillWindow: 20,

  // --- Learning from work (wave 4). The first three are owner answers of 2026-12-08. ---
  /** New unconfirmed facts one session may write. */
  learnNewPerSession: 5,
  /** New unconfirmed facts all sessions of the project together may write in a day. */
  learnNewPerDay: 20,
  /** Confirmations of existing entries one session may make. */
  learnBumpPerSession: 20,
  /** An unconfirmed entry never passes this confidence; only the owner moves it to 5. */
  learnMaxConfidence: 3,
  /** The weekly review reminder shows when the last review is older than this. */
  weeklyNudgeDays: 7,
  /** Shell commands are kept this long. */
  shellRetentionDays: 30,
  /** Lines in the shell digest shown to the agent. */
  shellDigestLines: 8,
  /** Most bytes of the spool read in one step. */
  shellSpoolMaxBytes: 1_048_576,
  /** Most decisions in one batch. */
  batchMax: 15,

  // --- The router (wave 5b). Changed through the eval gate. ---
  /** A task with more uncovered words than this is never reflex. */
  routeReflexMaxUncovered: 0,
  /**
   * The advice line. Off (owner answers of 2026-12-16): routes are recorded and agents see
   * nothing. Turning it on is a commit through the gate, with the owner's yes.
   */
  routeShown: false as boolean,
} as const;
