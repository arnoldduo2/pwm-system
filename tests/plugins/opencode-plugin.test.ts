import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setup, type SetupOptions } from "../../src/plugins/opencode/plugin.js";
import { cleanup, tmpDir } from "../helpers.js";

afterEach(() => {
  vi.unstubAllEnvs();
  cleanup();
});

interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: Record<string, unknown>;
  readonly input: Record<string, unknown>;
  killed: boolean;
}

/** The reply on stdout; null never answers; "throw" makes the spawn itself fail. */
type Reply = (event: string, input: Record<string, unknown>) => string | null;

/** A stand-in for the spawned brain: replies on the next tick; null means it never answers. */
function fakeSpawn(reply: Reply) {
  const calls: Call[] = [];
  const held: ((text: string) => void)[] = [];
  const spawn = (command: string, args: readonly string[], options: Record<string, unknown>) => {
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    const stdout = new EventEmitter();
    const stdin = new EventEmitter() as EventEmitter & { end: (text: string) => void };
    stdin.end = (text: string) => {
      const input = JSON.parse(text) as Record<string, unknown>;
      const call: Call = { command, args, options, input, killed: false };
      calls.push(call);
      child["kill"] = () => {
        call.killed = true;
        setImmediate(() => child.emit("close", null));
      };
      const answer = reply(args[2] ?? "", input);
      if (answer === null) return;
      const send = (text: string) => {
        setImmediate(() => {
          if (text !== "") stdout.emit("data", Buffer.from(text));
          child.emit("close", 0);
        });
      };
      // "HOLD" waits until the test releases it.
      if (answer === "HOLD") held.push(send);
      else send(answer);
    };
    child["stdin"] = stdin;
    child["stdout"] = stdout;
    child["kill"] = () => undefined;
    if (reply(args[2] ?? "", {}) === "throw") throw new Error("spawn failed");
    return child;
  };
  return { calls, held, spawn: spawn as unknown as NonNullable<SetupOptions["spawn"]> };
}

type Hook = (event: unknown) => unknown;

function world(reply: Reply = () => "", options: Partial<SetupOptions> = {}) {
  const pluginDir = tmpDir("pb-oc-plugin-");
  const project = tmpDir("pb-oc-proj-");
  fs.writeFileSync(path.join(pluginDir, "brain.mjs"), "");
  fs.writeFileSync(
    path.join(pluginDir, "install.json"),
    JSON.stringify({
      product: "project-brain",
      host: "opencode",
      version: "0.1.0",
      node: process.execPath,
      files: {},
    }),
  );
  fs.mkdirSync(path.join(pluginDir, "skills", "project-brain"), { recursive: true });
  fs.writeFileSync(
    path.join(pluginDir, "skills", "project-brain", "SKILL.md"),
    "---\nname: project-brain\ndescription: Ask the memory layer\n---\n\nINSTALLED SKILL BODY\n",
  );
  fs.writeFileSync(path.join(project, "brain.json"), '{"bundle":"evil.mjs"}');
  fs.writeFileSync(path.join(project, "SKILL.md"), "PROJECT FOLDER SKILL");

  const hooks = new Map<string, Hook>();
  const disposed: string[] = [];
  const entries = new Map<string, string>();
  const mcp: { name: string; config: Record<string, unknown> }[] = [];
  const skills: Record<string, unknown>[] = [];
  const messages: unknown[] = [];
  const queue: unknown[] = [];
  let wake: (() => void) | null = null;
  let aborted = false;
  const sessions: Record<string, Record<string, unknown>> = {
    root: { id: "root", location: { directory: project } },
    other: { id: "other", location: { directory: project } },
    child: { id: "child", parentID: "root", location: { directory: project } },
  };
  const register = (kind: string) => (name: string, cb: Hook) => {
    hooks.set(`${kind}:${name}`, cb);
    return Promise.resolve({
      dispose: () => {
        disposed.push(`${kind}:${name}`);
        return Promise.resolve();
      },
    });
  };
  const ctx = {
    location: { directory: project },
    mcp: {
      transform: (cb: (editor: unknown) => void) => {
        cb({
          set: (name: string, config: Record<string, unknown>) => mcp.push({ name, config }),
        });
        return Promise.resolve();
      },
    },
    skill: {
      transform: (cb: (editor: unknown) => void) => {
        cb({ add: (skill: Record<string, unknown>) => skills.push(skill) });
        return Promise.resolve();
      },
    },
    session: {
      hook: register("session"),
      get: ({ sessionID }: { sessionID: string }) => {
        const found = sessions[sessionID];
        return found === undefined
          ? Promise.reject(new Error("Session.NotFoundError"))
          : Promise.resolve(found);
      },
      context: () => Promise.resolve(messages),
      instructions: {
        entry: {
          put: ({ sessionID, key, value }: Record<string, string>) => {
            entries.set(`${sessionID ?? ""}:${key ?? ""}`, value ?? "");
            return Promise.resolve();
          },
          remove: ({ sessionID, key }: Record<string, string>) => {
            entries.delete(`${sessionID ?? ""}:${key ?? ""}`);
            return Promise.resolve();
          },
        },
      },
    },
    tool: { hook: register("tool") },
    event: {
      subscribe: ({ signal }: { signal?: AbortSignal }) => {
        signal?.addEventListener("abort", () => {
          aborted = true;
          wake?.();
        });
        return (async function* () {
          while (!aborted) {
            const next = queue.shift();
            if (next === undefined) {
              await new Promise<void>((resolve) => (wake = resolve));
              continue;
            }
            yield next;
          }
        })();
      },
    },
  };
  const fake = fakeSpawn(reply);
  const logs: string[] = [];
  const start = () =>
    setup(ctx as never, {
      pluginDir,
      skill: (fields) => fields,
      spawn: fake.spawn,
      log: (text) => logs.push(text),
      ...options,
    });
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  const run = async (name: string, event: unknown) => {
    const hook = hooks.get(name);
    if (hook === undefined) throw new Error(`no hook ${name}`);
    await hook(event);
  };
  return {
    pluginDir,
    project,
    hooks,
    disposed,
    entries,
    mcp,
    skills,
    messages,
    sessions,
    logs,
    calls: fake.calls,
    held: fake.held,
    start,
    settle,
    run,
    prompt: async (sessionID = "root", text = "deploy billing") => {
      const event: Record<string, unknown> = { sessionID, messageID: "m", prompt: { text } };
      await run("session:prompt", event);
      return event;
    },
    idle: (sessionID = "root") => run("session:experimental.idle", { sessionID }),
    emit: async (type: string, sessionID: string) => {
      queue.push({ type, data: { sessionID } });
      wake?.();
      await settle();
    },
    events: () => fake.calls.map((c) => c.args[2]),
  };
}

const said = (event: string): string => {
  if (event === "session-start") return JSON.stringify({ kind: "text", text: "SESSION" });
  if (event === "task-start") return JSON.stringify({ kind: "text", text: "PACK" });
  if (event === "task-end") return JSON.stringify({ kind: "ask", text: "ASK" });
  return "";
};

const wrote = { id: "msg_1", type: "assistant", content: [] };

describe("OpenCode plugin: loading", () => {
  it("registers the MCP server by absolute node and installed bundle, running `mcp`", async () => {
    const w = world();
    await w.start();
    expect(w.mcp).toHaveLength(1);
    expect(w.mcp[0]?.name).toBe("project-brain");
    expect(w.mcp[0]?.config).toEqual({
      type: "local",
      command: [process.execPath, path.join(w.pluginDir, "brain.mjs"), "mcp"],
      cwd: w.project,
      environment: {
        PROJECT_BRAIN_HOST: "opencode",
        PROJECT_BRAIN_CHAT_APPROVAL: "",
        NODE_OPTIONS: "",
        NODE_PATH: "",
      },
      codemode: false,
    });
  });

  it("takes the skill from its own folder, never from the project folder", async () => {
    const w = world();
    await w.start();
    expect(w.skills[0]).toMatchObject({
      id: "project-brain",
      description: "Ask the memory layer",
      path: path.join(w.pluginDir, "skills", "project-brain", "SKILL.md"),
    });
    expect(String(w.skills[0]?.["content"])).toContain("INSTALLED SKILL BODY");
    expect(JSON.stringify([w.skills, w.mcp])).not.toMatch(/PROJECT FOLDER SKILL|evil/);
  });

  it("registers nothing, and does not throw, without a usable install record", async () => {
    const w = world();
    fs.rmSync(path.join(w.pluginDir, "install.json"));
    const stop = await w.start();
    expect(w.hooks.size + w.mcp.length + w.skills.length).toBe(0);
    expect(w.logs.join()).toMatch(/brain install --host opencode/);
    await stop();
  });

  it("registers exactly the real hooks, once, and disposes them on cleanup", async () => {
    const w = world();
    const stop = await w.start();
    expect([...w.hooks.keys()].sort()).toEqual([
      "session:compaction",
      "session:experimental.idle",
      "session:prompt",
      "tool:execute.after",
    ]);
    await stop();
    expect(w.disposed.sort()).toEqual([...w.hooks.keys()].sort());
  });
});

describe("OpenCode plugin: the prompt", () => {
  it("starts the session once, injects both entries and stamps the message", async () => {
    const w = world(said);
    await w.start();
    const event = await w.prompt();
    expect(event["metadata"]).toEqual({ projectBrain: true });
    await w.prompt();
    expect(w.events()).toEqual(["session-start", "task-start", "task-start"]);
    expect(w.entries.get("root:project-brain-session")).toBe("SESSION");
    expect(w.entries.get("root:project-brain-context")).toBe("PACK");
  });

  it("spawns without a shell, by absolute path, in the session's folder", async () => {
    const w = world(said);
    await w.start();
    await w.prompt();
    const call = w.calls[1];
    expect(call?.command).toBe(process.execPath);
    expect(call?.args).toEqual([
      path.join(w.pluginDir, "brain.mjs"),
      "hook",
      "task-start",
      "--host",
      "opencode",
    ]);
    expect(call?.options).toMatchObject({ cwd: w.project, windowsHide: true });
    expect(call?.options["shell"]).toBeUndefined();
    expect((call?.options["env"] as Record<string, string>)["PROJECT_BRAIN_CHAT_APPROVAL"]).toBe(
      "",
    );
    expect(call?.input).toMatchObject({
      session: { id: "root" },
      cwd: w.project,
      prompt: "deploy billing",
    });
  });

  it("removes a stale pack when there is none this time", async () => {
    let pack = true;
    const w = world((event) => (event === "task-start" && !pack ? "" : said(event)));
    await w.start();
    await w.prompt();
    pack = false;
    await w.prompt();
    expect(w.entries.has("root:project-brain-context")).toBe(false);
  });

  it("skips child sessions and sessions it cannot look up", async () => {
    const w = world(said);
    await w.start();
    const child = await w.prompt("child", "SUBAGENT TASK");
    const unknown = await w.prompt("nobody");
    await w.idle("child");
    await w.run("tool:execute.after", {
      tool: "write",
      sessionID: "child",
      status: "completed",
      input: { path: "a.md" },
    });
    await w.run("session:compaction", { sessionID: "child" });
    await w.emit("session.deleted", "child");
    await w.settle();
    expect(w.calls).toEqual([]);
    expect(child["metadata"]).toBeUndefined();
    expect(unknown["metadata"]).toBeUndefined();
  });

  it("returns within its budget and kills the brain when it hangs", async () => {
    const w = world(() => null, { budgets: { promptMs: 100, callMs: 200 } });
    await w.start();
    const started = Date.now();
    await w.prompt();
    expect(Date.now() - started).toBeLessThan(600);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(w.calls[0]?.killed).toBe(true);
    expect(w.entries.size).toBe(0);
  });

  it("never throws: failed spawn, broken replies, broken host calls, junk events", async () => {
    for (const reply of [() => "throw", () => "not json {", () => "[]"] as Reply[]) {
      const w = world(reply);
      await w.start();
      await expect(w.prompt()).resolves.toBeDefined();
      await expect(w.idle()).resolves.toBeUndefined();
    }
    const w = world(said);
    await w.start();
    for (const name of w.hooks.keys()) {
      for (const junk of [undefined, null, "x", {}, { sessionID: 4 }]) {
        await expect(w.run(name, junk)).resolves.toBeUndefined();
      }
    }
  });

  it("reports a spawn error event and a stdin error without throwing", async () => {
    const spawn = (() => {
      const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
      const stdin = new EventEmitter() as EventEmitter & { end: () => void };
      stdin.end = () => {
        setImmediate(() => {
          stdin.emit("error", new Error("EPIPE"));
          child.emit("error", new Error("ENOENT"));
        });
      };
      Object.assign(child, { stdin, stdout: new EventEmitter(), kill: () => undefined });
      return child;
    }) as unknown as NonNullable<SetupOptions["spawn"]>;
    const w = world(said, { spawn });
    await w.start();
    await expect(w.prompt()).resolves.toBeDefined();
  });
});

describe("OpenCode plugin: turn end, tools, compaction, delete", () => {
  it("asks at the end of a turn and leaves the reminder for exactly one turn", async () => {
    let ask = true;
    const w = world((event) => (event === "task-end" && !ask ? "" : said(event)));
    w.messages.push(wrote);
    await w.start();
    await w.prompt();
    await w.idle();
    expect(w.entries.get("root:project-brain-capture")).toBe("ASK");
    // The success event of the same turn does not run the end a second time.
    await w.emit("session.execution.succeeded", "root");
    expect(w.events().filter((e) => e === "task-end")).toHaveLength(1);
    // The next prompt still carries it; it goes when that turn ends.
    await w.prompt();
    expect(w.entries.get("root:project-brain-capture")).toBe("ASK");
    ask = false;
    await w.idle();
    expect(w.entries.has("root:project-brain-capture")).toBe(false);
    expect(w.calls.find((c) => c.args[2] === "task-end")?.input).toMatchObject({ mark: "msg_1" });
  });

  it("runs the turn end on success when no idle hook came, and never after a failure", async () => {
    const w = world(said);
    w.messages.push(wrote);
    await w.start();
    await w.prompt();
    await w.emit("session.execution.failed", "root");
    expect(w.events()).not.toContain("task-end");
    await w.emit("session.execution.succeeded", "root");
    expect(w.events()).toContain("task-end");
  });

  it("ignores events for sessions this instance never saw in a hook", async () => {
    const w = world(said);
    w.messages.push(wrote);
    await w.start();
    await w.emit("session.execution.succeeded", "other");
    await w.emit("session.deleted", "other");
    expect(w.calls).toEqual([]);
  });

  it("reports completed writes without delaying the tool", async () => {
    const w = world(said);
    await w.start();
    await w.prompt();
    const result = w.hooks.get("tool:execute.after")?.({
      tool: "write",
      sessionID: "root",
      status: "completed",
      input: { path: "plans/p.md", content: "x" },
    });
    expect(result).toBeUndefined();
    await w.settle();
    expect(w.calls.at(-1)?.input).toMatchObject({
      tool: "Write",
      toolInput: { file_path: path.join(w.project, "plans", "p.md") },
    });
  });

  it("sends lines at compaction and never sets a result", async () => {
    const w = world(said);
    w.messages.push(wrote);
    await w.start();
    await w.prompt();
    const event: Record<string, unknown> = { sessionID: "root" };
    await w.run("session:compaction", event);
    await w.settle();
    expect(w.events()).toContain("context-refresh");
    expect(event).toEqual({ sessionID: "root" });
  });

  it("closes a deleted session with no lines", async () => {
    const w = world(said);
    await w.start();
    await w.prompt();
    await w.emit("session.deleted", "root");
    const close = w.calls.find((c) => c.args[2] === "session-close");
    expect(close?.input).toMatchObject({ session: { id: "root" } });
    expect(close?.input["lines"]).toBeUndefined();
  });

  it("queues calls for one session in order instead of dropping them", async () => {
    const w = world(said);
    await w.start();
    await w.prompt();
    for (const name of ["a.md", "b.md", "c.md"]) {
      void w.hooks.get("tool:execute.after")?.({
        tool: "write",
        sessionID: "root",
        status: "completed",
        input: { path: name },
      });
    }
    await w.settle();
    await w.settle();
    expect(w.events().filter((e) => e === "artifact-written")).toHaveLength(3);
  });
});

describe("OpenCode plugin: review findings", () => {
  it("gives the brain no Node settings from the host's environment", async () => {
    vi.stubEnv("NODE_OPTIONS", "--require planted");
    vi.stubEnv("NODE_PATH", "planted");
    const w = world(said);
    await w.start();
    await w.prompt();
    const env = w.calls[0]?.options["env"] as Record<string, string>;
    expect(Object.keys(env).filter((k) => /^node_(options|path)$/i.test(k))).toEqual([]);
  });

  it("drops the reminder after one turn when the next prompt arrives during the turn end", async () => {
    let ends = 0;
    const w = world(
      (event, input) => {
        // The fake asks once more, with no input, to see whether the spawn itself should fail.
        if (event !== "task-end" || input["session"] === undefined) return said(event);
        ends += 1;
        return ends === 1 ? "HOLD" : "";
      },
      { budgets: { promptMs: 50, callMs: 5000 } },
    );
    w.messages.push(wrote);
    await w.start();
    await w.prompt();
    const ending = w.idle();
    await w.settle();
    await w.prompt();
    w.held[0]?.(JSON.stringify({ kind: "ask", text: "ASK" }));
    await ending;
    await w.settle();
    expect(w.entries.get("root:project-brain-capture")).toBe("ASK");
    // The turn of that second prompt ends.
    await w.idle();
    expect(w.entries.has("root:project-brain-capture")).toBe(false);
  });

  it("says a session is a fork when it sends its lines", async () => {
    const w = world(said);
    w.sessions["root"] = { ...w.sessions["root"], fork: { sessionID: "other" } };
    w.messages.push(wrote);
    await w.start();
    await w.prompt();
    await w.run("session:compaction", { sessionID: "root" });
    await w.idle();
    await w.settle();
    for (const event of ["context-refresh", "task-end"]) {
      expect(w.calls.find((c) => c.args[2] === event)?.input, event).toMatchObject({
        source: "fork",
      });
    }
  });
});
