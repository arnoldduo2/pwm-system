import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { listLearnWrites } from "../src/storage/learn-write.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// The weekly review and its reminder (wave 4, Task 6).

afterEach(cleanup);

const DAY = 24 * 60 * 60 * 1000;

function learned(w: LearningWorld, text: string, session = "weekly-learner"): string {
  const triggers = ["weekly review test"];
  const report = w.service.recordLearning({
    cwd: w.shop,
    hostSession: w.mcp(session),
    input: {
      items: [
        {
          type: "fact",
          text,
          triggers,
          source: "observed",
          basis: "own-action",
          evidence: [{ kind: "file", pointer: "notes/session.md" }],
        },
      ],
    },
  });
  return report.results[0]?.entryId ?? "";
}

function cli(w: LearningWorld, answers: string[] | null) {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const io: CliIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    readStdin: () => Promise.resolve("{}"),
    startMcp: () => Promise.resolve(),
    env: { PROJECT_BRAIN_HOME: w.storeDir },
    cwd: w.shop,
    moduleDir: tmpDir("pb-module-"),
    bundlePath: path.join(w.storeDir, "brain.mjs"),
    home: w.home,
    appData: w.home,
    confirm: () => Promise.resolve(true),
    ...(answers === null
      ? {}
      : {
          ask: (question: string) => {
            asked.push(question);
            return Promise.resolve(answers.shift() ?? "quit");
          },
        }),
    interactive: answers !== null,
    now: w.clock,
  };
  return { io, out, err, asked };
}

const MANIFEST = "The zebra manifest job writes quarry folders after the nightly export.";

describe("the weekly view", () => {
  it("lists the right rows in each group", async () => {
    const w = learningWorld();
    const waiting = learned(w, MANIFEST);
    // Something archived inside the window, a dispute, and a proposal nobody has checked.
    w.service.archiveEntry({ id: "depot-pallets" });
    w.service.openDispute({ first: "shop-pnpm", second: "shop-deploy" });
    w.propose("Marmalade tickets are triaged by the harbour rota every Tuesday.", {
      triggers: ["marmalade tickets"],
    });
    const view = w.service.weeklyReview();
    expect(view.newEntries.map((i) => i.ref)).toContain(waiting);
    expect(view.newEntries.find((i) => i.ref === waiting)?.unconfirmed).toBe(true);
    expect(view.archived.map((i) => i.ref)).toEqual(["depot-pallets"]);
    expect(view.disputed).toHaveLength(1);
    expect(view.unverified.length).toBeGreaterThan(0);
    // Sensitive text is never in it, and without a terminal nothing else is changed.
    const plain = cli(w, null);
    expect(await runCli(["review", "--weekly"], plain.io)).toBe(0);
    const printed = JSON.parse(plain.out.join("")) as { newEntries: unknown[] };
    expect(printed.newEntries).toHaveLength(view.newEntries.length);
    w.withDb((db) => {
      expect(listLearnWrites(db).every((r) => r.confirmedAt === null)).toBe(true);
    });
  });
});

describe("brain review --weekly at a terminal", () => {
  it("approve sets confidence 5, source stated and clears unconfirmed", async () => {
    const w = learningWorld();
    const id = learned(w, MANIFEST);
    const owner = cli(w, ["approve", "skip", "skip", "skip", "skip", "skip", "skip", "skip"]);
    expect(await runCli(["review", "--weekly"], owner.io)).toBe(0);
    const entry = w.service.getEntry({ cwd: w.shop, id });
    expect(entry.entry.confidence).toBe(5);
    expect(entry.entry.source).toBe("stated");
    expect(entry.unconfirmed).toBeUndefined();
    w.withDb((db) => {
      expect(listLearnWrites(db)[0]?.confirmedAt).not.toBeNull();
    });
  });

  it("takes the number or first letter of an answer, as brain review does", async () => {
    for (const typed of ["a", "1"]) {
      const w = learningWorld();
      const id = learned(w, MANIFEST);
      const owner = cli(w, [typed, "s", "s", "s", "s", "s", "s", "s"]);
      expect(await runCli(["review", "--weekly"], owner.io)).toBe(0);
      expect(w.service.getEntry({ cwd: w.shop, id }).entry.confidence).toBe(5);
    }
  });

  it("edit writes a new revision and keeps the old one", async () => {
    const w = learningWorld();
    const id = learned(w, MANIFEST);
    const owner = cli(w, ["edit", "The zebra manifest job writes quarry folders at dawn.", "skip"]);
    await runCli(["review", "--weekly"], owner.io);
    const history = w.service.getRevisionHistory({ cwd: w.shop, id });
    expect(history.map((r) => r.revision)).toEqual([1, 2]);
    const now = w.service.getEntry({ cwd: w.shop, id }).entry;
    expect(now.text).toContain("at dawn");
    expect(now.source).toBe("stated");
    expect(history.find((r) => r.revision === 1)?.text).toBe(MANIFEST);
  });

  it("delete archives, and brain reinstate brings it back", async () => {
    const w = learningWorld();
    const id = learned(w, MANIFEST);
    const owner = cli(w, ["delete", "skip"]);
    await runCli(["review", "--weekly"], owner.io);
    expect(w.service.getEntry({ cwd: w.shop, id }).entry.state).toBe("archived");
    const back = cli(w, []);
    expect(await runCli(["reinstate", id], back.io)).toBe(0);
    expect(w.service.getEntry({ cwd: w.shop, id }).entry.state).toBe("active");
  });

  it("finishing the pass sets the review time; quitting does not", async () => {
    const w = learningWorld();
    learned(w, MANIFEST);
    const quit = cli(w, ["quit"]);
    await runCli(["review", "--weekly"], quit.io);
    w.withDb((db) => {
      expect(
        db.sqlite.prepare("SELECT 1 FROM review_state WHERE key = 'weekly_review_at'").get(),
      ).toBeUndefined();
    });
    const done = cli(w, ["skip", "skip", "skip", "skip", "skip", "skip"]);
    await runCli(["review", "--weekly"], done.io);
    w.withDb((db) => {
      expect(
        db.sqlite.prepare("SELECT 1 FROM review_state WHERE key = 'weekly_review_at'").get(),
      ).toBeDefined();
    });
  });
});

describe("the reminder at session start", () => {
  const open = (w: LearningWorld, id: string) =>
    learned(w, `Zephyr ${id} jobs rotate through the glacier queue nightly.`, id);

  it("shows once, not twice in a session, and again in the next", () => {
    const w = learningWorld();
    learned(w, MANIFEST);
    w.advance(8 * DAY);
    open(w, "nudge-1");
    const first = w.service.weeklyNudge({ host: "mcp", hostSessionId: "nudge-1" });
    expect(first).toMatch(
      /^Weekly review is due: 2 new, 0 disputed\. Run brain review --weekly\.$/,
    );
    expect(w.service.weeklyNudge({ host: "mcp", hostSessionId: "nudge-1" })).toBeNull();
    open(w, "nudge-2");
    expect(w.service.weeklyNudge({ host: "mcp", hostSessionId: "nudge-2" })).not.toBeNull();
  });

  it("is silent inside a week of the store's start, after a review, or with nothing waiting", () => {
    const w = learningWorld();
    learned(w, MANIFEST);
    open(w, "early");
    expect(w.service.weeklyNudge({ host: "mcp", hostSessionId: "early" })).toBeNull();
    w.advance(8 * DAY);
    w.service.weeklyFinish();
    open(w, "after-review");
    expect(w.service.weeklyNudge({ host: "mcp", hostSessionId: "after-review" })).toBeNull();
    // A fresh world with nothing at all waiting.
    const quiet = learningWorld();
    quiet.advance(30 * DAY);
    expect(quiet.service.weeklyNudge({ host: "mcp", hostSessionId: "quiet" })).toBeNull();
  });

  it("is silent when capture is off", () => {
    const w = learningWorld();
    learned(w, MANIFEST);
    w.advance(8 * DAY);
    open(w, "off");
    const off = w.with({ env: { PROJECT_BRAIN_CAPTURE: "off" } });
    expect(off.weeklyNudge({ host: "mcp", hostSessionId: "off" })).toBeNull();
  });
});
