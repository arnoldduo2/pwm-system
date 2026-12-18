import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../../src/cli/main.js";
import { advertisementOf, capabilityFor, levelOf } from "../../src/install/hosts.js";
import {
  CODEX_ADVERTISEMENT,
  CODEX_HOOK_NAMES,
  createCodexAdapter,
} from "../../src/plugins/codex/adapter.js";
import { createClaudeCodeAdapter } from "../../src/plugins/claude-code/hooks.js";
import {
  capabilitiesOf,
  missingCapabilities,
  type LifecycleEvent,
} from "../../src/plugins/contract/host-adapter.js";
import { mcpOnlyAdvertisement } from "../../src/plugins/mcp-only/adapter.js";
import { DATA_LABEL } from "../../src/render/pack-text.js";
import { DB_FILENAME, openDb } from "../../src/storage/db.js";
import { cleanup } from "../helpers.js";
import { learningWorld } from "../learning-world.js";

afterEach(cleanup);

/** What a Codex hook replies: `hookSpecificOutput` with the context, or nothing. */
function contextOf(output: string): string {
  if (output === "") return "";
  const body = JSON.parse(output) as {
    hookSpecificOutput?: { hookEventName: string; additionalContext?: string };
  };
  return body.hookSpecificOutput?.additionalContext ?? "";
}

describe("Codex advertisement", () => {
  it("claims only what its fixtures show, and names Codex's own hook for each", () => {
    expect(missingCapabilities(CODEX_ADVERTISEMENT)).toEqual([
      "artifact-capture",
      "session-tracking",
      "compaction-notice",
      "action-check",
    ]);
    const adapter = createCodexAdapter(learningWorld().service, ".");
    expect(adapter.capabilities).toEqual(capabilitiesOf(CODEX_ADVERTISEMENT));
    for (const [event, delivery] of Object.entries(CODEX_ADVERTISEMENT.events)) {
      // The pre-tool hook is wired (it adds context) but not claimed: an ask is not seen to work.
      const claimed = delivery === "hook" || event === "tool-check";
      expect(CODEX_HOOK_NAMES[event as LifecycleEvent] !== undefined, event).toBe(claimed);
    }
    expect(CODEX_ADVERTISEMENT.events["tool-check"]).toBe("tool");
  });

  it("is not what the registry says yet: the level stays A and packs still say reduced", () => {
    expect(advertisementOf("codex")).toEqual(mcpOnlyAdvertisement("codex"));
    expect(levelOf("codex")).toBe("A");
    expect(capabilityFor({ host: "codex", via: "hook" }).capability).toBe("reduced");
  });
});

describe("Codex adapter", () => {
  const world = () => {
    const w = learningWorld();
    const adapter = createCodexAdapter(w.service, w.shop, { home: w.home });
    const send = (event: string, extra: Record<string, unknown> = {}) =>
      adapter.handle(event, JSON.stringify({ session_id: "cx-1", cwd: w.shop, ...extra }));
    return { ...w, adapter, send };
  };

  it("adds the pack as Codex's documented additionalContext, and nothing else", () => {
    const w = world();
    const start = JSON.parse(w.send("session-start", { source: "startup" })) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(start.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(start.hookSpecificOutput.additionalContext.startsWith(DATA_LABEL)).toBe(true);
    const out = w.send("user-prompt-submit", { prompt: "deploy billing" });
    expect(Object.keys(JSON.parse(out) as object)).toEqual(["hookSpecificOutput"]);
    const pack = contextOf(out);
    expect(pack.startsWith(DATA_LABEL)).toBe(true);
    expect(pack).toContain("shop-deploy");
    expect(JSON.parse(out)).toMatchObject({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit" },
    });
  });

  it("gives the same pack for the same task as Claude Code, apart from the notice line", () => {
    const w = world();
    const claude = createClaudeCodeAdapter(w.service, w.shop, { home: w.home });
    const cx = contextOf(w.send("user-prompt-submit", { prompt: "deploy billing" }));
    const cc = claude.handle(
      "user-prompt-submit",
      JSON.stringify({ session_id: "cc-1", cwd: w.shop, prompt: "deploy billing" }),
    );
    // The only difference is what a pack says about the host that asked.
    const strip = (text: string) => text.split("\n").filter((l) => !/^Reduced capability/.test(l));
    expect(strip(cx).join("\n")).toBe(strip(cc).join("\n"));
    expect(cx).toContain("Reduced capability on Codex CLI");
  });

  it("never asks: a command the rules ask about adds the question as context only", () => {
    const w = world();
    const out = w.send("pre-tool-check", {
      tool_name: "Bash",
      tool_input: { command: "rm -rf build" },
    });
    expect(out).not.toMatch(/permissionDecision|"decision"|allow|deny/);
    expect(JSON.parse(out)).toMatchObject({ hookSpecificOutput: { hookEventName: "PreToolUse" } });
    expect(contextOf(out)).toMatch(/^Project Brain: /);
    // The same in the modes where the host would not prompt.
    for (const mode of ["auto", "bypassPermissions", "dontAsk"]) {
      const text = w.send("pre-tool-check", {
        tool_name: "Bash",
        tool_input: { command: "rm -rf build" },
        permission_mode: mode,
      });
      expect(text, mode).not.toMatch(/permissionDecision|"decision"|allow/);
    }
  });

  it("says nothing for a command nothing is known about", () => {
    const w = world();
    expect(
      w.send("pre-tool-check", { tool_name: "Bash", tool_input: { command: "echo hi" } }),
    ).toBe("");
    expect(w.send("tool-result", { tool_name: "Bash", tool_input: { command: "echo hi" } })).toBe(
      "",
    );
  });

  it("accepts only the events it has, and a missing event is reported as missing", () => {
    const w = world();
    for (const event of ["stop", "session-end", "approval-prompt", "pre-compact", "bogus", ""]) {
      expect(w.send(event, { prompt: "deploy billing" }), event).toBe("");
    }
    expect(missingCapabilities(CODEX_ADVERTISEMENT)).toContain("session-tracking");
    expect(w.adapter.handle("user-prompt-submit", "not json")).toBe("");
    expect(w.adapter.handle("session-start", "{}")).not.toContain("undefined");
  });

  it("the kill switch stops every hook", () => {
    const w = learningWorld();
    const adapter = createCodexAdapter(w.with({ env: { PROJECT_BRAIN_DISABLED: "1" } }), w.shop, {
      home: w.home,
    });
    for (const event of ["session-start", "user-prompt-submit", "pre-tool-check", "tool-result"]) {
      expect(
        adapter.handle(
          event,
          JSON.stringify({
            session_id: "k",
            cwd: w.shop,
            prompt: "deploy billing",
            tool_name: "Bash",
            tool_input: { command: "rm -rf build" },
          }),
        ),
        event,
      ).toBe("");
    }
  });

  const cliFor = (w: ReturnType<typeof world>, out: string[], input: unknown): CliIo => ({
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

  it("is what `brain hook <event> --host codex` runs", async () => {
    const w = world();
    const out: string[] = [];
    const input = { session_id: "cx-cli", cwd: w.shop, prompt: "deploy billing" };
    expect(
      await runCli(["hook", "user-prompt-submit", "--host", "codex"], cliFor(w, out, input)),
    ).toBe(0);
    expect(contextOf(out.join(""))).toContain("shop-deploy");
    const hosts = w.withDb((db) =>
      db.sqlite.prepare("SELECT host, host_session_id AS id FROM session").all(),
    );
    expect(hosts).toEqual([{ host: "codex", id: "cx-cli" }]);
  });

  it("a locked store prints nothing and exits 0", async () => {
    const w = world();
    w.send("session-start");
    const lock = openDb(path.join(w.storeDir, DB_FILENAME));
    lock.sqlite.exec("BEGIN IMMEDIATE");
    lock.sqlite.exec("CREATE TABLE codex_lock_probe (x)");
    try {
      const out: string[] = [];
      const started = Date.now();
      const input = { session_id: "cx-lock", cwd: w.shop, prompt: "deploy billing" };
      const code = await runCli(
        ["hook", "user-prompt-submit", "--host", "codex"],
        cliFor(w, out, input),
      );
      expect(code).toBe(0);
      expect(Date.now() - started).toBeLessThan(5000);
      // Nothing was written while the lock was held, and whatever came out is well formed.
      expect(out.join("") === "" || typeof JSON.parse(out.join("")) === "object").toBe(true);
    } finally {
      lock.sqlite.exec("ROLLBACK");
      lock.close();
    }
    expect(fs.existsSync(path.join(w.storeDir, DB_FILENAME))).toBe(true);
    const rows = w.withDb((db) =>
      db.sqlite.prepare("SELECT host_session_id AS id FROM session").all(),
    );
    expect(rows).toEqual([{ id: "cx-1" }]);
  });
});

describe("Codex folder", () => {
  it("takes the project only from the payload: with no cwd nothing is recorded", () => {
    const w = learningWorld();
    const adapter = createCodexAdapter(w.service, w.shop, { home: w.home });
    expect(adapter.handle("session-start", JSON.stringify({ session_id: "nocwd" }))).toBe("");
    expect(
      adapter.handle(
        "user-prompt-submit",
        JSON.stringify({ session_id: "nocwd", prompt: "deploy billing" }),
      ),
    ).toBe("");
    expect(w.service.listSessions({ cwd: w.shop })).toEqual([]);
  });
});
