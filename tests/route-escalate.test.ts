import { afterEach, describe, expect, it } from "vitest";
import { TUNING } from "../src/config/tuning.js";
import { EntryInput } from "../src/domain/entry.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { createEntry } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// A surprise hands a task up one lane, once (wave 5b).

afterEach(cleanup);

/** A world with a proven skill and a rule on `git push` that "deploy billing" does not retrieve. */
function world(): LearningWorld {
  const w = learningWorld();
  const add = (entry: Record<string, unknown>) => {
    w.withDb((db) => {
      createEntry(
        db,
        EntryInput.parse({ scope: "project", scopeKey: "shop", stability: "decision", ...entry }),
      );
    });
  };
  add({
    id: "rule-push",
    type: "constraint",
    triggers: ["release train"],
    text: "A push is made by the owner.",
    action: { action: "hand-off", commands: ["git push"], instead: "Give the owner the command." },
  });
  add({ id: "sweep", type: "skill", triggers: ["sweep quays"], text: "Sweep the quays." });
  for (let i = 0; i < 3; i += 1) {
    w.service.ownerSkillOutcome({ entryId: "sweep", outcome: "success" });
  }
  return w;
}

function hooks(w: LearningWorld, service = w.service) {
  const adapter = createClaudeCodeAdapter(service, w.shop, { home: w.home });
  const send = (event: string, body: Record<string, unknown>) =>
    adapter.handle(event, JSON.stringify({ session_id: "s1", cwd: w.shop, ...body }));
  send("session-start", { source: "startup" });
  return {
    prompt: (text = "deploy billing") => send("user-prompt-submit", { prompt: text }),
    fail: (extra: Record<string, unknown> = {}) =>
      send("tool-failure", {
        tool_name: "Bash",
        tool_input: { command: "pnpm test" },
        error: "exit 1",
        ...extra,
      }),
    check: (command = "git push origin") =>
      send("pre-tool-check", { tool_name: "Bash", tool_input: { command } }),
  };
}

const routes = (w: LearningWorld) =>
  w.withDb((db) =>
    db.sqlite
      .prepare("SELECT ref, detail FROM trace_event WHERE kind = 'route' ORDER BY id")
      .all()
      .map((r) => [String(r["ref"]), JSON.parse(String(r["detail"])) as unknown]),
  );

const lanes = (w: LearningWorld) => routes(w).map(([lane]) => lane);

describe("a failed shell command", () => {
  it("hands a routine task up to full", () => {
    const w = world();
    const claude = hooks(w);
    claude.prompt();
    claude.fail();
    expect(routes(w)[1]).toEqual(["full", { from: "routine", reasons: ["tool-failed"] }]);
  });

  it("hands a reflex task up one step, and no further on the second", () => {
    const w = world();
    const claude = hooks(w);
    claude.prompt("sweep quays");
    expect(lanes(w)).toEqual(["reflex"]);
    claude.fail();
    claude.fail();
    claude.check();
    expect(lanes(w)).toEqual(["reflex", "routine"]);
  });

  it("leaves a full task full, and a task afresh at the next prompt", () => {
    const w = world();
    const claude = hooks(w);
    claude.prompt("something nothing stored covers");
    claude.fail();
    expect(lanes(w)).toEqual(["full"]);
    claude.prompt();
    claude.fail();
    expect(lanes(w)).toEqual(["full", "routine", "full"]);
  });

  it("is not one the user stopped", () => {
    const w = world();
    const claude = hooks(w);
    claude.prompt();
    claude.fail({ is_interrupt: true });
    expect(lanes(w)).toEqual(["routine"]);
  });

  it("does nothing where no task has a trace, or capture is off", () => {
    const w = world();
    hooks(w).fail();
    expect(routes(w)).toEqual([]);
    hooks(w).prompt();
    hooks(w, w.with({ env: { PROJECT_BRAIN_CAPTURE: "off" } })).fail();
    expect(lanes(w)).toEqual(["routine"]);
  });
});

describe("a command rule that fires", () => {
  it("hands up when its entry was not in what the task retrieved", () => {
    const w = world();
    const claude = hooks(w);
    claude.prompt();
    claude.check("git status");
    expect(lanes(w)).toEqual(["routine"]);
    claude.check();
    claude.check();
    expect(routes(w)[1]).toEqual(["full", { from: "routine", reasons: ["rule-unexpected"] }]);
    expect(routes(w)).toHaveLength(2);
  });

  it("does not when the task had retrieved it", () => {
    const w = world();
    const claude = hooks(w);
    claude.prompt("deploy billing on the release train");
    const before = lanes(w);
    expect(before).toEqual(["routine"]);
    claude.check();
    expect(lanes(w)).toEqual(before);
  });

  it("does nothing where no task has a trace", () => {
    const w = world();
    hooks(w).check();
    expect(routes(w)).toEqual([]);
  });

  it("answers the same in every lane, with routing and without it, and when the write fails", () => {
    const answer = (prompt: string, block = false) => {
      const w = world();
      if (block) {
        w.withDb((db) => {
          db.sqlite.exec(
            `CREATE TRIGGER no_route BEFORE INSERT ON trace_event WHEN NEW.kind = 'route'
             BEGIN SELECT RAISE(ABORT, 'no'); END`,
          );
        });
      }
      const claude = hooks(w);
      claude.prompt(prompt);
      return claude.check();
    };
    const plain = answer("deploy billing", true);
    expect(plain).toContain("git push");
    expect(plain).not.toContain('"allow"');
    for (const prompt of ["sweep quays", "deploy billing", "nothing stored covers this"]) {
      expect(answer(prompt), prompt).toBe(plain);
    }
  });
});

describe("the advice on a rule that was not expected", () => {
  it("is added to the check's context only when switched on, and changes no decision", () => {
    const answer = () => {
      const claude = hooks(world());
      claude.prompt();
      return claude.check();
    };
    const off = answer();
    const switches = TUNING as { routeShown: boolean };
    switches.routeShown = true;
    let on: string;
    try {
      on = answer();
    } finally {
      switches.routeShown = false;
    }
    const output = (text: string) =>
      (JSON.parse(text) as { hookSpecificOutput: Record<string, unknown> }).hookSpecificOutput;
    expect(off).not.toContain("lane");
    expect(output(on)["permissionDecision"]).toBe(output(off)["permissionDecision"]);
    expect(String(output(on)["additionalContext"])).toContain("suggested lane: full");
  });
});
