import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EntryInput } from "../src/domain/entry.js";
import {
  DB_FILENAME,
  SchemaTooNewError,
  openDb,
  schemaVersion,
  type BrainDb,
} from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import {
  StaleWriteError,
  archiveEntry,
  createEntry,
  findProjects,
  getEntry,
  isInside,
  normalisePath,
  privacyDelete,
  projectForPath,
  reviseEntry,
  revisionHistory,
  saveProject,
  searchEntries,
  supersedeEntry,
  watermark,
} from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";

const open: BrainDb[] = [];
function memory(now?: () => Date): BrainDb {
  const db = openDb(":memory:", { now });
  open.push(db);
  return db;
}
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  cleanup();
});

function withProject(db: BrainDb, id = "demo", root = "D:/Work/Demo") {
  return saveProject(db, { id, name: `${id} project`, root, domains: ["node-typescript"] });
}

const deploy: EntryInput = {
  id: "proc-deploy",
  type: "procedure",
  scope: "project",
  scopeKey: "demo",
  text: "Deploy with the release script.",
  triggers: ["deploy", "release to production"],
  stability: "decision",
};

function dump(db: BrainDb): string {
  const tables = [
    "entry",
    "entry_revision",
    "entry_phrase",
    "entry_fts",
    "audit_event",
    "tombstone",
  ];
  return tables
    .map((t) => JSON.stringify(db.sqlite.prepare(`SELECT * FROM ${t}`).all()))
    .join("\n");
}

describe("opening the store", () => {
  it("creates the schema at the latest version, with write-ahead logging on a file", () => {
    const file = path.join(tmpDir(), "nested", DB_FILENAME);
    const db = openDb(file);
    open.push(db);
    expect(schemaVersion(db)).toBe(MIGRATIONS.length);
    expect(db.sqlite.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "wal" });
    expect(fs.existsSync(file)).toBe(true);
  });

  it("upgrades an older store step by step, keeps its data, and saves a copy first", () => {
    const file = path.join(tmpDir(), DB_FILENAME);
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 1) });
    withProject(old);
    createEntry(old, deploy);
    expect(schemaVersion(old)).toBe(1);
    old.close();

    const upgraded = openDb(file);
    open.push(upgraded);
    expect(schemaVersion(upgraded)).toBe(MIGRATIONS.length);
    expect(getEntry(upgraded, "proc-deploy")?.text).toBe("Deploy with the release script.");
    const backups = fs
      .readdirSync(path.dirname(file))
      .filter((f) => f.startsWith("brain.db.v1-") && f.endsWith(".bak"));
    expect(backups).toHaveLength(1);
    // The copy is the store exactly as it was: old schema, data intact.
    const copy = openDb(path.join(path.dirname(file), backups[0] ?? ""), {
      migrations: MIGRATIONS.slice(0, 1),
    });
    open.push(copy);
    expect(schemaVersion(copy)).toBe(1);
    expect(getEntry(copy, "proc-deploy")?.text).toBe("Deploy with the release script.");
  });

  it("refuses a store written by a newer build and leaves it alone", () => {
    const file = path.join(tmpDir(), DB_FILENAME);
    openDb(file, { migrations: [...MIGRATIONS, "CREATE TABLE future (x)"] }).close();
    expect(() => openDb(file)).toThrow(SchemaTooNewError);
  });

  it("rejects values outside the allowed sets at the database level", () => {
    const db = memory();
    expect(() => {
      db.sqlite.exec(
        "INSERT INTO project (id, name, visibility, created_at) VALUES ('x', 'x', 'public', 't')",
      );
    }).toThrow();
  });
});

describe("paths", () => {
  it("gives one spelling per folder", () => {
    expect(normalisePath("D:\\APPDEV\\Agents\\")).toBe("d:/appdev/agents");
    expect(normalisePath("d:/appdev/agents")).toBe("d:/appdev/agents");
    expect(normalisePath("/home/me/proj/")).toBe("/home/me/proj");
  });

  it("knows inside from merely sharing a prefix", () => {
    expect(isInside("D:/Work/Demo/src", "D:/Work/Demo")).toBe(true);
    expect(isInside("D:/Work/Demo", "D:/Work/Demo")).toBe(true);
    expect(isInside("D:/Work/Demo-old", "D:/Work/Demo")).toBe(false);
  });
});

describe("projects", () => {
  it("finds the project for a folder, deepest registered folder first", () => {
    const db = memory();
    withProject(db, "outer", "D:/Work");
    withProject(db, "inner", "D:/Work/Inner");
    expect(projectForPath(db, "D:\\Work\\Inner\\src")?.id).toBe("inner");
    expect(projectForPath(db, "D:/Work/Other")?.id).toBe("outer");
    expect(projectForPath(db, "E:/Elsewhere")).toBeNull();
  });

  it("will not let two projects claim the same folder", () => {
    const db = memory();
    withProject(db, "one", "D:/Work/Same");
    expect(() => withProject(db, "two", "d:/work/same/")).toThrow(/already registered/);
  });

  it("finds a project from plain words by alias, name or id", () => {
    const db = memory();
    saveProject(db, {
      id: "vision-os-desktop",
      name: "VISION OS Desktop",
      root: "D:/A/vision",
      aliases: ["vision desktop app"],
    });
    saveProject(db, { id: "bi", name: "Business AI OS", root: "D:/A/bi", aliases: ["bizos"] });
    expect(findProjects(db, "how did I do it in the vision desktop app?")[0]?.project.id).toBe(
      "vision-os-desktop",
    );
    expect(findProjects(db, "check bizos")[0]).toMatchObject({ strength: 3 });
    expect(findProjects(db, "something about gardening")).toEqual([]);
  });
});

describe("entries and revisions", () => {
  it("stores an entry and returns it whole", () => {
    const db = memory();
    withProject(db);
    const entry = createEntry(db, { ...deploy, critical: true, verify: "script exists" });
    expect(entry).toMatchObject({
      id: "proc-deploy",
      projectId: "demo",
      revision: 1,
      state: "active",
      critical: true,
      triggers: ["deploy", "release to production"],
      source: "stated",
      confidence: 5,
      verify: "script exists",
    });
  });

  it("validates scope keys, inferred confidence, duplicate ids and unknown projects", () => {
    const db = memory();
    withProject(db);
    createEntry(db, deploy);
    expect(() => createEntry(db, deploy)).toThrow(/already exists/);
    expect(() => createEntry(db, { ...deploy, id: "a", scopeKey: "" })).toThrow();
    expect(() => createEntry(db, { ...deploy, id: "b", scope: "instance" })).toThrow();
    expect(() => createEntry(db, { ...deploy, id: "c", scopeKey: "ghost" })).toThrow(/not found/);
    expect(() =>
      createEntry(db, { ...deploy, id: "d", scope: "area", scopeKey: "demo" }),
    ).toThrow();
    expect(() =>
      createEntry(db, { ...deploy, id: "e", source: "inferred", confidence: 4 }),
    ).toThrow();
    expect(() => createEntry(db, { ...deploy, id: "Bad Id" })).toThrow();
  });

  it("never overwrites: a change adds a revision and the old text stays in history", () => {
    const db = memory();
    withProject(db);
    createEntry(db, deploy);
    const revised = reviseEntry(
      db,
      "proc-deploy",
      1,
      { text: "Deploy with the pipeline." },
      "moved to CI",
    );
    expect(revised.revision).toBe(2);
    expect(revised.text).toBe("Deploy with the pipeline.");
    expect(revised.triggers).toEqual(deploy.triggers);
    const history = revisionHistory(db, "proc-deploy");
    expect(history.map((r) => [r.revision, r.text, r.reason])).toEqual([
      [1, "Deploy with the release script.", null],
      [2, "Deploy with the pipeline.", "moved to CI"],
    ]);
    expect(history[0]?.contentHash).not.toBe(history[1]?.contentHash);
  });

  it("refuses a write made against a revision someone else already changed", () => {
    const db = memory();
    withProject(db);
    createEntry(db, deploy);
    reviseEntry(db, "proc-deploy", 1, { text: "First writer." }, "a");
    const before = dump(db);
    let caught: unknown;
    try {
      reviseEntry(db, "proc-deploy", 1, { text: "Second writer, stale." }, "b");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(StaleWriteError);
    expect(caught).toMatchObject({ expected: 1, current: 2 });
    expect(dump(db)).toBe(before);
    expect(getEntry(db, "proc-deploy")?.text).toBe("First writer.");
  });

  it("supersede keeps the old entry, points it forward, and takes it out of search", () => {
    const db = memory();
    const project = withProject(db);
    createEntry(db, deploy);
    const next = supersedeEntry(
      db,
      "proc-deploy",
      { ...deploy, id: "proc-deploy-v2", text: "Deploy with the pipeline and a pre-check." },
      "v1 broke when the env file was missing",
    );
    expect(next.state).toBe("active");
    expect(getEntry(db, "proc-deploy")).toMatchObject({
      state: "superseded",
      supersededBy: "proc-deploy-v2",
      text: "Deploy with the release script.",
    });
    expect(searchEntries(db, "deploy", { project }).map((e) => e.id)).toEqual(["proc-deploy-v2"]);
  });

  it("a variant lives beside the entry it varies, and both are found", () => {
    const db = memory();
    const project = withProject(db);
    createEntry(db, { ...deploy, fits: "apps with a release script" });
    createEntry(db, {
      ...deploy,
      id: "proc-deploy-docker",
      text: "Deploy by pushing the image.",
      variantOf: "proc-deploy",
      fits: "docker setups",
    });
    expect(getEntry(db, "proc-deploy-docker")?.variantOf).toBe("proc-deploy");
    expect(
      searchEntries(db, "deploy", { project })
        .map((e) => e.id)
        .sort(),
    ).toEqual(["proc-deploy", "proc-deploy-docker"]);
  });

  it("archive removes an entry from search and keeps its history", () => {
    const db = memory();
    const project = withProject(db);
    createEntry(db, deploy);
    archiveEntry(db, "proc-deploy");
    expect(searchEntries(db, "deploy", { project })).toEqual([]);
    expect(getEntry(db, "proc-deploy")?.state).toBe("archived");
    expect(revisionHistory(db, "proc-deploy")).toHaveLength(1);
    expect(() => reviseEntry(db, "proc-deploy", 1, { text: "x" }, "y")).toThrow(/archived/);
  });

  it("privacy deletion removes the content everywhere and leaves only the tombstone fields", () => {
    const db = memory();
    const project = withProject(db);
    createEntry(db, { ...deploy, text: "The owner's home address is 12 Acacia Road." });
    reviseEntry(db, "proc-deploy", 1, { text: "Moved to 9 Baobab Lane." }, "moved");
    privacyDelete(db, "proc-deploy", "owner", "personal-data");

    expect(searchEntries(db, "deploy acacia baobab", { project })).toEqual([]);
    const everything = dump(db);
    expect(everything).not.toContain("Acacia");
    expect(everything).not.toContain("Baobab");
    expect(everything).not.toContain("release to production");
    expect(getEntry(db, "proc-deploy")).toMatchObject({ state: "deleted", text: "", triggers: [] });
    const tombstone = db.sqlite.prepare("SELECT * FROM tombstone").all();
    expect(tombstone).toHaveLength(1);
    expect(Object.keys(tombstone[0] ?? {}).sort()).toEqual([
      "actor_type",
      "category",
      "deleted_at",
      "entry_id",
    ]);
    expect(() => createEntry(db, deploy)).toThrow(/deleted entry/);
  });

  it("every write moves the watermark, and a failed write does not", () => {
    const db = memory();
    withProject(db);
    const start = watermark(db);
    createEntry(db, deploy);
    const afterCreate = watermark(db);
    expect(afterCreate).toBeGreaterThan(start);
    expect(() => reviseEntry(db, "proc-deploy", 7, { text: "x" }, "stale")).toThrow();
    expect(watermark(db)).toBe(afterCreate);
  });
});

describe("search scope", () => {
  it("returns instance, matching-domain and own-project entries, and never another project's", () => {
    const db = memory();
    const demo = withProject(db);
    saveProject(db, { id: "other", name: "Other", root: "D:/Work/Other", domains: ["python"] });
    createEntry(db, { ...deploy, id: "mine" });
    createEntry(db, { ...deploy, id: "theirs", scopeKey: "other" });
    createEntry(db, { ...deploy, id: "everywhere", scope: "instance", scopeKey: "" });
    createEntry(db, { ...deploy, id: "ts", scope: "domain", scopeKey: "node-typescript" });
    createEntry(db, { ...deploy, id: "py", scope: "domain", scopeKey: "python" });

    const ids = (project: typeof demo | null) =>
      searchEntries(db, "deploy", { project })
        .map((e) => e.id)
        .sort();
    expect(ids(demo)).toEqual(["everywhere", "mine", "ts"]);
    expect(ids(null)).toEqual(["everywhere"]);
  });

  it("treats the query as words, not as search syntax", () => {
    const db = memory();
    const project = withProject(db);
    createEntry(db, deploy);
    for (const hostile of [
      'deploy" OR 1=1 --',
      "deploy NEAR(x y) *",
      ") deploy (",
      '""',
      "AND OR NOT",
    ]) {
      expect(() => searchEntries(db, hostile, { project })).not.toThrow();
    }
    expect(searchEntries(db, 'deploy" OR entry_id:theirs', { project }).map((e) => e.id)).toEqual([
      "proc-deploy",
    ]);
  });
});
