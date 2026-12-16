import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TUNING } from "../src/config/tuning.js";
import { estimateTokens } from "../src/retrieval/tokens.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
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
