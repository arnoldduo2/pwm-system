import type { BrainService } from "../../service/brain-service.js";
import {
  capabilitiesOf,
  type CapabilityAdvertisement,
  type HostAdapter,
  type LifecycleEvent,
} from "../contract/host-adapter.js";
import { parseHookInput, type HookResult } from "../contract/hook-input.js";
import { handleLifecycle } from "../lifecycle.js";

export const CLAUDE_CODE_EVENTS = [
  "session-start",
  "user-prompt-submit",
  "post-tool-use",
  "pre-tool-use",
  "pre-tool-check",
  "tool-result",
  "tool-failure",
  "subagent-start",
  "pre-compact",
  "stop",
  "session-end",
] as const;
export type ClaudeCodeEvent = (typeof CLAUDE_CODE_EVENTS)[number];

const HOST = "claude-code";

export const CLAUDE_CODE_ADVERTISEMENT: CapabilityAdvertisement = {
  hostId: HOST,
  events: {
    "session-start": "hook",
    "task-start": "hook",
    "context-refresh": "hook",
    checkpoint: "tool",
    "artifact-written": "hook",
    "approval-prompt": "hook",
    "tool-check": "hook",
    "tool-result": "hook",
    "subagent-start": "hook",
    "task-end": "hook",
    "session-close": "hook",
    command: "tool",
  },
};

/** Claude Code's own name for each hook event. */
export const CLAUDE_CODE_HOOK_NAMES: Readonly<Partial<Record<LifecycleEvent, string>>> = {
  "session-start": "SessionStart",
  "task-start": "UserPromptSubmit",
  "context-refresh": "SessionStart",
  "artifact-written": "PostToolUse",
  "approval-prompt": "PreToolUse",
  "tool-check": "PreToolUse",
  "tool-result": "PostToolUse",
  "subagent-start": "SubagentStart",
  "task-end": "Stop",
  "session-close": "SessionEnd",
};

/** Maps a Claude Code hook event name to the host-neutral lifecycle event. */
function claudeEvent(event: string): LifecycleEvent | null {
  switch (event) {
    case "session-start":
      return "session-start";
    case "user-prompt-submit":
      return "task-start";
    case "post-tool-use":
      return "artifact-written";
    case "pre-tool-use":
      return "approval-prompt";
    case "pre-tool-check":
      return "tool-check";
    case "tool-result":
    case "tool-failure":
      return "tool-result";
    case "subagent-start":
      return "subagent-start";
    case "pre-compact":
      return "context-refresh";
    case "stop":
      return "task-end";
    case "session-end":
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

/** A result around one tool call. Never an "allow": the host's own prompts stay in charge. */
function renderToolResult(result: Extract<HookResult, { kind: "tool" }>): string {
  const { event, decision, reason, context, notice } = result;
  const specific = {
    hookEventName: event,
    ...(decision === undefined
      ? {}
      : { permissionDecision: decision, permissionDecisionReason: reason ?? "" }),
    ...(context === undefined ? {} : { additionalContext: context }),
  };
  const body = {
    ...(decision === undefined && context === undefined ? {} : { hookSpecificOutput: specific }),
    ...(notice === undefined ? {} : { systemMessage: notice }),
  };
  return Object.keys(body).length === 0 ? "" : JSON.stringify(body);
}

/** Claude's rendering of a host-neutral `HookResult`. */
function renderHookResult(result: HookResult): string {
  switch (result.kind) {
    case "none":
      return "";
    case "text":
      return result.text;
    case "ask":
      return JSON.stringify({ decision: "block", reason: result.text });
    case "permission":
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: result.decision,
          permissionDecisionReason: result.reason,
        },
      });
    case "tool":
      return renderToolResult(result);
  }
}

/**
 * Claude Code hook adapter. Whatever goes wrong (bad input, missing store, kill switch),
 * it returns an empty string so the hook prints nothing and the session carries on.
 *
 * The session id and folder come from the host's own hook input, so they are trusted in a way
 * that an id or folder typed by the agent is not.
 */
export function createClaudeCodeAdapter(
  service: BrainService,
  fallbackCwd: string,
  options: { home?: string | undefined } = {},
): HostAdapter {
  return {
    hostId: HOST,
    advertisement: CLAUDE_CODE_ADVERTISEMENT,
    capabilities: capabilitiesOf(CLAUDE_CODE_ADVERTISEMENT),
    hookNames: CLAUDE_CODE_HOOK_NAMES,
    handle(event: string, rawInput: string): string {
      try {
        // Checked without opening the store: the kill switch leaves it completely alone.
        if (!service.enabled()) {
          // The kill switch also stops the shell blocks at the source.
          service.syncShellRoots();
          return "";
        }
        const lifecycleEvent = claudeEvent(event);
        if (lifecycleEvent === null) return "";
        const record = asRecord(rawInput.trim() === "" ? {} : JSON.parse(rawInput));
        const hostSessionId = str(record, "session_id");
        const input = parseHookInput({
          host: HOST,
          event: lifecycleEvent,
          session: hostSessionId === undefined ? undefined : { host: HOST, id: hostSessionId },
          cwd: str(record, "cwd") ?? fallbackCwd,
          prompt: str(record, "prompt"),
          tool: str(record, "tool_name"),
          toolInput: record["tool_input"],
          toolResponse: record["tool_response"],
          failed: event === "tool-failure",
          error: str(record, "error"),
          interrupted: record["is_interrupt"] === true,
          transcript: str(record, "transcript_path"),
          source: str(record, "source"),
          stopActive: record["stop_hook_active"] === true,
          permissionMode: str(record, "permission_mode"),
          agentType: str(record, "agent_type"),
        });
        if (input === null) return "";
        return renderHookResult(handleLifecycle(service, input, options));
      } catch {
        return "";
      }
    },
  };
}
