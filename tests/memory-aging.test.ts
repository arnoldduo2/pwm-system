import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { DAY_MS } from "../src/config/limits.js";
import type { EntryInput } from "../src/domain/entry.js";
import { decayedEntries, predecessorsOf, sweepDecayed } from "../src/memory/aging.js";
import { openDispute, recordCheck } from "../src/memory/records.js";
import { handleLifecycle } from "../src/plugins/lifecycle.js";
import { renderPack } from "../src/render/pack-text.js";
import { createBrainService } from "../src/service/brain-service.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import {
  archiveEntry,
  createEntry,
  getEntry,
  privacyDelete,
  reinstateEntry,
  supersedeEntry,
} from "../src/storage/store.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";

afterEach(cleanup);

const START = new Date("2026-01-01T08:00:00Z");
const TASK = "beacon launch";

function world() {
  let now = START;
  const brain = testBrain(() => now);
  const root = tmpDir("pb-shop-");
  fs.writeFileSync(path.join(root, "here.txt"), "x");
  brain.service.seed({ version: 1, projects: [{ id: "shop", name: "Shop", root }], entries: [] });
  const file = path.join(brain.storeDir, DB_FILENAME);
  const withDb = <T>(work: (db: BrainDb) => T): T => {
    const db = openDb(file, { now: () => now });
    try {
      return work(db);
    } finally {
      db.close();
    }
  };
  const input = (id: string, over: Partial<EntryInput> = {}): EntryInput => ({
    id,
    scope: "project",
    scopeKey: "shop",
    type: "fact",
    text: `Beacon launch note ${id}.`,
    triggers: [TASK],
    stability: "drift",
    ...over,
  });
  return {
    ...brain,
    root,
    file,
    withDb,
    input,
    add(id: string, over: Partial<EntryInput> = {}): void {
      withDb((db) => createEntry(db, input(id, over)));
    },
    replace(old: string, id: string, reason: string, over: Partial<EntryInput> = {}): void {
      withDb((db) => supersedeEntry(db, old, input(id, over), reason));
    },
    advance(days: number): void {
      now = new Date(now.getTime() + days * DAY_MS);
    },
    state(id: string) {
      return withDb((db) => getEntry(db, id));
    },
    sweep: (): string[] => withDb((db) => sweepDecayed(db)),
    sessionStart(): string {
      const result = handleLifecycle(brain.service, {
        host: "claude-code",
        event: "session-start",
        session: { host: "claude-code", id: "s1" },
        cwd: root,
      });
      return result.kind === "text" ? result.text : "";
    },
  };
}

describe("ageing out", () => {
  it("archives only the drifting entry that reached 0", () => {
    const w = world();
    w.add("faded");
    w.add("young", { confidence: 5 });
    w.add("rule", { critical: true, type: "constraint" });
    w.add("rock", { stability: "bedrock" });
    w.add("choice", { type: "decision" });
    w.add("usual", { stability: "decision" });
    w.advance(220);
    w.add("fresh");
    w.advance(5);
    expect(w.withDb((db) => decayedEntries(db).map((e) => e.id))).toEqual(["faded", "young"]);
    expect(w.sweep()).toEqual(["faded", "young"]);
    expect(w.state("faded")?.state).toBe("archived");
    for (const id of ["rule", "rock", "choice", "usual", "fresh"]) {
      expect(w.state(id)?.state, id).toBe("active");
    }
    expect(
      w.withDb((db) =>
        db.sqlite
          .prepare("SELECT actor FROM audit_event WHERE kind = 'entry.archived' LIMIT 1")
          .get(),
      ),
    ).toEqual({ actor: "decay" });
    expect(w.sweep()).toEqual([]);
  });

  it("is saved by a check that still passes", () => {
    const w = world();
    w.add("found", { verify: "path-exists: here.txt" });
    w.add("gone", { verify: "path-exists: gone.txt" });
    w.add("secret", { verify: "path-exists: here.txt", sensitive: true });
    w.advance(300);
    expect(w.sweep()).toEqual(["gone"]);
    expect(w.state("found")?.state).toBe("active");
    expect(w.state("secret")?.state).toBe("active");
    expect(w.sweep()).toEqual([]);
  });

  it("runs at session start, and a locked store still answers", () => {
    const w = world();
    w.add("faded");
    w.advance(300);
    const holder = openDb(w.file);
    holder.sqlite.exec("BEGIN IMMEDIATE");
    try {
      expect(w.service.sweepAging()).toEqual([]);
      expect(w.sessionStart()).toContain("Project Brain");
    } finally {
      holder.sqlite.exec("ROLLBACK");
      holder.close();
    }
    expect(w.state("faded")?.state).toBe("active");
    w.sessionStart();
    expect(w.state("faded")?.state).toBe("archived");
  }, 30_000);

  it("previews without writing, on a store that has not been migrated", () => {
    const storeDir = path.join(tmpDir("pb-old-"), "store");
    fs.mkdirSync(storeDir, { recursive: true });
    const file = path.join(storeDir, DB_FILENAME);
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 16), now: () => START });
    createEntry(old, {
      id: "faded",
      scope: "instance",
      type: "fact",
      text: "Old.",
      triggers: ["old"],
      stability: "drift",
    });
    // Too little trusted to be offered once effective confidence applies; a critical rule stays.
    for (const [id, critical, confidence] of [
      ["faint", false, 1],
      ["faint-rule", true, 1],
      ["trusted", false, 3],
    ] as const) {
      createEntry(old, {
        id,
        scope: "instance",
        type: "constraint",
        text: `Note ${id}.`,
        triggers: ["old"],
        stability: "decision",
        source: "inferred",
        confidence,
        critical,
      });
    }
    old.close();
    const service = createBrainService({
      env: {},
      storeFlag: storeDir,
      home: tmpDir("pb-home-"),
      now: () => new Date(START.getTime() + 400 * DAY_MS),
    });
    expect(service.agingPreview()).toEqual({
      schema: 16,
      archive: [expect.objectContaining({ id: "faded", projectId: null })],
      savedByCheck: [],
      unchecked: [],
      heldBack: [],
      belowFloor: [expect.objectContaining({ id: "faint", projectId: null })],
    });
    const probe = new DatabaseSync(file, { readOnly: true });
    expect(probe.prepare("PRAGMA user_version").get()).toEqual({ user_version: 16 });
    expect(probe.prepare("SELECT DISTINCT state FROM entry").all()).toEqual([{ state: "active" }]);
    probe.close();
  });
});

// Owner rule: an entry that leads to a critical rule through variant links is never retired
// without the owner, whichever way the links point.
describe("an entry that leads to a critical rule", () => {
  const rule: Partial<EntryInput> = {
    critical: true,
    type: "constraint",
    triggers: ["unrelated words"],
  };
  const packIds = (w: ReturnType<typeof world>): string[] =>
    w.service.getContext({ cwd: w.root, task: TASK }).subjectKit.map((e) => e.id);

  it("is not archived by the sweep, so the rule stays reachable", () => {
    const w = world();
    w.add("base");
    w.add("rule", { ...rule, variantOf: "base" });
    w.add("plain", { triggers: ["gamma ray"] });
    w.add("plain-kin", { triggers: ["gamma ray two"], variantOf: "plain" });
    w.advance(300);
    expect(w.sweep().sort()).toEqual(["plain", "plain-kin"]);
    expect(w.state("base")?.state).toBe("active");
    expect(packIds(w)).toContain("rule");
  });

  it("is held at any distance along a chain, in either direction", () => {
    const w = world();
    w.add("a");
    w.add("b", { variantOf: "a" });
    w.add("c", { variantOf: "b" });
    w.add("rule", { ...rule, variantOf: "c" });
    // The other way round: the rule is the parent.
    w.add("over", { ...rule, triggers: ["other words"] });
    w.add("under", { variantOf: "over" });
    w.advance(300);
    expect(w.sweep()).toEqual([]);
    expect(packIds(w)).toContain("rule");
  });

  it("is no longer held once the link to the rule is gone", () => {
    const w = world();
    w.add("a");
    w.add("b", { variantOf: "a" });
    w.add("rule", { ...rule, variantOf: "b" });
    w.withDb((db) => {
      archiveEntry(db, "b");
    });
    w.advance(300);
    expect(w.sweep()).toEqual(["a"]);
  });

  it("is listed by the preview as held back, with the reason", () => {
    const w = world();
    w.add("base");
    w.add("rule", { ...rule, variantOf: "base" });
    w.advance(300);
    const preview = w.service.agingPreview();
    expect(preview.archive).toEqual([]);
    expect(preview.belowFloor).toEqual([]);
    expect(preview.heldBack).toEqual([
      expect.objectContaining({
        id: "base",
        reason: "leads to a critical rule through its variants; only you can retire it",
      }),
    ]);
  });
});

describe("reinstating", () => {
  it("keeps a reinstated entry through the next sweep", () => {
    const w = world();
    w.add("faded");
    w.advance(300);
    w.sweep();
    w.service.reinstate({ id: "faded" });
    expect(w.state("faded")?.state).toBe("active");
    expect(w.sweep()).toEqual([]);
    expect(w.service.getContext({ cwd: w.root, task: TASK }).subjectKit[0]?.id).toBe("faded");
    expect(() => w.service.reinstate({ id: "faded" })).toThrow(/active/);
  });

  it("leaves one active head and no cycle in a chain", () => {
    const w = world();
    w.add("a");
    w.replace("a", "b", "moved to b");
    w.replace("b", "c", "moved to c");
    const chain = () =>
      ["a", "b", "c"].map((id) => {
        const e = w.state(id);
        return `${id}:${e?.state ?? ""}>${e?.supersededBy ?? ""}`;
      });
    w.withDb((db) => reinstateEntry(db, "a"));
    expect(chain()).toEqual(["a:active>", "b:superseded>c", "c:superseded>a"]);
    w.withDb((db) => reinstateEntry(db, "b"));
    expect(chain()).toEqual(["a:superseded>b", "b:active>", "c:superseded>a"]);
  });

  it("restores only the entry that lost a dispute to a check", () => {
    const w = world();
    w.add("old");
    w.add("new");
    w.withDb((db) => {
      const dispute = openDispute(db, "old", "new");
      db.sqlite
        .prepare(
          "UPDATE dispute SET closed_at = ?, winner_id = 'new', closed_by = 'check' WHERE id = ?",
        )
        .run(START.toISOString(), dispute.id);
      db.sqlite
        .prepare("UPDATE entry SET state = 'superseded', superseded_by = 'new' WHERE id = 'old'")
        .run();
      recordCheck(db, "old", 1, "failed");
      reinstateEntry(db, "old");
    });
    expect(w.state("old")).toMatchObject({ state: "active", supersededBy: null });
    expect(w.state("new")).toMatchObject({ state: "active" });
  });
});

describe("falling back", () => {
  it("keeps the reason with the replacement and names the previous version", () => {
    const w = world();
    w.add("v1");
    w.replace("v1", "v2", "the port moved");
    expect(w.state("v2")?.reason).toBe("the port moved");
    expect(w.withDb((db) => predecessorsOf(db, "v2"))).toEqual([
      { id: "v1", reason: "the port moved" },
    ]);
    expect(w.service.getEntry({ cwd: w.root, id: "v2" }).previous).toEqual([
      { id: "v1", reason: "the port moved" },
    ]);
    const before = w.service.getContext({ cwd: w.root, task: TASK });
    expect(before.subjectKit[0]?.fallback).toBeUndefined();
    w.service.ownerMark({ entryId: "v2", kind: "harmful", severity: 3, reason: "wrong" });
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    expect(pack.subjectKit[0]).toMatchObject({
      id: "v2",
      flagged: true,
      fallback: { id: "v1", reason: "the port moved" },
    });
    expect(renderPack(pack)).toContain("previous version v1");
  });

  it("names it when a check fails, and never a sensitive one", () => {
    const w = world();
    w.add("v1");
    w.replace("v1", "v2", "moved", { verify: "path-exists: gone.txt" });
    expect(w.service.getContext({ cwd: w.root, task: TASK }).subjectKit[0]?.fallback).toEqual({
      id: "v1",
      reason: "moved",
    });
    w.add("hidden", { sensitive: true, triggers: ["other words"] });
    w.replace("hidden", "open", "opened up", {
      triggers: ["gamma ray"],
      verify: "path-exists: gone.txt",
    });
    expect(
      w.service.getContext({ cwd: w.root, task: "gamma ray" }).subjectKit[0]?.fallback,
    ).toBeUndefined();
    expect(w.service.getEntry({ cwd: w.root, id: "open" }).previous).toBeUndefined();
  });

  it("never names a previous version held by a private project", () => {
    const w = world();
    w.service.seed({
      version: 1,
      projects: [{ id: "vault", name: "Vault", root: tmpDir("pb-vault-"), visibility: "private" }],
      entries: [],
    });
    w.add("vaulted", { scopeKey: "vault" });
    w.replace("vaulted", "shared", "brought out", { verify: "path-exists: gone.txt" });
    const pack = w.service.getContext({ cwd: w.root, task: TASK });
    expect(pack.subjectKit[0]).toMatchObject({ id: "shared", check: "failed" });
    expect(pack.subjectKit[0]?.fallback).toBeUndefined();
    expect(JSON.stringify(pack)).not.toContain("vaulted");
  });

  it("forgetting a successor or a predecessor removes the reasons that may quote it", () => {
    const w = world();
    w.add("p1");
    w.replace("p1", "s1", "quotes the old text");
    w.withDb((db) => {
      privacyDelete(db, "p1", "owner", "privacy");
    });
    expect(w.state("s1")?.reason).toBeNull();
    w.add("p2");
    w.replace("p2", "s2", "quotes the new text");
    w.withDb((db) => {
      privacyDelete(db, "s2", "owner", "privacy");
    });
    const kept = w.withDb((db) =>
      db.sqlite.prepare("SELECT detail FROM audit_event WHERE detail LIKE '%quotes%'").all(),
    );
    expect(kept).toEqual([]);
  });
});

describe("the owner's commands", () => {
  it("reinstate and aging need a terminal", async () => {
    const w = world();
    w.add("faded");
    w.advance(300);
    const out: string[] = [];
    const run = (argv: string[], interactive: boolean): Promise<number | null> =>
      runCli(argv, {
        out: (t: string) => out.push(t),
        err: () => undefined,
        confirm: () => Promise.resolve(true),
        interactive,
        env: { PROJECT_BRAIN_HOME: w.storeDir },
        cwd: w.root,
        moduleDir: tmpDir("pb-module-"),
        home: w.home,
        now: () => new Date(START.getTime() + 300 * DAY_MS),
      } as unknown as CliIo);
    expect(await run(["aging"], false)).toBe(1);
    expect(await run(["aging"], true)).toBe(0);
    expect(out.join("\n")).toContain("faded");
    expect(w.state("faded")?.state).toBe("active");
    w.sweep();
    expect(await run(["reinstate", "faded"], false)).toBe(1);
    expect(await run(["reinstate", "faded"], true)).toBe(0);
    expect(w.state("faded")?.state).toBe("active");
  });
});
