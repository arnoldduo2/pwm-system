import type { BrainService } from "../../service/brain-service.js";
import {
  capabilitiesOf,
  type CapabilityAdvertisement,
  type HostAdapter,
  type LifecycleEvent,
} from "../contract/host-adapter.js";
import { parseHookInput } from "../contract/hook-input.js";
import { handleLifecycle } from "../lifecycle.js";
import { OPENCODE_EVENTS, type OpenCodeEvent } from "./events.js";

const HOST = "opencode";

/**
 * What OpenCode 2.3 can honestly be said to do
 * (docs/design-notes/2026-11-28-opencode-rebuild.md, section 7). No approval prompt: auto mode or
 * an API client can answer OpenCode's permission question, so it proves no person. No session
 * close: only a deleted session is signalled, and quitting is not, so idle sessions expire.
 */
export const OPENCODE_ADVERTISEMENT: CapabilityAdvertisement = {
  hostId: HOST,
  events: {
    "session-start": "hook",
    "task-start": "hook",
    "context-refresh": "hook",
    checkpoint: "tool",
    "artifact-written": "hook",
    "approval-prompt": "none",
    "tool-check": "tool",
    "tool-result": "none",
    "subagent-start": "none",
    "task-end": "hook",
    "session-close": "none",
    command: "tool",
  },
};

/** OpenCode's own name for each hook event it delivers. */
export const OPENCODE_HOOK_NAMES: Readonly<Partial<Record<LifecycleEvent, string>>> = {
  "session-start": "prompt (the first of a session)",
  "task-start": "prompt",
  "context-refresh": "compaction",
  "artifact-written": "execute.after",
  "task-end": "experimental.idle",
};

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return typeof value === "object" && value !== null ? (value as Json) : {};
}

const isOpenCodeEvent = (event: string): event is OpenCodeEvent =>
  (OPENCODE_EVENTS as readonly string[]).includes(event);

/**
 * OpenCode hook adapter. The installed plugin has already translated OpenCode's shapes, so the
 * input is `{ session: { id }, cwd, prompt?, tool?, toolInput?, lines?, mark?, source? }` and the
 * output is the host-neutral `HookResult` as JSON, or nothing. Whatever goes wrong (bad input,
 * missing store, kill switch) it returns an empty string. No transcript path, permission mode or
 * approval call is ever taken from this host.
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
        // The kill switch also stops the shell blocks at the source.
        if (!service.enabled()) service.syncShellRoots();
        if (!service.enabled() || !isOpenCodeEvent(event)) return "";
        const record = asRecord(JSON.parse(rawInput));
        const id = asRecord(record["session"])["id"];
        if (typeof id !== "string" || id.trim() === "") return "";
        const text = (key: string) => {
          const value = record[key];
          return typeof value === "string" && value.trim() !== "" ? value : undefined;
        };
        const input = parseHookInput({
          host: HOST,
          event,
          session: { host: HOST, id },
          cwd: text("cwd") ?? fallbackCwd,
          prompt: text("prompt"),
          tool: text("tool"),
          toolInput: record["toolInput"],
          lines: record["lines"],
          mark: text("mark"),
          source: text("source"),
        });
        if (input === null) return "";
        const result = handleLifecycle(service, input, options);
        return result.kind === "none" ? "" : JSON.stringify(result);
      } catch {
        return "";
      }
    },
  };
}
