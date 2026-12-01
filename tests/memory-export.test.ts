import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EntryInput } from "../src/domain/entry.js";
import { openDispute } from "../src/memory/records.js";
import { exportMarkdown } from "../src/storage/export.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { archiveEntry, createEntry, reviseEntry } from "../src/storage/store.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";

afterEach(cleanup);

function world() {
  const brain = testBrain();
  const root = tmpDir("pb-shop-");
  brain.service.seed({
    version: 1,
    projects: [{ id: "shop", name: "Shop", root, domains: ["web"] }],
    entries: [],
  });
  const withDb = <T>(work: (db: BrainDb) => T): T => {
    const db = openDb(path.join(brain.storeDir, DB_FILENAME));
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
        scope: "instance",
        type: "fact",
        text: `Body of ${id}.`,
        triggers: [`topic ${id}`],
        stability: "drift",
        ...over,
      }),
    );
  };
  return {
    ...brain,
    root,
    withDb,
    add,
    export(): (name: string) => string {
      const { dir } = withDb((db) => exportMarkdown(db, brain.storeDir));
      return (name) => fs.readFileSync(path.join(dir, name), "utf8");
    },
  };
}

describe("the exported memory files", () => {
  it("sorts shared knowledge into one file each, with an index per view", () => {
    const w = world();
    w.add("disk");
    w.add("stack", { scope: "domain", scopeKey: "web" });
    w.add("release", { type: "procedure", stability: "decision" });
    w.add("tabs", { type: "decision", stability: "decision" });
    w.add("secret", { sensitive: true });
    w.add("ours", { scope: "project", scopeKey: "shop" });
    w.withDb((db) => openDispute(db, "disk", "ours"));
    const read = w.export();
    expect(read("environment.md")).toContain("### disk");
    expect(read("environment.md")).toContain("### stack");
    expect(read("environment.md")).toContain("- effective confidence: ");
    expect(read("procedures.md")).toContain("### release");
    expect(read("preferences.md")).toContain("### tabs");
    expect(read("preferences.md")).not.toContain("### release");
    for (const name of ["environment.md", "procedures.md", "preferences.md", "index.md"]) {
      expect(read(name), name).not.toMatch(/ours|secret|Body of secret/);
    }
    expect(read("project-shop.md")).toContain("- disputed with: disk");
    expect(read("index.md")).toContain("- topic disk -> disk");
    expect(read("index-shop.md")).toContain("- topic ours -> ours");
    expect(read("index-shop.md")).toContain("- topic stack -> stack");
    expect(read("index-shop.md")).not.toContain("secret");
  });

  it("still turns an edit of procedures.md into a proposal", () => {
    const w = world();
    w.add("release", { type: "procedure", stability: "decision" });
    const { dir } = w.withDb((db) => exportMarkdown(db, w.storeDir));
    const file = path.join(dir, "procedures.md");
    fs.writeFileSync(
      file,
      fs.readFileSync(file, "utf8").replace("Body of release.", "Release from the main branch."),
    );
    const result = w.service.importMarkdown(file);
    expect(result.proposed).toHaveLength(1);
    expect(result.refused).toEqual([]);
  });

  it("logs what happened to each entry, with no free text", () => {
    const w = world();
    w.add("disk");
    w.withDb((db) => reviseEntry(db, "disk", 1, { text: "New." }, "quoted private reason"));
    w.service.ownerSignal({ entryId: "disk", signal: "approved-at-review" });
    w.service.ownerSignal({ entryId: "disk", signal: "overridden" });
    w.withDb((db) => {
      archiveEntry(db, "disk", "decay");
    });
    w.service.reinstate({ id: "disk" });
    const log = w.export()("log.jsonl");
    expect(log).not.toContain("quoted");
    const lines = log
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, string>);
    expect(lines.map((l) => l["action"])).toEqual([
      "add",
      "revise",
      "bump",
      "contradict",
      "decay",
      "reinstate",
    ]);
    for (const line of lines) expect(Object.keys(line)).toEqual(["at", "id", "action", "actor"]);
  });
});
