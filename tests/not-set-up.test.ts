import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpServer } from "../src/mcp/server.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { DATA_LABEL, END_LABEL, NOT_SET_UP } from "../src/render/pack-text.js";
import {
  StoreMissingError,
  createBrainService,
  initStore,
  type BrainService,
} from "../src/service/brain-service.js";
import { cleanup, repoRoot, tmpDir } from "./helpers.js";

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

const bundle = path.join(repoRoot, "plugin", "server", "brain.mjs");
const NOT_SET_UP_BLOCK = [DATA_LABEL, NOT_SET_UP, END_LABEL].join("\n");

/** An empty home: no config file, no store, and no PROJECT_BRAIN_HOME. */
function emptyHome(): { home: string; service: BrainService } {
  const home = tmpDir("pb-nohome-");
  return { home, service: createBrainService({ env: {}, home }) };
}

function configFileOf(home: string): string {
  return path.join(home, ".config", "project-brain", "config.json");
}

function configure(home: string, storeDir: string): void {
  fs.mkdirSync(path.dirname(configFileOf(home)), { recursive: true });
  fs.writeFileSync(configFileOf(home), JSON.stringify({ version: 1, storeDir }));
}

/** Every file below `dir`, to show that nothing was created. */
function files(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

const hookInput = (cwd: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ session_id: "host-1", cwd, ...extra });

describe("hooks when Project Brain is not set up (4.3.4)", () => {
  it("session start shows the one labelled line, the other hooks print nothing, nothing is created", () => {
    const { home, service } = emptyHome();
    const adapter = createClaudeCodeAdapter(service, home);
    expect(adapter.handle("session-start", hookInput(home))).toBe(NOT_SET_UP_BLOCK);
    expect(adapter.handle("session-start", hookInput(home, { source: "compact" }))).toBe(
      NOT_SET_UP_BLOCK,
    );
    expect(adapter.handle("user-prompt-submit", hookInput(home, { prompt: "fix it" }))).toBe("");
    expect(
      adapter.handle(
        "post-tool-use",
        hookInput(home, { tool_name: "Write", tool_input: { file_path: path.join(home, "p.md") } }),
      ),
    ).toBe("");
    expect(
      adapter.handle(
        "pre-tool-use",
        hookInput(home, {
          tool_name: "mcp__project-brain__approve_proposal",
          tool_input: { id: 1 },
        }),
      ),
    ).toBe("");
    expect(adapter.handle("session-end", hookInput(home))).toBe("");
    expect(files(home)).toEqual([]);
  });

  it("says why when the config file cannot be used", () => {
    const { home, service } = emptyHome();
    fs.mkdirSync(path.dirname(configFileOf(home)), { recursive: true });
    fs.writeFileSync(configFileOf(home), "{ broken");
    const text = createClaudeCodeAdapter(service, home).handle("session-start", hookInput(home));
    expect(text).toBe(
      [
        DATA_LABEL,
        `Project Brain's config file ${configFileOf(home)} is not valid: run brain doctor.`,
        END_LABEL,
      ].join("\n"),
    );
  });
});

type Handler = (args: Record<string, unknown>, extra?: unknown) => unknown;
interface ToolReply {
  readonly content: readonly { readonly text: string }[];
  readonly isError?: boolean;
}

/** The tool handlers a server registers, captured as it registers them. */
function captureTools(service: BrainService, cwd: string): Map<string, Handler> {
  const tools = new Map<string, Handler>();
  // Reached by name, so neither the overload's deprecation nor method binding gets in the way.
  const proto = McpServer.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const original = proto["registerTool"];
  if (original === undefined) throw new Error("McpServer has no registerTool");
  vi.spyOn(proto, "registerTool").mockImplementation(function (this: unknown, ...args: unknown[]) {
    tools.set(args[0] as string, args[2] as Handler);
    return original.apply(this, args);
  });
  createMcpServer(service, cwd, "process-1", { chatApproval: true });
  return tools;
}

/** Inputs that pass each tool's own checks, so only the missing store can stop it. */
const INPUTS: Readonly<Record<string, Record<string, unknown>>> = {
  continue_context: {
    handle: "continuation-handle-0001",
    task: "add a migration",
    revision: 0,
  },
  get_context: { task: "add a migration" },
  search_memory: { query: "migration" },
  get_entry: { id: "e1" },
  get_revision_history: { id: "e1" },
  find_project: { query: "" },
  list_artifacts: {},
  get_artifact: { id: "a1" },
  track_artifact: { path: "plan.md" },
  report_checkpoint: { kind: "start", summary: "Starting the migration." },
  save_session_record: { title: "Migration work" },
  report_task_outcome: { task: "Migration work", outcome: "done-from-pack" },
  note_activity: { topic: "sqlite", asked: "How WAL works." },
  list_sessions: {},
  get_session: { id: "ses-1" },
  submit_proposal: {
    text: "Migrations run in one transaction.",
    reason: "Seen while working.",
    sourceClass: "observed",
    type: "fact",
    triggers: ["migration"],
  },
  submit_finding: {
    text: "Migrations run in one transaction.",
    reason: "Seen while working.",
    triggers: ["migration"],
  },
  propose_decision: {
    text: "Use one transaction per migration.",
    reason: "The user said so.",
    triggers: ["migration"],
  },
  get_constraints: { task: "add a migration" },
  request_handoff: { command: "netsh x", reason: "Needs rights." },
  list_handoffs: {},
  park_handoff: { id: 1, note: "Later." },
  check_action: { command: "rm -rf build" },
  mark_entry: { entryId: "e1", kind: "helpful" },
  get_class_card: {},
  verify_finding: { proposalId: 1, evidence: { kind: "tool", pointer: "ran it" } },
  report_skill_outcome: { entryId: "e1", outcome: "success" },
  report_signal: { entryId: "e1", signal: "unhelpful" },
  record_learning: {
    items: [
      { type: "fact", text: "A fact.", triggers: ["x"], source: "observed", basis: "own-action" },
    ],
  },
  submit_decision_batch: {
    decisions: [{ text: "A decision.", rationale: "Why.", triggers: ["x"] }],
  },
  get_index: {},
  withdraw_proposal: { id: 1 },
  approve_proposal: { id: 1 },
  reject_proposal: { id: 1 },
  resolve_conflict: { id: 1, outcome: "reject" },
  register_session: {},
  brain_status: {},
};

async function call(tools: Map<string, Handler>, name: string): Promise<ToolReply> {
  const handler = tools.get(name);
  if (handler === undefined) throw new Error(`${name} is not registered`);
  return (await handler(INPUTS[name] ?? {}, {})) as ToolReply;
}

describe("MCP tools when Project Brain is not set up (4.3.4)", () => {
  it("every tool answers with the notice alone; get_context and brain_status still answer", async () => {
    const { home, service } = emptyHome();
    const tools = captureTools(service, home);
    expect([...tools.keys()].sort()).toEqual(Object.keys(INPUTS).sort());
    for (const name of tools.keys()) {
      const reply = await call(tools, name);
      const text = reply.content[1]?.text ?? "";
      if (name === "get_context" || name === "get_constraints") {
        // Both packs say why there is nothing, the same from MCP as from the CLI (C8).
        expect(reply.isError, name).toBeUndefined();
        expect((JSON.parse(text) as { notice: string }).notice).toBe(NOT_SET_UP);
      } else if (name === "brain_status") {
        expect(reply.isError, name).toBeUndefined();
        const status = JSON.parse(text) as {
          store: { resolved: boolean; notice: string; problem: string };
        };
        expect(status.store).toMatchObject({ resolved: false, notice: NOT_SET_UP });
        expect(status.store.problem).toMatch(/brain setup/);
      } else {
        expect(reply.isError, name).toBe(true);
        expect(text, name).toBe(NOT_SET_UP);
      }
    }
    expect(files(home)).toEqual([]);
  });

  it("a running server picks the store up as soon as setup has written the config", async () => {
    const { home, service } = emptyHome();
    const tools = captureTools(service, home);
    const before = await call(tools, "report_checkpoint");
    expect(before.content[1]?.text).toBe(NOT_SET_UP);

    const store = path.join(home, ".project-brain");
    initStore(store);
    configure(home, store);

    const pack = JSON.parse((await call(tools, "get_context")).content[1]?.text ?? "{}") as {
      notice: string;
    };
    expect(pack.notice).not.toBe(NOT_SET_UP);
    const after = await call(tools, "report_checkpoint");
    expect(after.isError).toBeUndefined();
    expect(service.status().store).toMatchObject({
      resolved: true,
      source: "user-config",
      dir: store,
    });
  });
});

describe("a configured store that has gone (F5)", () => {
  it("refuses reads and writes, never recreates it, and says so at session start", async () => {
    const { home, service } = emptyHome();
    const store = path.join(home, "store");
    initStore(store);
    configure(home, store);
    expect(service.isSetUp()).toBe(true);
    fs.rmSync(store, { recursive: true, force: true });

    expect(service.isSetUp()).toBe(false);
    expect(() =>
      service.saveProject({
        id: "p",
        name: "P",
        root: home,
        aliases: [],
        domains: [],
        purpose: "",
        visibility: "shared-on-request",
      }),
    ).toThrow(StoreMissingError);
    expect(() => service.searchMemory({ cwd: home, query: "x" })).toThrow(/is missing/);
    expect(() => service.backup()).toThrow(StoreMissingError);
    expect(fs.existsSync(store)).toBe(false);

    const status = service.status();
    expect(status.store).toMatchObject({ resolved: true, exists: false, source: "user-config" });
    expect(status.store.notice).toBe(
      `The store at ${store} is missing. Nothing was written. Run brain doctor.`,
    );
    const adapter = createClaudeCodeAdapter(service, home);
    expect(adapter.handle("session-start", hookInput(home))).toBe(
      [DATA_LABEL, status.store.notice, END_LABEL].join("\n"),
    );
    expect(adapter.handle("user-prompt-submit", hookInput(home, { prompt: "go" }))).toBe("");

    const tools = captureTools(service, home);
    const reply = await call(tools, "report_checkpoint");
    expect(reply).toMatchObject({ isError: true });
    expect(reply.content[1]?.text).toBe(status.store.notice);
    expect(fs.existsSync(store)).toBe(false);
  });

  it("an explicit --store or PROJECT_BRAIN_HOME is still created on first write", () => {
    const home = tmpDir("pb-home-");
    const flagged = path.join(home, "flagged");
    const viaFlag = createBrainService({ env: {}, home, storeFlag: flagged });
    expect(viaFlag.isSetUp()).toBe(true);
    expect(viaFlag.status().store.notice).toBeNull();
    viaFlag.exportMarkdown();
    expect(fs.existsSync(path.join(flagged, "brain.db"))).toBe(true);
  });
});

describe("the config file is the one under the given home (F6)", () => {
  it("reads <home>/.config/project-brain/config.json, never the real home's", () => {
    const home = tmpDir("pb-home-");
    const store = path.join(home, "mine");
    const service = createBrainService({ env: {}, home });
    expect(service.status().store).toMatchObject({ resolved: false, notice: NOT_SET_UP });
    configure(home, store);
    expect(service.status().store).toMatchObject({
      resolved: true,
      source: "user-config",
      dir: store,
    });
  });
});

describe("the bundle when not set up", () => {
  /** A minimal environment: the temp home, and nothing that names a store. */
  function envFor(home: string): NodeJS.ProcessEnv {
    return {
      PATH: process.env["PATH"],
      SystemRoot: process.env["SystemRoot"],
      USERPROFILE: home,
      HOME: home,
      APPDATA: path.join(home, "AppData", "Roaming"),
      LOCALAPPDATA: path.join(home, "AppData", "Local"),
    };
  }

  function run(file: string, home: string, args: string[], input: string) {
    return spawnSync(process.execPath, [file, ...args], {
      cwd: home,
      env: envFor(home),
      input,
      encoding: "utf8",
      timeout: 30_000,
    });
  }

  it("reports not set up from plugin/server in place and from a host's plugin cache", () => {
    const home = tmpDir("pb-bundle-home-");
    const cache = path.join(
      tmpDir("pb-fake-cache-"),
      ".claude",
      "plugins",
      "cache",
      "project-brain",
      "project-brain",
      "0.1.0",
      "server",
    );
    fs.mkdirSync(cache, { recursive: true });
    fs.copyFileSync(bundle, path.join(cache, "brain.mjs"));
    for (const file of [bundle, path.join(cache, "brain.mjs")]) {
      const start = run(file, home, ["hook", "session-start"], hookInput(home));
      expect(start.status, `${file}: ${start.stderr}`).toBe(0);
      expect(start.stdout.trim(), file).toBe(NOT_SET_UP_BLOCK);
      const prompt = run(
        file,
        home,
        ["hook", "user-prompt-submit"],
        hookInput(home, { prompt: "x" }),
      );
      expect(prompt.stdout, file).toBe("");
      const status = run(file, home, ["status"], "");
      const parsed = JSON.parse(status.stdout) as { store: { resolved: boolean; notice: string } };
      expect(parsed.store, file).toMatchObject({ resolved: false, notice: NOT_SET_UP });
    }
    expect(files(home)).toEqual([]);
  }, 30_000);
});
