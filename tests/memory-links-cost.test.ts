import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DAY_MS } from "../src/config/limits.js";
import type { EntryInput } from "../src/domain/entry.js";
import { previewSweep, sweepDecayed } from "../src/memory/aging.js";
import { withTransaction, type BrainDb } from "../src/storage/db.js";
import { variantLinks } from "../src/storage/links.js";
import { createEntry, markSuperseded } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

// What following variant links costs, counted rather than timed: the sweep runs in the
// session-start hook, so its work may not grow with the square of the store.

const OLD = new Date(Date.parse("2026-11-20T08:00:00Z") - 400 * DAY_MS).toISOString();

function add(db: BrainDb, id: string, over: Partial<EntryInput> = {}): void {
  createEntry(
    db,
    {
      id,
      scope: "project",
      scopeKey: "shop",
      type: "fact",
      text: `Note ${id}.`,
      triggers: [`unrelated ${id}`],
      stability: "drift",
      confidence: 1,
      ...over,
    },
    { lastConfirmed: OLD },
  );
}

/** Faded entries in small families, and a few approvals that were undone. */
function world(faded: number, undone: number): LearningWorld {
  const w = learningWorld();
  w.withDb((db) => {
    withTransaction(db, () => {
      for (let n = 0; n < faded; n += 1) {
        add(db, `old${String(n)}`, n % 2 === 0 ? {} : { variantOf: `old${String(n - 1)}` });
      }
    });
  });
  for (let n = 0; n < undone; n += 1) {
    const id = queuedId(
      w.propose(`Quay note number ${String(n)} stands.`, { triggers: [`quay ${String(n)}`] }),
    );
    w.service.ownerDecide({ id, action: "approve", entryId: `quay${String(n)}` });
    w.service.ownerUndo(id);
  }
  return w;
}

/** The SQL of every statement prepared while the work ran. */
function statements(work: () => void): string[] {
  const seen: string[] = [];
  const real = Reflect.get<DatabaseSync, "prepare">(DatabaseSync.prototype, "prepare");
  const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
    this: DatabaseSync,
    sql: string,
  ) {
    seen.push(sql);
    return real.call(this, sql);
  });
  try {
    work();
  } finally {
    spy.mockRestore();
  }
  return seen;
}

const maps = (seen: readonly string[]): number =>
  seen.filter((sql) => sql.includes("variant_of IS NOT NULL")).length;

describe("the cost of following variant links", () => {
  it("builds the link map once for a sweep, however much has faded", () => {
    const w = world(40, 3);
    w.withDb((db) => {
      let archived: string[] = [];
      expect(maps(statements(() => (archived = sweepDecayed(db))))).toBe(1);
      expect(archived).toHaveLength(40);
    });
  });

  it("builds it once for a preview", () => {
    const w = world(40, 3);
    w.withDb((db) => {
      expect(maps(statements(() => previewSweep(db)))).toBe(1);
    });
  });

  it("builds it once for a read", () => {
    const w = world(6, 1);
    const seen = statements(() => {
      w.service.getContext({ cwd: w.shop, task: "unrelated old0" });
    });
    expect(maps(seen)).toBe(1);
  });

  it("reads the audit log in one pass, whatever was undone", () => {
    const w = world(2, 5);
    w.withDb((db) => {
      const seen = statements(() => variantLinks(db));
      const audit = seen.filter((sql) => sql.includes("audit_event"));
      expect(audit).toHaveLength(1);
      expect(audit[0]).not.toMatch(/\(\s*SELECT [^)]*FROM audit_event/);
      expect(seen.length).toBeLessThanOrEqual(3);
    });
  });

  it("follows each step of a long chain of replacements once", () => {
    const w = learningWorld();
    const length = 300;
    w.withDb((db) => {
      withTransaction(db, () => {
        add(db, "c0");
        for (let n = 1; n <= length; n += 1) {
          add(db, `c${String(n)}`, { variantOf: `c${String(n - 1)}` });
          markSuperseded(db, `c${String(n - 1)}`, `c${String(n)}`);
        }
      });
      const links = variantLinks(db);
      expect(links.bearer("c0")).toBe(`c${String(length)}`);
      expect(links.walked()).toBeLessThanOrEqual(2 * length);
    });
  });

  it("stops a sweep when its time is spent, and goes on at the next", () => {
    const w = world(5, 0);
    w.withDb((db) => {
      let time = 0;
      const clock = (): number => (time += 10_000);
      expect(sweepDecayed(db, { clock })).toHaveLength(1);
      expect(sweepDecayed(db, { clock })).toHaveLength(1);
      expect(sweepDecayed(db)).toHaveLength(3);
    });
  });
});
