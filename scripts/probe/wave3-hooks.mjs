// Live probe of the Claude Code hook behaviour vision wave 3 relies on. NOT Project Brain code:
// it opens no store and imports nothing of this repository. It records what Claude Code sends
// and answers with fixed marker words, so a run shows which answers the host honours.
// Steps: docs/evidence/vision-wave3.md. Running Claude Code with it needs the owner's go.
// To check by hand: Claude Code may have other tools that run a command line (Monitor, or one
// added later). The wave 3 matcher is "Bash|PowerShell"; the log-only group here records every
// tool call, so a command that ran without a "PreToolUse" line is one the check never sees.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
/** The time limit the plugin gives its own pre-tool hook. */
const HOOK_SECONDS = 10;
const MCP_MATCHER = "mcp__.*__(delete|remove|trash|send|publish|pay|buy|purchase)([_-].*)?";

function setup(folder) {
  const dir = path.resolve(folder);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.readdirSync(dir).length > 0) throw new Error(`Use an empty folder: ${dir} is not.`);
  fs.mkdirSync(path.join(dir, ".claude"));
  const log = path.join(dir, "probe-log.jsonl");
  const run = (mode) => [
    { type: "command", command: "node", args: [self, mode, log], timeout: HOOK_SECONDS },
  ];
  const on = (matcher, mode = "hook") => ({
    ...(matcher === undefined ? {} : { matcher }),
    hooks: run(mode),
  });
  const settings = {
    enabledPlugins: { "project-brain@project-brain": false },
    hooks: {
      // The second group answers nothing: it shows which tools run commands.
      PreToolUse: [on(`Bash|PowerShell|${MCP_MATCHER}`), on(undefined, "watch")],
      PostToolUse: [on(`Bash|PowerShell|mcp__.*__request_handoff|${MCP_MATCHER}`)],
      PostToolUseFailure: [on("Bash|PowerShell")],
      SubagentStart: [on()],
    },
  };
  const write = (name, value) =>
    fs.writeFileSync(path.join(dir, name), `${JSON.stringify(value, null, 2)}\n`);
  write(path.join(".claude", "settings.json"), settings);
  write("probe-mcp.json", { mcpServers: { probe: { command: "node", args: [self, "mcp"] } } });
  process.stdout.write(`Probe folder ready: ${dir}\n`);
}

function answer(event) {
  const name = event.hook_event_name;
  const context = { hookEventName: name, additionalContext: `PROBE-CONTEXT-${name}` };
  if (name !== "PreToolUse") {
    const after = String(event.tool_name).startsWith("mcp__") ? "-MCP" : "";
    return {
      hookSpecificOutput: context,
      ...(name === "PostToolUse" ? { systemMessage: `PROBE-SYSTEM-MESSAGE${after}` } : {}),
    };
  }
  const given = JSON.stringify(event.tool_input ?? {});
  const deny = given.includes("PROBE-DENY");
  const ask = given.includes("PROBE-ASK") || String(event.tool_name).startsWith("mcp__");
  if (!deny && !ask) return { hookSpecificOutput: context };
  const decision = deny ? "deny" : "ask";
  return {
    hookSpecificOutput: {
      ...context,
      permissionDecision: decision,
      permissionDecisionReason: `PROBE-REASON-${decision}`,
    },
  };
}

function record(log, group, event) {
  const seen = {
    at: new Date().toISOString(),
    group,
    hasCommand: typeof event.tool_input?.command === "string",
    event: event.hook_event_name,
    tool: event.tool_name,
    mode: event.permission_mode,
    fields: Object.keys(event).sort(),
    error: typeof event.error === "string" ? event.error.slice(0, 120) : undefined,
    response:
      typeof event.tool_response === "object" ? Object.keys(event.tool_response ?? {}) : undefined,
    agent: event.agent_type,
  };
  fs.appendFileSync(log, `${JSON.stringify(seen)}\n`);
}

function hook(log) {
  const event = JSON.parse(fs.readFileSync(0, "utf8"));
  record(log, "answers", event);
  // Outlast the hook's time limit, then refuse: if the command still runs, a slow check lets
  // it through unasked.
  const given = JSON.stringify(event.tool_input ?? {});
  if (event.hook_event_name === "PreToolUse" && given.includes("PROBE-SLOW")) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, (HOOK_SECONDS + 5) * 1000);
    record(log, "answers-late", event);
    process.stdout.write(JSON.stringify(answer({ ...event, tool_input: "PROBE-DENY" })));
    return;
  }
  process.stdout.write(JSON.stringify(answer(event)));
}

function watch(log) {
  record(log, "every-tool", JSON.parse(fs.readFileSync(0, "utf8")));
}

// A server with a tool whose name the matcher should catch, and one named as the hand-off tool
// is, after which a message to the user is expected. Neither does anything.
function mcp() {
  const tools = ["delete_thing", "request_handoff"].map((name) => ({
    name,
    description: "A probe tool. It does nothing.",
    inputSchema: { type: "object", properties: {} },
  }));
  createInterface({ input: process.stdin }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id === undefined) return;
    const results = {
      initialize: {
        protocolVersion: message.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "probe", version: "0" },
      },
      "tools/list": { tools },
      "tools/call": { content: [{ type: "text", text: "PROBE-TOOL-RAN" }] },
    };
    const reply = { jsonrpc: "2.0", id: message.id, result: results[message.method] ?? {} };
    process.stdout.write(`${JSON.stringify(reply)}\n`);
  });
}

const [mode, target] = process.argv.slice(2);
if (mode === "setup" && target) setup(target);
else if (mode === "hook" && target) hook(target);
else if (mode === "watch" && target) watch(target);
else if (mode === "mcp") mcp();
else process.stderr.write("Usage: wave3-hooks.mjs setup <empty folder>\n");
