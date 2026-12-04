import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import type { ContextPack } from "../src/domain/pack.js";
import { createMcpServer } from "../src/mcp/server.js";
import { renderPack } from "../src/render/pack-text.js";
import { ContinuationStore } from "../src/retrieval/continuation.js";
import { runBenchmark } from "../src/service/benchmark.js";
import type { BrainService, ContextContinuationRequest } from "../src/service/brain-service.js";
import { idsOf, outcomeOf } from "../src/service/heldout.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { reviseEntry, supersedeEntry } from "../src/storage/store.js";
import { cleanup, repoRoot, testBrain, tmpDir } from "./helpers.js";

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

/** The MCP tools of a server launched in `cwd`, called as functions. */
function mcp(service: BrainService, cwd: string) {
  type Handler = (args: Record<string, unknown>) => { content: { text: string }[] };
  const tools = new Map<string, Handler>();
  const descriptions = new Map<string, string>();
  const proto = McpServer.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const original = proto["registerTool"] as (...a: unknown[]) => unknown;
  vi.spyOn(proto, "registerTool").mockImplementation(function (this: unknown, ...a: unknown[]) {
    tools.set(a[0] as string, a[2] as Handler);
    descriptions.set(a[0] as string, (a[1] as { description: string }).description);
    return original.apply(this, a);
  });
  createMcpServer(service, cwd, "process-1");
  const call = (name: string, args: Record<string, unknown>): unknown =>
    JSON.parse((tools.get(name) as Handler)(args).content.at(-1)?.text ?? "");
  return { call, descriptions };
}

/** The last of 40 identical rules to be listed (ties rank newest id first). */
const DEEP = "rule-0000";

function makePrivate(w: ReturnType<typeof world>): void {
  w.service.seed({
    version: 1,
    projects: [{ id: "p", name: "P", root: w.root, visibility: "private" }],
    entries: [],
  });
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
  }, 120_000);

  it("reaches every match beyond 2048", () => {
    const w = world(rules(2100));
    const started = performance.now();
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    console.log(`getContext at 2100 critical rules: ${(performance.now() - started).toFixed(0)} ms`);
    const ids = [...shown(pack), ...drain(w.service, pack, w.root)];
    expect(ids).toHaveLength(2100);
    expect(new Set(ids).size).toBe(2100);
    expect(pack.resolution.overflowCritical).toHaveLength(2092);
  }, 120_000);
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

  it("gives a program every omitted id, and bounds only the rendered text", () => {
    const w = world(rules(100));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    expect(shown(pack)).toHaveLength(8);
    expect(pack.resolution.overflowCritical).toHaveLength(92);
    const all = drain(w.service, pack, w.root);
    expect(new Set(all).size).toBe(92);
    expect(all).toEqual(pack.resolution.overflowCritical);
    expect(renderPack(pack)).toContain("and 82 more");
  });

  it.each(["context", "constraints"])("lists every omitted id from brain %s", async (command) => {
    const w = world(rules(100));
    const out: string[] = [];
    const io: CliIo = {
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      readStdin: () => Promise.resolve(""),
      startMcp: () => Promise.resolve(),
      confirm: () => Promise.resolve(false),
      interactive: false,
      env: { PROJECT_BRAIN_HOME: w.storeDir },
      cwd: w.root,
      moduleDir: tmpDir(),
      bundlePath: path.join(w.home, "brain.mjs"),
      home: w.home,
      appData: path.join(w.home, "AppData", "Roaming"),
    };
    expect(await runCli([command, "beacon", "launch"], io)).toBe(0);
    const pack = JSON.parse(out.join("")) as ContextPack;
    expect(pack.resolution.overflowCritical).toHaveLength(92);
  });

  it.each(["get_context", "get_constraints"])(
    "lists a model twenty ids and the full count from %s",
    (tool) => {
      const w = world(rules(100));
      const { call } = mcp(w.service, w.root);
      const pack = call(tool, { task: TASK }) as ContextPack;
      expect(pack.resolution.overflowCritical).toHaveLength(20);
      expect(pack.resolution.overflowCriticalCount).toBe(92);
      const page = call("continue_context", {
        handle: pack.resolution.continuationHandle,
        task: TASK,
        revision: pack.resolution.revisionWatermark,
        pageSize: 128,
      }) as { ids: string[]; complete: boolean };
      expect(page.complete).toBe(true);
      expect(page.ids).toHaveLength(92);
      expect(page.ids.slice(0, 20)).toEqual(pack.resolution.overflowCritical);
    },
  );

  it("scores a forbidden id deep in the overflow as leakage in the benchmark", () => {
    const fixtures = tmpDir();
    const root = tmpDir();
    const write = (name: string, value: unknown) => {
      fs.writeFileSync(path.join(fixtures, name), JSON.stringify(value));
    };
    write("seed.json", {
      version: 1,
      projects: [{ id: "p", name: "P", root }],
      entries: rules(40),
    });
    write("cases.json", {
      cases: [
        { id: "deep", category: "scope", project: "p", task: TASK, mustNotRetrieve: [DEEP] },
      ],
    });
    const run = runBenchmark(fixtures);
    expect(run.results[0]?.pack.resolution.overflowCritical?.indexOf(DEEP)).toBeGreaterThan(20);
    expect(run.metrics.leakage).toBe(1);
    expect(run.passed).toBe(false);
  });

  it("scores a forbidden id deep in the overflow in the held-out evaluation", () => {
    const w = world(rules(40));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    const outcome = outcomeOf(
      {
        id: "deep",
        tier: "hard-negative",
        project: "p",
        task: TASK,
        mustRetrieve: [],
        mustNotRetrieve: [DEEP],
        expectClass: "known",
      },
      idsOf(pack),
      pack.resolution.matchClass,
    );
    expect(outcome.got.indexOf(DEEP)).toBe(39);
    expect(outcome.forbidden).toEqual([DEEP]);
  });

  it("says in the notice and the tool description how to reach the ids left out", () => {
    const w = world(rules(100));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    const { descriptions } = mcp(w.service, w.root);
    expect(pack.notice).toContain("92 critical constraint");
    for (const text of [pack.notice, descriptions.get("get_context")]) {
      expect(text).toMatch(/only some of (their|the) ids/);
      expect(text).toMatch(/continue_context.*until.*complete.*get_entry/);
    }
    expect(descriptions.get("get_context")).toContain("overflowCriticalCount");
    const skill = fs.readFileSync(
      path.join(repoRoot, "plugin", "skills", "project-brain", "SKILL.md"),
      "utf8",
    );
    const line = skill.split("\n").find((l) => l.startsWith("- `resolution.overflowCritical`"));
    expect(line).toMatch(/only some of the ids.*overflowCriticalCount/);
    expect(line).toMatch(/continue_context.*until.*complete.*get_entry/);
  });

  it("keeps one record per pack, however many pages are read", () => {
    const w = world(rules(600));
    const first = w.service.getContext({ cwd: w.root, task: TASK });
    const second = w.service.getContext({ cwd: w.root, task: TASK });
    let handle = first.resolution.continuationHandle ?? null;
    const all: string[] = [];
    while (handle !== null) {
      const page = w.service.continueContext(redeem(first, w.root, { handle }));
      all.push(...page.ids);
      handle = page.next;
    }
    expect(new Set(all).size).toBe(592);
    for (const pack of [first, second]) {
      expect(w.service.continueContext(redeem(pack, w.root)).ids).toHaveLength(8);
    }
  }, 60_000);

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

  it("refuses a folder in another area instead of answering empty", () => {
    const w = world(rules(20, "area", "p:api"));
    const api = path.join(w.root, "api");
    const pack = w.service.getContext({ cwd: api, task: TASK });
    expect(pack.resolution.overflowCritical).toHaveLength(12);
    expect(() => w.service.continueContext(redeem(pack, w.root))).toThrow(/task or scope.*area/);
    for (const claimedCwd of [w.root, path.join(w.root, "web")]) {
      expect(() => w.service.continueContext(redeem(pack, api, { claimedCwd }))).toThrow(
        /task or scope.*area/,
      );
    }
    const below = redeem(pack, api, { claimedCwd: path.join(api, "handlers") });
    expect(w.service.continueContext(below).ids).toHaveLength(8);
    expect(w.service.continueContext(redeem(pack, api)).ids).toHaveLength(8);
  });

  it.each(["the project root", "no project"])(
    "uses the result's folder when no cwd is given, from a server launched in %s",
    (launch) => {
      const w = world(rules(20, "area", "p:api"));
      const server = launch === "no project" ? tmpDir() : w.root;
      const { call } = mcp(w.service, server);
      const pack = call("get_context", {
        task: TASK,
        cwd: path.join(w.root, "api"),
      }) as ContextPack;
      expect(pack.resolution.overflowCritical).toHaveLength(12);
      w.service.archiveEntry({ id: pack.resolution.overflowCritical?.[0] as string });
      const page = call("continue_context", {
        handle: pack.resolution.continuationHandle,
        task: TASK,
        revision: pack.resolution.revisionWatermark,
        pageSize: 128,
      }) as { ids: string[] };
      expect(page.ids).toEqual(pack.resolution.overflowCritical?.slice(1));
    },
  );

  it("refuses a lookup handle once the project is private", () => {
    const w = world(rules(20));
    const outside = tmpDir();
    const pack = w.service.getContext({ cwd: outside, task: TASK, project: "p" });
    const request = redeem(pack, outside, { project: "p" });
    expect(w.service.continueContext(request).ids).toHaveLength(8);
    makePrivate(w);
    expect(() => w.service.continueContext(request)).toThrow(/private/);
  });

  it("refuses a claimed folder's handle once that project is private", () => {
    const w = world(rules(20));
    const outside = tmpDir();
    const pack = w.service.getContext({ cwd: outside, claimedCwd: w.root, task: TASK });
    const request = redeem(pack, outside);
    expect(w.service.continueContext(request).ids).toHaveLength(8);
    makePrivate(w);
    expect(() => w.service.continueContext(request)).toThrow(/task or scope/);
  });

  it("drops an entry suppressed by harmful marks or superseded since the pack", () => {
    const w = world(rules(20));
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    const [harmed, replaced, ...rest] = pack.resolution.overflowCritical ?? [];
    const db = openDb(path.join(w.storeDir, DB_FILENAME));
    try {
      // A critical constraint is never taken out by marks, so it stops being critical first.
      reviseEntry(db, harmed as string, 1, { critical: false }, "no longer critical");
      expect(w.service.continueContext(redeem(pack, w.root)).ids).toContain(harmed);
      supersedeEntry(
        db,
        replaced as string,
        {
          id: "replacement",
          scope: "project",
          scopeKey: "p",
          type: "constraint",
          stability: "decision",
          triggers: [TASK],
          text: "Beacon launch requires two approvals.",
        },
        "tightened",
      );
    } finally {
      db.close();
    }
    const mark = w.service.markEntry({
      cwd: w.root,
      hostSession: { host: "mcp", id: "marker" },
      entryId: harmed as string,
      kind: "harmful",
      severity: 5,
      reason: "Following it broke the launch.",
    });
    expect(mark).toHaveProperty("feedbackId");
    const page = w.service.continueContext(redeem(pack, w.root, { pageSize: 128 }));
    expect(page.ids).toEqual(rest);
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
      const { call } = mcp(service, w.root);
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
