import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommandRule } from "../src/domain/action.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { exportMarkdown } from "../src/storage/export.js";
import { createEntry } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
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
