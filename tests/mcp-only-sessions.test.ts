import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { HOST_ENV, INSTRUCTIONS_SNIPPET } from "../src/install/hosts.js";
import { createMcpServer } from "../src/mcp/server.js";
import { captureTools } from "./contract/harness.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

afterEach(cleanup);

// Hosts with no hook of ours (Claude Desktop's chat, Hermes) are seen by other sessions only through
// what the agent calls itself: register_session, report_checkpoint, submit_finding.

type Reply = { content: { text: string }[]; isError?: boolean };

/** One MCP server process of a host, in process, as that host would start it. */
function process_(w: LearningWorld, host: string, id: string) {
  const { tools } = captureTools(() =>
    createMcpServer(w.with({}), w.shop, id, { chatApproval: false, host }),
  );
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const tool = tools.get(name);
    if (tool === undefined) throw new Error(`${name} is not registered`);
    const parsed = tool.schema.safeParse(args);
    if (!parsed.success) throw new Error(`${name}: invalid input`);
    const reply = (await tool.handler(parsed.data as Record<string, unknown>, {})) as Reply;
    return {
      reply,
      text: reply.content[1]?.text ?? "",
      body: () => JSON.parse(reply.content[1]?.text ?? "{}") as Record<string, unknown>,
    };
  };
  return { call };
}

const TASK = "why does the invoice export crash";
const FINDING = "The invoice export crashes when the currency table is empty.";

describe.each(["claude-desktop", "hermes"])("an MCP-only host: %s", (host) => {
  it("its registered session appears in list_sessions and brain sessions, for another host too", async () => {
    const w = learningWorld();
    const mine = process_(w, host, "proc-mine");
    const registered = (await mine.call("register_session", { role: "writer" })).body();
    await mine.call("report_checkpoint", {
      kind: "progress",
      summary: "Working on the invoice export.",
    });
    expect(registered).toMatchObject({ adopted: false, project: { id: "shop" } });
    const id = registered["session"] as string;

    // Another host's process sees it, with no host id or folder, and is told what is missing.
    const other = process_(w, host === "hermes" ? "claude-desktop" : "hermes", "proc-other");
    const seen = (await other.call("list_sessions")).body() as {
      availability: { state: string; reason: string | null };
      sessions: { session: { id: string; host: string; hostSessionId: string; cwd: string } }[];
    };
    expect(seen.sessions.map((s) => s.session.id)).toContain(id);
    expect(seen.availability).toEqual({
      state: "available",
      reason: "only sessions an agent registers appear",
    });
    // The owner's view lists the same session.
    const out: string[] = [];
    const io: CliIo = {
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      readStdin: () => Promise.resolve(""),
      startMcp: () => Promise.resolve(),
      confirm: () => Promise.resolve(false),
      interactive: true,
      env: { PROJECT_BRAIN_HOME: w.storeDir },
      cwd: w.shop,
      moduleDir: w.home,
      bundlePath: path.join(w.home, "brain.mjs"),
      home: w.home,
      appData: path.join(w.home, "AppData"),
      now: w.clock,
    };
    expect(await runCli(["sessions"], io)).toBe(0);
    expect(out.join("\n")).toContain(id);
    // A second process sees it among the others it is told about, once it has left a checkpoint
    // (a session that has not is in list_sessions but is not offered as "other work going on").
    const second = process_(w, host, "proc-second");
    const again = (await second.call("register_session")).body() as {
      others: { sessionId: string }[];
    };
    expect(again.others.map((s) => s.sessionId)).toContain(id);
  });

  it("a finding it submits reaches another session's notice board", async () => {
    const w = learningWorld();
    const poster = process_(w, host, "proc-poster");
    await poster.call("register_session");
    const posted = await poster.call("submit_finding", {
      text: FINDING,
      reason: "worth keeping",
      triggers: ["invoice export crash"],
    });
    expect(posted.reply.isError ?? false).toBe(false);
    const reader = process_(w, "claude-desktop", "proc-reader");
    await reader.call("register_session");
    const pack = (await reader.call("get_context", { task: TASK })).body() as {
      notices?: { text: string; verified: boolean }[];
    };
    expect(pack.notices).toMatchObject([{ text: FINDING, verified: false }]);
    // Not to its poster.
    const own = (await poster.call("get_context", { task: TASK })).body() as {
      notices?: unknown[];
    };
    expect(own.notices ?? []).toEqual([]);
  });

  it("is never adopted into a hook session of the same name: the claim is unauthenticated", async () => {
    const w = learningWorld();
    // A row a host with hooks would have written, under this host's name.
    w.service.openSession({ host, hostSessionId: "forged-hook-session", cwd: w.shop });
    const mine = process_(w, host, "proc-claimant");
    const registered = (await mine.call("register_session")).body();
    expect(registered["adopted"]).toBe(false);
    expect(registered["session"]).not.toContain("forged");
  });

  it("without register_session an environment variable alone makes no session", async () => {
    const w = learningWorld();
    const quiet = process_(w, host, "proc-quiet");
    await quiet.call("get_context", { task: TASK });
    expect(w.service.listSessions({ cwd: w.shop })).toEqual([]);
    expect(HOST_ENV).toBe("PROJECT_BRAIN_HOST");
  });
});

describe("the instructions snippet for hosts with no hook", () => {
  it("tells the agent to register, to leave a trail and where its notes go", () => {
    expect(INSTRUCTIONS_SNIPPET).toContain("call the\n`register_session` tool");
    expect(INSTRUCTIONS_SNIPPET).toContain("`report_checkpoint`");
    expect(INSTRUCTIONS_SNIPPET).toContain("`submit_finding`");
  });
});
