import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import type { LearnItemResult } from "../src/domain/learning.js";
import { listLearnWrites } from "../src/storage/learn-write.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// The session-end learning pass: `record_learning` (wave 4, Task 4).

afterEach(cleanup);

interface Item {
  text: string;
  triggers?: string[];
  type?: "fact" | "procedure";
  source?: "observed" | "inferred";
}

function item(i: Item) {
  return {
    type: i.type ?? "fact",
    text: i.text,
    triggers: i.triggers ?? ["learning pass test"],
    source: i.source ?? "observed",
    basis: "own-action",
    evidence: [{ kind: "file", pointer: "notes/session.md" }],
  };
}

function learn(w: LearningWorld, session: string, items: Item[]): LearnItemResult[] {
  const report = w.service.recordLearning({
    cwd: w.shop,
    hostSession: w.mcp(session),
    input: { items: items.map(item) },
  });
  return [...report.results];
}

/** Each text shares no words with the others, so none is taken for a restatement. */
const FACTS = [
  "The nightly export job writes zebra manifests into the quarry folder.",
  "Marmalade tickets are triaged by the harbour rota every Tuesday.",
  "The lantern build emits cobalt bundles beside the orchard cache.",
  "Velvet fixtures reset themselves when the glacier flag is raised.",
  "Pewter reports are mailed by the meadow cron after midnight sync.",
  "Saffron dashboards read from the tundra replica, not the primary store.",
  "The ember linter ignores generated willow stubs under canyon output.",
  "Quartz sessions expire after the monsoon timer fires twice.",
  "Basalt uploads are chunked by the thistle gateway into small parts.",
  "Juniper snapshots are pruned by the lagoon scheduler on Sundays.",
  "Cinder webhooks retry through the prairie queue with slow backoff.",
  "Opal migrations run inside the fjord container before each deploy.",
  "Garnet thumbnails render from the bamboo worker using cached palettes.",
  "Indigo invoices rotate numbering through the savanna counter table.",
  "Topaz alerts page the dune channel when latency crosses thresholds.",
  "Obsidian imports skip rows flagged by the orchid validator pass.",
  "Amber caches are warmed by the reef job at dawn.",
  "Coral exports collect stale sparrow records for the nightly purge.",
  "Walnut previews are served from the cedar bucket behind the proxy.",
  "Cobalt retries stop after the heron limiter trips three times.",
  "Alder backups copy to the pebble vault over the weekend window.",
];

describe("record_learning: a new fact", () => {
  it("is written at confidence 3 or less, with a new row and an audit event", () => {
    const w = learningWorld();
    const [result] = learn(w, "s1", [{ text: FACTS[0] ?? "" }]);
    expect(result?.outcome).toBe("written");
    const id = result?.entryId ?? "";
    const entry = w.service.getEntry({ cwd: w.shop, id }).entry;
    expect(entry.state).toBe("active");
    expect(entry.confidence).toBeLessThanOrEqual(3);
    expect(entry.source).toBe("observed");
    w.withDb((db) => {
      const rows = listLearnWrites(db);
      expect(rows.map((r) => `${r.entryId}|${r.kind}`)).toEqual([`${id}|new`]);
      expect(rows[0]?.confirmedAt).toBeNull();
      const audits = db.sqlite
        .prepare("SELECT kind FROM audit_event WHERE subject = ? ORDER BY id")
        .all(id)
        .map((r) => String(r["kind"]));
      expect(audits).toContain("learn.new");
    });
  });

  it("an inferred fact is kept as inferred, at confidence 2", () => {
    const w = learningWorld();
    const [result] = learn(w, "s1", [{ text: FACTS[1] ?? "", source: "inferred" }]);
    const entry = w.service.getEntry({ cwd: w.shop, id: result?.entryId ?? "" }).entry;
    expect(entry.source).toBe("inferred");
    expect(entry.confidence).toBe(2);
  });

  it("the sixth new fact in a session is refused, with the reason", () => {
    const w = learningWorld();
    const first = learn(
      w,
      "s1",
      FACTS.slice(0, 5).map((text) => ({ text })),
    );
    expect(first.map((r) => r.outcome)).toEqual(Array<string>(5).fill("written"));
    const [sixth] = learn(w, "s1", [{ text: FACTS[5] ?? "" }]);
    expect(sixth?.outcome).toBe("refused");
    expect(sixth?.reason).toMatch(/5 new facts/);
  });

  it("the twenty-first in a day is refused, and two sessions share the daily cap", () => {
    const w = learningWorld();
    for (let s = 0; s < 4; s += 1) {
      const batch = learn(
        w,
        `day-${String(s)}`,
        FACTS.slice(s * 5, s * 5 + 5).map((text) => ({ text })),
      );
      expect(batch.every((r) => r.outcome === "written")).toBe(true);
    }
    const [over] = learn(w, "day-4", [{ text: FACTS[20] ?? "" }]);
    expect(over?.outcome).toBe("refused");
    expect(over?.reason).toMatch(/last day/);
    // A day later the cap has room again.
    w.advance(25 * 60 * 60 * 1000);
    const [again] = learn(w, "day-5", [{ text: FACTS[20] ?? "" }]);
    expect(again?.outcome).toBe("written");
  });

  it("brain undo removes it from the project and marks the write undone", () => {
    const w = learningWorld();
    const [result] = learn(w, "s1", [{ text: FACTS[2] ?? "" }]);
    const id = result?.entryId ?? "";
    const undone = w.service.ownerUndo(result?.proposalId ?? 0);
    expect(undone.outcome).toBe("undone");
    expect(w.service.getEntry({ cwd: w.shop, id }).entry.state).toBe("archived");
    w.withDb((db) => {
      expect(listLearnWrites(db)[0]?.undoneAt).not.toBeNull();
    });
    const pack = JSON.stringify(
      w.service.getContext({ cwd: w.shop, task: "lantern build cobalt bundles orchard cache" }),
    );
    expect(pack).not.toContain("lantern build emits");
  });
});

describe("record_learning: a restatement", () => {
  it("bumps an ordinary entry once per session, not twice", () => {
    const w = learningWorld();
    const text =
      "Deploy the billing service after running the database migration script on staging.";
    const before = w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).entry;
    const first = learn(w, "s1", [{ text, type: "procedure", triggers: ["deploy billing"] }]);
    expect(first[0]).toMatchObject({ outcome: "confirmed", entryId: "shop-deploy" });
    const after = w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).entry;
    expect(after.confidence).toBe(Math.min(5, before.confidence + 1));
    const second = learn(w, "s1", [{ text, type: "procedure", triggers: ["deploy billing"] }]);
    expect(second[0]?.outcome).toBe("confirmed");
    expect(second[0]?.reason).toMatch(/already counted/);
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).entry.confidence).toBe(
      after.confidence,
    );
    // Another session counts again.
    learn(w, "s2", [{ text, type: "procedure", triggers: ["deploy billing"] }]);
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).entry.confidence).toBe(
      Math.min(5, after.confidence + 1),
    );
  });

  it("leaves a decision to the owner", () => {
    const w = learningWorld();
    const before = w.service.getEntry({ cwd: w.shop, id: "shop-ledger" }).entry;
    const [r] = learn(w, "s1", [
      {
        text: "The ledger is kept as append-only rows, one per posting.",
        triggers: ["ledger format"],
      },
    ]);
    expect(r).toMatchObject({ outcome: "confirmed", reason: "left to the owner" });
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-ledger" }).entry.confidence).toBe(
      before.confidence,
    );
  });

  it("never lifts an unconfirmed entry above 3, and not for the session that wrote it", () => {
    const w = learningWorld();
    const [written] = learn(w, "s1", [{ text: FACTS[3] ?? "" }]);
    const id = written?.entryId ?? "";
    const same = learn(w, "s1", [{ text: FACTS[3] ?? "" }]);
    expect(same[0]?.outcome).toBe("confirmed");
    for (const s of ["s2", "s3", "s4"]) learn(w, s, [{ text: FACTS[3] ?? "" }]);
    expect(w.service.getEntry({ cwd: w.shop, id }).entry.confidence).toBeLessThanOrEqual(3);
  });
});

describe("record_learning: where it does not write", () => {
  it("outside a registered project nothing is kept", () => {
    const w = learningWorld();
    const report = w.service.recordLearning({
      cwd: w.outside,
      hostSession: w.mcp("elsewhere"),
      input: { items: [item({ text: FACTS[4] ?? "" })] },
    });
    expect(report.results).toEqual([]);
    expect(report.note).toMatch(/registered project/);
  });

  it("an opposite fact against an ordinary drift entry is written disputed, at confidence 2", () => {
    const w = learningWorld();
    const [first] = learn(w, "s1", [
      { text: "The nightly export job writes manifests into the quarry folder." },
    ]);
    expect(first?.outcome).toBe("written");
    const [second] = learn(w, "s2", [
      { text: "The nightly export job does not write manifests into the quarry folder." },
    ]);
    expect(second?.outcome).toBe("written");
    const view = w.service.getEntry({ cwd: w.shop, id: second?.entryId ?? "" });
    expect(view.disputedWith).toContain(first?.entryId);
    expect(view.entry.confidence).toBeLessThanOrEqual(2);
    w.withDb((db) => {
      expect(
        listLearnWrites(db)
          .filter((r) => r.entryId === second?.entryId)
          .map((r) => r.kind),
      ).toEqual(["new", "conflict"]);
    });
  });
});

function cli(w: LearningWorld, overrides: Partial<CliIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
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
    interactive: true,
    now: w.clock,
    ...overrides,
  };
  return { io, out, err };
}

describe("brain learned and brain confirm", () => {
  it("lists the writes with their state, only at a terminal", async () => {
    const w = learningWorld();
    const [written] = learn(w, "s1", [{ text: FACTS[6] ?? "" }]);
    const agent = cli(w, { interactive: false });
    expect(await runCli(["learned"], agent.io)).toBe(1);
    const owner = cli(w);
    expect(await runCli(["learned", "--week"], owner.io)).toBe(0);
    const rows = JSON.parse(owner.out.join("")) as { entry: string; kind: string; state: string }[];
    expect(rows).toMatchObject([{ entry: written?.entryId, kind: "new", state: "unconfirmed" }]);
  });

  it("the owner's confirm clears unconfirmed; an agent's restatement does not", async () => {
    const w = learningWorld();
    const [written] = learn(w, "s1", [{ text: FACTS[7] ?? "" }]);
    const id = written?.entryId ?? "";
    learn(w, "s2", [{ text: FACTS[7] ?? "" }]);
    w.withDb((db) => {
      expect(listLearnWrites(db).find((r) => r.kind === "new")?.confirmedAt).toBeNull();
    });
    const owner = cli(w);
    expect(await runCli(["confirm", id], owner.io)).toBe(0);
    w.withDb((db) => {
      expect(listLearnWrites(db).find((r) => r.kind === "new")?.confirmedAt).not.toBeNull();
    });
    const again = cli(w);
    await runCli(["learned"], again.io);
    expect(again.out.join("")).toContain('"confirmed"');
  });
});
