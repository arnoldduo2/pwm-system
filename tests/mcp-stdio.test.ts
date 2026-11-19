import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const bundle = path.join(root, "plugin", "server", "brain.mjs");
// Its own empty store, never the developer's real one.
const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pb-mcp-")), "store");
const baseEnv = { ...process.env, PROJECT_BRAIN_HOME: store };

interface RpcMessage {
  id?: number;
  result?: unknown;
  error?: unknown;
}

/** A minimal MCP client: newline-delimited JSON-RPC over the server's stdio, as a host would. */
class StdioClient {
  private buffer = "";
  private readonly waiting = new Map<number, (message: RpcMessage) => void>();
  private nextId = 1;
  readonly child: ChildProcessWithoutNullStreams;

  constructor(env: NodeJS.ProcessEnv) {
    this.child = spawn(process.execPath, [bundle, "mcp"], { cwd: root, env });
    this.child.stdout.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      let newline = this.buffer.indexOf("\n");
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (line !== "") {
          const message = JSON.parse(line) as RpcMessage;
          if (message.id !== undefined) this.waiting.get(message.id)?.(message);
        }
        newline = this.buffer.indexOf("\n");
      }
    });
  }

  request(method: string, params: unknown): Promise<RpcMessage> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`no reply to ${method}`));
      }, 15_000);
      this.waiting.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  notify(method: string): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  async start(): Promise<void> {
    await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "pb-test", version: "0" },
    });
    this.notify("notifications/initialized");
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> {
    const reply = await this.request("tools/call", { name, arguments: args });
    const result = reply.result as { content: { text: string }[]; isError?: boolean };
    // The first block is the fixed data note; the result itself is the last block.
    return { text: result.content.at(-1)?.text ?? "", isError: result.isError === true };
  }
}

const clients: StdioClient[] = [];
function client(extraEnv: Record<string, string> = {}): StdioClient {
  const c = new StdioClient({ ...baseEnv, ...extraEnv });
  clients.push(c);
  return c;
}
afterEach(() => {
  for (const c of clients.splice(0)) c.child.kill();
});

function cli(args: string[]): unknown {
  const run = spawnSync(process.execPath, [bundle, ...args], {
    cwd: root,
    encoding: "utf8",
    env: baseEnv,
  });
  expect(run.status).toBe(0);
  return JSON.parse(run.stdout);
}

describe("bundled MCP server over stdio", () => {
  it("lists exactly the read tools, the tracking tool and the session tools", async () => {
    const c = client();
    await c.start();
    const reply = await c.request("tools/list", {});
    const tools = (reply.result as { tools: { name: string }[] }).tools.map((t) => t.name).sort();
    expect(tools).toEqual([
      "brain_status",
      "find_project",
      "get_artifact",
      "get_context",
      "get_entry",
      "get_revision_history",
      "get_session",
      "list_artifacts",
      "list_sessions",
      "note_activity",
      "report_checkpoint",
      "save_session_record",
      "search_memory",
      "track_artifact",
    ]);
  }, 30_000);

  it("get_context and the CLI return the same pack for the same input", async () => {
    const c = client();
    await c.start();
    const viaMcp = await c.callTool("get_context", { task: "add a migration", cwd: root });
    expect(viaMcp.isError).toBe(false);
    const viaCli = cli(["context", "add a migration", "--cwd", root]);
    expect(JSON.parse(viaMcp.text)).toEqual(viaCli);
  }, 30_000);

  it("brain_status and the CLI agree", async () => {
    const c = client();
    await c.start();
    const viaMcp = await c.callTool("brain_status", {});
    expect(JSON.parse(viaMcp.text)).toEqual(cli(["status"]));
  }, 30_000);

  it("rejects an empty task and reports the kill switch as a tool error, not a crash", async () => {
    const c = client({ PROJECT_BRAIN_DISABLED: "1" });
    await c.start();
    const disabled = await c.callTool("get_context", { task: "anything" });
    expect(disabled.isError).toBe(true);
    expect(disabled.text).toMatch(/disabled/);
    const empty = await c.request("tools/call", { name: "get_context", arguments: { task: "" } });
    const failed =
      empty.error !== undefined || (empty.result as { isError?: boolean }).isError === true;
    expect(failed).toBe(true);
  }, 30_000);
});
