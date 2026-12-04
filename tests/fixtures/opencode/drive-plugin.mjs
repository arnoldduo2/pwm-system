// Drives the installed OpenCode plugin with a fake host context, in the shapes recorded in
// docs/design-notes/2026-11-28-opencode-rebuild.md, and prints what happened as JSON.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [entry, project] = process.argv.slice(2);
const plugin = (await import(entry)).default;

const sessionID = "ses_e2e";
const hooks = new Map();
const entries = {};
const messages = [];
const events = [];
let wake = () => undefined;
let mcp;
let skill;
const logs = [];
console.error = (...text) => logs.push(text.join(" "));
console.warn = console.error;

const register = (name, hook) => {
  hooks.set(name, hook);
  return Promise.resolve({ dispose: () => Promise.resolve() });
};
const ctx = {
  location: { directory: project },
  mcp: { transform: async (edit) => edit({ set: (_name, config) => (mcp = config) }) },
  skill: { transform: async (edit) => edit({ add: (value) => (skill = value) }) },
  tool: { hook: register },
  session: {
    hook: register,
    get: async () => ({ id: sessionID, location: { directory: project } }),
    context: async () => messages,
    instructions: {
      entry: {
        put: async ({ key, value }) => void (entries[key] = value),
        remove: async ({ key }) => void delete entries[key],
      },
    },
  },
  event: {
    subscribe: async function* ({ signal }) {
      signal?.addEventListener("abort", () => wake());
      while (!signal?.aborted) {
        const next = events.shift();
        if (next === undefined) await new Promise((resolve) => (wake = resolve));
        else yield next;
      }
    },
  },
};

const steps = {};
const took = {};
const snapshot = (name) => (steps[name] = { ...entries });
const timed = async (name, work) => {
  const started = Date.now();
  await work();
  took[name] = Date.now() - started;
};

const stop = await plugin.setup(ctx);

// First prompt. The host admits the message after the hook, with the hook's metadata.
const first = {
  sessionID,
  messageID: "msg_1",
  prompt: { text: "deploy billing OWNER-WORDS always squash" },
};
// The plugin gives the brain two seconds, then lets the prompt go without a pack. On a loaded
// machine that can happen, so the prompt is offered again, as the owner's next one would be.
for (let attempt = 0; attempt < 5 && entries["project-brain-context"] === undefined; attempt++) {
  await timed("prompt", () => hooks.get("prompt")(first));
}
snapshot("first");
messages.push({ id: "msg_1", type: "user", text: first.prompt.text, metadata: first.metadata });

// The agent writes a plan.
const plan = path.join(project, "plans", "release-plan.md");
fs.mkdirSync(path.dirname(plan), { recursive: true });
fs.writeFileSync(plan, "# Release plan\n\nShip billing.\n");
const input = { path: plan, content: "# Release plan\n" };
hooks.get("execute.after")({ tool: "write", sessionID, status: "completed", input });
messages.push({
  id: "msg_2",
  type: "assistant",
  content: [{ type: "tool", id: "c1", name: "write", state: { status: "completed", input } }],
});
messages.push({ id: "msg_3", type: "synthetic", text: "SYNTHETIC-WORDS", metadata: {} });
await timed("idle", () => hooks.get("experimental.idle")({ sessionID }));
for (let i = 0; i < 100 && entries["project-brain-capture"] === undefined; i++) {
  await new Promise((resolve) => setTimeout(resolve, 100));
}
snapshot("ended");

// The next prompt carries the reminder; that turn only answers.
const second = { sessionID, messageID: "msg_4", prompt: { text: "thanks OWNER-WORDS" } };
await timed("nextPrompt", () => hooks.get("prompt")(second));
snapshot("second");
messages.push({ id: "msg_4", type: "user", text: "thanks", metadata: second.metadata });
messages.push({ id: "msg_5", type: "assistant", content: [{ type: "text", text: "Welcome." }] });
await hooks.get("experimental.idle")({ sessionID });
snapshot("secondEnd");

/** Speak to the registered MCP server as the host would. */
async function useMcp() {
  const [command, ...args] = mcp.command;
  const child = spawn(command, args, {
    cwd: mcp.cwd,
    env: { ...process.env, ...mcp.environment },
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const waiting = new Map();
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      waiting.get(message.id)?.(message);
    }
  });
  let id = 0;
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      id += 1;
      const timer = setTimeout(() => reject(new Error(`no reply to ${method}`)), 15_000);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      send({ jsonrpc: "2.0", id, method, params });
    });
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "drive-plugin", version: "1" },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const listed = await request("tools/list", {});
  const proposed = await request("tools/call", {
    name: "propose_decision",
    arguments: {
      text: "Billing ships on Thursdays after the staging migration.",
      triggers: ["billing ship day"],
      reason: "worth keeping",
    },
  });
  child.stdin.end();
  child.kill();
  return {
    tools: listed.result.tools.map((t) => t.name),
    proposal: JSON.stringify(proposed.result),
  };
}
const used = await useMcp();

events.push({ type: "session.deleted", data: { sessionID } });
wake();
// The close is sent without waiting: watch the store until it shows.
const store = process.env.PROJECT_BRAIN_HOME;
const { DatabaseSync } = await import("node:sqlite");
const file = path.join(store, fs.readdirSync(store).find((name) => name.endsWith(".db")));
for (let i = 0; i < 100; i += 1) {
  await new Promise((resolve) => setTimeout(resolve, 100));
  // The writer holds the store for a moment as it closes: wait for it, or look again.
  let row;
  try {
    const open = new DatabaseSync(file, { readOnly: true, timeout: 2000 });
    try {
      row = open.prepare("SELECT ended_at FROM session WHERE host = 'opencode'").get();
    } finally {
      open.close();
    }
  } catch (error) {
    // 5 is "busy"; the extended codes (261, busy while recovering) keep it in the low byte.
    if ((error.errcode & 0xff) !== 5) throw error;
  }
  if (row?.ended_at) break;
}
await stop?.();

process.stdout.write(
  JSON.stringify({ mcp, skill, steps, stamped: first.metadata, took, logs, ...used }),
);
