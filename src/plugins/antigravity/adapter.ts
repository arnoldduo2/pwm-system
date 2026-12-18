import type { BrainService } from "../../service/brain-service.js";
import {
  capabilitiesOf,
  type CapabilityAdvertisement,
  type HostAdapter,
  type LifecycleEvent,
} from "../contract/host-adapter.js";
import type { HookResult } from "../contract/hook-input.js";
import { handleLifecycle } from "../lifecycle.js";
import {
  ANTIGRAVITY_HOST,
  antigravityHookInput,
  isAntigravityEvent,
  type AntigravityEvent,
} from "./payload.js";

/**
 * What an Antigravity plugin hook is documented to receive (tests/fixtures/hosts). The adapter's own
 * advertisement; the registry does not use it until the owner's live check records what was
 * delivered (docs/evidence/vision-wave5c.md).
 *
 * Not wired, on purpose:
 * - The pre-tool hook. Its reply must carry a `decision`, and the only answer that adds words for the
 *   agent is `allow` with a reason. Whether that leaves the host's own prompt in place is not known,
 *   so nothing here answers it (owner answer 4, 2026-12-18: context only until a live check).
 * - The stop hook (a reply can keep the agent running) and the model-end hook.
 */
export const ANTIGRAVITY_ADVERTISEMENT: CapabilityAdvertisement = {
  hostId: ANTIGRAVITY_HOST,
  events: {
    "session-start": "hook",
    "task-start": "hook",
    "context-refresh": "none",
    checkpoint: "tool",
    "artifact-written": "none",
    "approval-prompt": "none",
    "tool-check": "tool",
    "tool-result": "hook",
    "subagent-start": "none",
    "task-end": "none",
    "session-close": "none",
    command: "none",
  },
};

/** Antigravity's own name for each hook event it delivers. */
export const ANTIGRAVITY_HOOK_NAMES: Readonly<Partial<Record<LifecycleEvent, string>>> = {
  "session-start": "SessionStart",
  "task-start": "PreInvocation",
  "tool-result": "PostToolUse",
};

/**
 * Antigravity's documented reply. The start and invocation hooks add context as an injected system
 * message (a pack is labelled data: the label travels with the text). The tool hook only audits:
 * its reply could hold nothing for the agent, so it prints nothing. Printing nothing, for an event
 * with nothing to say, is also what the contract tests expect; whether Antigravity accepts an empty
 * reply or wants `{}` is a live-check item.
 */
function render(event: AntigravityEvent, result: HookResult): string {
  if (event === "post-tool-use" || result.kind !== "text" || result.text.trim() === "") return "";
  return JSON.stringify({
    injectSteps: [
      { systemMessage: { systemMessage: result.text, metadata: { source: "project-brain" } } },
    ],
  });
}

/**
 * Antigravity hook adapter. Whatever goes wrong (bad input, missing store, kill switch) it returns
 * an empty string, so the hook prints nothing, exits 0 and the session carries on. Only the payload
 * names the project: the hook process runs in the plugin's folder, which is never a fallback.
 */
export function createAntigravityAdapter(
  service: BrainService,
  _fallbackCwd: string,
  options: { home?: string | undefined } = {},
): HostAdapter {
  return {
    hostId: ANTIGRAVITY_HOST,
    advertisement: ANTIGRAVITY_ADVERTISEMENT,
    capabilities: capabilitiesOf(ANTIGRAVITY_ADVERTISEMENT),
    hookNames: ANTIGRAVITY_HOOK_NAMES,
    handle(event: string, rawInput: string): string {
      try {
        if (!service.enabled()) {
          service.syncShellRoots();
          return "";
        }
        if (!isAntigravityEvent(event)) return "";
        const input = antigravityHookInput(event, rawInput);
        if (input === null) return "";
        return render(event, handleLifecycle(service, input, options));
      } catch {
        return "";
      }
    },
  };
}
