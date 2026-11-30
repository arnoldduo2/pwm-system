import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, DAY_MS } from "../src/config/limits.js";
import type { EntryInput } from "../src/domain/entry.js";
import type { ContextPack } from "../src/domain/pack.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { createEntry, saveProject } from "../src/storage/store.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";

afterEach(cleanup);

const START = new Date("2026-01-01T08:00:00Z");
const TASK = "beacon launch";

function world() {
  let now = START;
  const brain = testBrain(() => now);
  const root = tmpDir("pb-shop-");
  brain.service.seed({ version: 1, projects: [{ id: "shop", name: "Shop", root }], entries: [] });
  const withDb = <T>(work: (db: BrainDb) => T): T => {
    const db = openDb(path.join(brain.storeDir, DB_FILENAME), { now: () => now });
    try {
      return work(db);
    } finally {
      db.close();
    }
  };
  const add = (id: string, over: Partial<EntryInput> = {}): void => {
    withDb((db) =>
      createEntry(db, {
        id,
        scope: "project",
        scopeKey: "shop",
        type: "fact",
        text: `Beacon launch note ${id}.`,
        triggers: [TASK],
        stability: "drift",
        ...over,
      }),
    );
  };
  return {
    ...brain,
    root,
    add,
    withDb,
    saveProject,
    advance(days: number): void {
      now = new Date(now.getTime() + days * DAY_MS);
    },
    pack(task = TASK): ContextPack {
      return brain.service.getContext({ cwd: root, task });
    },
    rejected(): string {
      return withDb((db) =>
        String(
          db.sqlite
            .prepare("SELECT rejected FROM retrieval_trace ORDER BY id DESC LIMIT 1")
            .get()?.["rejected"],
        ),
      );
    },
  };
}

const ids = (pack: ContextPack): string[] => pack.subjectKit.map((e) => e.id);

describe("retrieval floor, order and cap", () => {
  it("leaves out an ordinary entry at confidence 1", () => {
    const w = world();
    w.add("faded", { confidence: 1 });
    w.add("held", { confidence: 2 });
    const pack = w.pack();
    expect(ids(pack)).toEqual(["held"]);
    expect(w.rejected()).toContain("faded");
    // Left out, not "omitted for size": the continuation does not offer it.
    expect(pack.resolution.omitted).toBe(0);
    expect(w.service.getEntry({ cwd: w.root, id: "faded" }).entry.state).toBe("active");
    const hits = w.service.searchMemory({ cwd: w.root, query: TASK });
    expect(hits.find((h) => h.id === "faded")?.note).toBe(
      "low confidence; confirm before relying on it",
    );
    expect(hits.find((h) => h.id === "held")?.note).toBeUndefined();
  });

  it("leaves out an entry that has faded with age", () => {
    const w = world();
    w.add("ageing");
    w.advance(135);
    expect(ids(w.pack())).toEqual(["ageing"]);
    expect(w.pack().subjectKit[0]?.stale).toBe(true);
    w.advance(45);
    expect(ids(w.pack())).toEqual([]);
  });

  it("keeps a critical rule at confidence 1", () => {
    const w = world();
    w.add("rule", { confidence: 1, critical: true, type: "constraint", stability: "decision" });
    expect(ids(w.pack())).toEqual(["rule"]);
    expect(w.service.searchMemory({ cwd: w.root, query: TASK })[0]?.note).toBeUndefined();
  });

  it("offers a weak match as an anchor when the only solid match is below the floor", () => {
    const w = world();
    w.add("solid-faded", { confidence: 1 });
    w.add("anchor", { triggers: ["beacon painting"] });
    const pack = w.pack();
    expect(ids(pack)).toEqual(["anchor"]);
    expect(pack.resolution.matchClass).toBe("related-but-novel");
  });

  it("orders equal matches stated > observed > inferred, then confidence", () => {
    const w = world();
    w.add("a-inferred", { source: "inferred", confidence: 3 });
    w.add("b-observed-low", { source: "observed", confidence: 2 });
    w.add("c-observed-high", { source: "observed", confidence: 4 });
    w.add("d-stated", { source: "stated", confidence: 2 });
    expect(ids(w.pack())).toEqual(["d-stated", "c-observed-high", "b-observed-low", "a-inferred"]);
  });

  it("six ordinary matches give five and name the sixth", () => {
    const w = world();
    for (const n of [1, 2, 3, 4, 5, 6]) w.add(`note-${String(n)}`);
    const pack = w.pack();
    expect(ids(pack)).toHaveLength(5);
    expect(pack.resolution.omitted).toBe(1);
    expect(pack.resolution.expansionHandle).toBe("entries:note-6");
  });

  it("eight critical and five ordinary: all critical placed first, none dropped unnamed", () => {
    const w = world();
    for (let n = 0; n < 8; n += 1) {
      w.add(`rule-${String(n)}`, { critical: true, type: "constraint", stability: "decision" });
    }
    for (let n = 0; n < 5; n += 1) w.add(`note-${String(n)}`);
    const roomy = w.with({ limits: { maxTokens: 100_000 } });
    const pack = roomy.getContext({ cwd: w.root, task: TASK });
    expect(DEFAULT_LIMITS.maxOrdinaryEntries).toBe(5);
    expect(ids(pack)).toEqual(Array.from({ length: 8 }, (_, n) => `rule-${String(n)}`));
    expect(pack.resolution.omitted).toBe(5);
    expect(pack.resolution.overflowCritical).toEqual([]);
    const tight = w.pack();
    expect(ids(tight).length + (tight.resolution.overflowCritical?.length ?? 0)).toBe(8);
  });
});
