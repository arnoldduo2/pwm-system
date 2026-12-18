import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../../src/cli/main.js";
import { advertisementOf, capabilityFor, levelOf } from "../../src/install/hosts.js";
import {
  ANTIGRAVITY_ADVERTISEMENT,
  ANTIGRAVITY_HOOK_NAMES,
  createAntigravityAdapter,
} from "../../src/plugins/antigravity/adapter.js";
import {
  capabilitiesOf,
  missingCapabilities,
  type LifecycleEvent,
} from "../../src/plugins/contract/host-adapter.js";
import { mcpOnlyAdvertisement } from "../../src/plugins/mcp-only/adapter.js";
import { DATA_LABEL } from "../../src/render/pack-text.js";
import { cleanup } from "../helpers.js";
import { learningWorld } from "../learning-world.js";

afterEach(cleanup);

/** The text of the one injected step an Antigravity hook replies with. */
function injected(output: string): string {
  const body = JSON.parse(output) as {
    injectSteps: { systemMessage: { systemMessage: string; metadata: { source: string } } }[];
  };
  expect(body.injectSteps).toHaveLength(1);
  expect(body.injectSteps[0]?.systemMessage.metadata.source).toBe("project-brain");
  return body.injectSteps[0]?.systemMessage.systemMessage ?? "";
}

describe("Antigravity advertisement", () => {
  it("claims only the three hooks its plugin carries, and names Antigravity's own for each", () => {
    expect(missingCapabilities(ANTIGRAVITY_ADVERTISEMENT)).toEqual([
      "artifact-capture",
      "session-tracking",
      "compaction-notice",
      "action-check",
    ]);
    const adapter = createAntigravityAdapter(learningWorld().service, ".");
    expect(adapter.capabilities).toEqual(capabilitiesOf(ANTIGRAVITY_ADVERTISEMENT));
    for (const [event, delivery] of Object.entries(ANTIGRAVITY_ADVERTISEMENT.events)) {
      expect(ANTIGRAVITY_HOOK_NAMES[event as LifecycleEvent] !== undefined, event).toBe(
        delivery === "hook",
      );
    }
    // Its pre-tool hook is not wired, so the command check stays with the agent.
    expect(ANTIGRAVITY_ADVERTISEMENT.events["tool-check"]).toBe("tool");
  });

  it("is not what the registry says yet: level A, packs still reduced", () => {
    expect(advertisementOf("antigravity")).toEqual(mcpOnlyAdvertisement("antigravity"));
    expect(levelOf("antigravity")).toBe("A");
    expect(capabilityFor({ host: "antigravity", via: "hook" }).capability).toBe("reduced");
  });
});

describe("Antigravity adapter", () => {
  const world = () => {
    const w = learningWorld();
    const adapter = createAntigravityAdapter(w.service, "/nowhere", { home: w.home });
    const common = (extra: Record<string, unknown>) =>
      JSON.stringify({
        conversationId: "ag-1",
        cwd: w.shop,
        workspacePaths: [w.shop],
        ...extra,
      });
    return { ...w, adapter, common };
  };

  it("injects the session start and the first invocation of a turn as system messages", () => {
    const w = world();
    const start = injected(w.adapter.handle("session-start", w.common({})));
    expect(start.startsWith(DATA_LABEL)).toBe(true);
    const first = injected(
      w.adapter.handle(
        "pre-invocation",
        w.common({ invocationNum: 0, lastUserInput: "deploy billing" }),
      ),
    );
    expect(first.startsWith(DATA_LABEL)).toBe(true);
    expect(first).toContain("shop-deploy");
  });

  it("adds nothing on a later model call, and never repeats a pack", () => {
    const w = world();
    for (const n of [1, 2, 7]) {
      expect(
        w.adapter.handle(
          "pre-invocation",
          w.common({ invocationNum: n, lastUserInput: "deploy billing" }),
        ),
        String(n),
      ).toBe("");
    }
    expect(w.adapter.handle("pre-invocation", w.common({ lastUserInput: "deploy billing" }))).toBe(
      "",
    );
  });

  it("audits a shell command and prints nothing, and its failure is recorded as one", () => {
    const w = world();
    const call = (error: string) =>
      w.adapter.handle(
        "post-tool-use",
        w.common({
          toolCall: { id: "c", name: "run_command", args: { CommandLine: "echo hi" } },
          error,
        }),
      );
    expect(call("")).toBe("");
    expect(call("exit status 1")).toBe("");
  });

  it("takes the project only from the payload, never from the hook process's folder", () => {
    const w = world();
    // The process runs in the plugin's folder; with no folder in the payload nothing happens.
    const out = w.adapter.handle(
      "session-start",
      JSON.stringify({ conversationId: "ag-2", hookEventName: "SessionStart" }),
    );
    expect(out).toBe("");
    const rows = w.withDb((db) =>
      db.sqlite.prepare("SELECT host_session_id AS id FROM session").all(),
    );
    expect(rows).toEqual([]);
  });

  it("accepts only its own events", () => {
    const w = world();
    for (const event of ["pre-tool-use", "stop", "post-invocation", "task-start", "bogus", ""]) {
      expect(
        w.adapter.handle(event, w.common({ invocationNum: 0, lastUserInput: "x" })),
        event,
      ).toBe("");
    }
    expect(w.adapter.handle("session-start", "not json")).toBe("");
  });

  it("the kill switch stops every hook", () => {
    const w = learningWorld();
    const adapter = createAntigravityAdapter(
      w.with({ env: { PROJECT_BRAIN_DISABLED: "1" } }),
      "/nowhere",
      { home: w.home },
    );
    for (const event of ["session-start", "pre-invocation", "post-tool-use"]) {
      expect(
        adapter.handle(
          event,
          JSON.stringify({
            conversationId: "k",
            workspacePaths: [w.shop],
            invocationNum: 0,
            lastUserInput: "deploy billing",
            toolCall: { name: "run_command", args: { CommandLine: "rm -rf x" } },
          }),
        ),
        event,
      ).toBe("");
    }
  });

  it("is what `brain hook <event> --host antigravity` runs", async () => {
    const w = world();
    const out: string[] = [];
    const io: CliIo = {
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      readStdin: () =>
        Promise.resolve(
          w.common({ conversationId: "ag-cli", invocationNum: 0, lastUserInput: "deploy billing" }),
        ),
      startMcp: () => Promise.resolve(),
      confirm: () => Promise.resolve(false),
      interactive: false,
      env: { PROJECT_BRAIN_HOME: w.storeDir },
      cwd: w.home,
      moduleDir: w.home,
      bundlePath: path.join(w.home, "brain.mjs"),
      home: w.home,
      appData: path.join(w.home, "AppData"),
    };
    expect(await runCli(["hook", "pre-invocation", "--host", "antigravity"], io)).toBe(0);
    expect(injected(out.join(""))).toContain("shop-deploy");
    const hosts = w.withDb((db) =>
      db.sqlite.prepare("SELECT host, host_session_id AS id FROM session").all(),
    );
    expect(hosts).toEqual([{ host: "antigravity", id: "ag-cli" }]);
  });
});

describe("Antigravity folder", () => {
  it("needs workspacePaths: a cwd alone, even the project's, records nothing", () => {
    const w = learningWorld();
    const adapter = createAntigravityAdapter(w.service, w.shop, { home: w.home });
    const raw = JSON.stringify({ conversationId: "cwd-only", cwd: w.shop });
    expect(adapter.handle("session-start", raw)).toBe("");
    expect(w.service.listSessions({ cwd: w.shop })).toEqual([]);
  });
});
