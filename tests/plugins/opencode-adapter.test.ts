import path from "node:path";
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../../src/cli/main.js";
import { advertisementOf, capabilityFor, findHost } from "../../src/install/hosts.js";
import { CLAUDE_CODE_ADVERTISEMENT } from "../../src/plugins/claude-code/hooks.js";
import {
  capabilitiesOf,
  missingCapabilities,
  type LifecycleEvent,
} from "../../src/plugins/contract/host-adapter.js";
import { mcpOnlyAdvertisement } from "../../src/plugins/mcp-only/adapter.js";
import {
  OPENCODE_ADVERTISEMENT,
  createOpenCodeAdapter,
} from "../../src/plugins/opencode/adapter.js";
import { OPENCODE_EVENTS } from "../../src/plugins/opencode/events.js";
import { DATA_LABEL } from "../../src/render/pack-text.js";
import { cleanup } from "../helpers.js";
import { learningWorld } from "../learning-world.js";

afterEach(cleanup);

describe("OpenCode advertisement", () => {
  it("claims no approval prompt and no session close", () => {
    expect(OPENCODE_ADVERTISEMENT.events["approval-prompt"]).toBe("none");
    expect(OPENCODE_ADVERTISEMENT.events["session-close"]).toBe("none");
    expect(missingCapabilities(OPENCODE_ADVERTISEMENT)).toEqual([
      "session-tracking",
      "action-check",
    ]);
  });

  it("names the real hooks, one per event delivered by hook", () => {
    const adapter = createOpenCodeAdapter(learningWorld().service, ".");
    expect(adapter.capabilities).toEqual(capabilitiesOf(OPENCODE_ADVERTISEMENT));
    for (const [event, delivery] of Object.entries(OPENCODE_ADVERTISEMENT.events)) {
      expect(adapter.hookNames[event as LifecycleEvent] !== undefined, event).toBe(
        delivery === "hook",
      );
    }
    expect(Object.values(adapter.hookNames).join()).not.toMatch(
      /session\.idle\b|tool\.execute\.after|session\.created|permission/,
    );
  });

  it("is what the registry says, and a pack never tells OpenCode to fetch context itself", () => {
    expect(advertisementOf("opencode")).toBe(OPENCODE_ADVERTISEMENT);
    expect(advertisementOf("claude-code")).toBe(CLAUDE_CODE_ADVERTISEMENT);
    expect(advertisementOf("nope")).toEqual(mcpOnlyAdvertisement("nope"));
    const notice = capabilityFor({ host: "opencode", via: "hook" }).capabilityNotice;
    expect(notice).toContain("no session tracking");
    expect(notice).not.toContain("get_context");
    expect(findHost("opencode")?.notes.join(" ")).not.toMatch(/session\.idle|tool\.execute/);
  });
});

describe("OpenCode adapter", () => {
  const world = () => {
    const w = learningWorld();
    const adapter = createOpenCodeAdapter(w.service, w.shop, { home: w.home });
    const send = (event: string, extra: Record<string, unknown> = {}) =>
      adapter.handle(event, JSON.stringify({ session: { id: "ses_1" }, cwd: w.shop, ...extra }));
    return { ...w, adapter, send };
  };

  it("prints the neutral result as JSON, and nothing when there is nothing", () => {
    const w = world();
    const start = JSON.parse(w.send("session-start")) as { kind: string; text: string };
    expect(start.kind).toBe("text");
    expect(start.text.startsWith(DATA_LABEL)).toBe(true);
    const pack = JSON.parse(w.send("task-start", { prompt: "deploy billing" })) as {
      text: string;
    };
    expect(pack.text).toContain("shop-deploy");
    expect(w.send("session-close")).toBe("");
  });

  it("passes lines and mark to the end-of-task ask", () => {
    const w = world();
    w.send("session-start");
    const lines = [
      JSON.stringify({ type: "user", id: "m1", stamped: true }),
      JSON.stringify({
        type: "assistant",
        id: "m2",
        message: {
          content: [
            {
              type: "tool_use",
              id: "t",
              name: "Edit",
              input: { file_path: path.join(w.shop, "a.ts") },
            },
          ],
        },
      }),
    ];
    const out = JSON.parse(w.send("task-end", { lines, mark: "m2" })) as { kind: string };
    expect(out.kind).toBe("ask");
    expect(w.send("task-end", { lines, mark: "m2" })).toBe("");
  });

  it("accepts only its own events and never approves anything", () => {
    const w = world();
    expect([...OPENCODE_EVENTS].sort()).toEqual([
      "artifact-written",
      "context-refresh",
      "session-close",
      "session-start",
      "task-end",
      "task-start",
    ]);
    for (const event of ["approval-prompt", "session.idle", "stop", "bogus"]) {
      expect(w.send(event, { tool: "mcp__project-brain__approve_proposal" })).toBe("");
    }
    expect(() => w.adapter.handle("task-start", "not json")).not.toThrow();
    expect(w.adapter.handle("task-start", "not json")).toBe("");
    // No session id, no work.
    expect(w.adapter.handle("session-start", "{}")).toBe("");
  });

  it("is what `brain hook <event> --host opencode` runs; without --host it is Claude Code", async () => {
    const w = world();
    const out: string[] = [];
    const io = (input: unknown): CliIo => ({
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      readStdin: () => Promise.resolve(JSON.stringify(input)),
      startMcp: () => Promise.resolve(),
      confirm: () => Promise.resolve(false),
      interactive: false,
      env: { PROJECT_BRAIN_HOME: w.storeDir },
      cwd: w.shop,
      moduleDir: w.home,
      bundlePath: path.join(w.home, "brain.mjs"),
      home: w.home,
      appData: path.join(w.home, "AppData"),
    });
    const input = { session: { id: "ses_cli" }, cwd: w.shop, prompt: "deploy billing" };
    expect(await runCli(["hook", "task-start", "--host", "opencode"], io(input))).toBe(0);
    expect(JSON.parse(out.join("")) as unknown).toMatchObject({ kind: "text" });
    out.length = 0;
    expect(await runCli(["hook", "task-start", "--host", "someone"], io(input))).toBe(0);
    expect(out).toEqual([]);
    expect(
      await runCli(
        ["hook", "user-prompt-submit"],
        io({ session_id: "c", prompt: "deploy billing" }),
      ),
    ).toBe(0);
    expect(out.join("").startsWith(DATA_LABEL)).toBe(true);
    const hosts = w.withDb((db) =>
      db.sqlite.prepare("SELECT host, host_session_id AS id FROM session ORDER BY host").all(),
    );
    expect(hosts).toEqual([
      { host: "claude-code", id: "c" },
      { host: "opencode", id: "ses_cli" },
    ]);
    expect(fs.existsSync(w.storeDir)).toBe(true);
  });
});

describe("the OpenCode skill", () => {
  const skill = fs.readFileSync(
    path.resolve(import.meta.dirname, "..", "..", "src", "plugins", "opencode", "SKILL.md"),
    "utf8",
  );

  it("offers no approval tool and nothing as the user's statement", () => {
    expect(skill).not.toMatch(/approve_proposal|reject_proposal|resolve_conflict|propose_decision/);
    expect(skill).toContain("`sourceClass` is always `observed`");
    expect(skill).toContain("Approving is not yours to do.");
  });
});
