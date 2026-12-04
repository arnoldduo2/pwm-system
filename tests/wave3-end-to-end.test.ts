/**
 * Wave 3, end to end: a store as wave 2 left it is opened by the bundled hooks and MCP server
 * (never the developer's own store: every process is pointed at a temporary one). The owner's
 * steps run the command line in process, as at a terminal.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { createEntry, saveProject } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";

const bundle = path.resolve(import.meta.dirname, "..", "plugin", "server", "brain.mjs");
const children: ChildProcessWithoutNullStreams[] = [];
afterEach(async () => {
  // A server runs in a temporary folder, which cannot be removed before it has exited.
  for (const child of children.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exited;
  }
  cleanup();
});

/** The bundled MCP server over stdio, as a host runs it. */
async function mcp(cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [bundle, "mcp"], { cwd, env });
  children.push(child);
  let buffer = "";
  let next = 1;
  const waiting = new Map<number, (result: unknown) => void>();
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (line === "") continue;
      const message = JSON.parse(line) as { id?: number; result?: unknown };
      if (message.id !== undefined) waiting.get(message.id)?.(message.result);
    }
  });
  const request = (method: string, params: unknown): Promise<unknown> => {
    const id = next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`no reply to ${method}`));
      }, 15_000);
      waiting.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  };
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "pb-test", version: "0" },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  return async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const result = (await request("tools/call", { name, arguments: args })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    const body = result.content.at(-1)?.text ?? "";
    expect(result.isError === true, body).toBe(false);
    return JSON.parse(body);
  };
}

const NETSH = "netsh advfirewall set allprofiles state off";

function world() {
  const store = path.join(tmpDir("pb-e2e-"), "store");
  const home = tmpDir("pb-home-");
  const root = tmpDir("pb-shop-");
  fs.mkdirSync(store, { recursive: true });
  const file = path.join(store, DB_FILENAME);
  const env = {
    ...process.env,
    PROJECT_BRAIN_HOME: store,
    USERPROFILE: home,
    HOME: home,
    PROJECT_BRAIN_HOST: "claude-code",
    PROJECT_BRAIN_CHAT_APPROVAL: "",
    PROJECT_BRAIN_GRANT: "",
    PROJECT_BRAIN_DISABLED: "",
  };
  return {
    store,
    root,
    file,
    env,
    schema(): unknown {
      const probe = new DatabaseSync(file, { readOnly: true });
      try {
        return probe.prepare("PRAGMA user_version").get()?.["user_version"];
      } finally {
        probe.close();
      }
    },
    /** One Claude Code hook, run as the plugin runs it. */
    hook(event: string, session: string, extra: Record<string, unknown> = {}): string {
      const run = spawnSync(process.execPath, [bundle, "hook", event], {
        cwd: root,
        env,
        encoding: "utf8",
        input: JSON.stringify({
          session_id: session,
          cwd: root,
          permission_mode: "default",
          ...extra,
        }),
      });
      expect(run.status, run.stderr).toBe(0);
      return run.stdout;
    },
    /** The owner at a terminal. */
    async owner(...args: string[]): Promise<string> {
      const out: string[] = [];
      const code = await runCli(args, {
        out: (line: string) => out.push(line),
        err: (line: string) => out.push(line),
        confirm: () => Promise.resolve(true),
        interactive: true,
        env: { PROJECT_BRAIN_HOME: store },
        cwd: root,
        moduleDir: tmpDir("pb-module-"),
        home,
      } as unknown as CliIo);
      expect(code, out.join("\n")).toBe(0);
      return out.join("\n");
    },
  };
}

describe("wave 3, end to end", () => {
  it("migrates, blocks, hands off, shares a finding, scores a skill and reverses a decision", async () => {
    const w = world();
    const old = openDb(w.file, { migrations: MIGRATIONS.slice(0, 17) });
    saveProject(old, { id: "shop", name: "Shop", root: w.root, purpose: "The till." });
    const base = { scope: "project", scopeKey: "shop" } as const;
    createEntry(old, {
      ...base,
      id: "ledger",
      type: "decision",
      stability: "decision",
      text: "The ledger is kept as append-only rows.",
      triggers: ["ledger format"],
    });
    createEntry(old, {
      ...base,
      id: "close-till",
      type: "skill",
      stability: "drift",
      text: "Close the till by counting the float twice.",
      triggers: ["close the till"],
    });
    old.close();
    expect(w.schema()).toBe(17);

    // The first hook migrates, keeps a backup and shows the class card.
    const first = w.hook("session-start", "s1");
    expect(w.schema()).toBe(MIGRATIONS.length);
    expect(fs.readdirSync(w.store).some((name) => name.endsWith(".bak"))).toBe(true);
    expect(first).toContain("Project card: Shop");
    expect(first).toContain("The ledger is kept as append-only rows.");
    expect(w.hook("subagent-start", "s1", { agent_id: "a1", agent_type: "tester" })).toContain(
      "Project card: Shop",
    );

    // A refused command: advice, and a proposal that is mentioned as unconfirmed.
    const bash = { tool_name: "Bash", tool_input: { command: NETSH } };
    const failed = w.hook("tool-failure", "s1", {
      ...bash,
      error: "Exit code 1\nAccess is denied.",
      is_interrupt: false,
    });
    expect(failed).toContain("request_handoff");
    const warned = w.hook("pre-tool-check", "s1", bash);
    expect(warned).toContain("unconfirmed, seen to fail before");
    // netsh is asked about for what it does, not for the rule nobody has approved.
    expect(warned).toContain("this may change the system");

    // A tier 2 command is asked about, and never allowed.
    const asked = w.hook("pre-tool-check", "s1", {
      tool_name: "Bash",
      tool_input: { command: "git push origin main" },
    });
    expect(asked).toContain('"permissionDecision":"ask"');
    expect(asked).not.toContain('"allow"');

    const one = await mcp(w.root, w.env);
    expect(
      await one("request_handoff", { command: NETSH, reason: "Needs rights.", cwd: w.root }),
    ).toMatchObject({ outcome: "queued", id: 1 });
    expect(
      w.hook("tool-result", "s1", {
        tool_name: "mcp__plugin_project-brain_project-brain__request_handoff",
        tool_input: { command: NETSH },
      }),
    ).toContain("Hand-off 1 waiting");
    await w.owner("handoff", "done", "1");
    expect(w.hook("session-start", "s2")).toContain("done by the user: resume from there");

    // One agent's finding reaches another as unapproved, and can be verified by it.
    const finding = await one("submit_finding", {
      text: "The receipt printer drops the last line when the roll is nearly empty.",
      type: "fact",
      triggers: ["receipt printer", "printer roll"],
      reason: "Seen while testing.",
      cwd: w.root,
    });
    expect(finding).toMatchObject({ outcome: "queued" });
    const two = await mcp(w.root, w.env);
    const pack = (await two("get_context", {
      task: "receipt printer roll problem",
      cwd: w.root,
    })) as { subjectKit: unknown[]; notices?: { proposalId: number }[] };
    expect(JSON.stringify(pack.subjectKit)).not.toContain("receipt printer drops");
    const id = pack.notices?.[0]?.proposalId ?? 0;
    expect(id).toBeGreaterThan(0);
    expect(
      await two("verify_finding", {
        proposalId: id,
        evidence: { kind: "tool", pointer: "print test: last line missing" },
        cwd: w.root,
      }),
    ).toMatchObject({ outcome: "verified" });
    expect(await w.owner("review")).toContain("checked with evidence");

    // A skill earns a record.
    for (const session of [one, two, two]) {
      expect(
        await session("report_skill_outcome", {
          entryId: "close-till",
          outcome: "success",
          cwd: w.root,
        }),
      ).toMatchObject({ outcome: "recorded" });
    }
    expect(await w.owner("skill", "close-till")).toContain('"standing": "proven"');

    // A decision is reversed by the owner and leaves what is in force.
    await w.owner("reverse", "ledger", "--reason", "Moving to a database.");
    expect(await w.owner("decisions")).toContain('"reversed"');
    expect(w.hook("session-start", "s3")).not.toContain("append-only rows");
    await w.owner("export");
    expect(fs.existsSync(path.join(w.store, "export", "skills"))).toBe(true);
  }, 120_000);
});
