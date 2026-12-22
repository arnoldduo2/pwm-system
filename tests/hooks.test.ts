import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_LIMITS } from "../src/config/limits.js";
import { capabilityLevel } from "../src/plugins/contract/host-adapter.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { DATA_LABEL, END_LABEL, REMINDER_HEADING } from "../src/render/pack-text.js";
import { createBrainService, type BrainService } from "../src/service/brain-service.js";
import { cleanup, loadFixture, testBrain, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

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

  it("prints only the reminder lines when nothing matches the prompt, and nothing without them", () => {
    const adapter = createClaudeCodeAdapter(seeded().service, ".");
    const input = JSON.stringify({ prompt: "what is the capital of Peru?", cwd: tmpDir() });
    // The critical rules of the instance, and of no project: the folder is in none.
    const [label, head, heading, ...rest] = adapter.handle("user-prompt-submit", input).split("\n");
    expect(label).toBe(DATA_LABEL);
    expect(head).toMatch(/^Project: no registered project\. Match: novel /);
    expect(heading).toBe(REMINDER_HEADING);
    expect(rest.pop()).toBe(END_LABEL);
    expect(rest.length).toBeGreaterThan(0);
    for (const line of rest) expect(line).toMatch(/^- .+ \(inst-[a-z-]+\)$/);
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

  describe("stop (the end-of-task ask)", () => {
    /** A service that counts the calls to `captureAsk`, or replaces it. */
    function watched(service: BrainService, replace?: () => never) {
      const calls: unknown[] = [];
      const proxy = new Proxy(service, {
        get(target, name, receiver) {
          const value: unknown = Reflect.get(target, name, receiver);
          if (name !== "captureAsk" || typeof value !== "function") return value;
          return (request: unknown) => {
            calls.push(request);
            if (replace !== undefined) return replace();
            return (value as (r: unknown) => unknown).call(target, request);
          };
        },
      });
      return { service: proxy, calls };
    }

    /** A shop session whose transcript shows a changed file, opened through the adapter. */
    function task(w: LearningWorld, options: { edit?: boolean } = {}) {
      const file = path.join(w.home, ".claude", "projects", "shop", "stop-1.jsonl");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const events: unknown[] = [
        { type: "user", message: { role: "user", content: "Fix the scanner" } },
      ];
      if (options.edit !== false) {
        events.push({
          type: "assistant",
          message: {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "e1",
                name: "Edit",
                input: { file_path: path.join(w.shop, "src", "a.ts") },
              },
            ],
          },
        });
      }
      const input = (extra: Record<string, unknown> = {}) =>
        JSON.stringify({ session_id: "stop-1", cwd: w.shop, transcript_path: file, ...extra });
      /** The session starts with an empty transcript; the task is written after. */
      const start = (adapter: { handle(event: string, input: string): string }) => {
        fs.writeFileSync(file, "");
        adapter.handle("session-start", input({ source: "startup" }));
        fs.writeFileSync(file, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
      };
      return { file, input, start };
    }

    it("asks once after a task that changed a file, as block JSON in the data label", () => {
      const w = learningWorld();
      const { input, start } = task(w);
      const adapter = createClaudeCodeAdapter(w.service, ".");
      start(adapter);

      const out = adapter.handle("stop", input({ stop_hook_active: false }));
      const parsed = JSON.parse(out) as { decision: string; reason: string };
      expect(Object.keys(parsed).sort()).toEqual(["decision", "reason"]);
      expect(parsed.decision).toBe("block");
      expect(parsed.reason).toContain("submit_proposal");
      expect(parsed.reason.startsWith(DATA_LABEL)).toBe(true);
      expect(parsed.reason.endsWith(END_LABEL)).toBe(true);
    });

    it("the second stop for the same task prints nothing", () => {
      const w = learningWorld();
      const { input, start } = task(w);
      const adapter = createClaudeCodeAdapter(w.service, ".");
      start(adapter);
      expect(adapter.handle("stop", input({ stop_hook_active: false }))).not.toBe("");
      expect(adapter.handle("stop", input({ stop_hook_active: false }))).toBe("");
      expect(adapter.handle("stop", input())).toBe("");
    });

    it("a task that only read files is not asked", () => {
      const w = learningWorld();
      const { input, start } = task(w, { edit: false });
      const adapter = createClaudeCodeAdapter(w.service, ".");
      start(adapter);
      expect(adapter.handle("stop", input({ stop_hook_active: false }))).toBe("");
    });

    it("never asks while stop_hook_active is true, and leaves an unasked span", () => {
      const w = learningWorld();
      const { input, start } = task(w);
      const spy = watched(w.service);
      const adapter = createClaudeCodeAdapter(spy.service, ".");
      start(adapter);

      expect(adapter.handle("stop", input({ stop_hook_active: true }))).toBe("");
      expect(spy.calls).toEqual([expect.objectContaining({ spendOnly: true })]);
      // Nothing was asked yet, so the span is left: the next stop asks.
      expect(adapter.handle("stop", input({ stop_hook_active: false }))).not.toBe("");
      expect(spy.calls.slice(1)).toEqual([
        {
          host: "claude-code",
          hostSessionId: "stop-1",
          cwd: w.shop,
          transcript: expect.any(String) as string,
        },
      ]);
    });

    it("prints nothing, and never asks the service, with the kill switch or without a store", () => {
      const input = JSON.stringify({ session_id: "s1", cwd: PWM_ROOT, stop_hook_active: false });
      const unset = watched(createBrainService({ env: {}, home: tmpDir("pb-empty-home-") }));
      expect(createClaudeCodeAdapter(unset.service, ".").handle("stop", input)).toBe("");
      expect(unset.calls).toEqual([]);

      const off = watched(seeded().with({ env: { PROJECT_BRAIN_DISABLED: "1" } }));
      expect(createClaudeCodeAdapter(off.service, ".").handle("stop", input)).toBe("");
      expect(off.calls).toEqual([]);

      expect(createClaudeCodeAdapter(seeded().service, ".").handle("stop", "{ not json")).toBe("");
    });

    it("prints nothing when the service throws", () => {
      const w = learningWorld();
      const { input, start } = task(w);
      const spy = watched(w.service, () => {
        throw new Error("store locked");
      });
      const adapter = createClaudeCodeAdapter(spy.service, ".");
      start(adapter);
      expect(adapter.handle("stop", input({ stop_hook_active: false }))).toBe("");
      expect(spy.calls).toHaveLength(1);
    });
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
      "tool-check": "PreToolUse",
      "tool-result": "PostToolUse",
      "subagent-start": "SubagentStart",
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
