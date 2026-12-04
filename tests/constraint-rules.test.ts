import { afterEach, describe, expect, it } from "vitest";
import { readCommand } from "../src/actions/command.js";
import { lastHit, matchingRules, recordConstraintEvent } from "../src/memory/constraints.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { extract } from "../src/sessions/observe.js";
import { ownerRules } from "../src/sessions/capture.js";
import { renderPack } from "../src/render/pack-text.js";
import { openDb } from "../src/storage/db.js";
import { applySeed } from "../src/service/seed.js";
import {
  createEntry,
  getEntry,
  getProject,
  reviseEntry,
  revisionHistory,
  saveProject,
} from "../src/storage/store.js";
import type { CommandRule } from "../src/domain/action.js";
import { cleanup, loadFixture } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

// A constraint may carry a command rule: what to do when someone is about to run a command.

afterEach(cleanup);

const NOW = new Date("2026-12-04T08:00:00Z");
const RULE: CommandRule = {
  action: "hand-off",
  commands: ["netsh", "sc create"],
  instead: "Give the owner the exact command.",
};

function ruled(w: LearningWorld, id: string, rule: CommandRule = RULE, projectId = "shop") {
  w.withDb((db) =>
    createEntry(db, {
      id,
      type: "constraint",
      scope: "project",
      scopeKey: projectId,
      text: "Network settings are changed by the owner only.",
      triggers: ["network settings"],
      stability: "decision",
      action: rule,
    }),
  );
}

function rulesFor(w: LearningWorld, command: string, projectId = "shop") {
  return w.withDb((db) =>
    matchingRules(db, getProject(db, projectId), readCommand(command, "bash"), w.clock()),
  );
}

function submit(w: LearningWorld, input: Record<string, unknown>) {
  return w.service.submitProposal({ cwd: w.shop, hostSession: w.mcp("worker"), input });
}

/** Show the host's prompt for a decision, as the pre-tool hook does, and return what it said. */
function prompt(w: LearningWorld, id: number): string {
  const adapter = createClaudeCodeAdapter(w.service, w.shop);
  w.service.openSession({ host: "claude-code", hostSessionId: "H1", cwd: w.shop });
  const out = adapter.handle(
    "pre-tool-use",
    JSON.stringify({
      tool_name: "mcp__plugin_project-brain_project-brain__approve_proposal",
      tool_input: { id },
      session_id: "H1",
      cwd: w.shop,
      permission_mode: "default",
    }),
  );
  const parsed = JSON.parse(out) as { hookSpecificOutput: { permissionDecisionReason: string } };
  return parsed.hookSpecificOutput.permissionDecisionReason;
}

function approveInChat(w: LearningWorld, id: number) {
  return w.service.approveProposal({ cwd: w.shop, hostSession: w.mcp("chat-server"), id });
}

describe("command rules", () => {
  it("an entry without a rule keeps its v17 content hash", () => {
    const db = openDb(":memory:", { now: () => NOW });
    saveProject(db, { id: "one", name: "One", root: "C:/pb-hash-one" });
    createEntry(db, {
      id: "one-rule",
      type: "constraint",
      scope: "project",
      scopeKey: "one",
      text: "Use pnpm here.",
      triggers: ["package script"],
      stability: "decision",
    });
    reviseEntry(db, "one-rule", 1, { text: "Use pnpm for scripts here." }, "wording");
    // Computed with the schema 17 code (fda443f).
    expect(revisionHistory(db, "one-rule").map((r) => r.contentHash)).toEqual([
      "2a1a377b18aa1d6fa12d3e0753191648941e2080221236b0da0495aa974db40b",
      "3883f698883f1397e616fabfb4526962dd57de1e2fa493663318807e92458d2d",
    ]);
    expect(getEntry(db, "one-rule")?.action).toBeNull();
    db.close();
  });

  it("re-seeding the benchmark seed adds no revision", () => {
    const db = openDb(":memory:", { now: () => NOW });
    const revisions = () =>
      Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM entry_revision").get()?.["n"]);
    applySeed(db, loadFixture("seed.json"));
    const first = revisions();
    expect(applySeed(db, loadFixture("seed.json")).entriesAdded).toBe(0);
    expect(revisions()).toBe(first);
    db.close();
  });

  it("refuses a rule on a fact", () => {
    const w = learningWorld();
    expect(
      submit(w, {
        kind: "new-entry",
        sourceClass: "stated",
        reason: "worth keeping",
        entry: { type: "fact", text: "The router is blue.", triggers: ["router"], action: RULE },
      }),
    ).toMatchObject({ outcome: "refused", why: "invalid" });
    expect(() =>
      w.withDb((db) =>
        createEntry(db, {
          id: "shop-bad",
          type: "fact",
          scope: "project",
          scopeKey: "shop",
          text: "x",
          triggers: ["x"],
          stability: "drift",
          action: RULE,
        }),
      ),
    ).toThrow(/constraint/);
    expect(() =>
      w.withDb((db) => reviseEntry(db, "shop-deploy", 1, { action: RULE }, "no")),
    ).toThrow(/constraint/);
    expect(
      submit(w, {
        kind: "revision",
        sourceClass: "stated",
        reason: "r",
        entryId: "shop-deploy",
        expectedRevision: 1,
        patch: { action: RULE },
      }),
    ).toMatchObject({ outcome: "refused", why: "invalid" });
  });

  it.each(["netsh; rm -rf x", "netsh | tee", "echo $HOME", 'bash -c "x"', "a && b"])(
    "refuses a command holding shell syntax: %s",
    (command) => {
      const w = learningWorld();
      expect(
        submit(w, {
          kind: "new-entry",
          sourceClass: "stated",
          reason: "r",
          entry: {
            type: "constraint",
            text: "Careful.",
            triggers: ["careful"],
            action: { action: "never", commands: [command] },
          },
        }),
      ).toMatchObject({ outcome: "refused" });
    },
  );

  it("a text revision keeps the rule, and null removes it", () => {
    const w = learningWorld();
    ruled(w, "shop-net");
    w.withDb((db) => reviseEntry(db, "shop-net", 1, { text: "Only the owner." }, "wording"));
    expect(w.withDb((db) => getEntry(db, "shop-net"))).toMatchObject({ revision: 2, action: RULE });
    w.withDb((db) => reviseEntry(db, "shop-net", 2, { action: null }, "gone"));
    expect(w.withDb((db) => getEntry(db, "shop-net"))?.action).toBeNull();
    expect(rulesFor(w, "netsh x")).toEqual([]);
  });

  it("chat approval of a new ordinary rule shows its commands", () => {
    const w = learningWorld();
    const id = queuedId(
      submit(w, {
        kind: "new-entry",
        sourceClass: "stated",
        reason: "the user said never",
        entry: {
          type: "constraint",
          text: "Never change the firewall from a session.",
          triggers: ["firewall"],
          action: { action: "never", commands: ["netsh advfirewall"], instead: "Ask the owner." },
        },
      }),
    );
    const shown = prompt(w, id);
    expect(shown).toContain("Command rule: never automatically");
    expect(shown).toContain("netsh advfirewall");
    expect(shown).toContain("Ask the owner.");
    const approved = approveInChat(w, id);
    expect(approved).toMatchObject({
      outcome: "approved",
      entry: { action: { action: "never", commands: ["netsh advfirewall"] } },
    });
  });

  it.each([
    ["a revision that removes it", { kind: "revision", patch: { action: null } }],
    [
      "a revision that weakens it",
      { kind: "revision", patch: { action: { action: "hand-off", commands: ["netsh"] } } },
    ],
    [
      "a replacement without it",
      {
        kind: "supersede",
        replacement: { type: "constraint", text: "Anything goes.", triggers: ["network"] },
      },
    ],
  ])("chat approval is refused for %s", (_name, change) => {
    const w = learningWorld();
    ruled(w, "shop-net", { action: "never", commands: ["netsh"] });
    const id = queuedId(
      submit(w, {
        sourceClass: "stated",
        reason: "r",
        entryId: "shop-net",
        ...(change.kind === "revision" ? { expectedRevision: 1 } : {}),
        ...change,
      }),
    );
    expect(approveInChat(w, id)).toMatchObject({ outcome: "refused", why: "needs-owner" });
    expect(approveInChat(w, id)).toMatchObject({
      note: expect.stringContaining("a change to a command rule") as string,
    });
    expect(w.service.ownerDecide({ id, action: "approve" }).outcome).toBe("approved");
  });

  it("a pitfall and a promotion keep the rule", () => {
    const w = learningWorld();
    ruled(w, "shop-net");
    const id = queuedId(
      submit(w, {
        kind: "pitfall",
        sourceClass: "observed",
        reason: "r",
        entryId: "shop-net",
        pitfall: "changing it by hand",
      }),
    );
    const made = w.service.ownerDecide({ id, action: "approve" });
    expect(made).toMatchObject({ outcome: "approved", entry: { action: RULE } });
  });

  it("undoing a revision that removed a rule restores it", () => {
    const w = learningWorld();
    ruled(w, "shop-net");
    const id = queuedId(
      submit(w, {
        kind: "revision",
        sourceClass: "stated",
        reason: "r",
        entryId: "shop-net",
        expectedRevision: 1,
        patch: { action: null },
      }),
    );
    w.service.ownerDecide({ id, action: "approve" });
    w.service.ownerUndo(id);
    expect(w.withDb((db) => getEntry(db, "shop-net"))?.action).toEqual(RULE);
  });

  it("matches the command of its own scope only, critical first and at most five", () => {
    const w = learningWorld();
    ruled(w, "shop-net");
    ruled(w, "depot-net", RULE, "depot");
    expect(rulesFor(w, "ls && netsh advfirewall show")).toEqual([
      {
        ref: "shop-net",
        action: "hand-off",
        text: "Network settings are changed by the owner only.",
        instead: "Give the owner the exact command.",
        confirmed: true,
      },
    ]);
    expect(rulesFor(w, "netsh", "depot").map((r) => r.ref)).toEqual(["depot-net"]);
    expect(rulesFor(w, "sc create x")).toHaveLength(1);
    expect(rulesFor(w, "sc query x")).toEqual([]);
    expect(rulesFor(w, 'grep "netsh" notes')).toEqual([]);
    for (const n of ["a", "b", "c", "d", "e"]) ruled(w, `shop-net-${n}`);
    w.withDb((db) => {
      createEntry(db, {
        id: "shop-zz",
        type: "constraint",
        scope: "project",
        scopeKey: "shop",
        text: "Last in order, but critical.",
        triggers: ["x"],
        stability: "decision",
        critical: true,
        action: RULE,
      });
      createEntry(db, {
        id: "shop-zzz-ask",
        type: "constraint",
        scope: "project",
        scopeKey: "shop",
        text: "Last in order, and asks.",
        triggers: ["y"],
        stability: "decision",
        action: { action: "ask-first", commands: ["netsh"] },
      });
    });
    const found = rulesFor(w, "netsh").map((r) => r.ref);
    expect(found).toHaveLength(5);
    expect(found[0]).toBe("shop-zz");
    // A rule that asks is never pushed out by rules that only add context.
    expect(found).toContain("shop-zzz-ask");
  });

  it("leaves out sensitive, faded and retired rules", () => {
    const w = learningWorld();
    ruled(w, "shop-net");
    w.withDb((db) => reviseEntry(db, "shop-net", 1, { sensitive: true }, "secretive"));
    expect(rulesFor(w, "netsh")).toEqual([]);
    w.withDb((db) => reviseEntry(db, "shop-net", 2, { sensitive: false, confidence: 1 }, "faded"));
    expect(rulesFor(w, "netsh")).toEqual([]);
    w.withDb((db) => reviseEntry(db, "shop-net", 3, { critical: true }, "critical"));
    expect(rulesFor(w, "netsh")).toHaveLength(1);
  });

  it("records an event once per session and remembers the last hit", () => {
    const w = learningWorld();
    ruled(w, "shop-net");
    w.withDb((db) => {
      expect(lastHit(db, "shop-net")).toBeNull();
      const w1 = {
        entryId: "shop-net",
        kind: "surfaced",
        sessionId: "s1",
        projectId: "shop",
      } as const;
      expect(recordConstraintEvent(db, w1)).toBe("recorded");
      expect(recordConstraintEvent(db, w1)).toBe("already");
      expect(lastHit(db, "shop-net")).toBe(db.now().toISOString());
    });
  });

  it("a pack line reads the action and what to do instead", () => {
    const w = learningWorld();
    ruled(w, "shop-net");
    const pack = w.service.getContext({ task: "network settings", cwd: w.shop });
    expect(pack.subjectKit.find((e) => e.id === "shop-net")?.action).toEqual(RULE);
    expect(renderPack(pack)).toContain(
      "action: hand off (netsh, sc create); instead: Give the owner the exact command.",
    );
  });

  it("takes the owner's 'I'll run that one myself' as a hint", () => {
    for (const said of ["I'll run that one myself", "I will run this myself"]) {
      const observation = extract(
        [JSON.stringify({ type: "user", message: { role: "user", content: said } })],
        "C:/x",
      );
      expect(ownerRules(observation), said).toHaveLength(1);
    }
  });
});
