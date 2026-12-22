import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli/main.js";
import { TUNING } from "../src/config/tuning.js";
import { publicPack } from "../src/domain/pack.js";
import { createMcpServer } from "../src/mcp/server.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { estimateTokens } from "../src/retrieval/tokens.js";
import { route } from "../src/service/router.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { remindersOf } from "./eval-world.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// The lane of a task on its trace (wave 5b).

afterEach(cleanup);

const PROMPT = "deploy billing";

interface Row {
  readonly trace: string;
  readonly kind: string;
  readonly ref: string | null;
  readonly detail: string;
}

const events = (w: LearningWorld): Row[] =>
  w.withDb(
    (db) =>
      db.sqlite
        .prepare("SELECT trace_id AS trace, kind, ref, detail FROM trace_event ORDER BY id")
        .all() as unknown as Row[],
  );

const routes = (w: LearningWorld) =>
  events(w)
    .filter((r) => r.kind === "route")
    .map((r) => ({ lane: r.ref, detail: JSON.parse(r.detail) as unknown }));

function hooks(w: LearningWorld, service = w.service) {
  const adapter = createClaudeCodeAdapter(service, w.shop, { home: w.home });
  const send = (event: string, body: Record<string, unknown>) =>
    adapter.handle(event, JSON.stringify({ session_id: "s1", cwd: w.shop, ...body }));
  send("session-start", { source: "startup" });
  return {
    prompt: (text = PROMPT) => send("user-prompt-submit", { prompt: text }),
    run: (command: string) => send("tool-result", { tool_name: "Bash", tool_input: { command } }),
    fail: (command: string) =>
      send("tool-failure", { tool_name: "Bash", tool_input: { command }, error: "exit 1" }),
    check: (command: string) =>
      send("pre-tool-check", { tool_name: "Bash", tool_input: { command } }),
  };
}

const ask = (w: LearningWorld, task = PROMPT) =>
  w.service.getContext({ task, cwd: w.shop, hostSession: w.mcp("server-1") });

describe("the route on a trace", () => {
  it("follows the retrieval of the prompt, before what the task runs", () => {
    const w = learningWorld();
    const claude = hooks(w);
    claude.prompt();
    claude.run("git status");
    expect(events(w).map((r) => r.kind)).toEqual(["retrieval", "route", "tool"]);
    expect(routes(w)).toEqual([{ lane: "routine", detail: { reasons: ["strong-match"] } }]);
  });

  it("holds the lane and fixed words only", () => {
    const w = learningWorld();
    hooks(w).prompt("deploy billing for the zebra quarry");
    const route = events(w).find((r) => r.kind === "route");
    expect(route?.ref).toBe("routine");
    expect(route?.detail).toBe('{"reasons":["strong-match"]}');
  });

  it("stands when the task asks again, from a sub-agent too", () => {
    const w = learningWorld();
    const claude = hooks(w);
    claude.prompt();
    // A sub-agent calls the same server process, on its parent's trace.
    ask(w, "something nothing stored covers");
    ask(w, "ledger format");
    expect(events(w).filter((r) => r.kind === "retrieval")).toHaveLength(3);
    expect(routes(w).map((r) => r.lane)).toEqual(["routine"]);
  });

  it("is made afresh for the next prompt", () => {
    const w = learningWorld();
    const claude = hooks(w);
    claude.prompt();
    claude.prompt("something nothing stored covers");
    expect(routes(w).map((r) => r.lane)).toEqual(["routine", "full"]);
    expect(new Set(events(w).map((r) => r.trace)).size).toBe(2);
  });

  it("is recorded for a host that only has the server", () => {
    const w = learningWorld();
    ask(w);
    expect(routes(w).map((r) => r.lane)).toEqual(["routine"]);
  });

  it("is not recorded for get_constraints or the command line", () => {
    const w = learningWorld();
    w.service.getConstraints({ task: PROMPT, cwd: w.shop, hostSession: w.mcp("server-1") });
    w.service.getContext({ task: PROMPT, cwd: w.shop });
    expect(routes(w)).toEqual([]);
  });

  it("changes nothing in the pack when it cannot be written", () => {
    const w = learningWorld();
    w.withDb((db) => {
      db.sqlite.exec(
        `CREATE TRIGGER no_route BEFORE INSERT ON trace_event WHEN NEW.kind = 'route'
         BEGIN SELECT RAISE(ABORT, 'no'); END`,
      );
    });
    const refused = ask(w);
    expect(routes(w)).toEqual([]);
    w.withDb((db) => {
      db.sqlite.exec("DROP TRIGGER no_route");
    });
    expect(JSON.stringify(ask(w))).toBe(JSON.stringify(refused));
    expect(routes(w)).toHaveLength(1);
  });

  it("changes nothing in the pack while another writer holds the store", () => {
    const w = learningWorld();
    const open = ask(w);
    const before = events(w);
    const holder = openDb(path.join(w.storeDir, DB_FILENAME));
    holder.sqlite.exec("BEGIN IMMEDIATE");
    let locked: unknown;
    try {
      locked = ask(w);
    } finally {
      holder.sqlite.exec("ROLLBACK");
      holder.close();
    }
    expect(JSON.stringify(locked)).toBe(JSON.stringify(open));
    expect(events(w)).toEqual(before);
  });

  it("is not recorded with the kill switch", () => {
    const w = learningWorld();
    const off = hooks(w, w.with({ env: { PROJECT_BRAIN_DISABLED: "1" } }));
    expect(off.prompt()).toBe("");
    expect(events(w)).toEqual([]);
  });
});

/** `work` with the advice line switched on, as a commit that turns it on would. */
function shown<T>(work: () => T): T {
  const switches = TUNING as { routeShown: boolean };
  switches.routeShown = true;
  try {
    return work();
  } finally {
    switches.routeShown = false;
  }
}

const ADVICE = "advice from stored matches, not permission; rules may be missing";

describe("the advice line", () => {
  const session = () => {
    const w = learningWorld();
    const claude = hooks(w);
    return { prompt: claude.prompt(), failed: claude.fail("pnpm test") };
  };

  it("is off, and then no hook output names a lane", () => {
    expect(TUNING.routeShown).toBe(false);
    const off = session();
    expect(off.prompt).not.toContain(ADVICE);
    expect(off.prompt.toLowerCase()).not.toContain("lane");
    expect(off.failed).toBe("");
  });

  it("when on, adds one line to the prompt's context and says so on a hand-up", () => {
    const off = session();
    const on = shown(session);
    const line = `Suggested lane: routine (${ADVICE}).`;
    expect(on.prompt.split(line)).toHaveLength(2);
    // Only that line is added; the session ids and times of the two runs differ elsewhere.
    expect(on.prompt.split("\n")).toHaveLength(off.prompt.split("\n").length + 1);
    expect(on.failed).toContain("PostToolUseFailure");
    expect(on.failed).toContain(
      `After a surprise, suggested lane: full. Do not retry in the same lane (${ADVICE}).`,
    );
  });

  it("leaves the line out where it would not fit the pack's limit", () => {
    const w = learningWorld();
    const plain = hooks(w).prompt();
    // A limit the context fills exactly: one more line would pass it.
    const tight = w.with({ limits: { maxTokens: estimateTokens(plain) } });
    const text = shown(() => hooks(w, tight).prompt());
    expect(text).toContain("Deploy the billing service");
    expect(text).not.toContain(ADVICE);
  });

  it("says nothing on a second surprise", () => {
    shown(() => {
      const claude = hooks(learningWorld());
      claude.prompt();
      expect(claude.fail("pnpm test")).toContain(ADVICE);
      expect(claude.fail("pnpm test")).toBe("");
    });
  });
});

describe("what leaves the process", () => {
  type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;

  /** The registered MCP tools, called as the server would call them. */
  function tools(w: ReturnType<typeof learningWorld>) {
    const found = new Map<string, Handler>();
    const proto = McpServer.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    const original = proto["registerTool"];
    if (original === undefined) throw new Error("McpServer has no registerTool");
    vi.spyOn(proto, "registerTool").mockImplementation(function (this: unknown, ...args) {
      found.set(args[0] as string, args[2] as Handler);
      return original.apply(this, args);
    });
    createMcpServer(w.service, w.shop, "routes", { chatApproval: false, host: "claude-code" });
    vi.restoreAllMocks();
    return async (name: string, task: string) =>
      (await found.get(name)?.({ task }))?.content[1]?.text ?? "";
  }

  const request = (w: ReturnType<typeof learningWorld>) => ({
    task: "deploy billing",
    cwd: w.shop,
  });

  it("carries no match strength from get_context or get_constraints", async () => {
    const w = learningWorld();
    // In process the router does read it, or this test would prove nothing.
    expect(w.service.getContext(request(w)).subjectKit.some((e) => e.strong)).toBe(true);
    const call = tools(w);
    const context = await call("get_context", "deploy billing");
    expect(context).toContain("shop-deploy");
    expect(context).not.toContain('"strong"');
    const constraints = await call("get_constraints", "vat rounding");
    expect(constraints).toContain("shop-vat");
    expect(constraints).not.toContain('"strong"');
  });

  it.each(["context", "constraints"])("carries none from brain %s either", async (command) => {
    const w = learningWorld();
    const out: string[] = [];
    await runCli([command, "vat rounding"], {
      out: (text) => out.push(text),
      err: (text) => out.push(text),
      startMcp: () => Promise.resolve(),
      confirm: () => Promise.resolve(false),
      readStdin: () => Promise.resolve(""),
      interactive: false,
      env: { PROJECT_BRAIN_HOME: w.storeDir },
      cwd: w.shop,
      now: w.clock,
      moduleDir: w.home,
      bundlePath: path.join(w.home, "brain.mjs"),
      home: w.home,
      appData: path.join(w.home, "AppData", "Roaming"),
    });
    expect(out.join("\n")).toContain("shop-vat");
    expect(out.join("\n")).not.toContain('"strong"');
  });
});

describe("a task that names another project", () => {
  /** A proven skill in the shop, and a private project known by an alias. */
  function named() {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      projects: [
        {
          id: "quiet",
          name: "Quiet",
          root: w.outside,
          visibility: "private",
          aliases: ["nightjar"],
        },
      ],
      entries: [
        {
          id: "shop-sweep",
          scope: "project",
          scopeKey: "shop",
          type: "skill",
          stability: "decision",
          triggers: ["sweep quays"],
          fact: "Sweep the quays.",
        },
      ],
    });
    for (let i = 0; i < 3; i += 1) {
      w.service.ownerSkillOutcome({ entryId: "shop-sweep", outcome: "success" });
    }
    return w;
  }

  const task = (w: ReturnType<typeof named>, text: string, service = w.service) =>
    service.getContext({ task: text, cwd: w.shop });

  it("is never reflex, even by a private project's alias", () => {
    const w = named();
    expect(route(task(w, "sweep quays")).lane).toBe("reflex");
    const pack = task(w, "sweep quays nightjar");
    expect(pack.mentionedProjects?.map((p) => p.id)).toEqual(["quiet"]);
    expect(route(pack).lane).not.toBe("reflex");
    expect(JSON.stringify(publicPack(pack))).not.toContain("namesProject");
  });

  it("stays so when the project's card is trimmed for size", () => {
    const w = named();
    // A limit the pack without the card, and without its reminder lines, fills exactly.
    const plain = task(w, "sweep quays");
    const limit = plain.resolution.estimatedTokens - (remindersOf(plain).reminderTokens ?? 0);
    const tight = w.with({ limits: { maxTokens: limit } });
    const pack = task(w, "sweep quays nightjar", tight);
    expect(pack.mentionedProjects).toEqual([]);
    expect(pack.subjectKit.map((e) => e.id)).toContain("shop-sweep");
    expect(route(pack).lane).not.toBe("reflex");
  });
});
