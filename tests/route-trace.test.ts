import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
