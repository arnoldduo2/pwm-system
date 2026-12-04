/**
 * The host-neutral contract every adapter is measured against (design, section 6; Phase 4
 * interfaces note, section A).
 *
 * Lifecycle events, with the Claude Code source today:
 * - `session-start` (SessionStart): a session begins or resumes.
 * - `task-start` (UserPromptSubmit): the user hands the agent a task; context is added here.
 * - `context-refresh` (SessionStart with source "compact"): the conversation was compacted.
 * - `checkpoint` (the report_checkpoint tool; no hook): where the session has got to.
 * - `artifact-written` (PostToolUse on Write, Edit, ExitPlanMode): a plan or document was written.
 * - `approval-prompt` (PreToolUse on the approval tools): the host shows a decision to a person.
 * - `task-end` (Stop): the agent has finished replying; it may be asked once to submit knowledge.
 * - `session-close` (SessionEnd): the session ends.
 * - `tool-check` (PreToolUse on shell commands and risky tools): rules are shown and the user
 *   is asked before an action that is hard to take back. Elsewhere: the check_action tool.
 * - `tool-result` (PostToolUse): a tool has run.
 * - `subagent-start` (SubagentStart): the host starts a subagent.
 * - `command` (plugin commands): prompt files that call tools.
 *
 * Each adapter advertises, per event, how it is delivered: `hook` (the host runs our code),
 * `tool` (only if the agent calls a tool) or `none`. The advertisement is the single source of
 * truth; `HostCapabilities` is derived from it. Fallback rule: a capability is delivered by the
 * host or reported missing, never simulated (no transcript polling, no disk scans). The
 * Stop-time transcript peek reads only on a host-delivered event, as the session watcher does: it
 * is not polling. A pack served where something is missing says so in one line (see
 * `reducedNotice`).
 */
export const LIFECYCLE_EVENTS = [
  "session-start",
  "task-start",
  "context-refresh",
  "checkpoint",
  "artifact-written",
  "approval-prompt",
  "tool-check",
  "tool-result",
  "subagent-start",
  "task-end",
  "session-close",
  "command",
] as const;
export type LifecycleEvent = (typeof LIFECYCLE_EVENTS)[number];

/** hook: the host runs our code. tool: only if the agent calls a tool. none: not available. */
export type Delivery = "hook" | "tool" | "none";

export interface CapabilityAdvertisement {
  readonly hostId: string;
  readonly events: Readonly<Record<LifecycleEvent, Delivery>>;
}

export type MissingCapability =
  | "automatic-context"
  | "artifact-capture"
  | "session-tracking"
  | "compaction-notice"
  | "action-check";

export interface HostCapabilities {
  /** Can run code when a session starts. */
  readonly sessionStart: boolean;
  /** Can add context before the model plans each task. */
  readonly taskStartInjection: boolean;
  /** Can report structured checkpoints during and at the end of a session. */
  readonly checkpoints: boolean;
  /** Can see which plan and artifact files the session wrote. */
  readonly artifactCapture: boolean;
  /** Offers user commands or skills. */
  readonly commands: boolean;
}

/** The capability booleans, derived from the advertisement so there is one place to be honest. */
export function capabilitiesOf(ad: CapabilityAdvertisement): HostCapabilities {
  return {
    sessionStart: ad.events["session-start"] === "hook",
    taskStartInjection: ad.events["task-start"] === "hook",
    checkpoints: ad.events.checkpoint !== "none",
    artifactCapture: ad.events["artifact-written"] === "hook",
    commands: ad.events.command !== "none",
  };
}

/** What a host misses, in a fixed order. Empty when every capability is delivered by a hook. */
export function missingCapabilities(ad: CapabilityAdvertisement): readonly MissingCapability[] {
  const missing: MissingCapability[] = [];
  if (ad.events["task-start"] !== "hook") missing.push("automatic-context");
  if (ad.events["artifact-written"] !== "hook") missing.push("artifact-capture");
  if (ad.events["session-start"] !== "hook" || ad.events["session-close"] !== "hook") {
    missing.push("session-tracking");
  }
  if (ad.events["context-refresh"] !== "hook") missing.push("compaction-notice");
  if (ad.events["tool-check"] !== "hook") missing.push("action-check");
  return missing;
}

/** The words for each missing capability. `brain hosts`, install and packs use the same ones. */
export const MISSING_WORDS: Readonly<Record<MissingCapability, string>> = {
  "automatic-context": "no automatic context",
  "artifact-capture": "no plan capture",
  "session-tracking": "no session tracking",
  "compaction-notice": "no compaction notice",
  "action-check": "no pre-tool check",
};

/** The longest a host name may be inside the notice, so the line stays short. */
const NAME_MAX = 28;
/** The notice stays shorter than this. */
const NOTICE_MAX = 200;

/**
 * The one line a reduced pack carries: which host, what it misses and what the agent should do
 * instead. Fixed words only, apart from the host name from the registry. Under 200 characters.
 */
export function reducedNotice(
  hostName: string | null,
  missing: readonly MissingCapability[],
): string {
  const name = hostName === null ? "this host" : hostName.slice(0, NAME_MAX);
  const gaps =
    missing.length === 0
      ? "some capabilities missing"
      : missing.map((m) => MISSING_WORDS[m]).join(", ");
  const todo =
    missing.length === 0 || missing.includes("automatic-context")
      ? "Call register_session once, then get_context at each task start."
      : "Context is still added at each task start.";
  const notice = `Reduced capability on ${name}: ${gaps}. ${todo}`;
  // A long host name with everything missing: the shorter wording keeps the line under 200.
  return notice.length < NOTICE_MAX
    ? notice
    : `Reduced capability on ${name}: ${gaps}. Call register_session; get_context per task.`;
}

/** Which channel a request came through, so the service can say whether the pack is reduced. */
export interface Channel {
  /** The registry id of the host, or "unknown". */
  readonly host: string;
  readonly via: "hook" | "tool" | "cli";
}

/** A = tools plus an instructions snippet only. B = context arrives without the agent asking. */
export type CapabilityLevel = "A" | "B";

export function capabilityLevel(capabilities: HostCapabilities): CapabilityLevel {
  return capabilities.taskStartInjection ? "B" : "A";
}

/** What an adapter does with a lifecycle event: the text to hand back to the host, if any. */
export interface HostAdapter {
  readonly hostId: string;
  readonly advertisement: CapabilityAdvertisement;
  /** Always `capabilitiesOf(advertisement)`. */
  readonly capabilities: HostCapabilities;
  /** The host's own name for each event it delivers by hook. */
  readonly hookNames: Readonly<Partial<Record<LifecycleEvent, string>>>;
  /** Must never throw and must never block the session. Labelled data or host JSON only. */
  handle(hostEvent: string, rawInput: string): string;
}
