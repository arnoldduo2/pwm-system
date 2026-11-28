import type { BrainService } from "../../service/brain-service.js";
import {
  capabilitiesOf,
  type CapabilityAdvertisement,
  type HostAdapter,
  type LifecycleEvent,
} from "../contract/host-adapter.js";
import { parseHookInput, type HookResult } from "../contract/hook-input.js";
import { handleLifecycle } from "../lifecycle.js";

export const OPENCODE_EVENTS = [
  "session.created",
  "prompt",
  "tool.execute.after",
  "permission.evaluate",
  "session.idle",
  "session.deleted",
] as const;

const HOST = "opencode";

/**
 * OpenCode advertises every lifecycle event as a hook except `checkpoint` and `command`, which
 * are delivered only when the agent calls a tool. `task-end` is a hook carried under OpenCode's
 * own name `session.idle`.
 */
export const OPENCODE_ADVERTISEMENT: CapabilityAdvertisement = {
  hostId: HOST,
  events: {
    "session-start": "hook",
    "task-start": "hook",
    "context-refresh": "hook",
    checkpoint: "tool",
    "artifact-written": "hook",
    "approval-prompt": "hook",
    "task-end": "hook",
    "session-close": "hook",
    command: "tool",
  },
};

/** OpenCode's own name for each hook event it delivers. */
export const OPENCODE_HOOK_NAMES: Readonly<Partial<Record<LifecycleEvent, string>>> = {
  "session-start": "session.created",
  "task-start": "prompt",
  "artifact-written": "tool.execute.after",
  "approval-prompt": "permission.evaluate",
  "task-end": "session.idle",
  "session-close": "session.deleted",
};

/** Maps an OpenCode host event name to the host-neutral lifecycle event. */
function opencodeEvent(event: string): LifecycleEvent | null {
  switch (event) {
    case "session.created":
      return "session-start";
    case "prompt":
      return "task-start";
    case "tool.execute.after":
      return "artifact-written";
    case "permission.evaluate":
      return "approval-prompt";
    case "session.idle":
      return "task-end";
    case "session.deleted":
      return "session-close";
    default:
      return null;
  }
}

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return typeof value === "object" && value !== null ? (value as Json) : {};
}

function str(record: Json, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** OpenCode's rendering of a host-neutral `HookResult`. */
function renderHookResult(result: HookResult): string {
  switch (result.kind) {
    case "none":
      return "";
    case "text":
      return result.text;
    case "ask":
      return JSON.stringify({ decision: "ask", reason: result.text });
    case "permission":
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "permission.evaluate",
          permissionDecision: result.decision,
          permissionDecisionReason: result.reason,
        },
      });
  }
}

/**
 * OpenCode hook adapter. Whatever goes wrong (bad input, missing store, kill switch), it returns
 * an empty string so OpenCode prints nothing and the session carries on.
 */
export function createOpenCodeAdapter(
  service: BrainService,
  fallbackCwd: string,
  options: { home?: string | undefined } = {},
): HostAdapter {
  return {
    hostId: HOST,
    advertisement: OPENCODE_ADVERTISEMENT,
    capabilities: capabilitiesOf(OPENCODE_ADVERTISEMENT),
    hookNames: OPENCODE_HOOK_NAMES,
    handle(event: string, rawInput: string): string {
      try {
        if (!service.enabled()) return "";
        const lifecycleEvent = opencodeEvent(event);
        if (lifecycleEvent === null) return "";
        const record = asRecord(rawInput.trim() === "" ? {} : JSON.parse(rawInput));
        const sessionRecord = asRecord(record.session);
        const hostSessionId =
          typeof sessionRecord.id === "string" && sessionRecord.id.trim() !== ""
            ? sessionRecord.id
            : undefined;
        const input = parseHookInput({
          host: HOST,
          event: lifecycleEvent,
          session: hostSessionId === undefined ? undefined : { host: HOST, id: hostSessionId },
          cwd: str(record, "cwd") ?? fallbackCwd,
          prompt: str(record, "prompt"),
          tool: str(record, "tool"),
          toolInput: record["toolInput"],
          toolResponse: record["toolResponse"],
          lines: record["lines"],
          mark: record["mark"],
          transcript: str(record, "transcript"),
          source: str(record, "source"),
        });
        if (input === null) return "";
        return renderHookResult(handleLifecycle(service, input, options));
      } catch {
        return "";
      }
    },
  };
}
