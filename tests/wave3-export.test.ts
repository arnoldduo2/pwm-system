import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordConstraintEvent } from "../src/memory/constraints.js";
import { recordSkillOutcome, setSkillNote } from "../src/memory/skills.js";
import { exportMarkdown } from "../src/storage/export.js";
import type { EntryInput } from "../src/domain/entry.js";
import { createEntry } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

afterEach(cleanup);

function add(w: LearningWorld, id: string, over: Partial<EntryInput>) {
  w.withDb((db) =>
    createEntry(db, {
      id,
      scope: "instance",
      type: "constraint",
      text: `Body of ${id}.`,
      triggers: [`topic ${id}`],
      stability: "drift",
      ...over,
    }),
  );
}

function exported(w: LearningWorld) {
  const { dir, files } = w.withDb((db) => exportMarkdown(db, w.storeDir));
  const read = (name: string) => fs.readFileSync(path.join(dir, name), "utf8");
  const shared = () =>
    files
      .filter((f) => !/(project-|index-|sessions-)[^/\\]*$|log\.jsonl$/.test(f))
      .map((f) => fs.readFileSync(f, "utf8"))
      .join("\n");
  return { dir, files, read, shared };
}

function world() {
  const w = learningWorld();
  add(w, "no-netsh", {
    action: { action: "hand-off", commands: ["netsh", "reg add"], instead: "Ask for the port." },
  });
  add(w, "web-publish", {
    scope: "domain",
    scopeKey: "retail",
    action: { action: "ask-first", commands: ["npm publish"] },
  });
  add(w, "hidden-rule", {
    sensitive: true,
    action: { action: "ask-first", commands: ["zebractl"] },
  });
  add(w, "vault-rule", {
    scope: "project",
    scopeKey: "vault",
    action: { action: "hand-off", commands: ["quokkactl"] },
  });
  add(w, "tidy-release", { type: "skill", stability: "decision" });
  add(w, "hidden-skill", { type: "skill", sensitive: true });
  add(w, "vault-skill", { type: "skill", scope: "project", scopeKey: "vault" });
  return w;
}

describe("the wave 3 export", () => {
  it("writes shared constraints with their rule, instead and last hit", () => {
    const w = world();
    w.withDb((db) =>
      recordConstraintEvent(db, {
        entryId: "no-netsh",
        kind: "blocked",
        sessionId: null,
        projectId: null,
      }),
    );
    const read = exported(w).read;
    const text = read("constraints.md");
    expect(text).toContain("### no-netsh");
    expect(text).toContain("- rule: hand-off; commands: netsh | reg add");
    expect(text).toContain("- instead: Ask for the port.");
    expect(text).toContain("- last hit: 2026-11-20T08:00:00.000Z");
    expect(text).toContain("### web-publish");
    expect(text).toContain("- rule: ask-first; commands: npm publish");
    expect(text).toContain("- last hit: never");
    expect(text).toContain("### house-english");
    expect(read("project-vault.md")).toContain("- rule: hand-off; commands: quokkactl");
  });

  it("writes each shared skill and its record", () => {
    const w = world();
    w.withDb((db) => {
      for (const outcome of ["success", "failed"] as const) {
        recordSkillOutcome(db, {
          entryId: "tidy-release",
          outcome,
          note: outcome === "failed" ? "the tag already existed" : "",
          sessionId: null,
          projectId: null,
          source: "owner",
        });
      }
      setSkillNote(db, "tidy-release", "check the tag first");
    });
    const read = exported(w).read;
    expect(read("skills/tidy-release/skill.md")).toContain("### tidy-release");
    expect(read("skills/tidy-release/skill.md")).toContain("Body of tidy-release.");
    const record = read("skills/tidy-release/record.md");
    expect(record).toContain("- origin: added by the owner");
    expect(record).toContain("- used: 2");
    expect(record).toContain("- last_used: 2026-11-20T08:00:00.000Z");
    expect(record).toContain("- outcomes: 1 succeeded, 1 failed (untried)");
    expect(record).toContain("- the tag already existed");
    expect(record).toContain("- owner: check the tag first");
  });

  it("keeps sensitive and project text out of shared files and folders", () => {
    const w = world();
    const out = exported(w);
    const shared = out.shared();
    for (const word of ["zebractl", "quokkactl", "Body of vault", "Body of hidden"]) {
      expect(shared, word).not.toContain(word);
    }
    expect(fs.readdirSync(path.join(out.dir, "skills"))).toEqual(["tidy-release"]);
    // A skill that stops being shareable leaves no copy behind.
    w.service.archiveEntry({ id: "tidy-release" });
    expect(fs.readdirSync(path.join(exported(w).dir, "skills"))).toEqual([]);
  });

  it("an edited constraints.md imports as a proposal only", () => {
    const w = world();
    const file = path.join(exported(w).dir, "constraints.md");
    fs.writeFileSync(
      file,
      fs.readFileSync(file, "utf8").replace("Body of no-netsh.", "Never run netsh here."),
    );
    const result = w.service.importMarkdown(file);
    expect(result.proposed).toHaveLength(1);
    expect(result.refused).toEqual([]);
    expect(w.service.getEntry({ cwd: w.shop, id: "no-netsh" }).entry.text).toBe(
      "Body of no-netsh.",
    );
  });
});
