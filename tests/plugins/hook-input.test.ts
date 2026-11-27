import { describe, expect, it } from "vitest";
import {
  parseHookInput,
  type HookInput,
  type HookResult,
  type LifecycleEvent,
} from "../../src/plugins/contract/hook-input.js";

const wellFormed: HookInput = {
  host: "claude-code",
  event: "task-start",
  session: { host: "claude-code", id: "sess-1" },
  cwd: "/app",
  prompt: "do the thing",
  tool: "Write",
  toolInput: { file_path: "/app/x.md" },
  lines: ["line one", "line two"],
  mark: "m",
  transcript: "t",
  source: "startup",
  stopActive: true,
  permissionMode: "default",
  agentType: "coding",
};

describe("parseHookInput", () => {
  it("maps well-formed input to HookInput", () => {
    expect(parseHookInput(wellFormed)).toEqual(wellFormed);
  });

  it("returns null when host is missing", () => {
    expect(parseHookInput({ ...wellFormed, host: undefined })).toBeNull();
  });

  it("returns null when event is missing", () => {
    expect(parseHookInput({ ...wellFormed, event: undefined })).toBeNull();
  });

  it("ignores unknown keys", () => {
    const withUnknown = { ...wellFormed, bogus: 123, extra: "nope" };
    expect(parseHookInput(withUnknown)).toEqual(wellFormed);
  });

  it("returns null for bad JSON string", () => {
    expect(parseHookInput("{ not json")).toBeNull();
  });

  it("returns null for null", () => {
    expect(parseHookInput(null)).toBeNull();
  });

  it("returns null for undefined", () => {
    expect(parseHookInput(undefined)).toBeNull();
  });
});

describe("types", () => {
  it("HookResult kinds are discriminated", () => {
    const none: HookResult = { kind: "none" };
    const text: HookResult = { kind: "text", text: "hi" };
    const ask: HookResult = { kind: "ask", text: "?" };
    const permission: HookResult = { kind: "permission", decision: "deny", reason: "no" };
    expect(none.kind).toBe("none");
    expect(text.kind).toBe("text");
    expect(ask.kind).toBe("ask");
    expect(permission.kind).toBe("permission");
  });

  it("LifecycleEvent values are the known events", () => {
    const events: LifecycleEvent[] = [
      "session-start",
      "task-start",
      "context-refresh",
      "checkpoint",
      "artifact-written",
      "approval-prompt",
      "task-end",
      "session-close",
      "command",
    ];
    expect(events).toHaveLength(9);
  });
});
