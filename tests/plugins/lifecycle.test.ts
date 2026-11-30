import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrainService } from "../../src/service/brain-service.js";
import { handleLifecycle } from "../../src/plugins/lifecycle.js";

const HOST = "claude-code";

function makeService(): BrainService {
  return {
    enabled: vi.fn(() => true),
    isSetUp: vi.fn(() => true),
    status: vi.fn(() => ({
      version: "0.1.0",
      enabled: true,
      stage: "learning",
      store: {
        resolved: true,
        dir: "/store",
        source: "config",
        exists: true,
        schema: 1,
        problem: null,
        notice: null,
        changedFrom: null,
      },
      knowledge: { projects: 0, entries: 0, artifacts: 0, sessionRecords: 0 },
      learning: { openProposals: 0, reviewItems: 0 },
      limits: {
        maxTokens: 1500,
        maxEntries: 8,
        maxOrdinaryEntries: 5,
        maxSessionItems: 3,
        maxArtifactPointers: 2,
        maxRecordPointers: 2,
        maxActivityNotes: 2,
      },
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
      resolution: { matchClass: "novel", overflowCritical: [], unresolved: [], omitted: 0 },
      projectCard: { name: null },
      capabilityNotice: null,
      lookup: null,
      instanceCard: [],
      subjectKit: [],
      sessionDelta: [],
      artifacts: [],
      sessionRecords: [],
      recentActivity: [],
      mentionedProjects: [],
      limits: {
        maxTokens: 1500,
        maxEntries: 8,
        maxOrdinaryEntries: 5,
        maxSessionItems: 3,
        maxArtifactPointers: 2,
        maxRecordPointers: 2,
        maxActivityNotes: 2,
      },
    })),
    nudgeEvery: vi.fn(() => 0),
    captureHostArtifact: vi.fn(() => null),
    prepareChatDecision: vi.fn(() => null),
    observeSession: vi.fn(() => null),
    closeSession: vi.fn(() => undefined),
    captureAsk: vi.fn(() => null),
  } as unknown as BrainService;
}

describe("handleLifecycle", () => {
  let service: BrainService;

  beforeEach(() => {
    service = makeService();
  });

  it("stop with stopActive true → none", () => {
    const result = handleLifecycle(service, {
      host: HOST,
      event: "task-end",
      session: { host: HOST, id: "s1" },
      cwd: "/app",
      stopActive: true,
    });
    expect(result).toEqual({ kind: "none" });
  });

  it("stop eligible → ask", () => {
    (service.captureAsk as ReturnType<typeof vi.fn>).mockReturnValueOnce({
      reason: "do the thing",
    });
    const result = handleLifecycle(service, {
      host: HOST,
      event: "task-end",
      session: { host: HOST, id: "s1" },
      cwd: "/app",
    });
    expect(result.kind).toBe("ask");
    expect((result as { text?: string }).text).toBe("do the thing");
  });

  it("session-start → text", () => {
    const result = handleLifecycle(service, {
      host: HOST,
      event: "session-start",
      session: { host: HOST, id: "s1" },
      cwd: "/app",
      source: "startup",
    });
    expect(result.kind).toBe("text");
  });

  it("unknown event → none", () => {
    const result = handleLifecycle(service, {
      host: HOST,
      event: "command",
      session: { host: HOST, id: "s1" },
      cwd: "/app",
    });
    expect(result).toEqual({ kind: "none" });
  });
});
