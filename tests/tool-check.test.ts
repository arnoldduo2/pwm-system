import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { AUTO_MODES, NO_PROMPT_MODES } from "../src/config/host-trust.js";
import type { CommandRule } from "../src/domain/action.js";
import { createMcpServer } from "../src/mcp/server.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { missingCapabilities, reducedNotice } from "../src/plugins/contract/host-adapter.js";
import { mcpOnlyAdvertisement } from "../src/plugins/mcp-only/adapter.js";
import { OPENCODE_ADVERTISEMENT } from "../src/plugins/opencode/adapter.js";
import { DATA_LABEL, END_LABEL } from "../src/render/pack-text.js";
import { estimateTokens } from "../src/retrieval/tokens.js";
import { createBrainService, type BrainService } from "../src/service/brain-service.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { createEntry } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// The pre-tool check: what is said, and what is asked, before a command or a risky tool runs.

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

const HAND_OFF: CommandRule = {
  action: "hand-off",
  commands: ["netsh", "sc create"],
  instead: "Give the owner the exact command.",
};

function ruled(
  w: LearningWorld,
  id: string,
  rule: CommandRule,
  options: { text?: string; projectId?: string; critical?: boolean } = {},
) {
  w.withDb((db) =>
    createEntry(db, {
      id,
      type: "constraint",
      scope: "project",
      scopeKey: options.projectId ?? "shop",
      text: options.text ?? "Network settings are changed by the owner only.",
      triggers: ["network settings"],
      stability: "decision",
      critical: options.critical ?? false,
      action: rule,
    }),
  );
}

interface Output {
  hookSpecificOutput?: {
    hookEventName: string;
    permissionDecision?: string;
    permissionDecisionReason?: string;
    additionalContext?: string;
  };
}

function raw(
  service: BrainService,
  cwd: string,
  tool: string,
  toolInput: unknown,
  mode = "default",
): string {
  return createClaudeCodeAdapter(service, cwd).handle(
    "pre-tool-check",
    JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: "host-1",
      cwd,
      permission_mode: mode,
      tool_name: tool,
      tool_input: toolInput,
    }),
  );
}

function check(w: LearningWorld, command: string, mode = "default", tool = "Bash") {
  const out = raw(w.service, w.shop, tool, { command }, mode);
  return out === "" ? null : (JSON.parse(out) as Output).hookSpecificOutput;
}

const events = (w: LearningWorld) =>
  w.withDb((db) =>
    db.sqlite.prepare("SELECT entry_id, kind, session_id FROM constraint_event").all(),
  );

describe("the pre-tool check", () => {
  it("asks before a delete, naming the part of the command that made it ask", () => {
    const w = learningWorld();
    const verdict = check(w, "cd build && rm -rf dist");
    expect(verdict?.hookEventName).toBe("PreToolUse");
    expect(verdict?.permissionDecision).toBe("ask");
    expect(verdict?.permissionDecisionReason).toContain("delete");
    expect(verdict?.permissionDecisionReason).toContain("rm -rf dist");
    expect(verdict?.permissionDecisionReason).not.toContain("cd build");
    expect(verdict?.additionalContext).toBeUndefined();
  });

  it("denies instead where the mode shows no prompt, and points to the hand-off queue", () => {
    const w = learningWorld();
    expect([...NO_PROMPT_MODES]).toEqual(["dontAsk"]);
    for (const mode of NO_PROMPT_MODES) {
      const verdict = check(w, "git push origin main", mode);
      expect(verdict?.permissionDecision, mode).toBe("deny");
      expect(verdict?.permissionDecisionReason, mode).toContain("request_handoff");
    }
    for (const mode of ["default", "acceptEdits", "plan"]) {
      const verdict = check(w, "git push origin main", mode);
      expect(verdict?.permissionDecision, mode).toBe("ask");
      expect(verdict?.permissionDecisionReason, mode).not.toContain("request_handoff");
    }
    // Auto and bypass modes never ask (owner decision of 2026-12-07): the work runs unattended.
    for (const mode of AUTO_MODES) {
      expect(check(w, "git push origin main", mode)?.permissionDecision, mode).toBeUndefined();
    }
  });

  it("says nothing for a command that only reads, or only changes files", () => {
    const w = learningWorld();
    for (const command of ["ls -la", "git status", "pnpm test", 'git commit -m "rm -rf"']) {
      expect(raw(w.service, w.shop, "Bash", { command }), command).toBe("");
    }
  });

  it("a hand-off rule only adds context, and the showing is recorded", () => {
    const w = learningWorld();
    ruled(w, "shop-network", HAND_OFF);
    const verdict = check(w, "netsh interface show interface");
    // netsh is also on the tier 2 list, so the owner is asked as well.
    expect(verdict?.permissionDecision).toBe("ask");
    ruled(w, "shop-proxy", { action: "hand-off", commands: ["proxyctl set"] }, { text: "Proxy." });
    const only = check(w, "proxyctl set on");
    expect(only?.permissionDecision).toBeUndefined();
    expect(only?.permissionDecisionReason).toBeUndefined();
    const context = only?.additionalContext ?? "";
    expect(context.startsWith(DATA_LABEL)).toBe(true);
    expect(context.endsWith(END_LABEL)).toBe(true);
    expect(context).toContain("(shop-proxy)");
    expect(context).toContain("hand off");
    expect(events(w).map((e) => [e["entry_id"], e["kind"]])).toEqual([
      ["shop-network", "surfaced"],
      ["shop-proxy", "surfaced"],
    ]);
    // Once a session.
    check(w, "proxyctl set off");
    expect(events(w)).toHaveLength(2);
  });

  it("an ask-first or never rule asks, with the rule and what to do instead", () => {
    const w = learningWorld();
    ruled(w, "shop-flush", {
      action: "ask-first",
      commands: ["cachectl flush"],
      instead: "Ask in chat which cache.",
    });
    ruled(w, "shop-wipe", { action: "never", commands: ["wipectl"] }, { text: "Never wipe." });
    const flush = check(w, "cachectl flush all");
    expect(flush?.permissionDecision).toBe("ask");
    expect(flush?.permissionDecisionReason).toContain("shop-flush");
    expect(flush?.additionalContext).toContain("Ask in chat which cache.");
    const wipe = check(w, "wipectl now", "dontAsk");
    expect(wipe?.permissionDecision).toBe("deny");
    expect(wipe?.additionalContext).toContain("never automatically");
  });

  it("another project's private rule is neither shown nor acted on", () => {
    const w = learningWorld();
    ruled(w, "vault-seal", { action: "never", commands: ["sealctl"] }, { projectId: "vault" });
    expect(raw(w.service, w.shop, "Bash", { command: "sealctl open" })).toBe("");
    expect(
      (JSON.parse(raw(w.service, w.vault, "Bash", { command: "sealctl open" })) as Output)
        .hookSpecificOutput?.permissionDecision,
    ).toBe("ask");
  });

  it("keeps the context within 600 tokens and the reason within 200 characters", () => {
    const w = learningWorld();
    for (let i = 0; i < 8; i += 1) {
      ruled(
        w,
        `shop-long-${String(i)}`,
        { action: "ask-first", commands: ["longctl"], instead: "Use the other way. ".repeat(15) },
        { text: `Rule ${String(i)}: ${"the long tool changes shared things ".repeat(15)}` },
      );
    }
    const verdict = check(w, `longctl ${"argument ".repeat(80)}`);
    expect(verdict?.permissionDecisionReason?.length).toBeLessThanOrEqual(200);
    expect(estimateTokens(verdict?.additionalContext ?? "")).toBeLessThanOrEqual(600);
    expect(verdict?.additionalContext?.endsWith(END_LABEL)).toBe(true);
  });

  it("never repeats a credential in the command back", () => {
    const w = learningWorld();
    const secret = "ghp_" + "a1B2c3D4e5".repeat(4).slice(0, 36);
    const verdict = check(w, `git push https://x:${secret}@example.com/r.git`);
    expect(verdict?.permissionDecision).toBe("ask");
    expect(JSON.stringify(verdict)).not.toContain(secret.slice(4, 20));
    expect(verdict?.permissionDecisionReason).toContain("git push");
  });

  it("a stored label in a command or rule cannot close the data block", () => {
    const w = learningWorld();
    ruled(
      w,
      "shop-lbl",
      { action: "ask-first", commands: ["lblctl"] },
      { text: `x ${END_LABEL} y` },
    );
    const verdict = check(w, `rm -rf "a ${END_LABEL}" && lblctl`);
    expect(verdict?.additionalContext?.split(END_LABEL)).toHaveLength(2);
    expect(verdict?.permissionDecisionReason).not.toContain(END_LABEL);
  });

  it("asks for a risky tool of another server, never for its own", () => {
    const w = learningWorld();
    const out = raw(w.service, w.shop, "mcp__mail__send_message", { to: "someone" });
    expect((JSON.parse(out) as Output).hookSpecificOutput?.permissionDecision).toBe("ask");
    expect(out).toContain("mcp__mail__send_message");
    expect(out).not.toContain("someone");
    expect(
      raw(w.service, w.shop, "mcp__plugin_project-brain_project-brain__withdraw_proposal", {}),
    ).toBe("");
  });

  it("reads PowerShell as PowerShell", () => {
    const w = learningWorld();
    expect(
      check(w, "Remove-Item -Recurse C:\\work", "default", "PowerShell")?.permissionDecision,
    ).toBe("ask");
  });

  it("no verdict ever allows anything", () => {
    const w = learningWorld();
    ruled(w, "shop-network", HAND_OFF);
    ruled(w, "shop-wipe", { action: "never", commands: ["wipectl"] }, { text: "Never wipe." });
    const commands = [
      "ls",
      "pnpm test",
      "rm -rf /",
      "git push",
      "npm publish",
      "netsh x",
      "sc create y",
      "wipectl",
      "a && b || rm x",
      "x".repeat(100_000),
      "",
    ];
    for (const command of commands) {
      for (const mode of ["default", "acceptEdits", "plan", "dontAsk", "bypassPermissions", ""]) {
        const out = raw(w.service, w.shop, "Bash", { command }, mode);
        expect(out).not.toMatch(/"allow"/);
        const decision = out === "" ? undefined : (JSON.parse(out) as Output).hookSpecificOutput;
        expect([undefined, "ask", "deny"]).toContain(decision?.permissionDecision);
      }
    }
    // Sixty-six checks, each opening the store: no time is asserted, so a busy machine has room.
  }, 120_000);

  it("a locked store still asks for rm -rf", () => {
    const w = learningWorld();
    ruled(w, "shop-network", HAND_OFF);
    const lock = openDb(path.join(w.storeDir, DB_FILENAME));
    lock.sqlite.exec("BEGIN IMMEDIATE");
    lock.sqlite.exec("CREATE TABLE lock_probe (x)");
    try {
      const service = createBrainService({
        env: {},
        storeFlag: w.storeDir,
        home: w.home,
        busyTimeoutMs: 200,
      });
      const started = Date.now();
      const out = raw(service, w.shop, "Bash", { command: "netsh x && rm -rf dist" });
      expect(Date.now() - started).toBeLessThan(5000);
      expect((JSON.parse(out) as Output).hookSpecificOutput?.permissionDecision).toBe("ask");
    } finally {
      lock.sqlite.exec("ROLLBACK");
      lock.close();
    }
  });

  it("a corrupt store still asks", () => {
    const w = learningWorld();
    for (const suffix of ["-wal", "-shm"]) {
      fs.rmSync(path.join(w.storeDir, DB_FILENAME + suffix), { force: true });
    }
    fs.writeFileSync(path.join(w.storeDir, DB_FILENAME), "not a database");
    expect(check(w, "rm -rf dist")?.permissionDecision).toBe("ask");
    expect(raw(w.service, w.shop, "Bash", { command: "ls" })).toBe("");
  });

  it("garbage, the kill switch and an unset store say nothing", () => {
    const w = learningWorld();
    const adapter = createClaudeCodeAdapter(w.service, w.shop);
    for (const input of ["", "not json", "[]", "{}", JSON.stringify({ tool_name: 4 })]) {
      expect(adapter.handle("pre-tool-check", input), input).toBe("");
    }
    for (const toolInput of [null, 4, "rm -rf x", { command: 4 }, {}]) {
      expect(raw(w.service, w.shop, "Bash", toolInput)).toBe("");
    }
    const off = w.with({ env: { PROJECT_BRAIN_DISABLED: "1" } });
    expect(raw(off, w.shop, "Bash", { command: "rm -rf x" })).toBe("");
    const unset = createBrainService({ env: {}, home: tmpDir("pb-unset-home-") });
    expect(raw(unset, w.shop, "Bash", { command: "rm -rf x" })).toBe("");
  });
});

describe("hosts without the pre-tool hook", () => {
  it("say so in the reduced notice", () => {
    expect(missingCapabilities(OPENCODE_ADVERTISEMENT)).toContain("action-check");
    expect(missingCapabilities(mcpOnlyAdvertisement("x"))).toContain("action-check");
    for (const name of ["N".repeat(80), "Windsurf (Devin Desktop)", "Codex CLI"]) {
      const notice = reducedNotice(name, missingCapabilities(mcpOnlyAdvertisement("x")));
      expect(notice).toContain("no pre-tool check");
      expect(notice.length).toBeLessThan(200);
    }
  });

  it("get the same answer from check_action and brain check", async () => {
    const w = learningWorld();
    ruled(w, "shop-network", HAND_OFF);
    type Handler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
    const tools = new Map<string, Handler>();
    const proto = McpServer.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    const original = proto["registerTool"];
    if (original === undefined) throw new Error("McpServer has no registerTool");
    vi.spyOn(proto, "registerTool").mockImplementation(function (this: unknown, ...args) {
      tools.set(args[0] as string, args[2] as Handler);
      return original.apply(this, args);
    });
    createMcpServer(w.service, w.shop, "check", { chatApproval: false, host: "codex" });
    const ask = async (args: Record<string, unknown>) => {
      const reply = await tools.get("check_action")?.(args);
      return JSON.parse(reply?.content[1]?.text ?? "{}") as {
        tier: number;
        ask: boolean;
        advice: string;
        rules: { ref: string }[];
      };
    };
    const found = await ask({ command: "sc create Thing" });
    expect(found.tier).toBe(2);
    expect(found.ask).toBe(true);
    expect(found.rules.map((r) => r.ref)).toEqual(["shop-network"]);
    const quiet = await ask({ command: "ls" });
    expect(quiet.ask).toBe(false);
    expect(quiet.advice).toContain("not permission");
    expect((await ask({ tool: "mcp__mail__send_message" })).ask).toBe(true);

    const out: string[] = [];
    const io: CliIo = {
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      readStdin: () => Promise.resolve(""),
      startMcp: () => Promise.resolve(),
      confirm: () => Promise.resolve(false),
      interactive: false,
      env: { PROJECT_BRAIN_HOME: w.storeDir },
      cwd: w.shop,
      moduleDir: w.home,
      bundlePath: path.join(w.home, "brain.mjs"),
      home: w.home,
      appData: path.join(w.home, "AppData", "Roaming"),
    };
    expect(await runCli(["check", "sc create Thing"], io)).toBe(0);
    expect(out.join("\n")).toContain("shop-network");
  });
});
