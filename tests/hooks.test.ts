import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_LIMITS } from "../src/config/limits.js";
import { capabilityLevel } from "../src/plugins/contract/host-adapter.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { DATA_LABEL, END_LABEL } from "../src/render/pack-text.js";
import { createBrainService, type BrainService } from "../src/service/brain-service.js";
import { cleanup, loadFixture, testBrain, tmpDir } from "./helpers.js";

afterEach(cleanup);

const PWM_ROOT = "D:/APPDEV/Agents/pwm-system";

function seeded() {
  const brain = testBrain();
  brain.service.seed(loadFixture("seed.json"));
  return brain;
}

describe("Claude Code hook adapter", () => {
  it("announces the memory layer at session start, inside the data label", () => {
    const empty = createClaudeCodeAdapter(testBrain().service, ".").handle("session-start", "{}");
    expect(empty.startsWith(DATA_LABEL)).toBe(true);
    expect(empty.endsWith(END_LABEL)).toBe(true);
    expect(empty).toMatch(/holds no knowledge yet/);

    const full = createClaudeCodeAdapter(seeded().service, ".").handle("session-start", "{}");
    expect(full).toMatch(/holds 3\d entries and 3 tracked documents across 6 projects/);
  });

  it("injects what is known for the prompt, labelled and inside the size limit", () => {
    const adapter = createClaudeCodeAdapter(seeded().service, ".");
    const out = adapter.handle(
      "user-prompt-submit",
      JSON.stringify({ prompt: "change a decision in the store", cwd: PWM_ROOT }),
    );
    expect(out.startsWith(DATA_LABEL)).toBe(true);
    expect(out.endsWith(END_LABEL)).toBe(true);
    expect(out).toContain("- constraint (critical) [project] Entries are never overwritten");
    expect(out).toContain("(pwm-immutable)");
    expect(out.length).toBeLessThanOrEqual(DEFAULT_LIMITS.maxTokens * 4);
  });

  it("prints nothing when nothing is known for the prompt", () => {
    const adapter = createClaudeCodeAdapter(seeded().service, ".");
    const input = JSON.stringify({ prompt: "what is the capital of Peru?", cwd: tmpDir() });
    expect(adapter.handle("user-prompt-submit", input)).toBe("");
    expect(
      createClaudeCodeAdapter(testBrain().service, ".").handle("user-prompt-submit", input),
    ).toBe("");
  });

  it("stays silent on bad input, unknown events, session end and a failing service", () => {
    const adapter = createClaudeCodeAdapter(seeded().service, ".");
    expect(adapter.handle("user-prompt-submit", "{ not json")).toBe("");
    expect(adapter.handle("user-prompt-submit", JSON.stringify({ prompt: "   " }))).toBe("");
    expect(adapter.handle("user-prompt-submit", JSON.stringify(["not", "an", "object"]))).toBe("");
    expect(
      adapter.handle("post-tool-use", JSON.stringify({ tool_name: "Write", tool_input: 5 })),
    ).toBe("");
    expect(adapter.handle("session-end", "{}")).toBe("");
    expect(adapter.handle("something-else", "{}")).toBe("");

    const broken = new Proxy({} as BrainService, {
      get: () => () => {
        throw new Error("store locked");
      },
    });
    const failing = createClaudeCodeAdapter(broken, ".");
    for (const event of ["session-start", "user-prompt-submit", "post-tool-use"]) {
      expect(failing.handle(event, JSON.stringify({ prompt: "x", tool_name: "Write" }))).toBe("");
    }
  });

  it("prints nothing at all when the kill switch is on", () => {
    const off = seeded().with({ env: { PROJECT_BRAIN_DISABLED: "1" } });
    const adapter = createClaudeCodeAdapter(off, ".");
    expect(adapter.handle("session-start", "{}")).toBe("");
    expect(
      adapter.handle(
        "user-prompt-submit",
        JSON.stringify({ prompt: "add a migration", cwd: PWM_ROOT }),
      ),
    ).toBe("");
  });

  it("stop prints nothing without a store, with the kill switch, and when stop_hook_active is true", () => {
    const input = (extra: Record<string, unknown>) =>
      JSON.stringify({ session_id: "s1", cwd: PWM_ROOT, ...extra });
    const notSetUp = createClaudeCodeAdapter(
      createBrainService({ env: {}, home: tmpDir("pb-empty-home-") }),
      ".",
    );
    expect(notSetUp.handle("stop", input({ stop_hook_active: false }))).toBe("");

    const off = seeded().with({ env: { PROJECT_BRAIN_DISABLED: "1" } });
    expect(
      createClaudeCodeAdapter(off, ".").handle("stop", input({ stop_hook_active: false })),
    ).toBe("");

    const adapter = createClaudeCodeAdapter(seeded().service, ".");
    expect(adapter.handle("stop", input({ stop_hook_active: true }))).toBe("");
    expect(adapter.handle("stop", input({ stop_hook_active: false }))).toBe("");
    expect(adapter.handle("stop", "{ not json")).toBe("");
  });

  it("asks for context as Claude Code through its hook, so its packs are full", () => {
    const brain = seeded();
    const seen: unknown[] = [];
    const service = new Proxy(brain.service, {
      get(target, name, receiver) {
        const value: unknown = Reflect.get(target, name, receiver);
        if (name !== "getContext" || typeof value !== "function") return value;
        return (request: unknown) => {
          seen.push(request);
          return (value as (r: unknown) => unknown).call(target, request);
        };
      },
    });
    const out = createClaudeCodeAdapter(service, ".").handle(
      "user-prompt-submit",
      JSON.stringify({ prompt: "change a decision in the store", cwd: PWM_ROOT }),
    );
    expect(seen).toEqual([
      expect.objectContaining({ channel: { host: "claude-code", via: "hook" } }),
    ]);
    expect(out).not.toMatch(/Reduced capability/);
  });

  it("names Claude Code's hook for each event it delivers by hook", () => {
    const adapter = createClaudeCodeAdapter(testBrain().service, ".");
    expect(adapter.hookNames).toEqual({
      "session-start": "SessionStart",
      "task-start": "UserPromptSubmit",
      "context-refresh": "SessionStart",
      "artifact-written": "PostToolUse",
      "approval-prompt": "PreToolUse",
      "task-end": "Stop",
      "session-close": "SessionEnd",
    });
    expect(adapter.advertisement.events.checkpoint).toBe("tool");
    expect(adapter.advertisement.events.command).toBe("tool");
  });

  it("advertises automatic injection, plan capture and session checkpoints", () => {
    const adapter = createClaudeCodeAdapter(testBrain().service, ".");
    expect(capabilityLevel(adapter.capabilities)).toBe("B");
    expect(adapter.capabilities.artifactCapture).toBe(true);
    expect(adapter.capabilities.checkpoints).toBe(true);
  });
});
