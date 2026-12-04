import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { recordEffective } from "../src/memory/decisions.js";
import { renderClassCard } from "../src/render/pack-text.js";
import { createBrainService } from "../src/service/brain-service.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { exportMarkdown } from "../src/storage/export.js";
import { createEntry, saveProject, supersedeEntry } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// The smaller findings of the independent review of wave 3.

afterEach(cleanup);

function add(w: LearningWorld, id: string, type: "decision" | "constraint", projectId = "shop") {
  w.withDb((db) =>
    createEntry(db, {
      id,
      type,
      scope: "project",
      scopeKey: projectId,
      text: `The ${id} choice applies.`,
      triggers: [`${id} words`],
      stability: "decision",
    }),
  );
}

function cardText(w: LearningWorld) {
  const card = w.service.classCard({ cwd: w.shop });
  if (card === null) throw new Error("no card");
  return renderClassCard(card).join("\n");
}

const lineOf = (text: string, id: string) =>
  text.split("\n").find((line) => line.includes(`(${id}`)) ?? "";

describe("the class card", () => {
  it("labels a decision and a constraint that are in dispute", () => {
    const w = learningWorld();
    add(w, "shop-tabs", "decision");
    add(w, "shop-spaces", "decision");
    add(w, "shop-lock", "constraint");
    add(w, "shop-nolock", "constraint");
    add(w, "shop-calm", "constraint");
    w.service.openDispute({ first: "shop-tabs", second: "shop-spaces" });
    w.service.openDispute({ first: "shop-lock", second: "shop-nolock" });
    const text = cardText(w);
    for (const id of ["shop-tabs", "shop-spaces", "shop-lock", "shop-nolock"]) {
      expect(lineOf(text, id), id).toContain("disputed");
    }
    expect(lineOf(text, "shop-calm")).not.toContain("disputed");
    expect(lineOf(text, "shop-ledger")).not.toContain("disputed");
  });

  it("keeps the old decision in force until its replacement takes effect, and names both", () => {
    const w = learningWorld();
    add(w, "shop-numbering", "decision");
    w.withDb((db) => {
      const next = supersedeEntry(
        db,
        "shop-numbering",
        {
          id: "shop-sequence",
          type: "decision",
          scope: "project",
          scopeKey: "shop",
          text: "Invoices share one sequence.",
          triggers: ["invoice numbering"],
          stability: "decision",
        },
        "From the new year.",
      );
      recordEffective(db, next.id, "2027-01-01");
    });
    const before = cardText(w);
    expect(lineOf(before, "shop-numbering")).toContain("until 2027-01-01");
    expect(lineOf(before, "shop-sequence")).toContain("takes effect 2027-01-01");
    w.advance(60 * 86_400_000);
    const after = cardText(w);
    expect(lineOf(after, "shop-numbering")).toBe("");
    expect(lineOf(after, "shop-sequence")).toContain("since 2027-01-01");
  });
});

describe("clearing exported skills", () => {
  it("removes only files that carry the export's own banner", () => {
    const w = learningWorld();
    w.withDb((db) =>
      createEntry(db, {
        id: "tidy-release",
        type: "skill",
        scope: "instance",
        text: "Tidy a release with the tidy script.",
        triggers: ["tidy release"],
        stability: "decision",
      }),
    );
    const once = () => w.withDb((db) => exportMarkdown(db, w.storeDir)).dir;
    const dir = once();
    const mine = path.join(dir, "skills", "my-own");
    fs.mkdirSync(mine, { recursive: true });
    fs.writeFileSync(path.join(mine, "skill.md"), "# Written by hand\n");
    fs.writeFileSync(path.join(mine, "record.md"), "");
    w.service.archiveEntry({ id: "tidy-release" });
    once();
    expect(fs.readFileSync(path.join(mine, "skill.md"), "utf8")).toBe("# Written by hand\n");
    expect(fs.existsSync(path.join(mine, "record.md"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "skills", "tidy-release"))).toBe(false);
  });
});

describe("the failure hook", () => {
  it("never migrates an older store", () => {
    const storeDir = path.join(tmpDir("pb-old-"), "store");
    const root = tmpDir("pb-old-root-");
    const file = path.join(storeDir, DB_FILENAME);
    const older = MIGRATIONS.length - 1;
    fs.mkdirSync(storeDir, { recursive: true });
    const db = openDb(file, { migrations: MIGRATIONS.slice(0, older) });
    saveProject(db, { id: "old", name: "Old", root });
    db.close();
    const service = createBrainService({ env: {}, storeFlag: storeDir, home: tmpDir("pb-home-") });
    const answer = service.reportToolResult({
      tool: "Bash",
      command: "netsh advfirewall set allprofiles state off",
      cwd: root,
      failed: true,
      error: "Exit code 1\nAccess is denied.",
      background: false,
      interrupted: false,
    });
    expect(answer.context).toContain("request_handoff");
    const probe = new DatabaseSync(file, { readOnly: true });
    try {
      expect(probe.prepare("PRAGMA user_version").get()).toEqual({ user_version: older });
    } finally {
      probe.close();
    }
  });
});
