import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { DEFAULT_LIMITS } from "../src/config/limits.js";
import {
  HOSTS,
  HOST_ENV,
  advertisementOf,
  capabilityFor,
  levelOf,
  sessionAvailability,
} from "../src/install/hosts.js";
import {
  CLAUDE_CODE_ADVERTISEMENT,
  createClaudeCodeAdapter,
} from "../src/plugins/claude-code/hooks.js";
import {
  LIFECYCLE_EVENTS,
  capabilitiesOf,
  missingCapabilities,
  reducedNotice,
} from "../src/plugins/contract/host-adapter.js";
import { createMcpOnlyAdapter, mcpOnlyAdvertisement } from "../src/plugins/mcp-only/adapter.js";
import { createAntigravityAdapter } from "../src/plugins/antigravity/adapter.js";
import { createCodexAdapter } from "../src/plugins/codex/adapter.js";
import { createOpenCodeAdapter } from "../src/plugins/opencode/adapter.js";
import { DATA_LABEL, NOT_SET_UP, renderPack } from "../src/render/pack-text.js";
import { estimateTokens } from "../src/retrieval/tokens.js";
import { createBrainService } from "../src/service/brain-service.js";
import { runContract, type ContractFixture, type EventContext } from "./contract/harness.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

/** Claude Code's hook input, as its hooks receive it on stdin. */
function claudeCodeInput(event: string, c: EventContext) {
  const base = { session_id: c.sessionId, cwd: c.cwd };
  switch (event) {
    case "session-start":
      return { hostEvent: "session-start", raw: JSON.stringify({ ...base, source: "startup" }) };
    case "context-refresh":
      return { hostEvent: "session-start", raw: JSON.stringify({ ...base, source: "compact" }) };
    case "task-start":
      return {
        hostEvent: "user-prompt-submit",
        raw: JSON.stringify({ ...base, prompt: c.prompt ?? "" }),
      };
    case "artifact-written":
      return {
        hostEvent: "post-tool-use",
        raw: JSON.stringify({
          ...base,
          tool_name: "Write",
          tool_input: { file_path: c.file ?? `${c.cwd}/plans/plan.md` },
        }),
      };
    case "approval-prompt":
      return {
        hostEvent: "pre-tool-use",
        raw: JSON.stringify({
          ...base,
          tool_name: "mcp__project-brain__approve_proposal",
          tool_input: { id: 1 },
        }),
      };
    case "tool-check":
      return {
        hostEvent: "pre-tool-check",
        raw: JSON.stringify({ ...base, tool_name: "Bash", tool_input: { command: "rm -rf x" } }),
      };
    case "tool-result":
      return {
        hostEvent: "tool-result",
        raw: JSON.stringify({
          ...base,
          tool_name: "mcp__plugin_project-brain_project-brain__request_handoff",
          tool_input: { command: "netsh x", reason: "r" },
        }),
      };
    case "task-end":
      return { hostEvent: "stop", raw: JSON.stringify({ ...base, stop_hook_active: false }) };
    case "subagent-start":
      return {
        hostEvent: "subagent-start",
        raw: JSON.stringify({ ...base, agent_id: "a1", agent_type: "Explore" }),
      };
    case "session-close":
      return { hostEvent: "session-end", raw: JSON.stringify(base) };
    default:
      // checkpoint and command have no hook in Claude Code.
      return null;
  }
}

const claudeCode: ContractFixture = {
  name: "Claude Code",
  make: (service, cwd) => createClaudeCodeAdapter(service, cwd),
  input: claudeCodeInput,
  launchEnv: { [HOST_ENV]: "claude-code" },
  rows: "all",
};

/** OpenCode's input is what its plugin sends: one neutral shape for every event. */
const openCode: ContractFixture = {
  name: "OpenCode",
  make: (service, cwd) => createOpenCodeAdapter(service, cwd),
  input: (event, c) => {
    if (NO_HOOK.has(event)) return null;
    const base = { session: { id: c.sessionId }, cwd: c.cwd };
    const extra =
      event === "task-start"
        ? { prompt: c.prompt ?? "" }
        : event === "artifact-written"
          ? { tool: "Write", toolInput: { file_path: c.file ?? `${c.cwd}/plans/plan.md` } }
          : {};
    return { hostEvent: event, raw: JSON.stringify({ ...base, ...extra }) };
  },
  unwrap: (output) =>
    output === "" ? "" : ((JSON.parse(output) as { text?: string }).text ?? output),
  launchEnv: { [HOST_ENV]: "opencode" },
  rows: "all",
};
/** What OpenCode has no hook for (the harness never delivers these by hook). */
const NO_HOOK = new Set([
  "checkpoint",
  "command",
  "approval-prompt",
  "tool-check",
  "tool-result",
  "subagent-start",
  "session-close",
]);

/** Codex's input is its documented hook JSON (tests/fixtures/hosts). */
const codex: ContractFixture = {
  name: "Codex (hooks, not yet advertised)",
  make: (service, cwd) => createCodexAdapter(service, cwd),
  input: (event, c) => {
    const base = { session_id: c.sessionId, cwd: c.cwd };
    switch (event) {
      case "session-start":
        return { hostEvent: "session-start", raw: JSON.stringify({ ...base, source: "startup" }) };
      case "task-start":
        return {
          hostEvent: "user-prompt-submit",
          raw: JSON.stringify({ ...base, prompt: c.prompt ?? "" }),
        };
      case "tool-check":
        return {
          hostEvent: "pre-tool-check",
          raw: JSON.stringify({ ...base, tool_name: "Bash", tool_input: { command: "rm -rf x" } }),
        };
      case "tool-result":
        return {
          hostEvent: "tool-result",
          raw: JSON.stringify({ ...base, tool_name: "Bash", tool_input: { command: "echo x" } }),
        };
      default:
        return null;
    }
  },
  unwrap: (output) => {
    if (output === "") return "";
    const body = JSON.parse(output) as { hookSpecificOutput?: { additionalContext?: string } };
    const text = body.hookSpecificOutput?.additionalContext ?? output;
    // A pack is read as text; anything else stays as the JSON the host is handed.
    return text.startsWith(DATA_LABEL) ? text : output;
  },
  launchEnv: { [HOST_ENV]: "codex" },
  rows: "all",
  advertised: false,
  contextOnlyToolCheck: true,
};

/** Antigravity's input is its documented hook JSON, with the project in workspacePaths. */
const antigravity: ContractFixture = {
  name: "Antigravity (plugin hooks, not yet advertised)",
  make: (service, cwd) => createAntigravityAdapter(service, cwd),
  input: (event, c) => {
    const base = { conversationId: c.sessionId, cwd: c.cwd, workspacePaths: [c.cwd] };
    switch (event) {
      case "session-start":
        return { hostEvent: "session-start", raw: JSON.stringify(base) };
      case "task-start":
        return {
          hostEvent: "pre-invocation",
          raw: JSON.stringify({ ...base, invocationNum: 0, lastUserInput: c.prompt ?? "" }),
        };
      case "tool-result":
        return {
          hostEvent: "post-tool-use",
          raw: JSON.stringify({
            ...base,
            toolCall: { name: "run_command", args: { CommandLine: "echo x" } },
          }),
        };
      default:
        return null;
    }
  },
  unwrap: (output) => {
    if (output === "") return "";
    const body = JSON.parse(output) as {
      injectSteps?: { systemMessage?: { systemMessage?: string } }[];
    };
    return body.injectSteps?.[0]?.systemMessage?.systemMessage ?? output;
  },
  launchEnv: { [HOST_ENV]: "antigravity" },
  rows: "all",
  advertised: false,
};

const mcpOnly: ContractFixture = {
  name: "MCP-only (Codex CLI)",
  make: () => createMcpOnlyAdapter("codex"),
  input: () => null,
  launchEnv: { [HOST_ENV]: "codex" },
  rows: "fallback",
};

runContract(claudeCode);
runContract(openCode);
runContract(codex);
runContract(antigravity);
runContract(mcpOnly);

describe("PROJECT_BRAIN_HOST in install entries (B.3)", () => {
  async function install(host: string): Promise<{ text: string; file: string }> {
    const home = tmpDir("pb-install-home-");
    const file = path.join(home, "mcp.json");
    const out: string[] = [];
    const io: CliIo = {
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      readStdin: () => Promise.resolve(""),
      startMcp: () => Promise.resolve(),
      confirm: () => Promise.resolve(false),
      interactive: false,
      env: {},
      cwd: home,
      moduleDir: home,
      bundlePath: path.join(home, "brain.mjs"),
      home,
      appData: path.join(home, "AppData", "Roaming"),
    };
    await runCli(["install", "--host", host, "--config", file], io);
    return { text: out.join("\n"), file };
  }

  it("a json-merge entry carries the host's id; nothing is written without --yes", async () => {
    const { text, file } = await install("cursor");
    expect(text).toContain('"PROJECT_BRAIN_HOST": "cursor"');
    expect(fs.existsSync(file)).toBe(false);
  });

  it("a printed command says to set it; the plugin host's own .mcp.json already does", async () => {
    expect((await install("codex")).text).toContain(
      "Also set the environment variable PROJECT_BRAIN_HOST=codex",
    );
    expect((await install("claude-code")).text).not.toContain("PROJECT_BRAIN_HOST");
  });
});

describe("Hermes steps", () => {
  it("print the config path as an open item, never as a fact, and edit nothing", async () => {
    const home = tmpDir("pb-hermes-home-");
    const out: string[] = [];
    const io: CliIo = {
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      readStdin: () => Promise.resolve(""),
      startMcp: () => Promise.resolve(),
      confirm: () => Promise.resolve(false),
      interactive: false,
      env: {},
      cwd: home,
      moduleDir: home,
      bundlePath: path.join(home, "brain.mjs"),
      home,
      appData: path.join(home, "AppData", "Roaming"),
    };
    expect(await runCli(["install", "--host", "hermes", "--yes"], io)).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("OPEN ITEM");
    expect(text).toContain("hermes mcp --help");
    expect(text).not.toMatch(/Add to ~\/\.hermes/);
    expect(text).toContain('  project-brain:\n    command: "node"');
    expect(text).toContain("PROJECT_BRAIN_HOST=hermes");
    expect(text).toContain("YAML is not edited automatically");
    expect(text).toContain("Hermes calls get_context itself");
    expect(fs.readdirSync(home)).toEqual([]);
  });
});

describe("the advertisement (4.1.1)", () => {
  it("is the single source of the capability booleans", () => {
    const adapter = createClaudeCodeAdapter(testBrain().service, ".");
    expect(adapter.advertisement).toBe(CLAUDE_CODE_ADVERTISEMENT);
    expect(adapter.capabilities).toEqual(capabilitiesOf(adapter.advertisement));
    expect(Object.keys(adapter.advertisement.events).sort()).toEqual([...LIFECYCLE_EVENTS].sort());
    expect(missingCapabilities(adapter.advertisement)).toEqual([]);
    // Shown to work on a live host (docs/evidence/vision-wave3.md).
    expect(adapter.advertisement.events["subagent-start"]).toBe("hook");
    for (const event of LIFECYCLE_EVENTS) {
      // A hook name exactly for the events delivered by hook.
      expect(adapter.hookNames[event] !== undefined, event).toBe(
        adapter.advertisement.events[event] === "hook",
      );
    }
  });

  it("an MCP-only host has no hooks, handles nothing and misses all five capabilities", () => {
    const adapter = createMcpOnlyAdapter("cursor");
    expect(adapter.hookNames).toEqual({});
    expect(adapter.handle("session-start", "{}")).toBe("");
    // There is no MCP close-session tool; idle sessions expire instead.
    expect(adapter.advertisement.events["session-close"]).toBe("none");
    expect(adapter.capabilities).toMatchObject({ sessionStart: false, taskStartInjection: false });
    expect(missingCapabilities(adapter.advertisement)).toEqual([
      "automatic-context",
      "artifact-capture",
      "session-tracking",
      "compaction-notice",
      "action-check",
    ]);
  });
});

describe("session availability", () => {
  it("a hook host: available, with nothing to add", () => {
    expect(sessionAvailability({ host: "claude-code", via: "tool" })).toEqual({
      state: "available",
      reason: null,
    });
    expect(sessionAvailability(undefined)).toEqual({ state: "available", reason: null });
    expect(sessionAvailability({ host: "codex", via: "cli" })).toEqual({
      state: "available",
      reason: null,
    });
  });

  it("an MCP-only host: available, but only what agents register", () => {
    expect(sessionAvailability({ host: "codex", via: "tool" })).toEqual({
      state: "available",
      reason: "only sessions an agent registers appear",
    });
  });

  it("a host that advertises no checkpoints: unavailable", () => {
    const silent = mcpOnlyAdvertisement("silent");
    const found = sessionAvailability(
      { host: "silent", via: "tool" },
      { ...silent, events: { ...silent.events, checkpoint: "none" } },
    );
    expect(found.state).toBe("unavailable");
    expect(found.reason).toEqual(expect.any(String));
  });
});

describe("reduced packs (4.5.1)", () => {
  function seeded() {
    const brain = testBrain();
    const cwd = tmpDir("pb-reduced-");
    brain.service.seed({
      version: 1,
      projects: [{ id: "proj", name: "Proj", root: cwd }],
      entries: [
        {
          id: "proj-billing",
          scope: "project",
          scopeKey: "proj",
          type: "procedure",
          stability: "decision",
          triggers: ["deploy billing"],
          fact: "Deploy billing only after the migration has run on staging.",
        },
      ],
    });
    return { brain, cwd };
  }
  const task = "deploy billing now";

  it("Claude Code through its hook: full, no notice", () => {
    const { brain, cwd } = seeded();
    const pack = brain.service.getContext({
      task,
      cwd,
      channel: { host: "claude-code", via: "hook" },
    });
    expect(pack).toMatchObject({ capability: "full", capabilityNotice: null });
    expect(renderPack(pack)).not.toMatch(/Reduced capability/);
  });

  it("Claude Code through a tool, launched with PROJECT_BRAIN_HOST=claude-code: full", () => {
    const { brain, cwd } = seeded();
    const pack = brain.service.getContext({
      task,
      cwd,
      channel: { host: "claude-code", via: "tool" },
    });
    expect(pack).toMatchObject({ capability: "full", capabilityNotice: null });
  });

  it("a level A host: reduced, with its name and what it misses, inside the block", () => {
    const { brain, cwd } = seeded();
    const pack = brain.service.getContext({ task, cwd, channel: { host: "codex", via: "tool" } });
    expect(pack.capability).toBe("reduced");
    expect(pack.capabilityNotice).toBe(
      "Reduced capability on Codex CLI: no automatic context, no plan capture, no session tracking, no compaction notice, no pre-tool check. Call register_session once, then get_context at each task start.",
    );
    const text = renderPack(pack);
    expect(text.split("\n")[2]).toBe(pack.capabilityNotice);
    expect(pack.resolution.estimatedTokens).toBe(estimateTokens(text));
    // get_constraints carries the same stamp.
    expect(
      brain.service.getConstraints({ task, cwd, channel: { host: "codex", via: "tool" } })
        .capability,
    ).toBe("reduced");
  });

  it("no PROJECT_BRAIN_HOST: reduced, for 'this host'", () => {
    const { brain, cwd } = seeded();
    const pack = brain.service.getContext({ task, cwd, channel: { host: "unknown", via: "tool" } });
    expect(pack.capability).toBe("reduced");
    expect(pack.capabilityNotice).toMatch(/^Reduced capability on this host: /);
  });

  it("the owner at the CLI is not a host: full", () => {
    const { brain, cwd } = seeded();
    expect(brain.service.getContext({ task, cwd }).capability).toBe("full");
    expect(capabilityFor({ host: "codex", via: "cli" }).capability).toBe("full");
  });

  it("not set up: reduced plus NOT_SET_UP", () => {
    const service = createBrainService({ env: {}, home: tmpDir("pb-empty-home-") });
    const pack = service.getContext({ task, cwd: ".", channel: { host: "codex", via: "tool" } });
    expect(pack).toMatchObject({ capability: "reduced", notice: NOT_SET_UP });
    expect(pack.capabilityNotice).toMatch(/^Reduced capability on Codex CLI/);
  });

  it("a pack that fills the budget stays within the cap with the notice", () => {
    const brain = testBrain();
    const cwd = tmpDir("pb-full-");
    brain.service.seed({
      version: 1,
      projects: [{ id: "proj", name: "Proj", root: cwd }],
      entries: Array.from({ length: 30 }, (_, i) => ({
        id: `proj-long-${String(i)}`,
        scope: "project",
        scopeKey: "proj",
        type: "fact",
        stability: "decision",
        triggers: ["deploy billing"],
        fact: `Billing deploy fact number ${String(i)}: ${"the release train waits for the staging migration and the ledger check ".repeat(4)}`,
      })),
    });
    const limits = { ...DEFAULT_LIMITS, maxTokens: 400 };
    const service = brain.with({ limits });
    const full = service.getContext({ task, cwd });
    const reduced = service.getContext({ task, cwd, channel: { host: "codex", via: "tool" } });
    expect(full.resolution.omitted).toBeGreaterThan(0);
    for (const pack of [full, reduced]) {
      expect(estimateTokens(renderPack(pack))).toBeLessThanOrEqual(limits.maxTokens);
    }
    expect(renderPack(reduced)).toContain(reduced.capabilityNotice ?? "missing");
    // The notice takes room, so the reduced pack holds no more entries than the full one.
    expect(reduced.subjectKit.length).toBeLessThanOrEqual(full.subjectKit.length);
  });

  it("the notice stays under 200 characters for every registry host", () => {
    for (const host of HOSTS) {
      const notice = capabilityFor({ host: host.id, via: "tool" }).capabilityNotice;
      const complete = missingCapabilities(advertisementOf(host.id)).length === 0;
      if (levelOf(host.id) === "B" && complete) expect(notice, host.id).toBeNull();
      else expect(notice?.length ?? 0, host.id).toBeLessThan(200);
    }
    const all = missingCapabilities(mcpOnlyAdvertisement("x"));
    expect(reducedNotice("N".repeat(80), all).length).toBeLessThan(200);
  });
});
