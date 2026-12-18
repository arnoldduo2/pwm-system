import type { LifecycleEvent } from "../contract/host-adapter.js";
import { parseHookInput, type HookInput } from "../contract/hook-input.js";

/**
 * Antigravity's hook input (docs: antigravity.google/docs/hooks), turned into the host-neutral
 * input. Documented, not yet observed on a running host (tests/fixtures/hosts/README.md). Unknown
 * keys are ignored; a payload that is not an object, or that names no conversation folder, gives
 * null. Never throws.
 *
 * `brain hook <name> --host antigravity` events: `session-start` (SessionStart), `pre-invocation`
 * (PreInvocation, as the task start) and `post-tool-use` (PostToolUse).
 */
export const ANTIGRAVITY_EVENTS = ["session-start", "pre-invocation", "post-tool-use"] as const;
export type AntigravityEvent = (typeof ANTIGRAVITY_EVENTS)[number];

export const ANTIGRAVITY_HOST = "antigravity";

export const isAntigravityEvent = (event: string): event is AntigravityEvent =>
  (ANTIGRAVITY_EVENTS as readonly string[]).includes(event);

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
 * The project folder: `workspacePaths[0]` only. Command hooks run with the plugin's folder as their
 * working folder and the payload's `cwd` may be that folder, so neither it nor the process's own
 * folder is a fallback until the live check shows what `cwd` holds. With no workspace path, nothing
 * happens.
 */
function projectFolder(record: Json): string | undefined {
  const paths = record["workspacePaths"];
  if (Array.isArray(paths)) {
    const first: unknown = paths[0];
    if (typeof first === "string" && first.trim() !== "") return first;
  }
  return undefined;
}

/** The shell tool's name in Antigravity; Project Brain's rules call every shell tool "Bash". */
const SHELL_TOOL = "run_command";

export function antigravityHookInput(event: AntigravityEvent, raw: unknown): HookInput | null {
  try {
    const value = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
    const record = asRecord(value);
    const cwd = projectFolder(record);
    const id = text(record, "conversationId");
    if (cwd === undefined) return null;
    const base = {
      host: ANTIGRAVITY_HOST,
      cwd,
      session: id === undefined ? undefined : { host: ANTIGRAVITY_HOST, id },
    };
    const lifecycle = (name: LifecycleEvent) => ({ ...base, event: name });
    switch (event) {
      case "session-start":
        return parseHookInput(lifecycle("session-start"));
      case "pre-invocation": {
        // The hook runs before every model call. Only the first of a turn carries the task, and
        // anything else (or a number that is not there) is left alone rather than repeated.
        if (record["invocationNum"] !== 0) return null;
        const prompt = text(record, "lastUserInput");
        return prompt === undefined ? null : parseHookInput({ ...lifecycle("task-start"), prompt });
      }
      case "post-tool-use": {
        const call = asRecord(record["toolCall"]);
        const name = text(call, "name");
        if (name === undefined) return null;
        const args = asRecord(call["args"]);
        const command = text(args, "CommandLine");
        const error = text(record, "error");
        return parseHookInput({
          ...lifecycle("tool-result"),
          tool: name === SHELL_TOOL ? "Bash" : name,
          toolInput: command === undefined ? args : { command },
          failed: error !== undefined,
          error,
        });
      }
    }
  } catch {
    return null;
  }
}
