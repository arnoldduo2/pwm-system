import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MCPEditor, OpenCodeCtx, SkillEditor } from "../../src/plugins/opencode/plugin.js";

vi.mock("../../src/plugins/opencode/adapter.js", () => ({
  createOpenCodeAdapter: vi.fn(() => ({ handle: vi.fn(() => "") })),
}));
vi.mock("node:fs", () => ({
  readFileSync: vi.fn(),
}));
vi.mock("node:child_process", () => ({
  spawn: vi.fn(() => ({
    stdin: { write: vi.fn(), end: vi.fn() },
    on: vi.fn(),
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    kill: vi.fn(),
  })),
}));

import { setup } from "../../src/plugins/opencode/plugin.js";
import { createOpenCodeAdapter } from "../../src/plugins/opencode/adapter.js";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";

const DIRECTORY = "/fake/plugin/dir";
const BUNDLE_PATH = "/fake/bundle/brain.mjs";
const SKILL_CONTENT = "# Project Brain skill\n";

interface Tracking {
  __mcpConfigs: Array<{ name: string; config: unknown }>;
  __skills: Array<unknown>;
  __hooks: Array<{ name: string; cb: unknown }>;
  __subscribeRef: {
    types: string[] | undefined;
    signal: AbortSignal | undefined;
    calls: number;
  };
  __disposeFns: Array<ReturnType<typeof vi.fn>>;
}

function makeCtx(overrides: Partial<OpenCodeCtx> = {}): OpenCodeCtx & Tracking {
  const mcpConfigs: Array<{ name: string; config: unknown }> = [];
  const skills: Array<unknown> = [];
  const hooks: Array<{ name: string; cb: unknown }> = [];
  const subscribeRef: {
    types: string[] | undefined;
    signal: AbortSignal | undefined;
    calls: number;
  } = { types: undefined, signal: undefined, calls: 0 };
  const disposeFns: Array<ReturnType<typeof vi.fn>> = [];

  const ctx: OpenCodeCtx & Tracking = {
    location: { directory: DIRECTORY },
    mcp: {
      transform: vi.fn((cb: (editor: MCPEditor) => void) => {
        const editor: MCPEditor = {
          set: (name: string, config: unknown) => mcpConfigs.push({ name, config }),
          get: () => undefined,
          list: () => [],
          update: () => undefined,
          remove: () => undefined,
        };
        cb(editor);
        return Promise.resolve();
      }),
    },
    skill: {
      transform: vi.fn((cb: (editor: SkillEditor) => void) => {
        const editor: SkillEditor = {
          add: (skill: unknown) => skills.push(skill),
          get: () => undefined,
          list: () => [],
          update: () => undefined,
          remove: () => undefined,
        };
        cb(editor);
        return Promise.resolve();
      }),
    },
    session: {
      hook: vi.fn((_name: string, cb: unknown) => {
        const dispose = vi.fn();
        disposeFns.push(dispose);
        hooks.push({ name: _name, cb });
        return Promise.resolve({ dispose });
      }),
    },
    event: {
      subscribe: vi.fn(
        (opts: { types?: string[]; signal?: AbortSignal }): AsyncIterable<unknown> => {
          subscribeRef.calls += 1;
          subscribeRef.types = opts.types;
          subscribeRef.signal = opts.signal;
          return {
            [Symbol.asyncIterator]: () => ({
              next: () => Promise.resolve({ done: true, value: undefined }),
            }),
          };
        },
      ),
    },
    __mcpConfigs: mcpConfigs,
    __skills: skills,
    __hooks: hooks,
    __subscribeRef: subscribeRef,
    __disposeFns: disposeFns,
    ...overrides,
  };
  return ctx;
}

beforeEach(() => {
  vi.clearAllMocks();
  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((file: string) => {
    const p = file;
    if (p.endsWith("brain.json")) return JSON.stringify({ bundle: BUNDLE_PATH });
    if (p.endsWith("SKILL.md")) return SKILL_CONTENT;
    throw new Error(`unexpected read: ${p}`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("setup", () => {
  it("registers the project-brain MCP server as local with node command and env", async () => {
    const ctx = makeCtx();
    await setup(ctx);
    expect(ctx.__mcpConfigs).toHaveLength(1);
    const first = ctx.__mcpConfigs[0];
    expect(first).toBeDefined();
    expect(first?.name).toBe("project-brain");
    expect(first?.config).toMatchObject({
      type: "local",
      command: ["node", BUNDLE_PATH],
      cwd: DIRECTORY,
      environment: { PROJECT_BRAIN_HOST: "opencode" },
    });
  });

  it("registers the Project Brain skill with SKILL.md content", async () => {
    const ctx = makeCtx();
    await setup(ctx);
    const skills = ctx.__skills;
    expect(skills).toHaveLength(1);
    const first = skills[0];
    expect(first).toBeDefined();
    expect(first).toMatchObject({
      id: "project-brain",
      name: "Project Brain",
      content: SKILL_CONTENT,
    });
  });

  it("subscribes to OpenCode lifecycle events via session.hook and event.subscribe", async () => {
    const ctx = makeCtx();
    await setup(ctx);
    expect(createOpenCodeAdapter).toHaveBeenCalled();
    const hookNames: string[] = [];
    for (const h of ctx.__hooks) hookNames.push(h.name);
    expect(hookNames).toContain("prompt");
    expect(ctx.__subscribeRef.calls).toBeGreaterThan(0);
    expect(ctx.__subscribeRef.types).toContain("session.created");
    expect(ctx.__subscribeRef.types).toContain("session.idle");
    expect(ctx.__subscribeRef.types).toContain("session.deleted");
  });

  it("returns a cleanup function that disposes hooks and aborts events", async () => {
    const ctx = makeCtx();
    const cleanup = await setup(ctx);
    expect(typeof cleanup).toBe("function");
    cleanup();
    expect(ctx.__disposeFns.length).toBeGreaterThan(0);
    let allDisposed = true;
    for (const d of ctx.__disposeFns) {
      if (d.mock.calls.length === 0) allDisposed = false;
    }
    expect(allDisposed).toBe(true);
    expect(ctx.__subscribeRef.signal).toBeDefined();
    const signal = ctx.__subscribeRef.signal;
    if (signal) {
      expect(signal.aborted).toBe(true);
    }
  });

  it("skips hook registration when brain.json is missing (MCP-only degradation)", async () => {
    (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((file: string) => {
      const p = file;
      if (p.endsWith("brain.json")) throw new Error("ENOENT");
      if (p.endsWith("SKILL.md")) return SKILL_CONTENT;
      throw new Error(`unexpected read: ${p}`);
    });
    const ctx = makeCtx();
    const cleanup = await setup(ctx);
    expect(typeof cleanup).toBe("function");
    expect(ctx.__hooks.length).toBe(0);
    expect(ctx.__subscribeRef.calls).toBe(0);
    // MCP not registered (no bundle path), but skill is still registered (content only).
    expect(ctx.__mcpConfigs.length).toBe(0);
    expect(ctx.__skills.length).toBe(1);
  });

  it("does not subscribe to unknown events", async () => {
    const ctx = makeCtx();
    await setup(ctx);
    const hookNames: string[] = [];
    for (const h of ctx.__hooks) hookNames.push(h.name);
    expect(hookNames).not.toContain("bogus.event");
  });

  it("spawns the brain bundle for hook events with node + bundle + hook", async () => {
    const ctx = makeCtx();
    await setup(ctx);
    let promptHook: { name: string; cb: unknown } | undefined;
    for (const h of ctx.__hooks) {
      if (h.name === "prompt") {
        promptHook = h;
        break;
      }
    }
    expect(promptHook).toBeDefined();
    if (promptHook) {
      (promptHook.cb as (raw: string) => void)(
        JSON.stringify({ session: { id: "s-1" }, prompt: "do the thing" }),
      );
    }
    expect(spawn).toHaveBeenCalled();
    const calls = (spawn as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    const spawnCall = calls[0];
    expect(spawnCall).toBeDefined();
    expect(spawnCall?.[0]).toBe("node");
    expect(spawnCall?.[1]).toContain(BUNDLE_PATH);
    expect(spawnCall?.[1]).toContain("hook");
  });
});
