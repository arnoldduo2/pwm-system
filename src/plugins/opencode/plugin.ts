/**
 * The installed OpenCode plugin's runtime. It is bundled into one file that imports only Node (the
 * host's package is imported by index.ts), holds no brain code, and reads nothing it runs or hands
 * the model from the project folder: everything comes from its own installed folder. It translates
 * OpenCode's hooks into the brain's neutral input and runs the installed brain.mjs with the Node
 * recorded at install.
 *
 * Nothing here may throw into the host or hold the owner's prompt up for long: a thrown prompt
 * hook rejects the prompt, and a slow one delays it.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { OpenCodeEvent } from "./events.js";
import type { HostContext, Registration, SkillFields } from "./host-types.js";
import { asRecord, asText, toLines, toolWrite } from "./translate.js";

const SERVER = "project-brain";
const REINSTALL = "Run `brain install --host opencode` again.";
const ENTRY = {
  session: "project-brain-session",
  context: "project-brain-context",
  capture: "project-brain-capture",
} as const;
/** A prompt waits at most this long for the brain; every other call gets the second figure. */
const BUDGETS = { promptMs: 2000, callMs: 5000 };
const MAX_REPLY_BYTES = 1024 * 1024;
/** Settings that would make Node load other code into the brain. */
const NODE_SETTINGS = /^node_(options|path)$/i;

export interface SetupOptions {
  /** The installed folder: where this plugin, brain.mjs, the skill and install.json are. */
  readonly pluginDir: string;
  /** Build the host's skill value from plain fields. */
  readonly skill: (fields: SkillFields) => unknown;
  readonly spawn?: typeof nodeSpawn;
  readonly budgets?: { readonly promptMs: number; readonly callMs: number };
  readonly log?: (text: string) => void;
}

type Result = { kind: "text" | "ask"; text: string } | { kind: "none" };

interface Session {
  readonly id: string;
  /** A subagent's session: nothing is sent for it. */
  readonly child: boolean;
  readonly cwd: string;
  readonly fork: boolean;
  /** The brain has been told the session started. */
  started: boolean;
  /** The end of this session's queue: calls run one after another. */
  tail: Promise<unknown>;
  prompts: number;
  /** The idle hook already handled this turn, so its success event must not. */
  idleHandled: boolean;
  /** The prompt count when the reminder was put; "unknown" before this instance put one. */
  ask: number | "unknown" | null;
}

/** The value of `work`, or undefined when it fails or takes longer than `ms`. */
function within<T>(ms: number, work: () => Promise<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(
      () => {
        resolve(undefined);
      },
      Math.max(0, ms),
    );
    const settle = (value: T | undefined) => {
      clearTimeout(timer);
      resolve(value);
    };
    try {
      work().then(settle, () => {
        settle(undefined);
      });
    } catch {
      settle(undefined);
    }
  });
}

function installRecord(pluginDir: string): { node: string; brain: string } | null {
  try {
    const record = asRecord(JSON.parse(readFileSync(path.join(pluginDir, "install.json"), "utf8")));
    const node = asText(record["node"]);
    const brain = path.join(pluginDir, "brain.mjs");
    if (record["product"] !== SERVER || record["host"] !== "opencode") return null;
    if (node === undefined || !path.isAbsolute(node)) return null;
    return existsSync(node) && existsSync(brain) ? { node, brain } : null;
  } catch {
    return null;
  }
}

function skillFields(pluginDir: string): SkillFields | null {
  const file = path.join(pluginDir, "skills", SERVER, "SKILL.md");
  try {
    const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    const parts = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
    const description = /^description:\s*(.+)$/m.exec(parts?.[1] ?? "")?.[1];
    return {
      id: SERVER,
      name: SERVER,
      description: description ?? "Project Brain memory layer",
      path: file,
      content: (parts?.[2] ?? text).trim(),
    };
  } catch {
    return null;
  }
}

function parseResult(reply: string): Result | null {
  if (reply.trim() === "") return { kind: "none" };
  try {
    const value = asRecord(JSON.parse(reply));
    const text = asText(value["text"]);
    const kind = value["kind"];
    return (kind === "text" || kind === "ask") && text !== undefined ? { kind, text } : null;
  } catch {
    return null;
  }
}

/** Set the plugin up in one project instance. Returns the cleanup; never throws. */
export async function setup(ctx: HostContext, options: SetupOptions): Promise<() => Promise<void>> {
  const budgets = options.budgets ?? BUDGETS;
  const log =
    options.log ??
    ((text: string) => {
      console.warn(`project-brain: ${text}`);
    });
  const spawn = options.spawn ?? nodeSpawn;
  const installed = installRecord(options.pluginDir);
  if (installed === null) {
    log(`the plugin folder has no usable install record, so nothing was loaded. ${REINSTALL}`);
    return () => Promise.resolve();
  }
  const { node, brain } = installed;
  // Never chat approval: whatever the host's own environment holds is overridden.
  const environment = { PROJECT_BRAIN_HOST: "opencode", PROJECT_BRAIN_CHAT_APPROVAL: "" };
  /** The host's environment for a hook call, without the Node settings. */
  const hookEnvironment = () => ({
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !NODE_SETTINGS.test(k))),
    ...environment,
  });

  const sessions = new Map<string, Session>();
  const registrations: Registration[] = [];
  const running = new Set<() => void>();
  const abort = new AbortController();

  const attempt = async (what: string, work: () => Promise<unknown>): Promise<void> => {
    try {
      await work();
    } catch (err) {
      log(`${what} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /** Run `brain.mjs hook <event>`: no shell, a time limit, and null for any kind of failure. */
  function call(
    event: OpenCodeEvent,
    session: Session,
    payload: Record<string, unknown>,
    ms: number,
  ): Promise<Result | null> {
    if (ms <= 0 || abort.signal.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      let stop: (() => void) | undefined;
      const finish = (result: Result | null) => {
        clearTimeout(timer);
        if (stop !== undefined) running.delete(stop);
        resolve(result);
      };
      try {
        const child = spawn(node, [brain, "hook", event, "--host", "opencode"], {
          cwd: session.cwd,
          env: hookEnvironment(),
          stdio: ["pipe", "pipe", "ignore"],
          windowsHide: true,
        });
        stop = () => {
          child.kill();
          finish(null);
        };
        running.add(stop);
        timer = setTimeout(stop, ms);
        const chunks: Buffer[] = [];
        let size = 0;
        child.stdout.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= MAX_REPLY_BYTES) chunks.push(chunk);
        });
        child.on("error", () => {
          finish(null);
        });
        child.on("close", (code) => {
          finish(code === 0 ? parseResult(Buffer.concat(chunks).toString("utf8")) : null);
        });
        // A brain that exits early breaks the pipe; without a listener that would crash the host.
        child.stdin.on("error", () => undefined);
        child.stdin.end(
          JSON.stringify({ session: { id: session.id }, cwd: session.cwd, ...payload }),
        );
      } catch {
        finish(null);
      }
    });
  }

  /** The session behind an id, asked of the host once. Null when it cannot say (then skipped). */
  async function sessionOf(id: unknown, ms: number): Promise<Session | null> {
    if (typeof id !== "string" || id === "") return null;
    const known = sessions.get(id);
    if (known !== undefined) return known;
    const info = asRecord(await within(ms, () => ctx.session.get({ sessionID: id })));
    // Only an answer that is plainly about this session is believed: a shape this build does not
    // know must not pass a child off as a root session.
    if (info["id"] !== id) return null;
    const found = sessions.get(id) ?? {
      id,
      child: asText(info["parentID"]) !== undefined,
      cwd: asText(asRecord(info["location"])["directory"]) ?? ctx.location.directory,
      fork: info["fork"] !== undefined && info["fork"] !== null,
      started: false,
      tail: Promise.resolve(),
      prompts: 0,
      idleHandled: false,
      ask: "unknown" as const,
    };
    sessions.set(id, found);
    return found;
  }

  function queued(session: Session, work: () => Promise<void>): Promise<void> {
    const next = session.tail.then(work).catch(() => undefined);
    session.tail = next;
    return next;
  }

  const put = (session: Session, key: string, value: string) =>
    within(budgets.callMs, () =>
      ctx.session.instructions.entry.put({ sessionID: session.id, key, value }),
    );
  const remove = (session: Session, key: string) =>
    within(budgets.callMs, () =>
      ctx.session.instructions.entry.remove({ sessionID: session.id, key }),
    );
  const context = async (session: Session, ms: number) =>
    toLines(await within(ms, () => ctx.session.context({ sessionID: session.id })), session.cwd);

  /** A fork's context starts with copied history, which the brain must know. */
  const forked = (session: Session) => (session.fork ? { source: "fork" } : {});

  async function onPrompt(raw: unknown, deadline: number): Promise<void> {
    const event = asRecord(raw);
    const left = () => deadline - Date.now();
    const session = await sessionOf(event["sessionID"], left());
    if (session === null || session.child || left() <= 0) return;
    // The stamp marks where captured work begins. It proves admission, not who typed it.
    event["metadata"] = { ...asRecord(event["metadata"]), projectBrain: true };
    session.prompts += 1;
    session.idleHandled = false;
    const prompt = asText(asRecord(event["prompt"])["text"])?.trim();
    await queued(session, async () => {
      if (!session.started) {
        const start = await call("session-start", session, forked(session), left());
        if (start !== null) {
          session.started = true;
          if (start.kind === "text") await put(session, ENTRY.session, start.text);
        }
      }
      // The prompt text only picks the context pack; the brain stores none of it.
      const pack =
        prompt === undefined ? null : await call("task-start", session, { prompt }, left());
      if (pack?.kind === "text") await put(session, ENTRY.context, pack.text);
      else await remove(session, ENTRY.context);
    });
  }

  /** The end of a turn: drop the reminder that turn carried, then ask the brain for the next. */
  function taskEnd(session: Session): Promise<void> {
    // Counted now: a prompt admitted while this runs belongs to the next turn.
    const ended = session.prompts;
    return queued(session, async () => {
      const deadline = Date.now() + budgets.callMs;
      const { lines, mark } = await context(session, budgets.callMs);
      const putAt = session.ask === "unknown" ? 0 : session.ask;
      if (putAt !== null && ended > putAt) {
        await remove(session, ENTRY.capture);
        session.ask = null;
      }
      if (mark === undefined) return;
      const payload = { lines, mark, ...forked(session) };
      const result = await call("task-end", session, payload, deadline - Date.now());
      // A reminder for the next prompt; the agent is never made to continue.
      if (result?.kind === "ask") {
        await put(session, ENTRY.capture, result.text);
        session.ask = ended;
      }
    });
  }

  const hooks = {
    prompt: async (event: unknown): Promise<void> => {
      const deadline = Date.now() + budgets.promptMs;
      await within(budgets.promptMs, () => onPrompt(event, deadline));
    },
    idle: async (event: unknown): Promise<void> => {
      await within(budgets.callMs, async () => {
        const session = await sessionOf(asRecord(event)["sessionID"], budgets.callMs);
        if (session === null || session.child) return;
        session.idleHandled = true;
        await taskEnd(session);
      });
    },
    compaction: async (event: unknown): Promise<void> => {
      // Only reads: the host's `result` is never set.
      await within(budgets.callMs, async () => {
        const session = await sessionOf(asRecord(event)["sessionID"], budgets.callMs);
        if (session === null || session.child) return;
        const { lines, mark } = await context(session, budgets.callMs);
        if (mark === undefined) return;
        void queued(session, async () => {
          const payload = { lines, mark, ...forked(session) };
          await call("context-refresh", session, payload, budgets.callMs);
        });
      });
    },
    /** Returns at once: a tool never waits for the brain. */
    afterTool: (event: unknown): void => {
      void within(budgets.callMs, async () => {
        const session = await sessionOf(asRecord(event)["sessionID"], budgets.callMs);
        if (session === null || session.child) return;
        const write = toolWrite(event, session.cwd);
        if (write === null) return;
        void queued(session, async () => {
          const payload = { tool: write.tool, toolInput: { file_path: write.file } };
          await call("artifact-written", session, payload, budgets.callMs);
        });
      });
    },
  };

  /** Events reach every project's instance: act only on sessions a hook has shown this one. */
  function onEvent(raw: unknown): void {
    const event = asRecord(raw);
    const id = asText(asRecord(event["data"])["sessionID"]);
    const session = id === undefined ? undefined : sessions.get(id);
    if (session === undefined) return;
    if (event["type"] === "session.deleted") {
      sessions.delete(session.id);
      if (session.child) return;
      void queued(session, async () => {
        await call("session-close", session, {}, budgets.callMs);
      });
      return;
    }
    if (session.child) return;
    if (event["type"] === "session.execution.succeeded") {
      if (!session.idleHandled) void taskEnd(session);
      session.idleHandled = false;
    } else if (event["type"] === "session.execution.failed") {
      session.idleHandled = false;
    }
  }

  await attempt("registering the MCP server", () =>
    ctx.mcp.transform((editor) => {
      editor.set(SERVER, {
        type: "local",
        command: [node, brain, "mcp"],
        cwd: ctx.location.directory,
        // The host adds these to its own environment, so the Node settings are emptied.
        environment: { ...environment, NODE_OPTIONS: "", NODE_PATH: "" },
        // Without this the tools sit behind OpenCode's code mode.
        codemode: false,
      });
    }),
  );
  const skill = skillFields(options.pluginDir);
  if (skill === null) log(`the installed skill file is missing. ${REINSTALL}`);
  else {
    await attempt("registering the skill", () =>
      ctx.skill.transform((editor) => {
        editor.add(options.skill(skill));
      }),
    );
  }
  const wanted = [
    ["session", "prompt", hooks.prompt],
    ["session", "compaction", hooks.compaction],
    // Not in OpenCode's hook list; the success event below covers its absence.
    ["session", "experimental.idle", hooks.idle],
    ["tool", "execute.after", hooks.afterTool],
  ] as const;
  for (const [area, name, hook] of wanted) {
    await attempt(`registering the ${name} hook`, async () => {
      const registration = await ctx[area].hook(name, hook);
      if (registration !== undefined) registrations.push(registration);
    });
  }
  void attempt("watching session events", async () => {
    const types = ["session.deleted", "session.execution.succeeded", "session.execution.failed"];
    for await (const event of ctx.event.subscribe({ types, signal: abort.signal })) {
      if (abort.signal.aborted) break;
      onEvent(event);
    }
  });

  return async () => {
    abort.abort();
    for (const stop of [...running]) stop();
    for (const registration of registrations) {
      await attempt("removing a hook", async () => {
        await registration.dispose?.();
      });
    }
  };
}
