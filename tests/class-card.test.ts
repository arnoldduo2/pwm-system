import { afterEach, describe, expect, it } from "vitest";
import { CARD_MAX_TOKENS } from "../src/config/limits.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { renderClassCard } from "../src/render/pack-text.js";
import { roleWords } from "../src/retrieval/roles.js";
import { estimateTokens } from "../src/retrieval/tokens.js";
import { createEntry } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// A new agent gets a short card of its project, and a role brings its own few entries.

afterEach(cleanup);

function add(w: LearningWorld, id: string, extra: Partial<Parameters<typeof createEntry>[1]> = {}) {
  w.withDb((db) =>
    createEntry(db, {
      id,
      type: "constraint",
      scope: "project",
      scopeKey: "shop",
      text: `Rule ${id} applies to this repository.`,
      triggers: [`${id} trigger`],
      stability: "decision",
      ...extra,
    }),
  );
}

const card = (w: LearningWorld, cwd = w.shop) => {
  const found = w.service.classCard({ cwd });
  if (found === null) throw new Error("no card");
  return found;
};

describe("the class card", () => {
  it("holds purpose, stack, locations, decisions and constraints, critical first", () => {
    const w = learningWorld();
    add(w, "shop-where", {
      type: "fact",
      text: "Migrations are in db/migrations.",
      verify: "path-exists: db/migrations",
    });
    const found = card(w);
    expect(found.project).toBe("Shop");
    expect(found.stack).toEqual(["retail"]);
    expect(found.locations.join("\n")).toContain("db/migrations");
    expect(found.decisions.map((d) => d.id)).toContain("shop-ledger");
    expect(found.constraints[0]).toMatchObject({ id: "shop-vat", critical: true });
    w.service.setProjectStack({ projectId: "shop", items: ["TypeScript 6", "SQLite"] });
    expect(card(w).stack).toEqual(["SQLite", "TypeScript 6"]);
  });

  it("caps the lists and the size, and names every critical constraint", () => {
    const w = learningWorld();
    for (let n = 0; n < 12; n += 1) {
      add(w, `shop-crit-${String(n)}`, {
        critical: true,
        text: `Critical rule number ${String(n)}: ${"never skip the long check ".repeat(8)}.`,
      });
      add(w, `shop-choice-${String(n)}`, { type: "decision" });
    }
    const found = card(w);
    expect(found.decisions.length).toBeLessThanOrEqual(8);
    expect(found.constraints.length).toBeLessThanOrEqual(8);
    expect(estimateTokens(renderClassCard(found).join("\n"))).toBeLessThanOrEqual(CARD_MAX_TOKENS);
    const named = [...found.constraints.map((c) => c.id), ...found.omittedCritical];
    for (let n = 0; n < 12; n += 1) expect(named).toContain(`shop-crit-${String(n)}`);
    expect(named).toContain("shop-vat");
    expect(found.omitted).toBeGreaterThan(0);
  });

  it("leaves out what is sensitive or another project's, and a private one stays inside", () => {
    const w = learningWorld();
    add(w, "shop-secretive", { sensitive: true, text: "Keep quiet about walrus." });
    const text = JSON.stringify(card(w));
    expect(text).not.toContain("walrus");
    expect(text).not.toContain("depot");
    expect(() => w.service.classCard({ cwd: w.shop, project: "vault" })).toThrow();
    expect(w.service.classCard({ cwd: w.vault, project: "vault" })?.project).toBe("Vault");
    expect(w.service.classCard({ cwd: w.outside })).toBeNull();
  });
});

describe("a role", () => {
  const kit = (w: LearningWorld, role?: string) =>
    w.service.getContext({ task: "deploy billing", cwd: w.shop, role });

  it("adds its own entries after the matches and nothing unrelated", () => {
    const w = learningWorld();
    add(w, "shop-arch", {
      type: "fact",
      triggers: ["billing schema"],
      text: "The schema is flat.",
    });
    add(w, "shop-ux", { type: "fact", triggers: ["billing style"], text: "Totals are bold." });
    const plain = kit(w);
    const ids = (role?: string) => kit(w, role).subjectKit.map((e) => e.id);
    expect(ids("architect")).toContain("shop-arch");
    expect(ids("architect")).not.toContain("shop-ux");
    expect(ids("ux")).toContain("shop-ux");
    expect(ids("ux")).not.toContain("shop-arch");
    for (const id of plain.subjectKit.map((e) => e.id)) expect(ids("ux")).toContain(id);
    const added = kit(w, "ux").subjectKit.find((e) => e.id === "shop-ux");
    expect(added?.why).toBe("for the role ux");
    expect(kit(w, "ux").resolution.matchClass).toBe(plain.resolution.matchClass);
  });

  it("changes nothing when it is absent or unknown", () => {
    const w = learningWorld();
    add(w, "shop-ux", { type: "fact", triggers: ["billing style"], text: "Totals are bold." });
    const shape = (role?: string) => {
      const pack = kit(w, role);
      return [pack.subjectKit, pack.instanceCard, pack.resolution.matchClass];
    };
    expect(shape("astronaut")).toEqual(shape());
    expect(roleWords(undefined)).toEqual([]);
    expect(roleWords("astronaut")).toEqual([]);
    expect(roleWords(" Architect ")).toContain("schema");
  });
});

describe("at the start", () => {
  const start = (w: LearningWorld, event: string, cwd = w.shop) =>
    createClaudeCodeAdapter(w.service, cwd).handle(
      event,
      JSON.stringify({ session_id: "s", cwd, agent_id: "a", agent_type: "Explore" }),
    );

  it("a session is given the card before the index", () => {
    const w = learningWorld();
    const out = start(w, "session-start");
    expect(out).toContain("Project card: Shop");
    expect(out.indexOf("Project card: Shop")).toBeLessThan(out.indexOf("Index ("));
  });

  it("a sub-agent is given the card and told to ask for its task and role", () => {
    const w = learningWorld();
    const out = JSON.parse(start(w, "subagent-start")) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(out.hookSpecificOutput.hookEventName).toBe("SubagentStart");
    expect(out.hookSpecificOutput.additionalContext).toContain("Project card: Shop");
    expect(out.hookSpecificOutput.additionalContext).toContain(
      "call get_context with your task and role",
    );
    expect(start(w, "subagent-start", w.outside)).toBe("");
  });

  it("says nothing with the kill switch", () => {
    const w = learningWorld();
    const off = { ...w, service: w.with({ env: { PROJECT_BRAIN_DISABLED: "1" } }) };
    expect(start(off, "subagent-start")).toBe("");
  });
});
