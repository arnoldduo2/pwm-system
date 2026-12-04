import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommandRule } from "../src/domain/action.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { exportMarkdown } from "../src/storage/export.js";
import { createEntry } from "../src/storage/store.js";
import { StoreMissingError, createBrainService, initStore } from "../src/service/brain-service.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// Findings of the second independent review of wave 3: a failure while a command was checked
// ended in silence, and the export wrote over files it had not written.

const broken = vi.hoisted(() => ({ read: false, rank: false, match: false }));

vi.mock("../src/actions/command.js", async (original) => {
  const real = await original<typeof import("../src/actions/command.js")>();
  return {
    ...real,
    readCommand: (...given: Parameters<typeof real.readCommand>) => {
      if (broken.read) throw new RangeError("Maximum call stack size exceeded");
      return real.readCommand(...given);
    },
  };
});
vi.mock("../src/actions/tiers.js", async (original) => {
  const real = await original<typeof import("../src/actions/tiers.js")>();
  return {
    ...real,
    readRank: (...given: Parameters<typeof real.readRank>) => {
      if (broken.rank) throw new TypeError("broken");
      return real.readRank(...given);
    },
  };
});
vi.mock("../src/memory/constraints.js", async (original) => {
  const real = await original<typeof import("../src/memory/constraints.js")>();
  return {
    ...real,
    matchRules: (...given: Parameters<typeof real.matchRules>) => {
      if (broken.match) throw new RangeError("Maximum call stack size exceeded");
      return real.matchRules(...given);
    },
  };
});

afterEach(() => {
  Object.assign(broken, { read: false, rank: false, match: false });
  cleanup();
});

function ruled(w: LearningWorld, id: string, rule: CommandRule) {
  w.withDb((db) =>
    createEntry(db, {
      id,
      type: "constraint",
      scope: "project",
      scopeKey: "shop",
      text: `The rule ${id} is followed here.`,
      triggers: [`${id} words`],
      stability: "decision",
      action: rule,
    }),
  );
}

function hook(w: LearningWorld, command: string, tool = "Bash", mode = "default") {
  const out = createClaudeCodeAdapter(w.service, w.shop).handle(
    "pre-tool-check",
    JSON.stringify({
      tool_name: tool,
      tool_input: { command },
      session_id: "H1",
      cwd: w.shop,
      permission_mode: mode,
    }),
  );
  if (out === "") return null;
  return (JSON.parse(out) as { hookSpecificOutput: { permissionDecision?: string } })
    .hookSpecificOutput;
}

describe("a check that fails asks", () => {
  const starts = "start ".repeat(2500);

  it.each([`Remove-Item -Recurse C:/x; ${starts}x`, `git push --force; ${starts}x`, `${starts}x`])(
    "on wrappers without end, case %#",
    (command) => {
      const w = learningWorld();
      ruled(w, "shop-never", { action: "never", commands: ["netsh"] });
      expect(hook(w, command, "PowerShell")?.permissionDecision).toBe("ask");
      expect(hook(w, `netsh x; ${command}`, "PowerShell")?.permissionDecision).toBeDefined();
    },
  );

  it.each(["read", "rank", "match"] as const)("when the %s step throws", (step) => {
    const w = learningWorld();
    ruled(w, "shop-never", { action: "never", commands: ["netsh"] });
    broken[step] = true;
    for (const command of ["git status", "netsh x"]) {
      expect(hook(w, command)?.permissionDecision, command).toBe("ask");
      expect(hook(w, command, "Bash", "dontAsk")?.permissionDecision, command).toBe("deny");
    }
    const check = w.service.checkAction({
      tool: "Bash",
      input: { command: "git status" },
      cwd: w.shop,
      channel: { host: "claude-code", via: "hook" },
    });
    expect(check.tier).toBe(2);
  });
});

describe("the export writes over nothing it did not write", () => {
  it("leaves a skill file without its banner as it is", () => {
    const w = learningWorld();
    w.withDb((db) =>
      createEntry(db, {
        id: "tidy-release",
        type: "skill",
        scope: "instance",
        text: "Tidy a release with the tidy script.",
        triggers: ["tidy release"],
        stability: "decision",
      }),
    );
    const once = () => w.withDb((db) => exportMarkdown(db, w.storeDir));
    const folder = path.join(once().dir, "skills", "tidy-release");
    const own = path.join(folder, "skill.md");
    const record = path.join(folder, "record.md");
    fs.writeFileSync(own, "# Written by hand\n");
    fs.writeFileSync(record, "");
    const again = once();
    expect(fs.readFileSync(own, "utf8")).toBe("# Written by hand\n");
    expect(fs.readFileSync(record, "utf8")).toBe("");
    expect(again.files).not.toContain(own);
    expect(again.files).not.toContain(record);
    fs.rmSync(own);
    once();
    expect(fs.readFileSync(own, "utf8")).toContain("Tidy a release");
  });
});

// Owner decision of 2026-12-04: when Project Brain is set up and the configured store cannot be
// found, a delete is still asked about. The strings here are only read, never run.

/** A home after setup, whose configured store folder has since been renamed or removed. */
function goneStore(how: "removed" | "renamed" = "removed") {
  const home = tmpDir("pb-gone-home-");
  const root = tmpDir("pb-gone-");
  const store = path.join(root, "store");
  const moved = path.join(root, "moved");
  initStore(store);
  const config = path.join(home, ".config", "project-brain", "config.json");
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify({ version: 1, storeDir: store }));
  if (how === "renamed") fs.renameSync(store, moved);
  else fs.rmSync(store, { recursive: true, force: true });
  return { home, root, store, moved, service: createBrainService({ env: {}, home }) };
}

/** The hook's raw output for one tool call, in a home. */
function preTool(
  w: { home: string; service: ReturnType<typeof createBrainService> },
  command: string,
  tool = "Bash",
  mode = "default",
): string {
  return createClaudeCodeAdapter(w.service, w.home).handle(
    "pre-tool-check",
    JSON.stringify({
      tool_name: tool,
      tool_input: { command },
      session_id: "H1",
      cwd: w.home,
      permission_mode: mode,
    }),
  );
}

function answer(out: string) {
  expect(out).not.toBe("");
  const body = JSON.parse(out) as { hookSpecificOutput: Record<string, string> };
  expect(Object.keys(body)).toEqual(["hookSpecificOutput"]);
  // A decision and its reason: no context, as no rule was read.
  expect(Object.keys(body.hookSpecificOutput).sort()).toEqual([
    "hookEventName",
    "permissionDecision",
    "permissionDecisionReason",
  ]);
  return body.hookSpecificOutput;
}

const GONE_DELETES: readonly (readonly [string, string])[] = [
  ["rm -rf build", "Bash"],
  ["git status && git reset --hard", "Bash"],
  ["Remove-Item -Recurse -Force C:\\data\\shop", "PowerShell"],
  ["", "mcp__files__delete_thing"],
  // Not fully read.
  ["$CMD build", "Bash"],
  ["git push --force; $CMD", "Bash"],
];

describe("a configured store that cannot be found still has deletes asked about", () => {
  it.each(GONE_DELETES)("asks about %j (%s)", (command, tool) => {
    const w = goneStore();
    expect(answer(preTool(w, command, tool))["permissionDecision"]).toBe("ask");
    expect(fs.existsSync(w.store)).toBe(false);
  });

  it("in dontAsk it refuses, says the store is missing and points to no hand-off", () => {
    const w = goneStore();
    for (const [command, tool] of GONE_DELETES) {
      const said = answer(preTool(w, command, tool, "dontAsk"));
      expect(said["permissionDecision"], command).toBe("deny");
      expect(said["permissionDecisionReason"], command).toMatch(/store is missing/);
      expect(said["permissionDecisionReason"], command).toMatch(/owner can run/);
      expect(said["permissionDecisionReason"], command).not.toMatch(/handoff|hand-off/i);
    }
    expect(fs.existsSync(w.store)).toBe(false);
  });

  it("in bypassPermissions it asks", () => {
    const w = goneStore();
    for (const [command, tool] of GONE_DELETES) {
      const said = answer(preTool(w, command, tool, "bypassPermissions"));
      expect(said["permissionDecision"], command).toBe("ask");
      expect(said["permissionDecisionReason"], command).not.toMatch(/handoff|hand-off/i);
    }
  });

  it.each(["read", "rank"] as const)("asks when the %s step throws", (step) => {
    const w = goneStore();
    broken[step] = true;
    expect(answer(preTool(w, "git status"))["permissionDecision"]).toBe("ask");
    expect(answer(preTool(w, "git status", "Bash", "dontAsk"))["permissionDecision"]).toBe("deny");
  });

  it("says nothing about anything else, a temporary file included", () => {
    const w = goneStore();
    const temp = path.join(os.tmpdir(), "pb-gone-scratch").replaceAll("\\", "/");
    const others: readonly (readonly [string, string])[] = [
      ["ls", "Bash"],
      ["git status", "Bash"],
      ["git push --force", "Bash"],
      ["npm publish", "Bash"],
      ["netsh x", "PowerShell"],
      [`rm -rf ${temp}`, "Bash"],
      ["", "mcp__mail__send_message"],
      ["", "mcp__files__write_thing"],
    ];
    for (const [command, tool] of others) {
      for (const mode of ["default", "dontAsk"]) {
        expect(preTool(w, command, tool, mode), `${tool} ${command} ${mode}`).toBe("");
      }
    }
    expect(fs.existsSync(w.store)).toBe(false);
  });

  it("creates nothing at the old place and leaves a renamed store as it was", () => {
    const w = goneStore("renamed");
    const file = path.join(w.moved, "brain.db");
    const before = fs.readFileSync(file);
    const home = fs.readdirSync(w.home, { recursive: true, encoding: "utf8" }).sort();
    expect(answer(preTool(w, "rm -rf build"))["permissionDecision"]).toBe("ask");
    expect(preTool(w, "ls")).toBe("");
    expect(fs.readdirSync(w.root)).toEqual(["moved"]);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(fs.readdirSync(w.home, { recursive: true, encoding: "utf8" }).sort()).toEqual(home);
  });

  it("answers check_action's service call the same way", () => {
    const w = goneStore();
    const ask = (command: string) =>
      w.service.checkAction({ tool: "Bash", input: { command }, cwd: w.home });
    expect(ask("rm -rf build")).toMatchObject({
      tier: 2,
      dangers: ["delete"],
      rules: [],
      storeRead: false,
      storeMissing: true,
    });
    expect(() => ask("git status")).toThrow(StoreMissingError);
    expect(() => ask("git push --force")).toThrow(StoreMissingError);
    expect(fs.existsSync(w.store)).toBe(false);
  });

  it("stays silent where Project Brain was never set up, or its config cannot be used", () => {
    const home = tmpDir("pb-never-home-");
    const w = { home, service: createBrainService({ env: {}, home }) };
    expect(preTool(w, "rm -rf build")).toBe("");
    expect(preTool(w, "rm -rf build", "Bash", "dontAsk")).toBe("");
    expect(preTool(w, "", "mcp__files__delete_thing")).toBe("");
    broken.read = true;
    expect(preTool(w, "rm -rf build")).toBe("");
    broken.read = false;
    expect(fs.readdirSync(home)).toEqual([]);
    const config = path.join(home, ".config", "project-brain", "config.json");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, "{ broken");
    expect(preTool(w, "rm -rf build")).toBe("");
  });
});
