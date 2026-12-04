import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { listHandoffs, requestHandoff, setHandoff } from "../src/sessions/handoff.js";
import { createEntry } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// Finding of the independent review of wave 3: a folder an agent merely names must not decide
// whose hand-offs are written, set aside or marked as seen.

afterEach(cleanup);

const all = (w: LearningWorld) => w.withDb((db) => listHandoffs(db, {}));

/** One waiting command in the shop (id 1) and one in the depot (id 2). */
function queues(w: LearningWorld) {
  w.withDb((db) => {
    for (const projectId of ["shop", "depot"]) {
      requestHandoff(db, {
        projectId,
        sessionId: null,
        host: "claude-code",
        command: `netsh ${projectId}`,
        reason: "It needs administrator rights.",
        entryId: null,
      });
    }
  });
}

/** A call from a server running in the shop, naming the depot. */
const claiming = (w: LearningWorld) => ({
  cwd: w.shop,
  claimedCwd: w.depot,
  hostSession: w.mcp("worker"),
  channel: { host: "claude-code", via: "tool" as const },
});

const seen = (w: LearningWorld) =>
  w.withDb(
    (db) => db.sqlite.prepare("SELECT seen_at FROM handoff WHERE id = 2").get()?.["seen_at"],
  );

function cli(w: LearningWorld) {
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
    now: w.clock,
    moduleDir: w.home,
    bundlePath: path.join(w.home, "brain.mjs"),
    home: w.home,
    appData: path.join(w.home, "AppData", "Roaming"),
  };
  return { run: (...argv: string[]) => runCli(argv, io), text: () => out.join("\n") };
}

describe("hand-offs belong to the folder the host runs in", () => {
  it("a request is filed there, whatever folder is named", () => {
    const w = learningWorld();
    w.service.requestHandoff({ ...claiming(w), command: "netsh x", reason: "Needs rights." });
    expect(all(w)).toMatchObject([{ projectId: "shop" }]);
  });

  it("a request cannot name another project's rule through a named folder", () => {
    const w = learningWorld();
    w.withDb((db) =>
      createEntry(db, {
        id: "depot-rule",
        type: "constraint",
        scope: "project",
        scopeKey: "depot",
        text: "Depot network settings are the owner's.",
        triggers: ["network"],
        stability: "decision",
        action: { action: "hand-off", commands: ["netsh"] },
      }),
    );
    const answer = w.service.requestHandoff({
      ...claiming(w),
      command: "netsh x",
      reason: "Needs rights.",
      entryId: "depot-rule",
    });
    expect(answer.outcome).toBe("refused");
    expect(all(w)).toEqual([]);
  });

  it("only that folder's hand-offs are listed", () => {
    const w = learningWorld();
    queues(w);
    expect(w.service.listHandoffs(claiming(w)).map((h) => h.projectId)).toEqual(["shop"]);
  });

  it("another project's hand-off cannot be set aside", () => {
    const w = learningWorld();
    queues(w);
    expect(() => w.service.parkHandoff({ ...claiming(w), id: 2, note: "Later." })).toThrow(/2/);
    expect(all(w)[1]?.state).toBe("open");
    expect(w.service.parkHandoff({ ...claiming(w), id: 1, note: "Later." }).state).toBe("parked");
  });

  it.each(["tool", "hook"] as const)(
    "context for a named folder neither shows nor marks that project's hand-offs (%s)",
    (via) => {
      const w = learningWorld();
      queues(w);
      w.withDb((db) => setHandoff(db, 2, "done", { by: "owner" }));
      const pack = w.service.getContext({
        ...claiming(w),
        channel: { host: "claude-code", via },
        task: "open the port",
      });
      expect(pack.handoffs ?? []).toEqual([]);
      expect(seen(w)).toBeNull();
    },
  );

  it("context for a folder of the host's own project shows them", () => {
    const w = learningWorld();
    queues(w);
    const pack = w.service.getContext({
      cwd: w.shop,
      claimedCwd: path.join(w.shop, "src"),
      channel: { host: "claude-code", via: "tool" },
      task: "open the port",
    });
    expect(pack.handoffs?.map((h) => h.id)).toEqual([1]);
  });

  it("without a terminal, brain handoff park --cwd reaches no other project", async () => {
    const w = learningWorld();
    queues(w);
    const at = cli(w);
    expect(await at.run("handoff", "park", "2", "--note", "Later.", "--cwd", w.depot)).not.toBe(0);
    expect(all(w)[1]?.state).toBe("open");
    expect(await at.run("handoff", "list", "--cwd", w.depot)).toBe(0);
    expect(at.text()).not.toContain("netsh depot");
  });

  it("a rule met in a named folder is not recorded as met by that project", () => {
    const w = learningWorld();
    w.withDb((db) =>
      createEntry(db, {
        id: "depot-rule",
        type: "constraint",
        scope: "project",
        scopeKey: "depot",
        text: "Depot network settings are the owner's.",
        triggers: ["network"],
        stability: "decision",
        action: { action: "ask-first", commands: ["netsh"] },
      }),
    );
    w.service.checkAction({ ...claiming(w), tool: "Bash", input: { command: "netsh x" } });
    const events = w.withDb((db) =>
      db.sqlite.prepare("SELECT project_id FROM constraint_event").all(),
    );
    expect(events).toEqual([{ project_id: "shop" }]);
  });
});
