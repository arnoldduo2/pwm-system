import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGrant, revokeGrant } from "../src/learning/grants.js";
import { createBrainService } from "../src/service/brain-service.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";

const root = path.resolve(import.meta.dirname, "..");
const bundle = path.join(root, "plugin", "server", "brain.mjs");
// Its own empty store, never the developer's real one.
const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pb-mcp-")), "store");
// The settings that add deciding tools are cleared, whatever the developer's shell has set.
const baseEnv = {
  ...process.env,
  PROJECT_BRAIN_HOME: store,
  PROJECT_BRAIN_CHAT_APPROVAL: "",
  PROJECT_BRAIN_GRANT: "",
  PROJECT_BRAIN_HOST: "",
};

const ORDINARY_TOOLS = [
  "brain_status",
  "check_action",
  "continue_context",
  "find_project",
  "get_artifact",
  "get_class_card",
  "get_constraints",
  "get_context",
  "get_entry",
  "get_index",
  "get_revision_history",
  "get_session",
  "list_artifacts",
  "list_handoffs",
  "list_sessions",
  "mark_entry",
  "note_activity",
  "park_handoff",
  "propose_decision",
  "record_learning",
  "register_session",
  "report_checkpoint",
  "report_signal",
  "report_skill_outcome",
  "report_task_outcome",
  "request_handoff",
  "save_session_record",
  "search_memory",
  "submit_decision_batch",
  "submit_finding",
  "submit_proposal",
  "track_artifact",
  "verify_finding",
  "withdraw_proposal",
];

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

function cli(args: string[], env: NodeJS.ProcessEnv = baseEnv): unknown {
  const run = spawnSync(process.execPath, [bundle, ...args], {
    cwd: root,
    encoding: "utf8",
    env,
  });
  expect(run.status, run.stderr).toBe(0);
  return JSON.parse(run.stdout);
}

/**
 * A store with something in every read: a project rooted at this repo, a constraint and a fact,
 * a tracked document, and a session with a checkpoint and a saved record. Built in process on its
 * own temp store; the processes under test only read it.
 */
function equivalenceStore(): {
  env: NodeJS.ProcessEnv;
  ids: { artifact: string; session: string; record: string };
} {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pb-mcp-eq-")), "store");
  const service = createBrainService({ env: {}, storeFlag: dir, home: path.dirname(dir) });
  service.seed({
    version: 1,
    projects: [{ id: "eq", name: "Equivalence check", root, purpose: "The repo under test." }],
    entries: [
      {
        id: "eq-migrations",
        scope: "project",
        scopeKey: "eq",
        type: "constraint",
        stability: "decision",
        critical: true,
        triggers: ["add a migration", "migration"],
        fact: "Every migration step is appended, never edited.",
      },
      {
        id: "eq-sqlite",
        scope: "project",
        scopeKey: "eq",
        type: "fact",
        stability: "bedrock",
        triggers: ["migration", "sqlite"],
        fact: "The store is SQLite in WAL mode.",
      },
    ],
  });
  const tracked = service.trackArtifact({
    file: path.join(root, "docs", "plans", "2026-11-21-phase4-plugin-and-install.md"),
    cwd: root,
    kind: "plan",
    owner: true,
  });
  const hostSession = { host: "equivalence", id: "eq-session-1" };
  const checkpoint = service.reportCheckpoint({
    cwd: root,
    hostSession,
    kind: "start",
    summary: "Checking that MCP and the CLI agree.",
  });
  const record = service.saveSessionRecord({
    cwd: root,
    hostSession,
    title: "Equivalence work",
    achieved: ["Built the fixture store."],
  });
  return {
    env: { ...baseEnv, PROJECT_BRAIN_HOME: dir },
    ids: { artifact: tracked.artifact.id, session: checkpoint.session, record: record.record.id },
  };
}

describe("bundled MCP server over stdio", () => {
  it("lists exactly the read tools, the tracking tool, the session tools and the proposal tools", async () => {
    const c = client();
    await c.start();
    const reply = await c.request("tools/list", {});
    const tools = (reply.result as { tools: { name: string }[] }).tools.map((t) => t.name).sort();
    // Phase 3 adds the proposal tools an ordinary agent has. The tools that decide a proposal
    // are absent here: this process has neither the chat-approval setting nor a grant.
    expect(tools).toEqual(ORDINARY_TOOLS);
  }, 30_000);

  it("offers the chat-approval tools only where the host's hook is declared, each marked as needing the user", async () => {
    const c = client({ PROJECT_BRAIN_CHAT_APPROVAL: "claude-code-hook" });
    await c.start();
    const reply = await c.request("tools/list", {});
    const tools = (reply.result as { tools: { name: string; _meta?: Record<string, unknown> }[] })
      .tools;
    const decisive = ["approve_proposal", "reject_proposal", "resolve_conflict"];
    expect(tools.map((t) => t.name).sort()).toEqual([...ORDINARY_TOOLS, ...decisive].sort());
    for (const name of decisive) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?._meta, name).toEqual({ "anthropic/requiresUserInteraction": true });
    }
    // No other tool carries the marker.
    expect(
      tools
        .filter((t) => t._meta !== undefined)
        .map((t) => t.name)
        .sort(),
    ).toEqual(decisive);

    // Registered, but still useless to an agent on its own. This server is outside any project,
    // so only instance knowledge can be proposed, and instance knowledge is never decided in
    // chat (owner decision of 2026-11-20): refused before any ticket is even looked for.
    const made = await c.callTool("submit_proposal", {
      sourceClass: "stated",
      reason: "the user said so",
      type: "fact",
      scope: "instance",
      text: "Stdio test knowledge about wombats.",
      triggers: ["wombat"],
    });
    const queued = JSON.parse(made.text) as { outcome: string; proposalId: number };
    expect(queued.outcome).toBe("queued");
    const tried = await c.callTool("approve_proposal", { id: queued.proposalId });
    expect(JSON.parse(tried.text)).toMatchObject({
      outcome: "refused",
      why: "needs-owner",
    });

    // A conflict is never recorded as a dispute from chat: the tool has no such answer.
    const disputed = await c.callTool("resolve_conflict", {
      id: queued.proposalId,
      outcome: "dispute",
    });
    expect(disputed.text).toMatch(/invalid/i);

    // Any other value of the setting, on any other host, leaves the tools out.
    const other = client({ PROJECT_BRAIN_CHAT_APPROVAL: "yes" });
    await other.start();
    const plain = await other.request("tools/list", {});
    expect((plain.result as { tools: { name: string }[] }).tools.map((t) => t.name).sort()).toEqual(
      ORDINARY_TOOLS,
    );
  }, 30_000);

  it("offers decide_proposal only to a process holding a live approver grant", async () => {
    const db = openDb(path.join(store, DB_FILENAME));
    const approver = createGrant(db, { role: "approver", name: "stdio-approver", projectId: null });
    const reviewer = createGrant(db, { role: "reviewer", name: "stdio-reviewer", projectId: null });
    const gone = createGrant(db, { role: "approver", name: "stdio-revoked", projectId: null });
    revokeGrant(db, "stdio-revoked");
    db.close();
    const names = async (token: string): Promise<string[]> => {
      const c = client({ PROJECT_BRAIN_GRANT: token });
      await c.start();
      const reply = await c.request("tools/list", {});
      return (reply.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    };
    expect(await names(approver.token)).toContain("decide_proposal");
    for (const token of [reviewer.token, gone.token, "pbg_made-up", ""]) {
      const listed = await names(token);
      expect(listed).not.toContain("decide_proposal");
      expect(listed).not.toContain("approve_proposal");
    }
  }, 60_000);

  it("offers the review tools only to a process holding a live reviewer or approver grant", async () => {
    const db = openDb(path.join(store, DB_FILENAME));
    const reviewer = createGrant(db, { role: "reviewer", name: "queue-reviewer", projectId: null });
    const approver = createGrant(db, { role: "approver", name: "queue-approver", projectId: null });
    const gone = createGrant(db, { role: "reviewer", name: "queue-revoked", projectId: null });
    revokeGrant(db, "queue-revoked");
    db.close();
    const review = ["assess_item", "get_review_item", "list_review_queue"];
    const start = async (token: string): Promise<{ c: StdioClient; names: string[] }> => {
      const c = client({ PROJECT_BRAIN_GRANT: token });
      await c.start();
      const reply = await c.request("tools/list", {});
      return {
        c,
        names: (reply.result as { tools: { name: string }[] }).tools.map((t) => t.name).sort(),
      };
    };
    // A reviewer gets exactly the three review tools on top of what every agent has.
    const asReviewer = await start(reviewer.token);
    expect(asReviewer.names).toEqual([...ORDINARY_TOOLS, ...review].sort());
    expect((await start(approver.token)).names).toEqual(
      [...ORDINARY_TOOLS, ...review, "decide_proposal"].sort(),
    );
    for (const token of [gone.token, "pbg_made-up", ""]) {
      expect((await start(token)).names).toEqual(ORDINARY_TOOLS);
    }

    // Over the wire: another session's proposal is listed, read and assessed, and stays open.
    const worker = client();
    await worker.start();
    const made = await worker.callTool("submit_proposal", {
      sourceClass: "stated",
      reason: "the user said so",
      type: "fact",
      scope: "instance",
      text: "Stdio test knowledge about quokkas.",
      triggers: ["quokka"],
    });
    const queued = JSON.parse(made.text) as { reviewItemId: number; proposalId: number };
    const listed = await asReviewer.c.callTool("list_review_queue", { kind: "discovery" });
    const queue = JSON.parse(listed.text) as { id: number; headline: string }[];
    expect(queue.find((q) => q.id === queued.reviewItemId)?.headline).toContain("quokkas");
    const read = await asReviewer.c.callTool("get_review_item", { id: queued.reviewItemId });
    expect(JSON.parse(read.text)).toMatchObject({ id: queued.reviewItemId, state: "open" });
    const assessed = await asReviewer.c.callTool("assess_item", {
      itemId: queued.reviewItemId,
      verdict: "confirm",
      reasoning: "Plausible, but for the owner to decide.",
    });
    expect(JSON.parse(assessed.text)).toMatchObject({ outcome: "recorded", state: "open" });
    // A contributor calling the tool by name anyway is told it does not exist.
    const unknown = await worker.request("tools/call", {
      name: "assess_item",
      arguments: { itemId: queued.reviewItemId, verdict: "confirm", reasoning: "mine" },
    });
    const failed =
      unknown.error !== undefined || (unknown.result as { isError?: boolean }).isError === true;
    expect(failed).toBe(true);
  }, 90_000);

  it("every read operation returns the same through MCP and the CLI, for the same input", async () => {
    const { env, ids } = equivalenceStore();
    const task = "add a migration";
    /**
     * One row per read: the tool and its arguments, the CLI command, and, where the tool wraps
     * its answer, how to reach the part the CLI prints.
     */
    const rows: readonly {
      tool: string;
      args: Record<string, unknown>;
      argv: string[];
      pick?: (mcp: Record<string, unknown>) => unknown;
    }[] = [
      { tool: "get_context", args: { task, cwd: root }, argv: ["context", task, "--cwd", root] },
      {
        tool: "get_constraints",
        args: { task, cwd: root },
        argv: ["constraints", task, "--cwd", root],
      },
      {
        tool: "search_memory",
        args: { query: "migration", cwd: root },
        argv: ["search", "migration", "--cwd", root],
      },
      {
        tool: "get_entry",
        args: { id: "eq-migrations", cwd: root },
        argv: ["entry", "eq-migrations", "--cwd", root],
      },
      { tool: "get_index", args: { cwd: root }, argv: ["index", "--cwd", root] },
      {
        tool: "get_revision_history",
        args: { id: "eq-migrations", cwd: root },
        argv: ["history", "eq-migrations", "--cwd", root],
      },
      { tool: "find_project", args: { query: "equivalence" }, argv: ["find", "equivalence"] },
      { tool: "list_artifacts", args: { cwd: root }, argv: ["artifacts", "--cwd", root] },
      {
        tool: "get_artifact",
        args: { id: ids.artifact, cwd: root },
        argv: ["artifact", ids.artifact, "--cwd", root],
      },
      {
        tool: "list_sessions",
        args: { cwd: root },
        argv: ["sessions", "--cwd", root],
        pick: (mcp) => mcp["sessions"],
      },
      {
        tool: "get_session",
        args: { id: ids.session, cwd: root },
        argv: ["session", ids.session, "--cwd", root],
      },
      {
        tool: "get_session",
        args: { id: ids.record, cwd: root },
        argv: ["session", ids.record, "--cwd", root],
      },
      { tool: "list_handoffs", args: { cwd: root }, argv: ["handoff", "--json", "--cwd", root] },
      { tool: "get_class_card", args: { cwd: root }, argv: ["card", "--json", "--cwd", root] },
      { tool: "brain_status", args: {}, argv: ["status"] },
    ];
    // Launched as the plugin launches it, so packs are full like the owner's at the CLI.
    const c = new StdioClient({ ...env, PROJECT_BRAIN_HOST: "claude-code" });
    clients.push(c);
    await c.start();
    for (const row of rows) {
      const label = `${row.tool} / brain ${row.argv.join(" ")}`;
      const viaMcp = await c.callTool(row.tool, row.args);
      expect(viaMcp.isError, `${label}: ${viaMcp.text}`).toBe(false);
      const parsed = JSON.parse(viaMcp.text) as Record<string, unknown>;
      const viaCli = cli(row.argv, env);
      expect(row.pick === undefined ? parsed : row.pick(parsed), label).toEqual(viaCli);
    }
    // Every read tool the server lists has a row: a new read must join the table.
    const reads = ORDINARY_TOOLS.filter((t) => /^(get_|list_|search_|find_|brain_status)/.test(t));
    expect([...new Set(rows.map((r) => r.tool))].sort()).toEqual(reads);
    // The rows really read something, so agreeing is not just two empty answers.
    const pack = JSON.parse((await c.callTool("get_context", { task, cwd: root })).text) as {
      instanceCard: { id: string }[];
      subjectKit: { id: string }[];
    };
    expect([...pack.instanceCard, ...pack.subjectKit].map((e) => e.id)).toContain("eq-migrations");
  }, 120_000);

  it("a server no known host launched serves reduced packs, and registers its own session", async () => {
    const c = client();
    await c.start();
    const pack = JSON.parse(
      (await c.callTool("get_context", { task: "add a migration", cwd: root })).text,
    ) as { capability: string; capabilityNotice: string };
    expect(pack.capability).toBe("reduced");
    expect(pack.capabilityNotice).toMatch(/^Reduced capability on this host: no automatic context/);
    const registered = await c.callTool("register_session", { role: "builder" });
    expect(registered.isError).toBe(false);
    expect(JSON.parse(registered.text)).toMatchObject({ adopted: false, capability: "reduced" });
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
