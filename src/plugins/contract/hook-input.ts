/**
 * Host-neutral hook input / result contract.
 *
 * Every host adapter (Claude Code, OpenCode, ...) parses its hook JSON into this single
 * shape so the capture decision core can be shared across hosts. Unknown keys are ignored;
 * malformed input yields `null`; `parseHookInput` never throws.
 */
import { LIFECYCLE_EVENTS, type LifecycleEvent } from "./host-adapter.js";
export type { LifecycleEvent };

export interface HookInput {
  host: string;
  event: LifecycleEvent;
  session?: { host: string; id: string };
  cwd: string;
  prompt?: string;
  tool?: string;
  toolInput?: unknown;
  toolResponse?: unknown;
  /** For tool-result: the tool failed, with this text. Looked at, never stored. */
  failed?: boolean | null;
  error?: string | null;
  interrupted?: boolean | null;
  lines?: readonly string[];
  mark?: string | null;
  transcript?: string | null;
  source?: string | null;
  stopActive?: boolean | null;
  permissionMode?: string | null;
  agentType?: string | null;
}

export type HookResult =
  | { kind: "none" }
  | { kind: "text"; text: string }
  | { kind: "ask"; text: string }
  | {
      kind: "permission";
      decision: "ask" | "deny";
      reason: string;
    }
  /** Around one tool call: what to ask, what to add for the agent, what to show the user. */
  | {
      kind: "tool";
      event: "PreToolUse" | "PostToolUse" | "PostToolUseFailure" | "SubagentStart";
      decision?: "ask" | "deny";
      reason?: string;
      context?: string;
      notice?: string;
    };

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSession(value: unknown): { host: string; id: string } | null {
  if (!isPlainObject(value)) return null;
  if (!isString(value.host) || !isString(value.id)) return null;
  return { host: value.host, id: value.id };
}

function parseLines(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  if (!value.every(isString)) return null;
  return value;
}

function parseNullableString(value: unknown): string | null {
  if (value === null) return null;
  if (!isString(value)) return null;
  return value;
}

function parseNullableBoolean(value: unknown): boolean | null {
  if (value === null) return null;
  if (!isBoolean(value)) return null;
  return value;
}

function coerce(raw: unknown): unknown {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw;
}

export function parseHookInput(raw: unknown): HookInput | null {
  try {
    const value = coerce(raw);
    if (!isPlainObject(value)) return null;

    const host = value.host;
    const event = value.event;
    const cwd = value.cwd;

    if (!isString(host)) return null;
    if (!isString(event) || !LIFECYCLE_EVENTS.includes(event as LifecycleEvent)) return null;
    if (!isString(cwd)) return null;

    const input: HookInput = {
      host,
      event: event as LifecycleEvent,
      cwd,
    };

    const session = parseSession(value.session);
    if (session !== null) input.session = session;

    const prompt = parseNullableString(value.prompt);
    if (prompt !== null) input.prompt = prompt;

    const tool = parseNullableString(value.tool);
    if (tool !== null) input.tool = tool;

    if (value.toolInput !== undefined) input.toolInput = value.toolInput;

    if (value.toolResponse !== undefined) input.toolResponse = value.toolResponse;

    const failed = parseNullableBoolean(value.failed);
    if (failed !== null) input.failed = failed;

    const error = parseNullableString(value.error);
    if (error !== null) input.error = error;

    const interrupted = parseNullableBoolean(value.interrupted);
    if (interrupted !== null) input.interrupted = interrupted;

    const lines = parseLines(value.lines);
    if (lines !== null) input.lines = lines;

    const mark = parseNullableString(value.mark);
    if (mark !== null) input.mark = mark;

    const transcript = parseNullableString(value.transcript);
    if (transcript !== null) input.transcript = transcript;

    const source = parseNullableString(value.source);
    if (source !== null) input.source = source;

    const stopActive = parseNullableBoolean(value.stopActive);
    if (stopActive !== null) input.stopActive = stopActive;

    const permissionMode = parseNullableString(value.permissionMode);
    if (permissionMode !== null) input.permissionMode = permissionMode;

    const agentType = parseNullableString(value.agentType);
    if (agentType !== null) input.agentType = agentType;

    return input;
  } catch {
    return null;
  }
}
