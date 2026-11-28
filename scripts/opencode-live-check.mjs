// The OpenCode live check: the real OpenCode binary, in a throwaway home, with the plugin this
// checkout builds, a temp store and a scripted model on 127.0.0.1. It costs nothing and touches
// nothing of yours. Not part of `pnpm test`, because it needs the app. See
// docs/design-notes/2026-11-28-opencode-rebuild.md, section 8.
//
//   node scripts/opencode-live-check.mjs --opencode <opencode-cli.exe> [--root <dir>] [--keep]
//
// Exit codes: 0 every check passed, 1 a check failed, 2 it could not run (usage, isolation).
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const USAGE = `Usage: node scripts/opencode-live-check.mjs --opencode <path to opencode-cli> [options]

  --opencode <file>  the OpenCode 2.3 command line program (the desktop app ships it as
                     resources/opencode-cli.exe); or set OPENCODE_BIN
  --root <dir>       an empty or new folder for the throwaway home; no folder above it may hold
                     .claude, .agents or .opencode (default: a new folder at the drive root)
  --keep             leave the folder (logs, model requests, store) for inspection

Build first (pnpm build). The scripted model and the server listen on 127.0.0.1 only.`;

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { values: args } = parseArgs({
  options: {
    opencode: { type: "string" },
    root: { type: "string" },
    keep: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});
const cannot = (why) => {
  console.error(`Cannot run the live check: ${why}`);
  process.exit(2);
};
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
const binary = args.opencode ?? process.env.OPENCODE_BIN;
if (!binary || !fs.existsSync(binary)) cannot(`name the OpenCode program.\n\n${USAGE}`);

// Only a folder this run creates is removed afterwards.
const removable = !args.root || !fs.existsSync(path.resolve(args.root));
const root = args.root
  ? path.resolve(args.root)
  : fs.mkdtempSync(path.join(path.parse(repo).root, "pb-opencode-live-"));
if (fs.existsSync(root) && fs.readdirSync(root).length > 0) cannot(`${root} is not empty.`);
for (let at = root; ; at = path.dirname(at)) {
  for (const name of [".claude", ".agents", ".opencode"]) {
    if (fs.existsSync(path.join(at, name))) {
      cannot(`${path.join(at, name)} would be read by OpenCode. Choose another --root.`);
    }
  }
  if (path.dirname(at) === at) break;
}

const at = (...parts) => path.join(root, ...parts);
for (const dir of [
  "home",
  "appdata",
  "localappdata",
  "config",
  "data",
  "state",
  "cache",
  "tmp",
  "project",
]) {
  fs.mkdirSync(at(dir), { recursive: true });
}

// Built from nothing: no key, token or setting of the person running this reaches the child.
const systemRoot = process.env.SystemRoot;
const password = crypto.randomBytes(24).toString("hex");
const env = {
  ...(systemRoot
    ? {
        SystemRoot: systemRoot,
        ComSpec: process.env.ComSpec,
        PATHEXT: process.env.PATHEXT,
        PATH: [
          path.join(systemRoot, "System32"),
          path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0"),
          systemRoot,
        ].join(path.delimiter),
      }
    : { PATH: "/usr/bin:/bin" }),
  HOME: at("home"),
  USERPROFILE: at("home"),
  APPDATA: at("appdata"),
  LOCALAPPDATA: at("localappdata"),
  XDG_CONFIG_HOME: at("config"),
  XDG_DATA_HOME: at("data"),
  XDG_STATE_HOME: at("state"),
  XDG_CACHE_HOME: at("cache"),
  TEMP: at("tmp"),
  TMP: at("tmp"),
  TMPDIR: at("tmp"),
  // Anything that is not this computer goes to a closed port.
  HTTP_PROXY: "http://127.0.0.1:9",
  HTTPS_PROXY: "http://127.0.0.1:9",
  ALL_PROXY: "http://127.0.0.1:9",
  NO_PROXY: "127.0.0.1,localhost",
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  OPENCODE_DISABLE_CLAUDE_CODE: "1",
  // A throwaway password for this run's own loopback server; never printed or written.
  OPENCODE_PASSWORD: password,
  PROJECT_BRAIN_HOME: at("store"),
};

const results = [];
const record = (verdict, name, detail = "") => {
  results.push({ verdict, name, detail });
  console.log(`${verdict.padEnd(12)} ${name}${detail === "" ? "" : `  (${detail})`}`);
};
const check = (name, passed, detail = "") => record(passed ? "PASS" : "FAIL", name, detail);
const unverified = (name, why) => record("NOT VERIFIED", name, why);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function eventually(test, ms = 15_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    let value;
    try {
      value = await test();
    } catch {
      value = undefined;
    }
    if (value || Date.now() > deadline) return value;
    await sleep(200);
  }
}

// --- isolation, confirmed before anything is loaded ---------------------------------------------
const opencode = (...command) =>
  spawnSync(binary, command, {
    cwd: at("project"),
    env,
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
const version = opencode("--version").stdout?.trim() ?? "";
const paths = (opencode("debug", "paths").stdout ?? "")
  .split(/\r?\n/)
  .map((line) => line.trim().split(/\s+/))
  .filter((parts) => parts.length >= 2)
  .map(([name, ...rest]) => ({ name, value: rest.join(" ") }));
const inside = (value) => {
  const relative = path.relative(root, value);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};
const outside = paths.filter((p) => !inside(p.value));
if (paths.length < 5 || outside.length > 0) {
  cannot(
    `isolation not confirmed by \`debug paths\`: ${outside.map((p) => `${p.name}=${p.value}`).join(", ") || "no paths reported"}. Nothing was loaded.`,
  );
}
console.log(`OpenCode ${version}; throwaway root ${root}`);
check("isolation: every path of `debug paths` is under the throwaway root", true);

// --- store, install -------------------------------------------------------------------------------
const brain = (...command) =>
  spawnSync(process.execPath, [path.join(repo, "plugin", "server", "brain.mjs"), ...command], {
    cwd: at("project"),
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
fs.writeFileSync(
  at("seed.json"),
  JSON.stringify({
    version: 1,
    projects: [{ id: "livecheck", name: "Live check", root: at("project") }],
    entries: [
      {
        id: "live-billing",
        scope: "project",
        scopeKey: "livecheck",
        type: "procedure",
        stability: "decision",
        triggers: ["deploy billing"],
        fact: "Deploy billing only after the migration has run on staging.",
      },
    ],
  }),
);
const seeded = brain("seed", at("seed.json"));
if (seeded.status !== 0) cannot(`the temp store could not be seeded: ${seeded.stderr}`);
const installed = brain("install", "--host", "opencode", "--yes");
check("install into the throwaway config", installed.status === 0, installed.stderr.trim());
const pluginDir = at("config", "opencode", "plugins", "project-brain");

// --- the scripted model ---------------------------------------------------------------------------
const requests = [];
const textOf = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => part?.text ?? "").join("\n")
      : "";
const plan = {
  main: [
    ["write", { path: "plans/release-plan.md", content: "# Release plan\n\nShip billing.\n" }],
    ["shell", { command: "exit 3", description: "a failing command" }],
    [
      "question",
      {
        questions: [
          {
            header: "Store",
            question: "Which store?",
            options: [
              { label: "Alpha", description: "the first" },
              { label: "Beta", description: "the second" },
            ],
          },
        ],
      },
    ],
    [
      "project-brain_propose_decision",
      {
        text: "Billing ships on Thursdays after the staging migration.",
        triggers: ["billing ship day"],
        reason: "worth keeping",
      },
    ],
    [
      "subagent",
      { agent: "general", description: "child task", prompt: "SUBAGENT-WORDS [[child]]" },
    ],
  ],
  child: [["write", { path: "plans/child-plan.md", content: "# Child plan\n" }]],
};
const model = http.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    let parsed = {};
    try {
      parsed = JSON.parse(body);
    } catch {
      // answered with plain text below
    }
    const messages = parsed.messages ?? [];
    const tools = (parsed.tools ?? []).map((t) => t.function?.name);
    // The scripted tag of the latest prompt that has one: OpenCode may append its own messages.
    const prompt = messages.findLastIndex(
      (m) => m.role === "user" && /\[\[\w+\]\]/.test(textOf(m.content)),
    );
    const tag = /\[\[(\w+)\]\]/.exec(textOf(messages[prompt]?.content))?.[1];
    const done = messages.slice(prompt + 1).filter((m) => m.role === "tool").length;
    const step = tools.length > 0 ? plan[tag]?.[done] : undefined;
    requests.push({
      tag,
      done,
      tools,
      // Everything the model was given as text, whichever role the host put it under.
      text: messages.map((m) => textOf(m.content)).join("\n"),
      messages: messages.map((m) => ({ role: m.role, text: textOf(m.content) })),
      results: messages.filter((m) => m.role === "tool").map((m) => textOf(m.content)),
    });
    const usable = step !== undefined && tools.includes(step[0]);
    const delta = usable
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call_${String(requests.length)}`,
              type: "function",
              function: { name: step[0], arguments: JSON.stringify(step[1]) },
            },
          ],
        }
      : { role: "assistant", content: "AGENT-WORDS done." };
    const finish = usable ? "tool_calls" : "stop";
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
    const base = { id: "chatcmpl-live", created: 0, model: "mock-model" };
    if (parsed.stream !== true) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          ...base,
          object: "chat.completion",
          choices: [{ index: 0, message: delta, finish_reason: finish }],
          usage,
        }),
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (value) => response.write(`data: ${JSON.stringify(value)}\n\n`);
    const chunk = { ...base, object: "chat.completion.chunk" };
    send({ ...chunk, choices: [{ index: 0, delta, finish_reason: null }] });
    send({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage });
    response.end("data: [DONE]\n\n");
  });
});
const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
await new Promise((resolve) => model.listen(0, "127.0.0.1", resolve));
const modelUrl = `http://127.0.0.1:${String(model.address().port)}/v1`;

// A test-only plugin that gives the throwaway OpenCode the scripted model.
fs.mkdirSync(at("config", "opencode", "plugins", "pb-mock"), { recursive: true });
fs.writeFileSync(
  at("config", "opencode", "plugins", "pb-mock", "index.js"),
  `import { Model, Plugin, Provider } from "@opencode/plugin";
export default Plugin.define({
  id: "pb-mock",
  async setup(ctx) {
    await ctx.provider.transform((editor) => {
      const id = Provider.ID.make("mock");
      editor.add({
        info: {
          ...Provider.Info.empty(id),
          name: "Mock",
          activation: "enabled",
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: ${JSON.stringify(modelUrl)}, apiKey: "not-a-key" },
        },
        models: [{ ...Model.Info.default(id, Model.ID.make("mock-model")), name: "Mock" }],
      });
    });
  },
});
`,
);

// --- the server -----------------------------------------------------------------------------------
const port = await freePort();
const server = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
  cwd: at("project"),
  env,
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (chunk) => (serverLog += chunk));
server.stderr.on("data", (chunk) => (serverLog += chunk));

const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
async function api(method, route, body) {
  const response = await fetch(`http://127.0.0.1:${String(port)}${route}`, {
    method,
    headers: { authorization, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `${method} ${route} answered ${String(response.status)}: ${text.slice(0, 300)}`,
    );
  }
  return text === "" ? undefined : JSON.parse(text);
}

const db = (sql) => {
  const file = fs.readdirSync(at("store")).find((name) => name.endsWith(".db"));
  const open = new DatabaseSync(at("store", file), { readOnly: true });
  try {
    return open.prepare(sql).all();
  } finally {
    open.close();
  }
};
const entriesOf = async (id) =>
  Object.fromEntries(
    (await api("GET", `/api/experimental/session/${id}/instructions/entries`)).data.map((e) => [
      e.key,
      e.value,
    ]),
  );
const answered = new Set();
/** Run a prompt to the end, allowing what asks for permission and answering dialogs. */
async function turn(id, text) {
  const started = Date.now();
  await api("POST", `/api/session/${id}/prompt`, { text });
  const admitted = Date.now() - started;
  let finished = false;
  const waiting = api("POST", `/api/experimental/session/${id}/wait`).finally(
    () => (finished = true),
  );
  const replies = async () => {
    const sessions = (await api("GET", "/api/session")).data.map((s) => s.id);
    for (const session of sessions) {
      const asked = await api("GET", `/api/session/${session}/permission`);
      for (const request of asked.data ?? []) {
        await api("POST", `/api/session/${session}/permission/${request.id}/reply`, {
          decision: "once",
        });
      }
      const forms = await api("GET", `/api/session/${session}/form`);
      for (const form of forms.data ?? []) {
        if (answered.has(form.id)) continue;
        answered.add(form.id);
        const field = form.fields?.[0];
        const key = field?.key ?? field?.id ?? "0";
        const value = field?.type === "multiselect" ? ["Beta"] : "Beta";
        await api("POST", `/api/session/${session}/form/${form.id}/reply`, {
          answer: { [key]: value },
        }).catch((err) => console.log(`form reply refused: ${err.message}`));
      }
    }
  };
  const deadline = Date.now() + 90_000;
  while (!finished && Date.now() < deadline) {
    await replies().catch(() => undefined);
    await sleep(300);
  }
  if (!finished) throw new Error(`the turn "${text}" did not finish in 90 seconds`);
  await waiting;
  return admitted;
}

try {
  const listening = await eventually(() => /listening/i.test(serverLog), 60_000);
  if (!listening) throw new Error(`the server did not start: ${serverLog.slice(-500)}`);
  const where = `location%5Bdirectory%5D=${encodeURIComponent(at("project"))}`;

  const session = (
    await api("POST", "/api/session", {
      location: { directory: at("project") },
      model: { providerID: "mock", id: "mock-model" },
    })
  ).data.id;

  const mcp = await eventually(async () => {
    const found = (await api("GET", `/api/mcp?${where}`)).data.find(
      (s) => s.name === "project-brain",
    );
    return found?.status?.status === "connected" ? found : undefined;
  }, 30_000);
  check("MCP server registered by the plugin and connected", Boolean(mcp));
  const skill = (await api("GET", `/api/skill?${where}`)).data.find(
    (s) => s.name === "project-brain" || s.id === "project-brain",
  );
  check(
    "skill listed, read from the installed folder",
    Boolean(skill) && path.resolve(skill.path).startsWith(pluginDir),
    skill ? skill.path : "not listed",
  );

  const admitted = await turn(session, "deploy billing OWNER-WORDS always squash [[main]]");
  // A title request has no tools and no instructions: the agent's first request has both.
  const first = requests.find((r) => r.tag === "main" && r.tools.length > 0);
  check("session note in the first model request", /ses-[0-9a-f]{12}/.test(first?.text ?? ""));
  check(
    "context pack in the first model request",
    (first?.text ?? "").includes("project-brain-context") &&
      (first?.text ?? "").includes("live-billing"),
  );
  check(
    "MCP tools listed to the model by name, with no approval tool",
    (first?.tools ?? []).includes("project-brain_submit_proposal") &&
      !(first?.tools ?? []).some((t) => /project-brain_(approve|reject|resolve)/.test(t)),
  );
  check("prompt admitted quickly", admitted < 3000, `${String(admitted)} ms`);

  const tracked = await eventually(() =>
    db("SELECT * FROM artifact").length > 0 ? db("SELECT * FROM artifact") : undefined,
  );
  check(
    "written plan tracked, the subagent's plan not",
    Boolean(tracked) && tracked.length === 1 && !JSON.stringify(tracked).includes("child-plan"),
    `${String(tracked?.length ?? 0)} artifact(s)`,
  );
  check(
    "the model reached every scripted step",
    requests.some((r) => r.tag === "child"),
    [...new Set(requests.filter((r) => r.tag === "main").map((r) => r.done))].join(","),
  );
  const asked = await eventually(() => db("SELECT outcome FROM task_capture").length > 0);
  const outcomes = db("SELECT outcome FROM task_capture").map((r) => r.outcome);
  // The agent proposed during the task, so the task counts as saved and no ask is due.
  check("turn end judged the task", Boolean(asked), outcomes.join(","));
  check(
    "a proposal made as the user's statement is stored as observed",
    JSON.stringify(db("SELECT source_class FROM proposal")) ===
      JSON.stringify([{ source_class: "observed" }]),
  );
  const records = JSON.stringify(db("SELECT title, body FROM session_record"));
  check("changed file recorded in an observed record", records.includes("release-plan.md"));
  check(
    "shell exit code reaches the record (metadata.exit in context)",
    /Commands run: 1, failed: 1/.test(records),
  );
  if (/Which store\?/.test(records)) {
    check("dialog answer recorded", records.includes("Beta"));
  } else {
    unverified("dialog answer recorded", "the question form was not answered by this script");
  }

  // A second task with no proposal of its own must leave a reminder.
  await turn(session, "tidy the notes [[second]]");
  plan.edit = [["write", { path: "plans/second-plan.md", content: "# Second plan\n" }]];
  await turn(session, "write the second plan [[edit]]");
  const reminder = await eventually(
    async () => (await entriesOf(session))["project-brain-capture"],
  );
  check("end-of-task reminder left as a session entry", Boolean(reminder));
  check("reminder never offers 'stated'", Boolean(reminder) && !/stated/.test(reminder));
  const before = requests.length;
  await sleep(1500);
  check("the agent is not made to continue", requests.length === before);

  await turn(session, "thanks [[plain]]");
  const reminded = (r) => r.text.includes("An earlier task in this session ended with changes");
  const carried = requests.slice(before).find((r) => r.tag === "plain" && r.tools.length > 0);
  check(
    "reminder in the model request of the next prompt",
    Boolean(carried) && reminded(carried) && !requests.slice(0, before).some(reminded),
  );
  const removed = await eventually(
    async () => (await entriesOf(session))["project-brain-capture"] === undefined,
  );
  check("reminder removed when that turn ended", Boolean(removed));

  try {
    await api("POST", `/api/session/${session}/compact`, {});
    await api("POST", `/api/experimental/session/${session}/wait`);
    await sleep(1500);
    await turn(session, "after compaction [[plain]]");
    const mark = db("SELECT capture_mark, observe_mark FROM session WHERE host = 'opencode'")[0];
    check(
      "manual compaction: the session carries on and keeps its mark",
      Boolean(mark?.capture_mark),
    );
  } catch (err) {
    check("manual compaction", false, err.message);
  }

  const rows = db("SELECT id FROM session WHERE host = 'opencode'");
  check("subagent session not registered", rows.length === 1, `${String(rows.length)} row(s)`);
  const everything = JSON.stringify(
    [
      "session_record",
      "proposal",
      "task_capture",
      "checkpoint",
      "activity_note",
      "retrieval_trace",
      "audit_event",
    ].map((table) => db(`SELECT * FROM ${table}`)),
  );
  check(
    "no typed, subagent or agent text stored",
    !/OWNER-WORDS|SUBAGENT-WORDS|AGENT-WORDS/.test(everything),
  );

  await api("DELETE", `/api/session/${session}`);
  const closed = await eventually(
    () => db("SELECT ended_at FROM session WHERE host = 'opencode'")[0]?.ended_at,
  );
  check("deleting the session closes it", Boolean(closed));
  const complaints = serverLog.split("\n").filter((l) => /project-brain|pb-mock/i.test(l));
  check("no plugin complaint in the server output", complaints.length === 0, complaints[0] ?? "");
} catch (err) {
  check("the run completed", false, err.message);
} finally {
  // Only the processes this script started are stopped. The MCP server ends with its parent.
  server.kill();
  model.close();
  model.closeAllConnections();
  await eventually(() => server.exitCode !== null || server.signalCode !== null, 10_000);
  const failed = results.filter((r) => r.verdict === "FAIL").length;
  console.log(
    `\n${String(results.filter((r) => r.verdict === "PASS").length)} passed, ${String(failed)} failed, ${String(results.filter((r) => r.verdict === "NOT VERIFIED").length)} not verified`,
  );
  if (args.keep || !removable) {
    fs.writeFileSync(at("model-requests.json"), JSON.stringify(requests, null, 1));
    fs.writeFileSync(at("server.log"), serverLog.replaceAll(password, "<password>"));
    console.log(`Kept: ${root}`);
  } else {
    await sleep(1000);
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (err) {
      console.log(`Could not remove ${root}: ${err.message}`);
    }
  }
  process.exitCode = failed === 0 ? 0 : 1;
}
