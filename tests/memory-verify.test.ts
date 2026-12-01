import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { DAY_MS } from "../src/config/limits.js";
import type { EntryInput, EntryRecord } from "../src/domain/entry.js";
import type { ContextPack, PackEntry } from "../src/domain/pack.js";
import { sweepDecayed } from "../src/memory/aging.js";
import { dependentsOf, openDispute } from "../src/memory/records.js";
import { handleLifecycle } from "../src/plugins/lifecycle.js";
import { checkablePath, missingBases, runCheck, verifyOnUse } from "../src/memory/verify.js";
import { renderPack } from "../src/render/pack-text.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { createEntry, getEntry, reviseEntry, supersedeEntry } from "../src/storage/store.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";
import { learningWorld, queuedId } from "./learning-world.js";

afterEach(cleanup);

const START = new Date("2026-01-01T08:00:00Z");
const TASK = "beacon launch";
const FAILED = "check failed: path not found; find the right value and propose a correction";

function world(clock?: () => Date) {
  let now = START;
  const brain = testBrain(clock ?? (() => now));
  const root = tmpDir("pb-shop-");
  fs.writeFileSync(path.join(root, "here.txt"), "x");
  brain.service.seed({ version: 1, projects: [{ id: "shop", name: "Shop", root }], entries: [] });
  const file = path.join(brain.storeDir, DB_FILENAME);
  const withDb = <T>(work: (db: BrainDb) => T): T => {
    const db = openDb(file, { now: clock ?? (() => now) });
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
  const rows = (sql: string): Record<string, unknown>[] =>
    withDb((db) => db.sqlite.prepare(sql).all() as Record<string, unknown>[]);
  return {
    ...brain,
    root,
    file,
    withDb,
    input,
    rows,
    add(id: string, over: Partial<EntryInput> = {}): void {
      withDb((db) => createEntry(db, input(id, over)));
    },
    advance(days: number): void {
      now = new Date(now.getTime() + days * DAY_MS);
    },
    pack(): ContextPack {
      return brain.service.getContext({ cwd: root, task: TASK });
    },
    flags: () =>
      rows("SELECT * FROM review_item WHERE reason = 'needs-owner' AND state <> 'closed'"),
  };
}

const shown = (pack: ContextPack, id: string): PackEntry | undefined =>
  pack.subjectKit.find((e) => e.id === id);

describe("which paths are checked", () => {
  const root = "D:/work/shop";

  it("accepts a local absolute path, or a relative one inside the project", () => {
    expect(checkablePath("path-exists: C:\\tools\\x.exe", null)).toBe("C:/tools/x.exe");
    expect(checkablePath("PATH-EXISTS:/etc/hosts", null)).toBe("/etc/hosts");
    expect(checkablePath("path-exists: src/main.ts", root)).toBe("D:/work/shop/src/main.ts");
    expect(checkablePath("path-exists: ./a/./b", `${root}/`)).toBe("D:/work/shop/a/b");
  });

  it.each([
    "\\\\server\\share\\x",
    "//server/share",
    "\\\\?\\C:\\x",
    "\\\\.\\pipe\\x",
    "\\??\\C:\\x",
    "/dev/zero",
    "..\\outside",
    "a/../../outside",
    "a/.. /outside",
    "C:x",
    "C:",
    "C:/x:stream",
    "http://example.test/x",
    "logs/nul",
    "C:/work/COM1.txt",
    "a*b",
    "a\0b",
    "",
    ".",
  ])("refuses %j and never looks", (asked) => {
    const seen: string[] = [];
    const exists = (p: string): boolean => {
      seen.push(p);
      return true;
    };
    expect(checkablePath(`path-exists: ${asked}`, root)).toBeNull();
    const entry = { verify: `path-exists: ${asked}` } as EntryRecord;
    expect(runCheck(entry, root, exists)).toBeNull();
    expect(seen).toEqual([]);
  });

  it("refuses a relative path with no project, a project on a share, and other verify text", () => {
    expect(checkablePath("path-exists: src/main.ts", null)).toBeNull();
    expect(checkablePath("path-exists: src/main.ts", "//server/share")).toBeNull();
    expect(checkablePath("ask the owner", root)).toBeNull();
    expect(checkablePath("run: path-exists: x", root)).toBeNull();
    expect(checkablePath(null, root)).toBeNull();
  });

  it("answers only for a path that is there or not there", () => {
    const entry = { verify: "path-exists: a" } as EntryRecord;
    // The project folder is there; only the path inside it answers with an error.
    const failing = (code: string) => (p: string) => {
      if (p === root) return true;
      throw Object.assign(new Error(code), { code });
    };
    expect(runCheck(entry, root, () => true)).toBe("passed");
    expect(runCheck(entry, root, failing("ENOENT"))).toBe("failed");
    expect(runCheck(entry, root, failing("ENOTDIR"))).toBe("failed");
    expect(runCheck(entry, root, failing("EACCES"))).toBeNull();
  });
});

describe("checking on use", () => {
  it("a pass brings a 100-day-old fact back to full confidence", () => {
    const w = world();
    w.add("found", { verify: "path-exists: here.txt" });
    w.add("unchecked", { verify: "ask the owner" });
    w.advance(100);
    const pack = w.pack();
    expect(shown(pack, "found")).toMatchObject({ check: "passed", stale: false });
    expect(shown(pack, "unchecked")).toMatchObject({ stale: true });
    expect(shown(pack, "unchecked")?.check).toBeUndefined();
    // The passed one is ordered by its full confidence, and is not asked to be checked again.
    expect(pack.subjectKit.map((e) => e.id)).toEqual(["found", "unchecked"]);
    const text = renderPack(pack);
    expect(text).not.toContain("path-exists");
    expect(text).toContain("may be out of date; check first: ask the owner");
    expect(w.rows("SELECT entry_id, outcome FROM entry_check")).toEqual([
      { entry_id: "found", outcome: "passed" },
    ]);
  });

  it("saves a fact that had faded out", () => {
    const w = world();
    w.add("found", { verify: "path-exists: here.txt" });
    w.add("gone", { verify: "path-exists: gone.txt" });
    w.advance(200);
    expect(w.pack().subjectKit.map((e) => e.id)).toEqual(["found"]);
  });

  it("says so when the path is missing", () => {
    const w = world();
    w.add("gone", { verify: "path-exists: gone.txt" });
    const pack = w.pack();
    expect(shown(pack, "gone")?.check).toBe("failed");
    expect(renderPack(pack)).toContain(FAILED);
    expect(w.flags()).toEqual([]);
  });

  it("opens one owner flag for a failed bedrock fact and leaves the entry alone", () => {
    const w = world();
    w.add("rock", { stability: "bedrock", verify: "path-exists: gone.txt" });
    const first = w.pack();
    w.pack();
    expect(w.flags()).toHaveLength(1);
    expect(w.flags()[0]).toMatchObject({
      kind: "flag",
      entry_id: "rock",
      escalation: "born-flag",
    });
    expect(w.withDb((db) => getEntry(db, "rock"))).toMatchObject({ revision: 1, state: "active" });
    // Writing the check down does not make the pack's own continuation look out of date.
    expect(first.resolution.revisionWatermark).toBe(
      w.rows("SELECT MAX(id) AS id FROM audit_event")[0]?.["id"],
    );
  });

  it("lets the owner dismiss the flag, and closes it when the entry changes", () => {
    const w = world();
    w.add("rock", { stability: "bedrock", verify: "path-exists: gone.txt" });
    w.pack();
    const id = Number(w.flags()[0]?.["id"]);
    w.service.ownerCloseItem({ id, outcome: "rejected" });
    expect(w.flags()).toEqual([]);
    w.pack();
    expect(w.flags()).toHaveLength(1);
    w.service.archiveEntry({ id: "rock" });
    expect(w.flags()).toEqual([]);
  });

  it("marks only the declared drifting dependents of a replaced bedrock fact", () => {
    const w = world();
    w.add("rock", { stability: "bedrock" });
    w.add("leans");
    w.add("firm", { stability: "decision" });
    w.add("apart");
    w.service.addDependency({ entryId: "leans", onId: "rock" });
    w.service.addDependency({ entryId: "firm", onId: "rock" });
    w.withDb((db) =>
      supersedeEntry(db, "rock", w.input("rock-2", { stability: "bedrock" }), "moved"),
    );
    expect(w.rows("SELECT entry_id, outcome FROM entry_check")).toEqual([
      { entry_id: "leans", outcome: "recheck" },
    ]);
    expect(w.withDb((db) => dependentsOf(db, "rock-2"))).toEqual(["firm", "leans"]);
    expect(w.withDb((db) => dependentsOf(db, "rock"))).toEqual([]);
    const pack = w.pack();
    expect(shown(pack, "leans")?.check).toBe("recheck");
    expect(shown(pack, "apart")?.check).toBeUndefined();
    expect(renderPack(pack)).toContain("needs re-checking");
  });

  it("moves the dependencies back when a bedrock replacement is undone", () => {
    const w = learningWorld();
    w.withDb((db) => reviseEntry(db, "shop-deploy", 1, { stability: "bedrock" }, "firm", "owner"));
    w.service.addDependency({ entryId: "shop-ledger", onId: "shop-deploy" });
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("p"),
        input: {
          kind: "supersede",
          entryId: "shop-deploy",
          replacement: {
            type: "procedure",
            text: "Billing is released by the release bot once staging has passed its smoke run.",
            triggers: ["deploy billing"],
          },
          sourceClass: "stated",
          reason: "the bot took over",
        },
      }),
    );
    const decided = w.service.ownerDecide({ id, action: "approve" });
    if (decided.outcome !== "approved") throw new Error(JSON.stringify(decided));
    const replacement = decided.entry.id;
    const resting = (on: string): string[] => w.withDb((db) => dependentsOf(db, on));
    expect(resting(replacement)).toEqual(["shop-ledger"]);
    expect(w.service.ownerUndo(id).outcome).toBe("undone");
    expect(resting("shop-deploy")).toEqual(["shop-ledger"]);
    expect(resting(replacement)).toEqual([]);
  });

  it("marks dependents when a bedrock fact is revised", () => {
    const w = world();
    w.add("rock", { stability: "bedrock" });
    w.add("plain");
    w.add("leans");
    w.add("other");
    w.service.addDependency({ entryId: "leans", onId: "rock" });
    w.service.addDependency({ entryId: "other", onId: "plain" });
    for (const id of ["rock", "plain"]) {
      w.withDb((db) => reviseEntry(db, id, 1, { text: `${id} changed` }, "changed", "owner"));
    }
    expect(w.rows("SELECT entry_id, outcome FROM entry_check")).toEqual([
      { entry_id: "leans", outcome: "recheck" },
    ]);
  });

  it("keeps a critical rule whose check fails", () => {
    const w = world();
    w.add("rule", {
      critical: true,
      type: "constraint",
      stability: "decision",
      confidence: 1,
      verify: "path-exists: gone.txt",
    });
    expect(shown(w.pack(), "rule")?.check).toBe("failed");
  });

  it("checks at most sixteen entries, and none that is sensitive", () => {
    const w = world();
    w.add("secret", { sensitive: true, verify: "path-exists: here.txt" });
    for (let n = 0; n < 20; n += 1) {
      w.add(`n${String(n).padStart(2, "0")}`, { verify: "path-exists: here.txt" });
    }
    w.pack();
    expect(w.rows("SELECT DISTINCT entry_id FROM entry_check")).toHaveLength(16);
    expect(w.rows("SELECT * FROM entry_check WHERE entry_id = 'secret'")).toEqual([]);
  });

  it("does not order checked entries by how long each check took to record", () => {
    let tick = START.getTime();
    const w = world(() => new Date((tick += 1)));
    // The same confirmation time for all, so only the checks could tell them apart.
    w.withDb((db) => {
      for (let n = 0; n < 8; n += 1) {
        const input = w.input(`n${String(n)}`, { verify: "path-exists: here.txt" });
        createEntry(db, input, { lastConfirmed: START.toISOString() });
      }
    });
    const ids = (): string[] => w.pack().subjectKit.map((e) => e.id);
    expect(ids()).toEqual(["n0", "n1", "n2", "n3", "n4"]);
    expect(ids()).toEqual(["n0", "n1", "n2", "n3", "n4"]);
    expect(w.rows("SELECT DISTINCT at FROM entry_check")).toHaveLength(1);
  });

  it("still answers when the store cannot be written", () => {
    const w = world();
    w.add("found", { verify: "path-exists: here.txt" });
    w.add("gone", { verify: "path-exists: gone.txt" });
    const holder = openDb(w.file);
    holder.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const pack = w.pack();
      expect(shown(pack, "found")?.check).toBe("passed");
      expect(shown(pack, "gone")?.check).toBe("failed");
    } finally {
      holder.sqlite.exec("ROLLBACK");
      holder.close();
    }
    expect(w.rows("SELECT * FROM entry_check")).toEqual([]);
    const db = openDb(w.file);
    db.sqlite.exec("PRAGMA query_only = 1");
    const entry = getEntry(db, "found") as EntryRecord;
    expect(verifyOnUse(db, [entry]).get("found")).toBe("passed");
    db.close();
  });

  // A slow disk may not hold up the prompt hook: each look here takes 600 ms.
  it("stops looking when its time is spent, saying nothing of what it did not reach", () => {
    const w = world();
    for (const id of ["one", "two", "three"]) w.add(id, { verify: "path-exists: here.txt" });
    w.withDb((db) => {
      const entries = ["one", "two", "three"].map((id) => getEntry(db, id) as EntryRecord);
      let time = 0;
      const slow = (answer: () => boolean) => ({
        clock: () => time,
        exists: (): boolean => {
          time += 600;
          return answer();
        },
      });
      const found = verifyOnUse(
        db,
        entries,
        undefined,
        undefined,
        slow(() => true),
      );
      expect([...found.keys()]).toEqual(["one", "two"]);
      time = 0;
      let looks = 0;
      const gone = slow(() => {
        looks += 1;
        throw Object.assign(new Error("gone"), { code: "ENOENT" });
      });
      expect(missingBases(db, entries, gone)).toHaveLength(1);
      expect(looks).toBe(2);
    });
    expect(w.rows("SELECT entry_id FROM entry_check ORDER BY entry_id")).toEqual([
      { entry_id: "one" },
      { entry_id: "two" },
    ]);
  });
});

describe("when the drive or the project folder is not there", () => {
  const letter =
    ["Z", "Y", "X", "W", "V", "U", "T", "S", "R", "Q"].find((l) => !fs.existsSync(`${l}:/`)) ?? "Q";
  const away = `path-exists: ${letter}:/tools/x.exe`;
  const line = (base: string): string =>
    `Things have changed: ${base} was not found, so checks that depend on it gave no result.`;
  const sessionStart = (w: ReturnType<typeof world>): string => {
    const result = handleLifecycle(w.service, {
      host: "claude-code",
      event: "session-start",
      session: { host: "claude-code", id: "s1" },
      cwd: w.root,
    });
    return result.kind === "text" ? result.text : "";
  };

  it("gives no result, and says what is missing", () => {
    const entry = { verify: "path-exists: a/b.txt" } as EntryRecord;
    const missing: string[] = [];
    const gone = path.join(tmpDir("pb-gone-"), "not-here").replaceAll("\\", "/");
    expect(runCheck(entry, gone, undefined, (base) => missing.push(base))).toBeNull();
    expect(runCheck({ verify: away }, null, undefined, (base) => missing.push(base))).toBeNull();
    expect(missing).toEqual([gone, `${letter}:/`]);
    // With the folder there, a missing file is an answer.
    expect(runCheck(entry, tmpDir("pb-here-"))).toBe("failed");
  });

  it("flags, records and settles nothing, and says so in the pack", () => {
    const w = world();
    w.add("rock", { stability: "bedrock", verify: away });
    w.add("old", { verify: "path-exists: here.txt" });
    w.add("new", { verify: away });
    w.withDb((db) => openDispute(db, "old", "new"));
    const pack = w.pack();
    expect(shown(pack, "rock")?.check).toBeUndefined();
    expect(shown(pack, "new")?.check).toBeUndefined();
    expect(w.flags()).toEqual([]);
    expect(w.rows("SELECT entry_id FROM entry_check")).toEqual([{ entry_id: "old" }]);
    expect(w.rows("SELECT 1 FROM dispute WHERE closed_at IS NULL")).toHaveLength(1);
    expect(renderPack(pack).split(line(`${letter}:/`))).toHaveLength(2);
  });

  // The root's drive is there, so only the root itself can tell that nothing can be said.
  it("says nothing of an absolute path under a project folder that is gone", () => {
    const w = world();
    const root = w.pack().projectCard.root ?? "";
    const elsewhere = tmpDir("pb-else-");
    fs.writeFileSync(path.join(elsewhere, "there.txt"), "x");
    const inside = `path-exists: ${w.root}/here.txt`;
    w.add("old", { verify: inside });
    w.add("new", { verify: `path-exists: ${elsewhere}/there.txt` });
    w.add("house", { scope: "instance", scopeKey: "", verify: inside });
    w.withDb((db) => openDispute(db, "old", "new"));
    fs.rmSync(w.root, { recursive: true, force: true });
    const pack = w.pack();
    expect(shown(pack, "old")?.check).toBeUndefined();
    expect(w.rows("SELECT entry_id, outcome FROM entry_check")).toEqual([
      { entry_id: "new", outcome: "passed" },
    ]);
    expect(w.rows("SELECT 1 FROM dispute WHERE closed_at IS NULL")).toHaveLength(1);
    expect(pack.missing?.map((m) => m.toLowerCase())).toEqual([root.toLowerCase()]);
    w.advance(400);
    expect(
      w.service
        .agingPreview()
        .unchecked.map((e) => e.id)
        .sort(),
    ).toEqual(["house", "old"]);
  });

  it("stands an absolute path on the innermost project folder it lies under", () => {
    const outer = "C:/work";
    const inner = "C:/work/shop";
    const missing: string[] = [];
    const looked = runCheck(
      { verify: `path-exists: ${inner}/a.txt` },
      null,
      (p) => {
        if (p === outer) return true;
        throw Object.assign(new Error("gone"), { code: "ENOENT" });
      },
      (base) => missing.push(base),
      () => [outer, inner],
    );
    expect(looked).toBeNull();
    expect(missing).toEqual([inner]);
  });

  it("never names the folder of another private project", () => {
    const w = world();
    const vault = tmpDir("pb-vault-secret-");
    w.service.seed({
      version: 1,
      projects: [{ id: "vault", name: "Vault", root: vault, visibility: "private" }],
      entries: [],
    });
    w.add("peeks", { verify: `path-exists: ${vault.replaceAll("\\", "/")}/key.txt` });
    w.add("theirs", { scopeKey: "vault", verify: "path-exists: key.txt" });
    fs.rmSync(vault, { recursive: true, force: true });
    const pack = w.pack();
    expect(shown(pack, "peeks")?.check).toBeUndefined();
    // The entry's own check text is its author's; it is the notice that must say nothing.
    expect(pack.missing).toBeUndefined();
    expect(renderPack(pack)).not.toContain("was not found");
    expect(sessionStart(w)).not.toContain("was not found");
    // Still no result: nothing is recorded, and the sweep leaves it for later.
    w.advance(400);
    expect(w.service.agingPreview().unchecked.map((e) => e.id)).toContain("peeks");
    expect(w.withDb((db) => sweepDecayed(db))).not.toContain("peeks");
    expect(w.rows("SELECT * FROM entry_check")).toEqual([]);
    // From inside that project it is its own folder, and is named.
    const own = w.service.missingFolders({ cwd: vault }).join(" ").toLowerCase();
    expect(own).toContain("pb-vault-secret-");
  });

  it("drops the notice before it drops a critical rule", () => {
    const w = world();
    w.add("rule", { critical: true, type: "constraint", verify: away });
    let keptWithout = 0;
    let whole = false;
    // Upwards until both fit. Past that size nothing is trimmed, so there is nothing to see.
    for (let maxTokens = 10; maxTokens <= 600 && !whole; maxTokens += 2) {
      const pack = w.with({ limits: { maxTokens } }).getContext({ cwd: w.root, task: TASK });
      if (shown(pack, "rule") === undefined) expect(pack.missing).toBeUndefined();
      else if (pack.missing === undefined) keptWithout += 1;
      else whole = true;
    }
    expect(keptWithout).toBeGreaterThan(0);
    expect(whole).toBe(true);
  });

  it("archives nothing while it cannot look, and the preview says which", () => {
    const w = world();
    w.add("inside", { verify: "path-exists: here.txt" });
    w.add("outside", { verify: away });
    w.add("plain");
    w.advance(400);
    fs.rmSync(w.root, { recursive: true, force: true });
    const preview = w.service.agingPreview();
    expect(preview.archive.map((e) => e.id)).toEqual(["plain"]);
    expect(preview.unchecked.map((e) => e.id).sort()).toEqual(["inside", "outside"]);
    expect(w.withDb((db) => sweepDecayed(db))).toEqual(["plain"]);
    expect(w.rows("SELECT * FROM entry_check")).toEqual([]);
  });

  it("names the missing folder at session start and in a pack, for this project only", () => {
    const w = world();
    const depot = tmpDir("pb-depot-");
    w.service.seed({
      version: 1,
      projects: [{ id: "depot", name: "Depot", root: depot }],
      entries: [],
    });
    w.add("theirs", { scopeKey: "depot", verify: "path-exists: here.txt" });
    w.add("secret", { sensitive: true, verify: away });
    fs.rmSync(depot, { recursive: true, force: true });
    expect(sessionStart(w)).not.toContain("Things have changed");
    expect(renderPack(w.pack())).not.toContain("Things have changed");
    w.add("mine", { verify: "path-exists: here.txt" });
    const root = w.pack().projectCard.root ?? "";
    fs.rmSync(w.root, { recursive: true, force: true });
    const text = sessionStart(w);
    expect(text).toContain(line(root));
    expect(text).not.toContain("depot");
    expect(text).not.toContain(`${letter}:/`);
    expect(renderPack(w.pack())).toContain(line(root));
  });
});

describe("brain depends", () => {
  it("is for the owner at a terminal", async () => {
    const w = world();
    w.add("rock", { stability: "bedrock" });
    w.add("leans");
    const run = async (interactive: boolean, yes: boolean): Promise<number | null> => {
      const io = {
        out: () => undefined,
        err: () => undefined,
        confirm: () => Promise.resolve(yes),
        interactive,
        env: { PROJECT_BRAIN_HOME: w.storeDir },
        cwd: w.root,
        moduleDir: tmpDir("pb-module-"),
        home: w.home,
      } as unknown as CliIo;
      return runCli(["depends", "leans", "rock"], io);
    };
    expect(await run(false, true)).toBe(1);
    expect(await run(true, false)).toBe(1);
    expect(w.withDb((db) => dependentsOf(db, "rock"))).toEqual([]);
    expect(await run(true, true)).toBe(0);
    expect(w.withDb((db) => dependentsOf(db, "rock"))).toEqual(["leans"]);
  });
});
