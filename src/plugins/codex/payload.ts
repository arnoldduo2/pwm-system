import type { LifecycleEvent } from "../contract/host-adapter.js";
import { parseHookInput, type HookInput } from "../contract/hook-input.js";

/**
 * Codex's hook input, as its hooks receive it on stdin (docs: codex-rs/hooks/src/schema.rs), turned
 * into the host-neutral input. The shapes are documented, not yet observed on a running host
 * (tests/fixtures/hosts/README.md). Unknown keys are ignored; a payload that is not an object, or
 * that names no folder, gives null. Never throws.
 *
 * `brain hook <name> --host codex` uses the Claude Code names for the events Codex also has:
 * `session-start` (SessionStart), `user-prompt-submit` (UserPromptSubmit), `pre-tool-check`
 * (PreToolUse) and `tool-result` (PostToolUse).
 */
export const CODEX_EVENTS = [
  "session-start",
  "user-prompt-submit",
  "pre-tool-check",
  "tool-result",
] as const;
export type CodexEvent = (typeof CODEX_EVENTS)[number];

export const CODEX_HOST = "codex";

const LIFECYCLE: Readonly<Record<CodexEvent, LifecycleEvent>> = {
  "session-start": "session-start",
  "user-prompt-submit": "task-start",
  "pre-tool-check": "tool-check",
  "tool-result": "tool-result",
};

export const isCodexEvent = (event: string): event is CodexEvent =>
  (CODEX_EVENTS as readonly string[]).includes(event);

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}

function text(record: Json, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * The project folder comes only from the payload's `cwd`. The hook process's own folder is never a
 * fallback (which folder Codex starts a hook in is not live-checked): with none, nothing happens.
 */
export function codexHookInput(event: CodexEvent, raw: unknown): HookInput | null {
  try {
    const value = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
    const record = asRecord(value);
    if (Object.keys(record).length === 0) return null;
    const cwd = text(record, "cwd");
    if (cwd === undefined) return null;
    const id = text(record, "session_id");
    return parseHookInput({
      host: CODEX_HOST,
      event: LIFECYCLE[event],
      session: id === undefined ? undefined : { host: CODEX_HOST, id },
      cwd,
      prompt: text(record, "prompt"),
      tool: text(record, "tool_name"),
      toolInput: record["tool_input"],
      toolResponse: record["tool_response"],
      source: text(record, "source"),
      permissionMode: text(record, "permission_mode"),
      agentType: text(record, "agent_type"),
    });
  } catch {
    return null;
  }
}
