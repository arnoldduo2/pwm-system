/** Shared shapes of wave 3: what a command does, and how much care it needs. */
import * as z from "zod/v4";
import { line } from "../sessions/validate.js";
import type { Lane } from "./pack.js";

/** 0 reads, 1 changes something the host already shows or asks about, 2 is asked about here. */
export type Tier = 0 | 1 | 2;

export type Danger = "delete" | "publish" | "send" | "pay" | "system-install";

export interface Ranked {
  readonly tier: Tier;
  readonly dangers: readonly Danger[];
}

export const RULE_ACTIONS = ["hand-off", "ask-first", "never"] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];

/** A command as a rule names it: a program and its subcommands. Words only, no shell syntax. */
const RuleCommand = line(60, "A command").refine(
  (value) => /^[A-Za-z0-9_.+-]+( [A-Za-z0-9_.+-]+)*$/.test(value),
  "a command is plain words (a program and its subcommand), without shell syntax",
);

/**
 * What a constraint asks when a command it names is about to run. `hand-off`: the owner runs it.
 * `ask-first`: ask before running it. `never`: never run it automatically.
 */
export const CommandRule = z.object({
  action: z.enum(RULE_ACTIONS),
  commands: z.array(RuleCommand).min(1).max(12),
  instead: line(300, "instead").optional(),
});
export type CommandRule = z.output<typeof CommandRule>;

/** A command rule that a command line touches. */
export interface RuleMatch {
  /** The entry id, or "p<n>" for a rule still waiting for approval. */
  readonly ref: string;
  readonly action: RuleAction;
  readonly text: string;
  readonly instead: string | null;
  /** False: nobody has approved it. It is only ever mentioned. */
  readonly confirmed: boolean;
  /** It asks, and has been questioned or trusted less: it keeps asking until the owner decides. */
  readonly underReview?: boolean;
}

/** A rule that has the owner asked before the command runs, or never lets it run unasked. */
export const gates = (rule: CommandRule | null | undefined): boolean =>
  rule !== null && rule !== undefined && rule.action !== "hand-off";

/** A rule that makes the owner be asked, as long as someone approved it. */
export const asks = (rule: Pick<RuleMatch, "action" | "confirmed">): boolean =>
  rule.confirmed && rule.action !== "hand-off";

/** What is known about a command or tool call that is about to run. */
export interface ActionCheck {
  readonly tier: Tier;
  readonly dangers: readonly Danger[];
  readonly rules: readonly RuleMatch[];
  /** False: the store was not read, so rules may exist that are not listed. */
  readonly storeRead: boolean;
  /** Set when the configured store cannot be found: no rule was read and nothing can be queued. */
  readonly storeMissing?: true;
  /** The part of the command that matters, safe to show: one line, never a credential. */
  readonly subject: string;
  /** The lane the task was just handed up to. Set only while the advice line is on. */
  readonly raised?: Lane;
}

export const HANDOFF_STATES = ["open", "parked", "done", "cancelled"] as const;
export type HandoffState = (typeof HANDOFF_STATES)[number];

/** A command waiting for the owner to run it. */
export interface Handoff {
  readonly id: number;
  readonly projectId: string | null;
  readonly sessionId: string | null;
  readonly host: string;
  readonly command: string;
  readonly reason: string;
  readonly entryId: string | null;
  readonly state: HandoffState;
  /** For a done one: whether the command worked. */
  readonly worked: boolean | null;
  readonly note: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const MAX_HANDOFF_COMMAND = 2000;
/** Open and parked together, per project. */
export const MAX_OPEN_HANDOFFS = 20;

export const ACTION_WORDS: Readonly<Record<RuleAction, string>> = {
  "hand-off": "hand off",
  "ask-first": "ask first",
  never: "never automatically",
};
