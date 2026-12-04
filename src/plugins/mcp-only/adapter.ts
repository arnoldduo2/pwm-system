import {
  capabilitiesOf,
  type CapabilityAdvertisement,
  type Delivery,
  type HostAdapter,
  type LifecycleEvent,
} from "../contract/host-adapter.js";

/**
 * A host that runs no code of ours: everything arrives only when the agent calls a tool
 * (register_session, get_context, report_checkpoint), and the rest is not available.
 */
export const MCP_ONLY_EVENTS: Readonly<Record<LifecycleEvent, Delivery>> = {
  "session-start": "tool",
  "task-start": "tool",
  "context-refresh": "none",
  checkpoint: "tool",
  "artifact-written": "none",
  "approval-prompt": "none",
  "tool-check": "tool",
  "tool-result": "none",
  "subagent-start": "none",
  "task-end": "none",
  "session-close": "none",
  command: "none",
};

export function mcpOnlyAdvertisement(hostId: string): CapabilityAdvertisement {
  return { hostId, events: MCP_ONLY_EVENTS };
}

/**
 * The adapter for a host with no hooks. It exists so the contract harness and `brain hosts`
 * treat every host the same way; it has nothing to handle, so it always returns "".
 */
export function createMcpOnlyAdapter(hostId: string): HostAdapter {
  const advertisement = mcpOnlyAdvertisement(hostId);
  return {
    hostId,
    advertisement,
    capabilities: capabilitiesOf(advertisement),
    hookNames: {},
    handle(): string {
      return "";
    },
  };
}
