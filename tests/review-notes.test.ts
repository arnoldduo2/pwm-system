import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { exportMarkdown } from "../src/storage/export.js";
import { createEntry } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// Finding of the independent review of wave 3: what a session in one project wrote about a skill
// reached other projects and the shared export.

afterEach(cleanup);

const PRIVATE_NOTE = "the quokka vault server was rebuilt first";
const SHOP_NOTE = "the shop tag already existed";
const OWNER_NOTE = "the release branch was missing";

function world() {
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
  return w;
}

function report(w: LearningWorld, cwd: string, session: string, note: string) {
  const done = w.service.reportSkillOutcome({
    entryId: "tidy-release",
    outcome: "failed",
    note,
    cwd,
    hostSession: w.mcp(session),
  });
  if (done.outcome !== "recorded") throw new Error(done.note);
  return done.record;
}

function all(w: LearningWorld) {
  report(w, w.vault, "in-vault", PRIVATE_NOTE);
  report(w, w.shop, "in-shop", SHOP_NOTE);
  w.service.ownerSkillOutcome({ entryId: "tidy-release", outcome: "failed", note: OWNER_NOTE });
}

const read = (w: LearningWorld, cwd: string) =>
  w.service.getEntry({ cwd, id: "tidy-release" }).record;

describe("notes on a skill stay with the project that wrote them", () => {
  it("another project reads the numbers, not the notes", () => {
    const w = world();
    all(w);
    for (const cwd of [w.shop, w.depot, w.outside]) {
      const record = read(w, cwd);
      expect(record?.uses).toBe(3);
      expect(JSON.stringify(record)).not.toContain("quokka");
    }
    expect(read(w, w.depot)?.recentNotes).toEqual([OWNER_NOTE]);
    expect(new Set(read(w, w.shop)?.recentNotes)).toEqual(new Set([OWNER_NOTE, SHOP_NOTE]));
    expect(read(w, w.vault)?.recentNotes).toContain(PRIVATE_NOTE);
  });

  it("naming the private project from outside it shows nothing of its", () => {
    const w = world();
    all(w);
    const view = w.service.getEntry({ cwd: w.shop, claimedCwd: w.vault, id: "tidy-release" });
    expect(JSON.stringify(view)).not.toContain("quokka");
  });

  it("the answer to a report does not repeat another project's notes", () => {
    const w = world();
    report(w, w.vault, "in-vault", PRIVATE_NOTE);
    expect(JSON.stringify(report(w, w.shop, "in-shop", SHOP_NOTE))).not.toContain("quokka");
    const noted = w.service.ownerSkillNote({ entryId: "tidy-release", note: "check first" });
    expect(JSON.stringify(noted)).not.toContain("quokka");
  });

  it("says that the notes are unverified", () => {
    const w = world();
    all(w);
    expect(read(w, w.shop)?.notesAre).toMatch(/unverified/);
  });

  it("the shared export holds no project's notes, and labels the rest unverified", () => {
    const w = world();
    all(w);
    const { dir } = w.withDb((db) => exportMarkdown(db, w.storeDir));
    const record = fs.readFileSync(path.join(dir, "skills", "tidy-release", "record.md"), "utf8");
    expect(record).not.toContain("quokka");
    expect(record).not.toContain(SHOP_NOTE);
    expect(record).toContain(`- ${OWNER_NOTE}`);
    expect(record).toMatch(/unverified/i);
    expect(record).toContain("- used: 3");
  });
});
