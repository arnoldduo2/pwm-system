import { afterEach, describe, expect, it } from "vitest";
import { failureKind } from "../src/actions/failures.js";
import { readCommand } from "../src/actions/command.js";
import type { CommandRule } from "../src/domain/action.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { createEntry } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// A command that failed for lack of rights becomes a proposed constraint, never a trusted one.

afterEach(cleanup);

const DENIED = "Exit code 1\nAccess is denied.";

function hook(
  w: LearningWorld,
  event: "tool-result" | "tool-failure" | "pre-tool-check",
  command: string,
  extra: Record<string, unknown> = {},
  session = "host-1",
  cwd = w.shop,
) {
  const out = createClaudeCodeAdapter(w.service, cwd).handle(
    event,
    JSON.stringify({
      session_id: session,
      cwd,
      permission_mode: "default",
      tool_name: "Bash",
      tool_input: { command },
      ...extra,
    }),
  );
  return out === ""
    ? null
    : (
        JSON.parse(out) as {
          hookSpecificOutput: {
            hookEventName: string;
            additionalContext?: string;
            permissionDecision?: string;
          };
        }
      ).hookSpecificOutput;
}

const fail = (w: LearningWorld, command: string, error = DENIED, session = "host-1") =>
  hook(w, "tool-failure", command, { error, is_interrupt: false }, session);

const succeed = (w: LearningWorld, command: string, extra: Record<string, unknown> = {}) =>
  hook(w, "tool-result", command, { tool_response: { interrupted: false }, ...extra });

interface Proposed {
  type: string;
  text: string;
  critical: boolean;
  stability: string;
  action: CommandRule;
}

const proposals = (w: LearningWorld) =>
  w.withDb((db) =>
    db.sqlite
      .prepare("SELECT id, scope, scope_key, source_class, status, payload FROM proposal")
      .all()
      .map((r) => ({
        id: Number(r["id"]),
        scope: String(r["scope"]),
        scope_key: String(r["scope_key"]),
        source_class: String(r["source_class"]),
        status: String(r["status"]),
        entry: (JSON.parse(String(r["payload"])) as { entry: Proposed }).entry,
      })),
  );

const rows = (w: LearningWorld, sql: string) => w.withDb((db) => db.sqlite.prepare(sql).all());

const dump = (w: LearningWorld) =>
  w.withDb((db) =>
    db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((t) => JSON.stringify(db.sqlite.prepare(`SELECT * FROM "${String(t["name"])}"`).all()))
      .join("\n"),
  );

function ruled(w: LearningWorld, id: string, commands: string[]) {
  w.withDb((db) =>
    createEntry(db, {
      id,
      type: "constraint",
      scope: "project",
      scopeKey: "shop",
      text: "The owner runs this one.",
      triggers: ["owner runs"],
      stability: "drift",
      action: { action: "hand-off", commands },
    }),
  );
}

describe("learning from a failure", () => {
  it("a failed netsh queues one windows-admin constraint that also covers sc and reg add", () => {
    const w = learningWorld();
    const said = fail(w, "netsh advfirewall set allprofiles state off");
    expect(said?.hookEventName).toBe("PostToolUseFailure");
    expect(said?.additionalContext).toContain("request_handoff");
    expect(said?.additionalContext).toContain("Do not retry variants");
    const found = proposals(w);
    expect(found).toMatchObject([{ scope: "instance", source_class: "observed", status: "open" }]);
    expect(found[0]?.entry).toMatchObject({
      type: "constraint",
      critical: false,
      stability: "drift",
      action: { action: "hand-off" },
    });
    expect(found[0]?.entry.action.commands).toEqual(
      expect.arrayContaining(["netsh", "sc", "reg add"]),
    );
    // It is not knowledge yet.
    expect(
      w.service.getContext({ task: "netsh firewall", cwd: w.shop }).instanceCard.map((e) => e.id),
    ).toEqual([]);
    // A second one adds nothing.
    fail(w, "sc create Thing binPath= x", DENIED, "host-2");
    fail(w, "reg add HKLM\\Software\\x", DENIED, "host-3");
    expect(proposals(w)).toHaveLength(1);
  });

  it("learns the other classes, and anything else for this project only", () => {
    const w = learningWorld();
    fail(w, "sudo apt install jq", "sudo: a password is required");
    fail(w, "gh auth login", "error: stdin is not interactive");
    fail(w, "deployctl push production", "Operation not permitted");
    fail(w, "brain approve 4", "Approving needs the owner at an interactive terminal.");
    const found = proposals(w);
    expect(found.map((p) => p.scope)).toEqual(["instance", "instance", "project", "project"]);
    expect(found[2]?.entry.action.commands).toEqual(["deployctl push"]);
    expect(found[3]?.entry.action.commands).toEqual(["brain approve"]);
    expect(found[3]?.scope_key).toBe("shop");
  });

  it.each([
    ['grep "Access is denied" server.log', "Exit code 1\nAccess is denied"],
    ["cat server.log", DENIED],
    ["type server.log", DENIED],
    ["git log --grep netsh", DENIED],
    ["git diff", DENIED],
    ["pnpm test", "FAIL expected 'Access is denied'"],
    ["pnpm exec vitest run", DENIED],
    ["npm run test:unit", DENIED],
    ["pytest -k rights", DENIED],
    ["deployctl push && other thing", DENIED],
    ["node build.js", "Error: EPERM: operation, rename"],
    ["node build.js", "Error: EACCES: permission denied"],
    ["netsh x", "Exit code 1\nThe syntax is incorrect."],
    ["ls /root", "ls: cannot open: Operation not permitted"],
    ["$TOOL run", DENIED],
  ])("teaches nothing from %s", (command, error) => {
    const w = learningWorld();
    expect(fail(w, command, error)).toBeNull();
    expect(proposals(w)).toEqual([]);
  });

  it("teaches nothing from an interrupted command", () => {
    const w = learningWorld();
    hook(w, "tool-failure", "netsh x", { error: DENIED, is_interrupt: true });
    expect(proposals(w)).toEqual([]);
    expect(failureKind(readCommand("netsh x", "bash"), DENIED)).toBe("permission");
  });

  it("keeps program words only: no argument, output or error text anywhere", () => {
    const w = learningWorld();
    const token = "ghp_" + "a1B2c3D4e5".repeat(4).slice(0, 36);
    fail(
      w,
      `deployctl push --token ${token} hostname-zebra`,
      `Operation not permitted for ${token} at errortext-quokka`,
    );
    fail(w, `curlish ${token}`, "requires elevation");
    expect(proposals(w).map((p) => p.entry.action.commands)).toEqual([
      ["deployctl push"],
      ["curlish"],
    ]);
    const all = dump(w);
    expect(all).not.toContain(token.slice(4, 20));
    expect(all).not.toContain("zebra");
    expect(all).not.toContain("quokka");
  });

  it("never proposes a rejected one again", () => {
    const w = learningWorld();
    fail(w, "netsh x");
    const id = proposals(w)[0]?.id ?? 0;
    w.service.ownerDecide({ id, action: "reject", reason: "No." });
    fail(w, "netsh y", DENIED, "host-2");
    expect(proposals(w).filter((p) => p.status === "open")).toEqual([]);
  });
});

describe("before approval", () => {
  it("the proposed rule is mentioned as unconfirmed and never asks, for 30 days", () => {
    const w = learningWorld();
    fail(w, "deployctl push", "Operation not permitted");
    const seen = hook(w, "pre-tool-check", "deployctl push staging");
    expect(seen?.permissionDecision).toBeUndefined();
    expect(seen?.additionalContext).toContain("unconfirmed, seen to fail before");
    expect(hook(w, "pre-tool-check", "deployctl push", {}, "host-9", w.depot)).toBeNull();
    expect(rows(w, "SELECT * FROM constraint_event")).toEqual([]);
    w.advance(31 * 24 * 60 * 60 * 1000);
    expect(hook(w, "pre-tool-check", "deployctl push staging")).toBeNull();
  });

  it("an instance class rule is mentioned everywhere, unless a private project raised it", () => {
    const w = learningWorld();
    hook(w, "tool-failure", "gh auth login", { error: "is not a TTY" }, "v", w.vault);
    expect(hook(w, "pre-tool-check", "gh auth login")).toBeNull();
    fail(w, "netsh x");
    expect(hook(w, "pre-tool-check", "netsh y", {}, "d", w.depot)?.additionalContext).toContain(
      "unconfirmed",
    );
  });
});

describe("a confirmed rule", () => {
  it("a failure records that it blocked, and confirms it once a session", () => {
    const w = learningWorld();
    ruled(w, "shop-deployctl", ["deployctl"]);
    expect(fail(w, "deployctl push", DENIED)?.additionalContext).toContain("request_handoff");
    fail(w, "deployctl push", DENIED);
    expect(rows(w, "SELECT kind FROM constraint_event WHERE kind = 'blocked'")).toHaveLength(1);
    expect(rows(w, "SELECT signal, source FROM entry_signal")).toMatchObject([
      { signal: "restated", source: "agent" },
    ]);
    expect(proposals(w)).toEqual([]);
  });

  it("a success opens exactly one review item and changes nothing", () => {
    const w = learningWorld();
    ruled(w, "shop-deployctl", ["deployctl"]);
    expect(succeed(w, "deployctl push", { tool_input: { command: "deployctl push" } })).toBeNull();
    succeed(w, "deployctl push");
    hook(w, "tool-result", "deployctl push", { tool_response: {} }, "host-2");
    const items = w.service.ownerQueue().filter((i) => i.reason === "constraint-passed");
    expect(items).toMatchObject([{ entryId: "shop-deployctl" }]);
    expect(items[0]?.headline).toContain("environment may have changed");
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-deployctl" }).entry.revision).toBe(1);
    w.service.ownerCloseItem({ id: items[0]?.id ?? 0, outcome: "restored" });
    expect(w.service.ownerQueue().filter((i) => i.reason === "constraint-passed")).toEqual([]);
  });

  it("archiving the rule settles the item", () => {
    const w = learningWorld();
    ruled(w, "shop-deployctl", ["deployctl"]);
    succeed(w, "deployctl push");
    w.service.archiveEntry({ id: "shop-deployctl" });
    expect(w.service.ownerQueue()).toEqual([]);
  });

  it("a background, interrupted or merely mentioned command passes nothing", () => {
    const w = learningWorld();
    ruled(w, "shop-deployctl", ["deployctl"]);
    succeed(w, "deployctl push", {
      tool_input: { command: "deployctl push", run_in_background: true },
    });
    succeed(w, "deployctl push", { tool_response: { backgroundTaskId: "b1" } });
    succeed(w, "deployctl push", { tool_response: { interrupted: true } });
    succeed(w, "grep deployctl notes.md");
    expect(w.service.ownerQueue()).toEqual([]);
    expect(rows(w, "SELECT * FROM constraint_event")).toEqual([]);
  });
});
