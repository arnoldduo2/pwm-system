/**
 * The host-neutral contract every adapter is measured against (design, section 6).
 * An adapter advertises what its host can really do; a missing capability is reported,
 * never simulated.
 */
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

/** A = tools plus an instructions snippet only. B = context arrives without the agent asking. */
export type CapabilityLevel = "A" | "B";

export function capabilityLevel(capabilities: HostCapabilities): CapabilityLevel {
  return capabilities.taskStartInjection ? "B" : "A";
}

/** What an adapter does with a lifecycle event: the text to hand back to the host, if any. */
export interface HostAdapter {
  readonly hostId: string;
  readonly capabilities: HostCapabilities;
  /** Must never throw and must never block the session. */
  handle(event: string, rawInput: string): string;
}
