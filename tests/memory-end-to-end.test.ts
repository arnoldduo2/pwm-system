/**
 * How memory ages, end to end: a store as wave 1 left it is opened by the bundled hook and MCP
 * server (never the developer's own store: both are pointed at a temporary one).
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { DAY_MS } from "../src/config/limits.js";
import type { EntryInput } from "../src/domain/entry.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { createEntry, getEntry, saveProject } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";

const bundle = path.resolve(import.meta.dirname, "..", "plugin", "server", "brain.mjs");
const children: ChildProcessWithoutNullStreams[] = [];
afterEach(async () => {
  // The server runs in a temporary folder, which cannot be removed before it has exited.
  for (const child of children.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exited;
  }
  cleanup();
});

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
  const input = (id: string, over: Partial<EntryInput> = {}): EntryInput => ({
    id,
    scope: "project",
    scopeKey: "shop",
    type: "fact",
    text: `Beacon launch note ${id}.`,
    triggers: ["beacon launch"],
    stability: "drift",
    ...over,
  });
  return {
    store,
    home,
    root,
    file,
    env,
    input,
    schema(): unknown {
      const probe = new DatabaseSync(file, { readOnly: true });
      try {
        return probe.prepare("PRAGMA user_version").get()?.["user_version"];
      } finally {
        probe.close();
      }
    },
    state(id: string): string | undefined {
      const db = openDb(file);
      try {
        return getEntry(db, id)?.state;
      } finally {
        db.close();
      }
    },
    hook(session: string): string {
      const run = spawnSync(process.execPath, [bundle, "hook", "session-start"], {
        cwd: root,
        env,
        encoding: "utf8",
        input: JSON.stringify({ session_id: session, cwd: root }),
      });
      expect(run.status, run.stderr).toBe(0);
      return run.stdout;
    },
  };
}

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

describe("how memory ages, end to end", () => {
  it("migrates a version 16 store, then indexes, packs, signals, sweeps and reinstates", async () => {
    const w = world();
    const old = openDb(w.file, { migrations: MIGRATIONS.slice(0, 16) });
    saveProject(old, { id: "shop", name: "Shop", root: w.root });
    createEntry(old, w.input("steady", { confidence: 4 }));
    old.close();
    expect(w.schema()).toBe(16);

    const first = w.hook("s1");
    expect(w.schema()).toBe(MIGRATIONS.length);
    expect(fs.readdirSync(w.store).some((name) => name.endsWith(".bak"))).toBe(true);
    expect(first).toContain("beacon launch -> steady");

    const call = await mcp(w.root, w.env);
    expect(await call("get_index", { cwd: w.root })).toMatchObject({
      page: 1,
      lines: [{ triggers: ["beacon launch"], ids: ["steady"] }],
    });
    const packed = async (): Promise<string[]> => {
      const pack = (await call("get_context", { task: "beacon launch", cwd: w.root })) as {
        subjectKit: { id: string }[];
      };
      return pack.subjectKit.map((e) => e.id).sort();
    };
    expect(await packed()).toEqual(["steady"]);
    expect(
      await call("report_signal", { entryId: "steady", signal: "accepted-unedited", cwd: w.root }),
    ).toMatchObject({ outcome: "recorded", confidence: 5 });

    const db = openDb(w.file);
    createEntry(db, w.input("faded"), {
      lastConfirmed: new Date(Date.now() - 400 * DAY_MS).toISOString(),
    });
    db.close();
    expect(await packed()).toEqual(["steady"]);
    expect(w.state("faded")).toBe("active");
    expect(w.hook("s2")).not.toContain("faded");
    expect(w.state("faded")).toBe("archived");

    const code = await runCli(["reinstate", "faded"], {
      out: () => undefined,
      err: () => undefined,
      confirm: () => Promise.resolve(true),
      interactive: true,
      env: { PROJECT_BRAIN_HOME: w.store },
      cwd: w.root,
      moduleDir: tmpDir("pb-module-"),
      home: w.home,
    } as unknown as CliIo);
    expect(code).toBe(0);
    expect(await packed()).toEqual(["faded", "steady"]);
  }, 60_000);
});
