import { spawn } from "node:child_process";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ContextPack } from "../src/domain/pack.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { createOpenCodeAdapter } from "../src/plugins/opencode/adapter.js";
import type { EvalCase } from "../src/service/eval.js";
import { idsOf, visibleTo } from "../src/service/heldout.js";
import { blindCases, blindSeed, seedBlind } from "./eval-world.js";
import { cleanup, repoRoot, testBrain, tmpDir } from "./helpers.js";

// Two agents and two roles on the blind set (wave 5a, slices 5.4 and 5.5). A failure here is a
// finding, marked `it.fails` with its reason. Retrieval is not tuned to it.

const bundle = path.join(repoRoot, "plugin", "server", "brain.mjs");
const seed = blindSeed();
const cases = blindCases();
const byId = new Map(seed.entries.map((e) => [e.id, e]));
const roots = new Map(seed.projects.map((p) => [p.id, tmpDir(`pb-agents-${p.id}-`)]));
const brain = testBrain();

beforeAll(() => {
  seedBlind(brain, roots);
});
afterAll(cleanup);

const rootOf = (c: EvalCase): string => {
  const root = roots.get(c.project ?? "");
  if (root === undefined) throw new Error(`${c.id} has no project folder.`);
  return root;
};

/** One get_context call to the bundled MCP server, as a host launches it in a project. */
async function mcpContext(args: { task: string; cwd: string; role?: string }) {
  const home = tmpDir("pb-agents-mcp-home-");
  const child = spawn(process.execPath, [bundle, "mcp"], {
    cwd: args.cwd,
    env: {
      ...process.env,
      PROJECT_BRAIN_HOME: brain.storeDir,
      PROJECT_BRAIN_HOST: "claude-code",
      PROJECT_BRAIN_CHAT_APPROVAL: "",
      PROJECT_BRAIN_GRANT: "",
      PROJECT_BRAIN_DISABLED: "",
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: home,
    },
  });
  const gone = new Promise((resolve) => child.once("exit", resolve));
  try {
    let buffer = "";
    const waiting = new Map<number, (result: unknown) => void>();
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line === "") continue;
        const message = JSON.parse(line) as { id?: number; result?: unknown };
        if (message.id !== undefined) waiting.get(message.id)?.(message.result);
      }
    });
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const request = (id: number, method: string, params: object) =>
      new Promise<unknown>((resolve) => {
        waiting.set(id, resolve);
        send({ jsonrpc: "2.0", id, method, params });
      });
    await request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "eval", version: "1" },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    const reply = (await request(2, "tools/call", {
      name: "get_context",
      arguments: args,
    })) as { content: { text: string }[]; isError?: boolean };
    expect(reply.isError ?? false).toBe(false);
    return JSON.parse(reply.content[1]?.text ?? "") as ContextPack;
  } finally {
    child.stdin.end();
    child.kill();
    // Windows keeps the project folder locked until the server, which runs in it, has exited.
    await gone;
  }
}

interface Served {
  readonly ids: string[];
  readonly critical: string[];
}

/** The entries a host was handed as text: the two knowledge lists of the rendered pack. */
function servedInText(text: string): Served {
  const ids: string[] = [];
  const critical: string[] = [];
  let listing = false;
  for (const line of text.split("\n")) {
    if (line === "Known everywhere on this machine:" || line === "Known for this task:") {
      listing = true;
    } else if (listing && line.startsWith("- ")) {
      const id = /\(([a-z0-9-]+)\)$/.exec(line)?.[1];
      if (id === undefined) throw new Error("An entry line carries no id.");
      ids.push(id);
      if (/^- \w+ \(critical\) /.test(line)) critical.push(id);
    } else {
      listing = false;
    }
  }
  return { ids: ids.sort(), critical: critical.sort() };
}

const servedInPack = (pack: ContextPack): Served => ({
  ids: idsOf(pack).sort(),
  critical: [...pack.instanceCard, ...pack.subjectKit]
    .filter((e) => e.critical)
    .map((e) => e.id)
    .sort(),
});

/** What a surface was also handed that depends on the sessions before it. Listed, not compared. */
const SESSION_HEADINGS = [
  "Other sessions working on this",
  "Earlier session records",
  "Recent activity in other sessions",
];
const sessionOnlyInText = (text: string): string[] =>
  SESSION_HEADINGS.filter((heading) => text.includes(`\n${heading}`));
const sessionOnlyInPack = (pack: ContextPack): string[] =>
  [pack.sessionDelta, pack.sessionRecords, pack.recentActivity].flatMap((list, i) =>
    (list?.length ?? 0) > 0 ? [SESSION_HEADINGS[i] ?? ""] : [],
  );

/** Ten blind tasks: every seventh case that has a project, a required entry and no role. */
const sample = cases
  .filter((c) => c.project !== null && c.role === undefined && c.mustRetrieve.length > 0)
  .filter((_, i) => i % 7 === 0)
  .slice(0, 10);

describe("two agents on one task", () => {
  const compared: number[] = [];
  const sessionOnly: string[] = [];

  it("has ten tasks to compare", () => {
    expect(sample).toHaveLength(10);
  });

  it.each(sample.map((c) => [c.id, c] as const))(
    "%s: Claude Code, OpenCode and MCP are given the same entries",
    async (id, c) => {
      const cwd = rootOf(c);
      const claude = createClaudeCodeAdapter(brain.service, cwd).handle(
        "user-prompt-submit",
        JSON.stringify({ session_id: `claude-${id}`, cwd, prompt: c.task }),
      );
      const reply = createOpenCodeAdapter(brain.service, cwd).handle(
        "task-start",
        JSON.stringify({ session: { id: `opencode-${id}` }, cwd, prompt: c.task }),
      );
      const opencode = (JSON.parse(reply) as { text: string }).text;
      const pack = await mcpContext({ task: c.task, cwd });
      const mcp = servedInPack(pack);
      compared.push(mcp.ids.length);
      for (const [surface, extra] of [
        ["Claude Code", sessionOnlyInText(claude)],
        ["OpenCode", sessionOnlyInText(opencode)],
        ["MCP", sessionOnlyInPack(pack)],
      ] as const) {
        if (extra.length > 0) sessionOnly.push(`${id} ${surface}: ${extra.join(", ")}`);
      }
      expect(servedInText(claude)).toEqual(mcp);
      expect(servedInText(opencode)).toEqual(mcp);
    },
    30_000,
  );

  // A task for which every surface is given nothing is equal too (b022), so the comparisons as a
  // whole must not be empty.
  it("compared something", () => {
    console.log(`Session-only items (not compared): ${sessionOnly.join("; ") || "none"}`);
    expect(compared.filter((n) => n > 0).length).toBeGreaterThanOrEqual(5);
  });
});

const roleCase = (id: string): EvalCase => {
  const found = cases.find((c) => c.id === id);
  if (found === undefined) throw new Error(`No case ${id}.`);
  return found;
};

/** A ux and an architect launched on one project. */
const PAIRS = [
  ["b073", "b074"],
  ["b075", "b076"],
  ["b077", "b078"],
  ["b079", "b080"],
] as const;

/** The card a sub-agent starts with, and the kit it then asks for. */
async function launch(c: EvalCase) {
  const cwd = rootOf(c);
  const card = createClaudeCodeAdapter(brain.service, cwd).handle(
    "subagent-start",
    JSON.stringify({
      session_id: `launch-${c.id}`,
      cwd,
      agent_id: c.id,
      agent_type: c.role ?? "",
    }),
  );
  const context = (JSON.parse(card) as { hookSpecificOutput: { additionalContext: string } })
    .hookSpecificOutput.additionalContext;
  const pack = await mcpContext({ task: c.task, cwd, role: c.role ?? "" });
  return {
    c,
    card: context,
    cardIds: [...context.matchAll(/\(([a-z0-9-]+)[,)]/g)]
      .map((m) => m[1] ?? "")
      .filter((id) => byId.has(id)),
    kit: idsOf(pack),
  };
}

describe("a ux and an architect on one project", () => {
  const launched = new Map<string, Awaited<ReturnType<typeof launch>>>();
  const get = (id: string) => {
    const found = launched.get(id);
    if (found === undefined) throw new Error(`${id} was not launched.`);
    return found;
  };

  beforeAll(async () => {
    for (const id of PAIRS.flat()) launched.set(id, await launch(roleCase(id)));
  }, 60_000);

  it.each(PAIRS)("%s and %s: two roles, one project, each given the class card", (ux, arch) => {
    expect([roleCase(ux).role, roleCase(arch).role]).toEqual(["ux", "architect"]);
    expect(roleCase(ux).project).toBe(roleCase(arch).project);
    for (const id of [ux, arch]) expect(get(id).card).toContain("Project card:");
  });

  const haveKits = (ux: string, arch: string) => {
    for (const id of [ux, arch]) expect(get(id).kit.length, id).toBeGreaterThan(0);
  };
  it.each(PAIRS.filter(([ux]) => ux !== "b077"))("%s and %s: each gets a kit", haveKits);
  // Finding: "plan the new returns flow" shares no wording with anything stored about the role's
  // work, so both kits are empty although the store holds what each role needs.
  it.fails.each(PAIRS.filter(([ux]) => ux === "b077"))("%s and %s: each gets a kit", haveKits);

  it.each(PAIRS)(
    "%s and %s: nothing of another project, nothing sensitive, not the whole store",
    (ux, architect) => {
      for (const id of [ux, architect]) {
        const { c, cardIds, kit } = get(id);
        const visible = new Set(visibleTo(seed, c.project));
        for (const entry of [...cardIds, ...kit]) {
          expect(visible.has(entry), `${id} ${entry}`).toBe(true);
          expect(byId.get(entry)?.sensitive, `${id} ${entry}`).not.toBe(true);
        }
        expect(kit.length, id).toBeLessThanOrEqual(8);
        expect(new Set([...cardIds, ...kit]).size, id).toBeLessThan(visible.size / 2);
      }
    },
  );

  it.each(PAIRS)("%s and %s: neither is given a forbidden entry of either role", (ux, arch) => {
    const forbidden = new Set([...roleCase(ux).mustNotRetrieve, ...roleCase(arch).mustNotRetrieve]);
    for (const id of [ux, arch]) {
      const given = [...get(id).cardIds, ...get(id).kit];
      expect(
        given.filter((entry) => forbidden.has(entry)),
        id,
      ).toEqual([]);
    }
  });

  // An empty kit passes this: that it is empty is the finding above.
  const onlyRelevant = (id: string) => {
    const { c, kit } = get(id);
    const relevant = new Set([...c.mustRetrieve, ...c.mayRetrieve]);
    expect(kit.filter((entry) => !relevant.has(entry))).toEqual([]);
  };
  // Finding: the void rule of the counter screen comes with these tasks by shared wording
  // (b073 is about the weighbridge screen; b080 asks for the architect's view).
  const EXTRA = ["b073", "b080"];
  const title = "%s: every kit entry is labelled relevant for the role";
  it.each(PAIRS.flat().filter((id) => !EXTRA.includes(id)))(title, onlyRelevant);
  it.fails.each(EXTRA)(title, onlyRelevant);
});
