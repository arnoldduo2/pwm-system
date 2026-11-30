import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextPack } from "../src/domain/pack.js";
import { createMcpServer } from "../src/mcp/server.js";
import { renderPack } from "../src/render/pack-text.js";
import { ContinuationStore } from "../src/retrieval/continuation.js";
import type { BrainService, ContextContinuationRequest } from "../src/service/brain-service.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { reviseEntry } from "../src/storage/store.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

const TASK = "beacon launch";

function rules(count: number, prefix = "rule", scopeKey = "p") {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${String(i).padStart(4, "0")}`,
    scope: scopeKey.includes(":") ? ("area" as const) : ("project" as const),
    scopeKey,
    type: "constraint" as const,
    stability: "decision" as const,
    critical: true,
    triggers: [TASK],
    fact: "Beacon launch requires approval.",
  }));
}

function world(
  entries: unknown[],
  visibility: "private" | "shared-on-request" = "shared-on-request",
) {
  const brain = testBrain();
  const root = tmpDir();
  brain.service.seed({
    version: 1,
    projects: [{ id: "p", name: "P", root, visibility }],
    entries,
  });
  return { ...brain, root };
}

function redeem(
  pack: ContextPack,
  cwd: string,
  extra: Partial<ContextContinuationRequest> = {},
): ContextContinuationRequest {
  return {
    cwd,
    task: TASK,
    handle: pack.resolution.continuationHandle as string,
    revision: pack.resolution.revisionWatermark,
    ...extra,
  };
}

/** Every page of a continuation, joined. */
function drain(service: BrainService, pack: ContextPack, cwd: string): string[] {
  const all: string[] = [];
  let handle = pack.resolution.continuationHandle ?? null;
  while (handle !== null) {
    const page = service.continueContext(redeem(pack, cwd, { handle, pageSize: 128 }));
    expect(page.complete).toBe(page.next === null);
    all.push(...page.ids);
    handle = page.next;
  }
  return all;
}

function shown(pack: ContextPack): string[] {
  return [...pack.instanceCard, ...pack.subjectKit].map((e) => e.id);
}

describe("critical candidate scoring", () => {
  /** Critical hits that rank high in full text but score nothing. */
  const noise = Array.from({ length: 520 }, (_, i) => ({
    id: `noise-${String(i).padStart(4, "0")}`,
    scope: "project" as const,
    scopeKey: "p",
    type: "constraint" as const,
    stability: "decision" as const,
    critical: true,
    triggers: ["beacon launch alpha bravo charlie delta echo foxtrot golf hotel"],
    fact: "Beacon launch beacon launch beacon launch.",
  }));

  it("finds a matching critical rule ranked behind 520 critical hits that score nothing", () => {
    const w = world([
      ...noise,
      {
        ...rules(1, "zz-target")[0],
        fact: `Requires approval. ${"padding words that lower the full text rank ".repeat(20)}`,
      },
    ]);
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    expect(shown(pack)).toEqual(["zz-target-0000"]);
    expect(pack.resolution.criticalCandidatesTruncated).toBe(false);
  });

  it("scores 2048, flags and renders what was left unscored, and continues over the rest", () => {
    const w = world(rules(2500));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    expect(pack.resolution.criticalCandidatesTruncated).toBe(true);
    expect(renderPack(pack)).toContain("Critical candidate scan incomplete");
    const omitted = pack.resolution.overflowCritical ?? [];
    const all = drain(w.service, pack, w.root);
    expect(shown(pack).length + (pack.resolution.overflowCriticalCount ?? 0)).toBe(2048);
    expect(new Set(all).size).toBe(pack.resolution.overflowCriticalCount);
    expect(all.slice(0, omitted.length)).toEqual(omitted);
  }, 60_000);
});

describe("context continuation", () => {
  it("gives ordinary overflow a handle that covers every omitted id from the first", () => {
    const w = world(rules(20));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    const omitted = pack.resolution.overflowCritical ?? [];
    expect(omitted).toHaveLength(12);
    const first = w.service.continueContext(redeem(pack, w.root, { pageSize: 5 }));
    expect(first.ids).toEqual(omitted.slice(0, 5));
    expect(first.complete).toBe(false);
    const second = w.service.continueContext(
      redeem(pack, w.root, { handle: first.next as string, pageSize: 128 }),
    );
    expect(second).toEqual({ ids: omitted.slice(5), next: null, complete: true, changed: false });
  });

  it("survives an unrelated write and reports it", () => {
    const w = world(rules(20));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    const before = w.service.continueContext(redeem(pack, w.root, { pageSize: 128 }));
    expect(before.changed).toBe(false);
    w.service.seed({
      version: 1,
      projects: [],
      entries: [{ ...rules(1, "other")[0], critical: false, triggers: ["paint a landscape"] }],
    });
    const after = w.service.continueContext(redeem(pack, w.root, { pageSize: 128 }));
    expect(after).toEqual({ ...before, changed: true });
    expect(after.ids).toHaveLength(12);
  });

  it("reports a new critical rule", () => {
    const w = world(rules(20));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    w.service.seed({ version: 1, projects: [], entries: rules(1, "late") });
    expect(w.service.continueContext(redeem(pack, w.root)).changed).toBe(true);
  });

  it("drops an id that is no longer readable", () => {
    const w = world(rules(20));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    const [archived, hidden, ...rest] = pack.resolution.overflowCritical ?? [];
    w.service.archiveEntry({ id: archived as string });
    const db = openDb(path.join(w.storeDir, DB_FILENAME));
    try {
      reviseEntry(db, hidden as string, 1, { sensitive: true }, "now sensitive");
    } finally {
      db.close();
    }
    const page = w.service.continueContext(redeem(pack, w.root, { pageSize: 128 }));
    expect(page.ids).toEqual(rest);
    expect(page.changed).toBe(true);
  });

  it("lists twenty ids and the full count", () => {
    const w = world(rules(100));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    expect(shown(pack)).toHaveLength(8);
    expect(pack.resolution.overflowCritical).toHaveLength(20);
    expect(pack.resolution.overflowCriticalCount).toBe(92);
    const all = drain(w.service, pack, w.root);
    expect(new Set(all).size).toBe(92);
    expect(all).toHaveLength(92);
    expect(all.slice(0, 20)).toEqual(pack.resolution.overflowCritical);
    expect(renderPack(pack)).toContain("and 82 more");
    expect(pack.notice).toContain("92");
  });

  it("covers entries dropped by the size limit as well as by the entry limit", () => {
    const w = world(rules(20));
    const service = w.with({ limits: { maxTokens: 200 } });
    const pack = service.getContext({ cwd: w.root, task: TASK });
    expect(shown(pack).length).toBeLessThan(8);
    const all = drain(service, pack, w.root);
    expect([...shown(pack), ...all].sort()).toEqual(rules(20).map((r) => r.id));
  });

  it("returns no handle when everything fits", () => {
    const w = world(rules(2));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    expect(pack.resolution.continuationHandle ?? null).toBeNull();
  });

  it("gives get_constraints the same continuation and no raw candidate list", () => {
    const w = world([...rules(530), { ...rules(1, "fact")[0], type: "fact" }]);
    const pack = w.service.getConstraints({ cwd: w.root, task: TASK });
    expect(pack.resolution).not.toHaveProperty("continuationCandidates");
    const all = drain(w.service, pack, w.root);
    expect(all).not.toContain("fact-0000");
    expect([...shown(pack), ...all].sort()).toEqual(rules(530).map((r) => r.id));
    expect(w.service.getContext({ cwd: w.root, task: TASK }).resolution).not.toHaveProperty(
      "continuationCandidates",
    );
  });

  it("refuses a handle from another folder, and keeps it usable for its owner", () => {
    const w = world(rules(530));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    expect(() => w.service.continueContext(redeem(pack, tmpDir()))).toThrow(/task or scope/);
    expect(() => w.service.continueContext(redeem(pack, tmpDir(), { project: "p" }))).toThrow(
      /task or scope/,
    );
    expect(w.service.continueContext(redeem(pack, w.root)).ids).toHaveLength(8);
  });

  it("refuses a lookup handle outside the folder it was made in", () => {
    const w = world(rules(530));
    const outside = tmpDir();
    const pack = w.service.getContext({ cwd: outside, task: TASK, project: "p" });
    expect(() => w.service.continueContext(redeem(pack, w.root, { project: "p" }))).toThrow(
      /task or scope/,
    );
    expect(() => w.service.continueContext(redeem(pack, outside))).toThrow(/task or scope/);
    expect(w.service.continueContext(redeem(pack, outside, { project: "p" })).ids).toHaveLength(8);
  });

  it("binds a handle to the session that asked", () => {
    const w = world(rules(20));
    const session = "ses-aaaaaaaaaaaa";
    const pack = w.service.getContext({ cwd: w.root, task: TASK, session });
    expect(() =>
      w.service.continueContext(redeem(pack, w.root, { session: "ses-bbbbbbbbbbbb" })),
    ).toThrow(/task or scope/);
    expect(() => w.service.continueContext(redeem(pack, w.root))).toThrow(/task or scope/);
    expect(w.service.continueContext(redeem(pack, w.root, { session })).ids).toHaveLength(8);
  });

  it("applies the area rule again when the handle is redeemed", () => {
    const w = world(rules(20, "area", "p:api"));
    const pack = w.service.getContext({ cwd: path.join(w.root, "api"), task: TASK });
    expect(pack.resolution.overflowCritical).toHaveLength(12);
    expect(w.service.continueContext(redeem(pack, w.root))).toMatchObject({ ids: [] });
  });

  it("evicts expired handles", () => {
    let now = 0;
    const store = new ContinuationStore<string>(10, () => now);
    const binding = {
      taskDigest: "t",
      cwdProjectId: null,
      projectId: null,
      area: null,
      session: null,
    };
    store.start(binding, ["a"]);
    store.start(binding, ["b"]);
    now = 11;
    store.start(binding, ["c"]);
    expect(store.size).toBe(1);
  });

  it("tells a text reader how to get the rest, without showing a handle", () => {
    const w = world(rules(20));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    const text = renderPack(pack);
    expect(text).toMatch(/get_constraints or get_context.*then continue_context/);
    expect(pack.resolution.continuationHandle).toEqual(expect.any(String));
    expect(text).not.toContain(pack.resolution.continuationHandle as string);
  });

  it.each(["get_context", "get_constraints"])(
    "keeps a %s handle fresh through the MCP tools",
    (tool) => {
      let clock = Date.parse("2026-11-30T10:00:00Z");
      const w = world(rules(20));
      const service = w.with({ now: () => new Date((clock += 1000)) });
      type Handler = (args: Record<string, unknown>) => { content: { text: string }[] };
      const tools = new Map<string, Handler>();
      const proto = McpServer.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
      const original = proto["registerTool"] as (...a: unknown[]) => unknown;
      vi.spyOn(proto, "registerTool").mockImplementation(function (this: unknown, ...a: unknown[]) {
        tools.set(a[0] as string, a[2] as Handler);
        return original.apply(this, a);
      });
      createMcpServer(service, w.root, "process-1");
      const call = (name: string, args: Record<string, unknown>): unknown =>
        JSON.parse((tools.get(name) as Handler)(args).content.at(-1)?.text ?? "");
      // Registered, so the heartbeat during the read really writes.
      call("register_session", {});
      const pack = call(tool, { task: TASK }) as ContextPack;
      const page = call("continue_context", {
        handle: pack.resolution.continuationHandle,
        task: TASK,
        revision: pack.resolution.revisionWatermark,
        pageSize: 128,
      });
      expect(page).toEqual({
        ids: pack.resolution.overflowCritical,
        next: null,
        complete: true,
        changed: false,
      });
    },
  );
});
