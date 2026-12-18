import type { BrainService } from "../../service/brain-service.js";
import {
  capabilitiesOf,
  type CapabilityAdvertisement,
  type HostAdapter,
  type LifecycleEvent,
} from "../contract/host-adapter.js";
import type { HookResult } from "../contract/hook-input.js";
import { handleLifecycle } from "../lifecycle.js";
import { CODEX_HOST, codexHookInput, isCodexEvent, type CodexEvent } from "./payload.js";

/**
 * What a Codex hook is documented to receive (tests/fixtures/hosts). This is the adapter's own
 * advertisement. The registry (`advertisementOf`) does not use it yet: a host is advertised only
 * after the owner's live check records what it delivered (docs/evidence/vision-wave5c.md).
 *
 * Not wired, on purpose: a stop hook (Codex's reply format for a blocked stop is not live-checked,
 * and an ask there would be a decision), a session end, and the file-written hook (Codex edits
 * files through `apply_patch`, whose input is a patch, not the file path the capture reads).
 */
export const CODEX_ADVERTISEMENT: CapabilityAdvertisement = {
  hostId: CODEX_HOST,
  events: {
    "session-start": "hook",
    "task-start": "hook",
    "context-refresh": "none",
    checkpoint: "tool",
    "artifact-written": "none",
    "approval-prompt": "none",
    // The hook runs and adds context, but Codex rejects an ask, so what a rule asks about is not
    // seen to reach the user: the advertisement says "tool" (the agent's own check_action) until an
    // ask is observed in the live check (docs/evidence/vision-wave5c.md).
    "tool-check": "tool",
    "tool-result": "hook",
    "subagent-start": "none",
    "task-end": "none",
    "session-close": "none",
    command: "none",
  },
};

/** Codex's own name for each hook event it delivers. */
export const CODEX_HOOK_NAMES: Readonly<Partial<Record<LifecycleEvent, string>>> = {
  "session-start": "SessionStart",
  "task-start": "UserPromptSubmit",
  "tool-check": "PreToolUse",
  "tool-result": "PostToolUse",
};

const HOOK_NAME: Readonly<
  Record<CodexEvent, "SessionStart" | "UserPromptSubmit" | "PreToolUse" | "PostToolUse">
> = {
  "session-start": "SessionStart",
  "user-prompt-submit": "UserPromptSubmit",
  "pre-tool-check": "PreToolUse",
  "tool-result": "PostToolUse",
};

/**
 * Codex's documented reply: `hookSpecificOutput` with the event name and `additionalContext`.
 * It is context only. Project Brain's "ask" is dropped (Codex rejects `permissionDecision: ask`
 * from a pre-tool hook, and owner answer 4 of 2026-12-18 keeps both new hosts to context until a
 * live check shows their decision format): the words of the question go to the agent as context
 * instead, so what the rule says still reaches it. Never an allow, never a deny.
 */
function render(event: CodexEvent, result: HookResult): string {
  const name = HOOK_NAME[event];
  const context = (text: string) =>
    JSON.stringify({ hookSpecificOutput: { hookEventName: name, additionalContext: text } });
  switch (result.kind) {
    case "text":
      return result.text.trim() === "" ? "" : context(result.text);
    case "tool": {
      const lines = [
        result.context,
        result.decision === undefined ? undefined : result.reason,
      ].filter((line): line is string => line !== undefined && line.trim() !== "");
      const body = {
        ...(lines.length === 0
          ? {}
          : { hookSpecificOutput: { hookEventName: name, additionalContext: lines.join("\n") } }),
        ...(result.notice === undefined ? {} : { systemMessage: result.notice }),
      };
      return Object.keys(body).length === 0 ? "" : JSON.stringify(body);
    }
    default:
      return "";
  }
}

/**
 * Codex hook adapter. Whatever goes wrong (bad input, missing store, kill switch) it returns an
 * empty string, so the hook prints nothing, exits 0 and the session carries on. The session id and
 * folder come from Codex's own hook input.
 */
export function createCodexAdapter(
  service: BrainService,
  _fallbackCwd: string,
  options: { home?: string | undefined } = {},
): HostAdapter {
  return {
    hostId: CODEX_HOST,
    advertisement: CODEX_ADVERTISEMENT,
    capabilities: capabilitiesOf(CODEX_ADVERTISEMENT),
    hookNames: CODEX_HOOK_NAMES,
    handle(event: string, rawInput: string): string {
      try {
        if (!service.enabled()) {
          service.syncShellRoots();
          return "";
        }
        if (!isCodexEvent(event)) return "";
        const input = codexHookInput(event, rawInput);
        if (input === null) return "";
        return render(event, handleLifecycle(service, input, options));
      } catch {
        return "";
      }
    },
  };
}
