// src/plugins/opencode/index.ts
import { Plugin, Skill } from "@opencode/plugin";
import path3 from "node:path";
import { fileURLToPath } from "node:url";

// src/plugins/opencode/plugin.ts
import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path2 from "node:path";

// src/plugins/opencode/translate.ts
import path from "node:path";
var MAX_LINES_BYTES = 4 * 1024 * 1024;
var MAX_COMMAND = 4e3;
var MAX_OUTPUT = 8e3;
var MAX_ANSWER = 600;
var asRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
var asText = (value) => typeof value === "string" && value !== "" ? value : void 0;
var asList = (value) => Array.isArray(value) ? value : [];
var EDIT_NAMES = { write: "Write", edit: "Edit" };
function toolWrite(event, directory) {
  const call = asRecord(event);
  const tool = EDIT_NAMES[asText(call["tool"]) ?? ""];
  const file = asText(asRecord(call["input"])["path"]);
  if (tool === void 0 || file === void 0 || call["status"] !== "completed") return null;
  return { tool, file: path.resolve(directory, file) };
}
function outputText(content) {
  if (typeof content === "string") return content;
  return asList(content).map((part) => asText(asRecord(part)["text"]) ?? "").filter((part) => part !== "").join("\n");
}
function translateCall(name, state, directory) {
  const input = asRecord(state["input"]);
  const metadata = asRecord(state["metadata"]);
  const completed = state["status"] === "completed";
  const edit = EDIT_NAMES[name];
  if (edit !== void 0) {
    const file = asText(input["path"]);
    if (file === void 0) return null;
    const resolved = path.resolve(directory, file);
    return { name: edit, input: { file_path: resolved }, failed: !completed, output: "" };
  }
  if (name === "shell") {
    const command = asText(input["command"]);
    const exit = metadata["exit"];
    if (command === void 0 || completed && typeof exit !== "number") return null;
    return {
      name: "Bash",
      input: { command: command.slice(0, MAX_COMMAND) },
      failed: !completed || exit !== 0,
      output: outputText(state["content"]).slice(0, MAX_OUTPUT)
    };
  }
  if (name === "question" && completed) {
    const clean = (value) => value.replaceAll('"', "'").slice(0, MAX_ANSWER);
    const answers = asList(metadata["answers"]);
    const questions = asList(input["questions"]).map(asRecord);
    const pairs = [];
    const asked = questions.map((q, i) => {
      const question = clean(asText(q["question"]) ?? "");
      const answer = asList(answers[i]).filter((a) => typeof a === "string").join(", ");
      if (question !== "" && answer !== "") pairs.push(`"${question}"="${clean(answer)}"`);
      const options = asList(q["options"]).map((o) => ({
        label: asText(asRecord(o)["label"]) ?? ""
      }));
      return { question, options };
    });
    if (pairs.length === 0) return null;
    return {
      name: "AskUserQuestion",
      input: { questions: asked },
      failed: false,
      output: pairs.join(", ")
    };
  }
  return null;
}
function messageLines(message, directory, over) {
  const id = asText(message["id"]);
  const type = asText(message["type"]);
  if (id === void 0 || type === void 0) return [];
  if (type === "user") {
    const stamped = asRecord(message["metadata"])["projectBrain"] === true;
    return [JSON.stringify({ type, id, stamped })];
  }
  if (type !== "assistant") return [JSON.stringify({ type, id })];
  const uses = [];
  const results = [];
  for (const part of asList(message["content"]).map(asRecord)) {
    if (part["type"] !== "tool") continue;
    const state = asRecord(part["state"]);
    if (state["status"] !== "completed" && state["status"] !== "error") {
      if (over) continue;
      return null;
    }
    const call = translateCall(asText(part["name"]) ?? "", state, directory);
    if (call === null) continue;
    const use = `${id}:${asText(part["id"]) ?? String(uses.length)}`;
    uses.push({ type: "tool_use", id: use, name: call.name, input: call.input });
    results.push({
      type: "tool_result",
      tool_use_id: use,
      is_error: call.failed,
      content: call.output
    });
  }
  const line = JSON.stringify({ type, id, message: { content: uses } });
  return results.length === 0 ? [line] : [line, JSON.stringify({ type: "user", id, message: { content: results } })];
}
function toLines(messages, directory, limit = MAX_LINES_BYTES) {
  const groups = [];
  const all = asList(messages).map(asRecord);
  const lastUser = all.findLastIndex((message) => message["type"] === "user");
  for (const [index, message] of all.entries()) {
    const lines = messageLines(message, directory, index < lastUser);
    if (lines === null) break;
    if (lines.length > 0) groups.push({ id: String(message["id"]), lines });
  }
  let size = 0;
  let from = groups.length;
  while (from > 0) {
    const group = groups[from - 1];
    const bytes = Buffer.byteLength((group?.lines ?? []).join("\n")) + 1;
    if (size + bytes > limit) break;
    size += bytes;
    from -= 1;
  }
  const kept = groups.slice(from);
  return { lines: kept.flatMap((g) => g.lines), mark: kept.at(-1)?.id };
}

// src/plugins/opencode/plugin.ts
var SERVER = "project-brain";
var REINSTALL = "Run `brain install --host opencode` again.";
var ENTRY = {
  session: "project-brain-session",
  context: "project-brain-context",
  capture: "project-brain-capture"
};
var BUDGETS = { promptMs: 2e3, callMs: 5e3 };
var MAX_REPLY_BYTES = 1024 * 1024;
var NODE_SETTINGS = /^node_(options|path)$/i;
function within(ms, work) {
  return new Promise((resolve) => {
    const timer = setTimeout(
      () => {
        resolve(void 0);
      },
      Math.max(0, ms)
    );
    const settle = (value) => {
      clearTimeout(timer);
      resolve(value);
    };
    try {
      work().then(settle, () => {
        settle(void 0);
      });
    } catch {
      settle(void 0);
    }
  });
}
function installRecord(pluginDir) {
  try {
    const record = asRecord(JSON.parse(readFileSync(path2.join(pluginDir, "install.json"), "utf8")));
    const node = asText(record["node"]);
    const brain = path2.join(pluginDir, "brain.mjs");
    if (record["product"] !== SERVER || record["host"] !== "opencode") return null;
    if (node === void 0 || !path2.isAbsolute(node)) return null;
    return existsSync(node) && existsSync(brain) ? { node, brain } : null;
  } catch {
    return null;
  }
}
function skillFields(pluginDir) {
  const file = path2.join(pluginDir, "skills", SERVER, "SKILL.md");
  try {
    const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    const parts = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
    const description = /^description:\s*(.+)$/m.exec(parts?.[1] ?? "")?.[1];
    return {
      id: SERVER,
      name: SERVER,
      description: description ?? "Project Brain memory layer",
      path: file,
      content: (parts?.[2] ?? text).trim()
    };
  } catch {
    return null;
  }
}
function parseResult(reply) {
  if (reply.trim() === "") return { kind: "none" };
  try {
    const value = asRecord(JSON.parse(reply));
    const text = asText(value["text"]);
    const kind = value["kind"];
    return (kind === "text" || kind === "ask") && text !== void 0 ? { kind, text } : null;
  } catch {
    return null;
  }
}
async function setup(ctx, options) {
  const budgets = options.budgets ?? BUDGETS;
  const log = options.log ?? ((text) => {
    console.warn(`project-brain: ${text}`);
  });
  const spawn = options.spawn ?? nodeSpawn;
  const installed = installRecord(options.pluginDir);
  if (installed === null) {
    log(`the plugin folder has no usable install record, so nothing was loaded. ${REINSTALL}`);
    return () => Promise.resolve();
  }
  const { node, brain } = installed;
  const environment = { PROJECT_BRAIN_HOST: "opencode", PROJECT_BRAIN_CHAT_APPROVAL: "" };
  const hookEnvironment = () => ({
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !NODE_SETTINGS.test(k))),
    ...environment
  });
  const sessions = /* @__PURE__ */ new Map();
  const registrations = [];
  const running = /* @__PURE__ */ new Set();
  const abort = new AbortController();
  const attempt = async (what, work) => {
    try {
      await work();
    } catch (err) {
      log(`${what} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  function call(event, session, payload, ms) {
    if (ms <= 0 || abort.signal.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      let timer;
      let stop;
      const finish = (result) => {
        clearTimeout(timer);
        if (stop !== void 0) running.delete(stop);
        resolve(result);
      };
      try {
        const child = spawn(node, [brain, "hook", event, "--host", "opencode"], {
          cwd: session.cwd,
          env: hookEnvironment(),
          stdio: ["pipe", "pipe", "ignore"],
          windowsHide: true
        });
        stop = () => {
          child.kill();
          finish(null);
        };
        running.add(stop);
        timer = setTimeout(stop, ms);
        const chunks = [];
        let size = 0;
        child.stdout.on("data", (chunk) => {
          size += chunk.length;
          if (size <= MAX_REPLY_BYTES) chunks.push(chunk);
        });
        child.on("error", () => {
          finish(null);
        });
        child.on("close", (code) => {
          finish(code === 0 ? parseResult(Buffer.concat(chunks).toString("utf8")) : null);
        });
        child.stdin.on("error", () => void 0);
        child.stdin.end(
          JSON.stringify({ session: { id: session.id }, cwd: session.cwd, ...payload })
        );
      } catch {
        finish(null);
      }
    });
  }
  async function sessionOf(id, ms) {
    if (typeof id !== "string" || id === "") return null;
    const known = sessions.get(id);
    if (known !== void 0) return known;
    const info = asRecord(await within(ms, () => ctx.session.get({ sessionID: id })));
    if (info["id"] !== id) return null;
    const found = sessions.get(id) ?? {
      id,
      child: asText(info["parentID"]) !== void 0,
      cwd: asText(asRecord(info["location"])["directory"]) ?? ctx.location.directory,
      fork: info["fork"] !== void 0 && info["fork"] !== null,
      started: false,
      tail: Promise.resolve(),
      prompts: 0,
      idleHandled: false,
      ask: "unknown"
    };
    sessions.set(id, found);
    return found;
  }
  function queued(session, work) {
    const next = session.tail.then(work).catch(() => void 0);
    session.tail = next;
    return next;
  }
  const put = (session, key, value) => within(
    budgets.callMs,
    () => ctx.session.instructions.entry.put({ sessionID: session.id, key, value })
  );
  const remove = (session, key) => within(
    budgets.callMs,
    () => ctx.session.instructions.entry.remove({ sessionID: session.id, key })
  );
  const context = async (session, ms) => toLines(await within(ms, () => ctx.session.context({ sessionID: session.id })), session.cwd);
  const forked = (session) => session.fork ? { source: "fork" } : {};
  async function onPrompt(raw, deadline) {
    const event = asRecord(raw);
    const left = () => deadline - Date.now();
    const session = await sessionOf(event["sessionID"], left());
    if (session === null || session.child || left() <= 0) return;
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
      const pack = prompt === void 0 ? null : await call("task-start", session, { prompt }, left());
      if (pack?.kind === "text") await put(session, ENTRY.context, pack.text);
      else await remove(session, ENTRY.context);
    });
  }
  function taskEnd(session) {
    const ended = session.prompts;
    return queued(session, async () => {
      const deadline = Date.now() + budgets.callMs;
      const { lines, mark } = await context(session, budgets.callMs);
      const putAt = session.ask === "unknown" ? 0 : session.ask;
      if (putAt !== null && ended > putAt) {
        await remove(session, ENTRY.capture);
        session.ask = null;
      }
      if (mark === void 0) return;
      const payload = { lines, mark, ...forked(session) };
      const result = await call("task-end", session, payload, deadline - Date.now());
      if (result?.kind === "ask") {
        await put(session, ENTRY.capture, result.text);
        session.ask = ended;
      }
    });
  }
  const hooks = {
    prompt: async (event) => {
      const deadline = Date.now() + budgets.promptMs;
      await within(budgets.promptMs, () => onPrompt(event, deadline));
    },
    idle: async (event) => {
      await within(budgets.callMs, async () => {
        const session = await sessionOf(asRecord(event)["sessionID"], budgets.callMs);
        if (session === null || session.child) return;
        session.idleHandled = true;
        await taskEnd(session);
      });
    },
    compaction: async (event) => {
      await within(budgets.callMs, async () => {
        const session = await sessionOf(asRecord(event)["sessionID"], budgets.callMs);
        if (session === null || session.child) return;
        const { lines, mark } = await context(session, budgets.callMs);
        if (mark === void 0) return;
        void queued(session, async () => {
          const payload = { lines, mark, ...forked(session) };
          await call("context-refresh", session, payload, budgets.callMs);
        });
      });
    },
    /** Returns at once: a tool never waits for the brain. */
    afterTool: (event) => {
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
    }
  };
  function onEvent(raw) {
    const event = asRecord(raw);
    const id = asText(asRecord(event["data"])["sessionID"]);
    const session = id === void 0 ? void 0 : sessions.get(id);
    if (session === void 0) return;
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
  await attempt(
    "registering the MCP server",
    () => ctx.mcp.transform((editor) => {
      editor.set(SERVER, {
        type: "local",
        command: [node, brain, "mcp"],
        cwd: ctx.location.directory,
        // The host adds these to its own environment, so the Node settings are emptied.
        environment: { ...environment, NODE_OPTIONS: "", NODE_PATH: "" },
        // Without this the tools sit behind OpenCode's code mode.
        codemode: false
      });
    })
  );
  const skill = skillFields(options.pluginDir);
  if (skill === null) log(`the installed skill file is missing. ${REINSTALL}`);
  else {
    await attempt(
      "registering the skill",
      () => ctx.skill.transform((editor) => {
        editor.add(options.skill(skill));
      })
    );
  }
  const wanted = [
    ["session", "prompt", hooks.prompt],
    ["session", "compaction", hooks.compaction],
    // Not in OpenCode's hook list; the success event below covers its absence.
    ["session", "experimental.idle", hooks.idle],
    ["tool", "execute.after", hooks.afterTool]
  ];
  for (const [area, name, hook] of wanted) {
    await attempt(`registering the ${name} hook`, async () => {
      const registration = await ctx[area].hook(name, hook);
      if (registration !== void 0) registrations.push(registration);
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

// src/plugins/opencode/index.ts
var index_default = Plugin.define({
  id: "project-brain",
  setup: (ctx) => setup(ctx, {
    pluginDir: path3.dirname(fileURLToPath(import.meta.url)),
    skill: (fields) => ({
      ...fields,
      id: Skill.ID.make(fields.id),
      name: Skill.Name.make(fields.name),
      path: Skill.Info.fields.path.make(fields.path)
    })
  })
});
export {
  index_default as default
};
