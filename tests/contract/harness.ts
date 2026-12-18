import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LIMITS } from "../../src/config/limits.js";
import { HOST_ENV } from "../../src/install/hosts.js";
import { createMcpServer } from "../../src/mcp/server.js";
import {
  LIFECYCLE_EVENTS,
  MISSING_WORDS,
  missingCapabilities,
  type Delivery,
  type HostAdapter,
  type LifecycleEvent,
} from "../../src/plugins/contract/host-adapter.js";
import { DATA_LABEL, END_LABEL, NOT_SET_UP } from "../../src/render/pack-text.js";
import { estimateTokens } from "../../src/retrieval/tokens.js";
import {
  createBrainService,
  initStore,
  type BrainService,
} from "../../src/service/brain-service.js";
import { DB_FILENAME, openDb } from "../../src/storage/db.js";
import { tmpDir } from "../helpers.js";

/**
 * The lifecycle contract harness (Phase 4 interfaces note, section A.5). Every adapter runs the
 * same rows; a new adapter adds a fixture, not tests. Events an adapter advertises as `hook` are
 * driven through `handle`; events it advertises as `tool` are driven through the MCP server's
 * own tool handlers, in process; events it advertises as `none` are never delivered at all.
 */

export interface EventContext {
  readonly sessionId: string;
  readonly cwd: string;
  readonly prompt?: string | undefined;
  /** For artifact-written: the file the session wrote. */
  readonly file?: string | undefined;
}

/** A hook input in the host's own format: the adapter's event name and the raw stdin. */
export interface HookInput {
  readonly hostEvent: string;
  readonly raw: string;
}

export interface ContractFixture {
  readonly name: string;
  make(service: BrainService, cwd: string): HostAdapter;
  /** The host-format hook input for an event, or null when the host has no hook for it. */
  input(event: LifecycleEvent, context: EventContext): HookInput | null;
  /** The MCP server's environment on that host. */
  readonly launchEnv: Readonly<Record<string, string>>;
  /** For a host whose adapter wraps its text (OpenCode's neutral JSON): the text inside. */
  unwrap?(output: string): string;
  /** "all" for a host with hooks; "fallback" for one that only has tools. */
  readonly rows: "all" | "fallback";
  /**
   * False for an adapter the registry does not advertise yet (a host whose hooks the owner has not
   * live-checked): the MCP server then does not adopt that host's hook session, so a checkpoint
   * made through a tool is filed under a session of its own. Default true.
   */
  readonly advertised?: boolean;
  /** True where the pre-tool hook only adds context and never asks (Codex, until live-checked). */
  readonly contextOnlyToolCheck?: boolean;
}

type Handler = (args: Record<string, unknown>, extra?: unknown) => unknown;
interface ToolReply {
  readonly content: readonly { readonly text: string }[];
  readonly isError?: boolean;
}
interface Captured {
  readonly handler: Handler;
  readonly schema: { safeParse(value: unknown): { success: boolean; data?: unknown } };
}

const PROJECT = "proj";
const TASK = "deploy billing after the release";

/** What `brain hook` gives its service (src/cli/main.ts). */
const HOOK_BUSY_TIMEOUT_MS = 500;
/** openDb's default, which `brain mcp` uses (src/storage/db.ts). */
const PRODUCTION_BUSY_TIMEOUT_MS = 5000;

/** The tools a server registers, captured as it registers them. No production seam needed. */
export function captureTools(build: () => McpServer): {
  server: McpServer;
  tools: Map<string, Captured>;
} {
  const tools = new Map<string, Captured>();
  const proto = McpServer.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const original = proto["registerTool"];
  if (original === undefined) throw new Error("McpServer has no registerTool");
  const spy = vi.spyOn(proto, "registerTool").mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    const config = args[1] as { inputSchema: Captured["schema"] };
    tools.set(args[0] as string, { handler: args[2] as Handler, schema: config.inputSchema });
    return original.apply(this, args);
  });
  try {
    return { server: build(), tools };
  } finally {
    spy.mockRestore();
  }
}

export interface Driver {
  readonly service: BrainService;
  readonly cwd: string;
  readonly home: string;
  /** The store folder (an explicit --store, or the one the config file names). */
  readonly storeDir: string;
  readonly adapter: HostAdapter;
  readonly server: McpServer;
  readonly tools: Map<string, Captured>;
  delivery(event: LifecycleEvent): Delivery;
  /** Deliver one event the way this host delivers it. Returns what the host would be handed. */
  send(event: LifecycleEvent, context?: Partial<EventContext>): Promise<string>;
  /** Call one tool with input checked by its own schema. */
  tool(name: string, args: Record<string, unknown>): Promise<ToolReply | "invalid">;
  /** Every session row, raw. */
  rows(): { id: string; host: string; host_session_id: string; cwd: string; role: string }[];
}

type StoreMode = "flag" | "configured" | "none";

/** A world for one row: a project folder, a temp home and a temp store. Never real data. */
export function driver(
  fixture: ContractFixture,
  options: { store?: StoreMode; env?: Record<string, string> } = {},
): Driver {
  const mode = options.store ?? "flag";
  const home = tmpDir("pb-contract-home-");
  const cwd = tmpDir("pb-contract-proj-");
  const storeDir = path.join(tmpDir("pb-contract-store-"), "store");
  if (mode === "configured") {
    initStore(storeDir);
    const configFile = path.join(home, ".config", "project-brain", "config.json");
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify({ version: 1, storeDir }));
  }
  const make = (env: Record<string, string>, transport: "hook" | "mcp" = "hook") =>
    createBrainService({
      env,
      home,
      storeFlag: mode === "flag" ? storeDir : undefined,
      // As the CLI does: a hook gets 500 ms, so a busy store must not hold a session up; the MCP
      // server gets the production default (openDb's busy timeout).
      ...(transport === "hook" ? { busyTimeoutMs: HOOK_BUSY_TIMEOUT_MS } : {}),
    });
  if (mode !== "none") {
    make({}).seed({
      version: 1,
      projects: [{ id: PROJECT, name: "Proj", root: cwd }],
      entries: [
        {
          id: "proj-billing",
          scope: "project",
          scopeKey: PROJECT,
          type: "procedure",
          stability: "decision",
          triggers: ["deploy billing"],
          fact: "Deploy billing only after the migration has run on staging.",
        },
      ],
    });
  }
  const service = make(options.env ?? {});
  const adapter = fixture.make(service, cwd);
  const mcpService = make(options.env ?? {}, "mcp");
  const { server, tools } = captureTools(() =>
    createMcpServer(mcpService, cwd, "contract-process", {
      chatApproval: false,
      host: fixture.launchEnv[HOST_ENV],
    }),
  );

  const tool = async (name: string, args: Record<string, unknown>) => {
    const found = tools.get(name);
    if (found === undefined) throw new Error(`${name} is not registered`);
    const parsed = found.schema.safeParse(args);
    if (!parsed.success) return "invalid" as const;
    return (await found.handler(parsed.data as Record<string, unknown>, {})) as ToolReply;
  };
  const text = (reply: ToolReply | "invalid") =>
    reply === "invalid" ? "" : (reply.content[1]?.text ?? "");

  return {
    service,
    cwd,
    home,
    storeDir,
    adapter,
    server,
    tools,
    delivery: (event) => adapter.advertisement.events[event],
    async send(event, context = {}) {
      const full: EventContext = { sessionId: "host-1", cwd, prompt: TASK, ...context };
      const delivery = adapter.advertisement.events[event];
      if (delivery === "hook") {
        const input = fixture.input(event, full);
        if (input === null) throw new Error(`${fixture.name} advertises ${event} as a hook`);
        const output = adapter.handle(input.hostEvent, input.raw);
        return fixture.unwrap?.(output) ?? output;
      }
      if (delivery === "none") return "";
      // Tool path: only what an agent can actually call. Nothing is invented for the rest.
      switch (event) {
        case "session-start":
          return text(await tool("register_session", {}));
        case "task-start":
          return text(await tool("get_context", { task: full.prompt ?? TASK }));
        case "checkpoint":
          return text(
            await tool("report_checkpoint", { kind: "progress", summary: "Half way through." }),
          );
        case "tool-check":
          return text(await tool("check_action", { command: "rm -rf build" }));
        case "session-close":
          // The host closing the connection is how an MCP-only session ends.
          server.server.onclose?.();
          return "";
        default:
          return "";
      }
    },
    tool,
    rows() {
      const file = path.join(mode === "flag" ? storeDir : storeDir, DB_FILENAME);
      if (!fs.existsSync(file)) return [];
      const db = openDb(file);
      try {
        return db.sqlite
          .prepare("SELECT id, host, host_session_id, cwd, role FROM session")
          .all() as unknown as ReturnType<Driver["rows"]>;
      } finally {
        db.close();
      }
    },
  };
}

/** Output a host may be handed: nothing, labelled data, or the host's own JSON. */
function wellFormed(text: string): boolean {
  if (text === "") return true;
  if (text.startsWith(DATA_LABEL) && text.endsWith(END_LABEL)) return true;
  try {
    return typeof JSON.parse(text) === "object";
  } catch {
    return false;
  }
}

const CONTROL = String.fromCharCode(0, 7, 27) + "[31m";

/**
 * Whether the host delivers this event through its session-start hook (Claude Code's
 * context-refresh is SessionStart with source "compact"). That hook alone may show the one line.
 */
function atSessionStart(d: Driver, event: LifecycleEvent): boolean {
  const names = d.adapter.hookNames;
  return d.delivery(event) === "hook" && names[event] === names["session-start"];
}

export function runContract(fixture: ContractFixture): void {
  const all = fixture.rows === "all";

  describe(`lifecycle contract: ${fixture.name}`, () => {
    // Only for a host with hooks: a tool-only host cannot count prompts or capture artifacts.
    const inOrder = all ? it : it.skip;
    inOrder("in order: start, two tasks, checkpoint, artifact, close", async () => {
      const d = driver(fixture);
      const plan = path.join(d.cwd, "plans", "release-plan.md");
      fs.mkdirSync(path.dirname(plan), { recursive: true });
      fs.writeFileSync(plan, "# Release plan\n\nShip billing.\n");

      expect(wellFormed(await d.send("session-start"))).toBe(true);
      for (let i = 0; i < 2; i += 1) {
        const pack = await d.send("task-start");
        expect(pack.startsWith(DATA_LABEL)).toBe(true);
        expect(pack.endsWith(END_LABEL)).toBe(true);
        expect(pack).toContain("(proj-billing)");
        expect(estimateTokens(pack)).toBeLessThanOrEqual(DEFAULT_LIMITS.maxTokens);
      }
      expect(await d.send("checkpoint")).toMatch(/"session"/);
      await d.send("artifact-written", { file: plan });
      await d.send("session-close");

      const sessions = d.service.listSessions({ cwd: d.cwd });
      const adopted = fixture.advertised !== false;
      // Not advertised: the tool-made checkpoint is a second session, never the host's.
      expect(sessions).toHaveLength(adopted ? 1 : 2);
      const hooked = sessions.find((s) => s.session.promptsSinceRecord === 2);
      expect(hooked).toBeDefined();
      // A close the host does not signal is never recorded.
      expect(hooked?.session.endedAt !== null).toBe(d.delivery("session-close") !== "none");
      if (adopted) expect(hooked?.latest?.summary).toBe("Half way through.");
      else expect(hooked?.latest).toBeFalsy();
      if (d.delivery("artifact-written") === "hook") {
        expect(d.service.listArtifacts({ cwd: d.cwd })).toHaveLength(1);
      }
    });

    it("missing: a task, a close or a checkpoint without a start", async () => {
      const task = driver(fixture);
      await task.send("task-start");
      // A hook sees the session and registers it; a read through a tool never registers one.
      expect(task.rows()).toHaveLength(task.delivery("task-start") === "hook" ? 1 : 0);

      const close = driver(fixture);
      await expect(close.send("session-close")).resolves.toBe("");
      expect(close.rows()).toHaveLength(0);

      const checkpoint = driver(fixture);
      expect(await checkpoint.send("checkpoint")).toMatch(/"session"/);
      expect(checkpoint.rows()).toHaveLength(1);
    });

    it("repeated: start twice, close twice, the same prompt twice", async () => {
      const d = driver(fixture);
      await d.send("session-start");
      await d.send("session-start");
      expect(d.rows()).toHaveLength(1);
      const id = d.rows()[0]?.id;

      await d.send("session-close");
      const ended = d.service.listSessions({ cwd: d.cwd })[0]?.session.endedAt;
      expect(ended !== null).toBe(d.delivery("session-close") !== "none");
      await expect(d.send("session-close")).resolves.toBe("");
      expect(d.service.listSessions({ cwd: d.cwd })[0]?.session.endedAt).toBe(ended);

      // A resumed session keeps its id and is live again.
      await d.send("session-start");
      expect(d.rows().map((r) => r.id)).toEqual([id]);
      expect(d.service.listSessions({ cwd: d.cwd })[0]?.session.endedAt).toBeNull();

      await d.send("task-start");
      await d.send("task-start");
      const prompts = d.service.listSessions({ cwd: d.cwd })[0]?.session.promptsSinceRecord;
      expect(prompts).toBe(d.delivery("task-start") === "hook" ? 2 : 0);
    });

    it("bad input: returns nothing or labelled data, never throws, stores no junk", async () => {
      const d = driver(fixture);
      const huge = "x".repeat(1_000_000);
      const longCwd = `C:\\${"a".repeat(5000)}`;
      const raws = [
        "",
        "not json",
        "[]",
        huge,
        JSON.stringify({ session_id: 42, cwd: d.cwd, prompt: "x" }),
        JSON.stringify({ session_id: "rel", cwd: "relative/dir", prompt: "deploy billing" }),
        JSON.stringify({ session_id: "long", cwd: longCwd, prompt: "deploy billing" }),
        JSON.stringify({ session_id: "ctl", cwd: d.cwd, prompt: `deploy${CONTROL} billing` }),
      ];
      for (const event of LIFECYCLE_EVENTS) {
        if (d.delivery(event) !== "hook") continue;
        const input = fixture.input(event, { sessionId: "s", cwd: d.cwd, prompt: "x" });
        if (input === null) continue;
        for (const raw of raws) {
          let out = "";
          expect(() => (out = d.adapter.handle(input.hostEvent, raw))).not.toThrow();
          expect(wellFormed(out), `${event}: ${raw.slice(0, 40)}`).toBe(true);
        }
      }
      // The tool path: register_session's one argument, checked by its schema and the service.
      const junkRoles = [huge, `a${CONTROL}b`, "<script>", "r".repeat(61)];
      for (const role of [42, ...junkRoles]) {
        const reply = await d.tool("register_session", { role });
        if (reply !== "invalid") expect(reply.isError).toBe(true);
      }
      // The rule lives in the service, not only in the schema.
      for (const role of junkRoles) {
        expect(() =>
          d.service.registerProcessSession({
            cwd: d.cwd,
            hostSession: { host: "mcp", id: "junk" },
            role,
          }),
        ).toThrow(/role/);
      }
      for (const row of d.rows()) {
        expect(row.cwd.length).toBeLessThanOrEqual(1024);
        expect(row.cwd).not.toContain("aaaaaaaaaa");
        expect(row.cwd).not.toMatch(/^relative/);
        expect(row.host_session_id.length).toBeLessThanOrEqual(120);
        expect(row.role).toBe("");
        expect(row.host_session_id).not.toBe("42");
      }
    }, 60_000);

    // In full, this waits out a held lock (15 to 30 s) to bound how long tool events take. Under
    // the commit gate (scripts/gate.mjs sets PB_GATE_FAST) only the hook events run: they return
    // fast, and the safety half (nothing is written while the lock is held) is still checked.
    it("slow store: another writer holds the store; every event still returns in bounded time", async () => {
      const fast = process.env["PB_GATE_FAST"] === "1";
      const d = driver(fixture);
      const plan = path.join(d.cwd, "plans", "p.md");
      fs.mkdirSync(path.dirname(plan), { recursive: true });
      fs.writeFileSync(plan, "# Plan\n");
      const lock = openDb(path.join(d.storeDir, DB_FILENAME));
      // A real write lock: a transaction that has written, held by another connection.
      lock.sqlite.exec("BEGIN IMMEDIATE");
      lock.sqlite.exec("CREATE TABLE contract_lock_probe (x)");
      const toolTimes: number[] = [];
      const events = fast
        ? LIFECYCLE_EVENTS.filter((e) => d.delivery(e) === "hook")
        : LIFECYCLE_EVENTS;
      try {
        for (const event of events) {
          const started = Date.now();
          const out = await d.send(event, { file: plan });
          const took = Date.now() - started;
          if (d.delivery(event) === "hook") {
            // Far below the 15 to 30 s lock wait; the margin covers process start-up when the
            // whole suite runs in parallel (2.0 to 2.5 s was measured there).
            expect(took, event).toBeLessThan(5000);
            expect(wellFormed(out), event).toBe(true);
          } else {
            // The MCP server waits up to its production busy timeout, then answers.
            expect(took, event).toBeLessThan(PRODUCTION_BUSY_TIMEOUT_MS + 2000);
            toolTimes.push(took);
          }
        }
        if (!fast) {
          // The write event through the tool path (a checkpoint) really waited on the lock.
          const checkpoint = await d.tool("report_checkpoint", { kind: "progress", summary: "x" });
          expect(checkpoint).toMatchObject({ isError: true });
        }
      } finally {
        lock.sqlite.exec("ROLLBACK");
        lock.close();
      }
      // Every write was blocked: nothing reached the store while the lock was held.
      expect(d.rows()).toEqual([]);
      if (!fast) {
        expect(Math.max(...toolTimes)).toBeGreaterThanOrEqual(PRODUCTION_BUSY_TIMEOUT_MS - 500);
      }
    }, 60_000);

    it("slow store: the configured store has gone; nothing is recreated", async () => {
      const d = driver(fixture, { store: "configured" });
      fs.rmSync(d.storeDir, { recursive: true, force: true });
      for (const event of LIFECYCLE_EVENTS) {
        const out = await d.send(event);
        if (atSessionStart(d, event)) {
          expect(out).toMatch(/is missing\. Nothing was written/);
        } else if (event === "tool-check" && d.delivery(event) === "hook") {
          // The command sent here is a delete, which is still asked about (owner decision of
          // 2026-12-04). Never an "allow". A host that is context only says it in words instead.
          if (fixture.contextOnlyToolCheck === true) {
            expect(out).toContain('"additionalContext":"Project Brain: ');
            expect(out).not.toContain("permissionDecision");
          } else {
            expect(out).toContain('"permissionDecision":"ask"');
          }
          expect(out).not.toContain("allow");
        } else if (d.delivery(event) === "hook") {
          expect(out, event).toBe("");
        }
      }
      const reply = await d.tool("report_checkpoint", { kind: "progress", summary: "x" });
      expect(reply).toMatchObject({ isError: true });
      expect(fs.existsSync(d.storeDir)).toBe(false);
    });

    it("slow store: not set up; one line at session start only, and the tools say so", async () => {
      const d = driver(fixture, { store: "none" });
      for (const event of LIFECYCLE_EVENTS) {
        const out = await d.send(event);
        if (d.delivery(event) !== "hook") continue;
        expect(out, event).toBe(
          atSessionStart(d, event) ? [DATA_LABEL, NOT_SET_UP, END_LABEL].join("\n") : "",
        );
      }
      const registered = await d.tool("register_session", {});
      expect(registered).toMatchObject({ isError: true });
      expect(registered === "invalid" ? "" : registered.content[1]?.text).toBe(NOT_SET_UP);
      const pack = await d.tool("get_context", { task: TASK });
      const parsed = JSON.parse(pack === "invalid" ? "{}" : (pack.content[1]?.text ?? "{}")) as {
        notice: string;
      };
      expect(parsed.notice).toBe(NOT_SET_UP);
      expect(fs.readdirSync(d.home)).toEqual([]);
    });

    it("slow store: the kill switch leaves the store untouched", async () => {
      const d = driver(fixture, { env: { PROJECT_BRAIN_DISABLED: "1" } });
      const file = path.join(d.storeDir, DB_FILENAME);
      const before = fs.statSync(file).mtimeMs;
      const names = fs.readdirSync(d.storeDir).sort();
      for (const event of LIFECYCLE_EVENTS) {
        const out = await d.send(event);
        if (d.delivery(event) === "hook") expect(out, event).toBe("");
      }
      expect(fs.statSync(file).mtimeMs).toBe(before);
      expect(fs.readdirSync(d.storeDir).sort()).toEqual(names);
    });

    it("honesty: nothing missing is faked, and a pack says what the host misses", async () => {
      const d = driver(fixture);
      for (const event of LIFECYCLE_EVENTS) {
        if (d.delivery(event) === "hook") continue;
        // The harness has no way to fake a hook the host does not have.
        expect(fixture.input(event, { sessionId: "s", cwd: d.cwd }), event).toBeNull();
      }
      const missing = missingCapabilities(d.adapter.advertisement);
      const reply = await d.tool("get_context", { task: TASK });
      const pack = JSON.parse(reply === "invalid" ? "{}" : (reply.content[1]?.text ?? "{}")) as {
        capability: string;
        capabilityNotice: string | null;
      };
      if (missing.length === 0) {
        expect(pack.capability).toBe("full");
        expect(pack.capabilityNotice).toBeNull();
        if (d.delivery("task-start") === "hook") {
          expect(await d.send("task-start")).not.toMatch(/Reduced capability/);
        }
      } else {
        expect(pack.capability).toBe("reduced");
        for (const gap of missing) expect(pack.capabilityNotice).toContain(MISSING_WORDS[gap]);
      }
    });
  });
}
