import { afterEach, describe, expect, it } from "vitest";
import { readCommand } from "../src/actions/command.js";
import type { CommandRule } from "../src/domain/action.js";
import { decayedEntries } from "../src/memory/aging.js";
import { matchingRules } from "../src/memory/constraints.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { createEntry, getProject } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// Findings of the independent review of wave 3 about command rules: how long they take to
// match, and what may silence one.

afterEach(cleanup);

interface Extra {
  stability?: "drift" | "decision";
  confidence?: number;
}

function ruled(w: LearningWorld, id: string, rule: CommandRule, extra: Extra = {}) {
  w.withDb((db) =>
    createEntry(db, {
      id,
      type: "constraint",
      scope: "project",
      scopeKey: "shop",
      text: `The rule ${id} is followed here.`,
      triggers: [`${id} words`],
      stability: extra.stability ?? "decision",
      ...(extra.confidence === undefined ? {} : { confidence: extra.confidence }),
      action: rule,
    }),
  );
}

const rulesFor = (w: LearningWorld, command: string) =>
  w.withDb((db) =>
    matchingRules(db, getProject(db, "shop"), readCommand(command, "bash"), w.clock()),
  );

function hook(w: LearningWorld, command: string) {
  const out = createClaudeCodeAdapter(w.service, w.shop).handle(
    "pre-tool-check",
    JSON.stringify({
      tool_name: "Bash",
      tool_input: { command },
      session_id: "H1",
      cwd: w.shop,
      permission_mode: "default",
    }),
  );
  if (out === "") return null;
  const parsed = JSON.parse(out) as {
    hookSpecificOutput: {
      permissionDecision?: string;
      permissionDecisionReason?: string;
      additionalContext?: string;
    };
  };
  return parsed.hookSpecificOutput;
}

function harmWorst(w: LearningWorld, entryId: string, session: string) {
  const result = w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp(session),
    entryId,
    kind: "harmful",
    severity: 5,
    reason: "Following it went badly wrong.",
  });
  expect(result.outcome).not.toBe("refused");
}

describe("matching a command against the rules", () => {
  function manyRules(w: LearningWorld) {
    ruled(w, "shop-apply", { action: "ask-first", commands: ["kubectl apply"] });
    for (let i = 0; i < 40; i += 1) {
      ruled(w, `shop-other-${String(i)}`, {
        action: "hand-off",
        commands: [`tool${String(i)} run`, `tool${String(i)} stop`],
      });
    }
  }

  it("answers a command of very many parts well inside the hook's time", () => {
    const w = learningWorld();
    manyRules(w);
    const command = `${":;".repeat(9900)}kubectl apply -f x`;
    const started = performance.now();
    const answer = hook(w, command);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(answer?.permissionDecision).toBe("ask");
  }, 120_000);

  it("reads only so many parts and says the rest was not read", () => {
    const segments = readCommand(`${":;".repeat(5000)}x`, "bash");
    expect(segments.length).toBeLessThanOrEqual(501);
    expect(segments.at(-1)?.unread).toBe(true);
    expect(readCommand(":;".repeat(400), "bash").some((s) => s.unread === true)).toBe(false);
  });

  it("finds a rule far into a long command, and names that part", () => {
    const w = learningWorld();
    manyRules(w);
    const answer = hook(w, `${":;".repeat(400)}kubectl apply -f x`);
    expect(answer?.permissionDecision).toBe("ask");
    expect(answer?.permissionDecisionReason).toContain("shop-apply");
    expect(answer?.permissionDecisionReason).toContain("kubectl apply -f x");
  });
});

describe("feedback does not silence a rule that asks", () => {
  it.each(["ask-first", "never"] as const)(
    "an agent's worst mark leaves a rule that says %s asking, under review",
    (action) => {
      const w = learningWorld();
      ruled(w, "shop-apply", { action, commands: ["kubectl apply"] });
      harmWorst(w, "shop-apply", "worker");
      harmWorst(w, "shop-apply", "second");
      expect(rulesFor(w, "kubectl apply -f x")).toMatchObject([
        { ref: "shop-apply", confirmed: true, underReview: true },
      ]);
      const answer = hook(w, "kubectl apply -f x");
      expect(answer?.permissionDecision).toBe("ask");
      expect(answer?.additionalContext).toContain("under review");
    },
  );

  it("a rule trusted below the floor still asks, under review", () => {
    const w = learningWorld();
    ruled(w, "shop-apply", { action: "ask-first", commands: ["kubectl apply"] }, { confidence: 1 });
    expect(rulesFor(w, "kubectl apply -f x")).toMatchObject([{ underReview: true }]);
  });

  it("a rule nobody has questioned is not shown as under review", () => {
    const w = learningWorld();
    ruled(w, "shop-apply", { action: "ask-first", commands: ["kubectl apply"] });
    expect(rulesFor(w, "kubectl apply -f x")[0]?.underReview).not.toBe(true);
    const context = hook(w, "kubectl apply -f x")?.additionalContext;
    expect(context).toContain("shop-apply");
    expect(context).not.toContain("under review");
  });

  it("a rule that only hands off is still left out after such a mark", () => {
    const w = learningWorld();
    ruled(w, "shop-net", { action: "hand-off", commands: ["netsh"] });
    harmWorst(w, "shop-net", "worker");
    expect(rulesFor(w, "netsh x")).toEqual([]);
  });

  it("a rule that asks does not age out, however it is marked as drifting", () => {
    const w = learningWorld();
    ruled(
      w,
      "shop-apply",
      { action: "ask-first", commands: ["kubectl apply"] },
      {
        stability: "drift",
      },
    );
    ruled(w, "shop-net", { action: "hand-off", commands: ["netsh"] }, { stability: "drift" });
    w.advance(10 * 365 * 86_400_000);
    expect(w.withDb((db) => decayedEntries(db)).map((e) => e.id)).not.toContain("shop-apply");
    const [rule] = rulesFor(w, "kubectl apply -f x");
    expect(rule?.ref).toBe("shop-apply");
    expect(rule?.underReview).not.toBe(true);
  });
});
