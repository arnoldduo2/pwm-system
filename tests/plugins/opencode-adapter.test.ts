import { beforeEach, describe, expect, it, vi } from "vitest";
import { type HostAdapter } from "../../src/plugins/contract/host-adapter.js";
import {
  OPENCODE_ADVERTISEMENT,
  createOpenCodeAdapter,
} from "../../src/plugins/opencode/adapter.js";
import { advertisementOf } from "../../src/install/hosts.js";
import { CLAUDE_CODE_ADVERTISEMENT } from "../../src/plugins/claude-code/hooks.js";
import { mcpOnlyAdvertisement } from "../../src/plugins/mcp-only/adapter.js";

vi.mock("../../src/plugins/lifecycle.ts", () => ({
  handleLifecycle: vi.fn(() => ({ kind: "none" })),
}));

import { handleLifecycle } from "../../src/plugins/lifecycle.js";

const HOST = "opencode";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("OPENCODE_ADVERTISEMENT", () => {
  it("delivers every event by hook except checkpoint and command", () => {
    expect(OPENCODE_ADVERTISEMENT.hostId).toBe(HOST);
    expect(OPENCODE_ADVERTISEMENT.events["session-start"]).toBe("hook");
    expect(OPENCODE_ADVERTISEMENT.events["task-start"]).toBe("hook");
    expect(OPENCODE_ADVERTISEMENT.events["context-refresh"]).toBe("hook");
    expect(OPENCODE_ADVERTISEMENT.events.checkpoint).toBe("tool");
    expect(OPENCODE_ADVERTISEMENT.events["artifact-written"]).toBe("hook");
    expect(OPENCODE_ADVERTISEMENT.events["approval-prompt"]).toBe("hook");
    expect(OPENCODE_ADVERTISEMENT.events["task-end"]).toBe("hook");
    expect(OPENCODE_ADVERTISEMENT.events["session-close"]).toBe("hook");
    expect(OPENCODE_ADVERTISEMENT.events.command).toBe("tool");
  });
});

function makeService() {
  return {
    enabled: vi.fn(() => true),
    isSetUp: vi.fn(() => true),
    status: vi.fn(() => ({
      version: "0.1.0",
      enabled: true,
      store: { notice: null, dir: "/store", changedFrom: null },
      knowledge: { entries: 0, artifacts: 0, projects: 0 },
    })),
    openSession: vi.fn(() => ({ id: "brain-1", projectId: null, startedAt: "now" })),
    refreshMemoryFiles: vi.fn(() => null),
    touchSession: vi.fn(() => ({
      id: "brain-1",
      projectId: null,
      startedAt: "now",
      promptsSinceRecord: 0,
    })),
    getContext: vi.fn(() => ({
      resolution: {
        matchClass: "novel",
        overflowCritical: [],
        unresolved: [],
        limits: { maxTokens: 4000 },
      },
      projectCard: { name: null },
      capabilityNotice: null,
      lookup: null,
      instanceCard: [],
      subjectKit: [{ type: "entry", scope: "project", text: "do the thing", id: "e-1" }],
      sessionDelta: [],
      artifacts: [],
      sessionRecords: [],
      recentActivity: [],
      mentionedProjects: [],
    })),
    nudgeEvery: vi.fn(() => 0),
    captureHostArtifact: vi.fn(() => null),
    prepareChatDecision: vi.fn(() => null),
    observeSession: vi.fn(() => null),
    closeSession: vi.fn(() => undefined),
    captureAsk: vi.fn(() => null),
  } as unknown;
}

function makeAdapter(service: unknown = makeService()): HostAdapter {
  return createOpenCodeAdapter(service as never, "/cwd", { home: "/home" });
}

describe("createOpenCodeAdapter", () => {
  it("maps session.created to session-start", () => {
    (handleLifecycle as ReturnType<typeof vi.fn>).mockReturnValueOnce({
      kind: "text",
      text: "Project Brain context",
    });
    const adapter = makeAdapter();
    const out = adapter.handle(
      "session.created",
      JSON.stringify({ cwd: "/proj", session: { id: "s-1" } }),
    );
    expect(out).not.toBe("");
    expect(out).toContain("Project Brain context");
  });

  it("maps prompt to task-start with prompt text", () => {
    (handleLifecycle as ReturnType<typeof vi.fn>).mockReturnValueOnce({
      kind: "text",
      text: "Project: novel (no registered project).",
    });
    const adapter = makeAdapter();
    const out = adapter.handle("prompt", JSON.stringify({ prompt: "do the thing" }));
    expect(out).toContain("Project:");
  });

  it("maps tool.execute.after to artifact-written", () => {
    const adapter = makeAdapter();
    const out = adapter.handle(
      "tool.execute.after",
      JSON.stringify({ tool: "Write", toolInput: { file_path: "/a.md" } }),
    );
    expect(out).toBe("");
  });

  it("maps permission.evaluate to approval-prompt", () => {
    const adapter = makeAdapter();
    const out = adapter.handle("permission.evaluate", JSON.stringify({ tool: "Edit" }));
    expect(out).toBe("");
  });

  it("maps session.idle to task-end with lines and mark", () => {
    const adapter = makeAdapter();
    adapter.handle("session.idle", JSON.stringify({ lines: ["a", "b"], mark: "m" }));
    expect(handleLifecycle).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ event: "task-end", lines: ["a", "b"], mark: "m" }),
      expect.any(Object),
    );
  });

  it("maps session.deleted to session-close", () => {
    const adapter = makeAdapter();
    const out = adapter.handle("session.deleted", JSON.stringify({ session: { id: "s-1" } }));
    expect(out).toBe("");
  });

  it('returns "" for an unknown event', () => {
    const adapter = makeAdapter();
    expect(adapter.handle("bogus.event", "{}")).toBe("");
  });

  it('returns "" on malformed input instead of throwing', () => {
    const adapter = makeAdapter();
    expect(() => adapter.handle("prompt", "not json")).not.toThrow();
    expect(adapter.handle("prompt", "not json")).toBe("");
  });
});

describe("advertisementOf", () => {
  it("returns CLAUDE_CODE_ADVERTISEMENT for claude-code", () => {
    expect(advertisementOf("claude-code")).toBe(CLAUDE_CODE_ADVERTISEMENT);
  });

  it("returns OPENCODE_ADVERTISEMENT for opencode", () => {
    expect(advertisementOf("opencode")).toBe(OPENCODE_ADVERTISEMENT);
  });

  it("falls back to MCP-only for an unknown host", () => {
    expect(advertisementOf("no-such-host")).toEqual(mcpOnlyAdvertisement("no-such-host"));
  });
});
