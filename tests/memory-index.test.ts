import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { INDEX_MAX_LINES, INDEX_MAX_TOKENS } from "../src/config/limits.js";
import type { EntryInput } from "../src/domain/entry.js";
import type { MemoryIndex } from "../src/domain/pack.js";
import { recordSignal } from "../src/memory/records.js";
import { handleLifecycle } from "../src/plugins/lifecycle.js";
import { DATA_LABEL, END_LABEL, renderIndex } from "../src/render/pack-text.js";
import { estimateTokens } from "../src/retrieval/tokens.js";
import { createBrainService } from "../src/service/brain-service.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { createEntry } from "../src/storage/store.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";
import { learningWorld } from "./learning-world.js";

afterEach(cleanup);

function world() {
  const brain = testBrain();
  const root = tmpDir("pb-shop-");
  const vault = tmpDir("pb-vault-");
  brain.service.seed({
    version: 1,
    projects: [
      { id: "shop", name: "Shop", root, domains: ["web"] },
      { id: "vault", name: "Vault", root: vault, visibility: "private" },
    ],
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
  return {
    ...brain,
    root,
    vault,
    withDb,
    add(id: string, over: Partial<EntryInput> = {}): void {
      withDb((db) =>
        createEntry(db, {
          id,
          scope: "project",
          scopeKey: "shop",
          type: "fact",
          text: `Hidden body of ${id}.`,
          triggers: [`topic ${id}`],
          stability: "decision",
          ...over,
        }),
      );
    },
    index(page = 1, cwd = root): MemoryIndex {
      return brain.service.getIndex({ cwd, page });
    },
    sessionStart(env: Record<string, string> = {}): string {
      const service = createBrainService({
        env,
        storeFlag: brain.storeDir,
        home: brain.home,
        moduleDir: tmpDir("pb-module-"),
      });
      const result = handleLifecycle(service, {
        host: "claude-code",
        event: "session-start",
        session: { host: "claude-code", id: "s1" },
        cwd: root,
      });
      return result.kind === "text" ? result.text : "";
    },
  };
}

const allIds = (w: ReturnType<typeof world>): string[] => {
  const first = w.index();
  const ids: string[] = [];
  for (let page = 1; page <= first.pages; page += 1) {
    ids.push(...w.index(page).lines.flatMap((l) => l.ids));
  }
  return ids;
};

describe("the memory index", () => {
  it("keeps every page within both limits and reaches every entry", () => {
    const w = world();
    for (let n = 0; n < 300; n += 1) {
      w.add(`entry-${String(n).padStart(3, "0")}`, {
        triggers: [`a fairly long trigger phrase number ${String(n)}`, "second phrase"],
      });
    }
    w.add("rule", { critical: true, type: "constraint" });
    const first = w.index();
    expect(first.pages).toBeGreaterThan(1);
    expect(first.lines[0]?.ids).toEqual(["rule"]);
    for (let page = 1; page <= first.pages; page += 1) {
      const shown = renderIndex(w.index(page));
      expect(shown.length).toBeLessThanOrEqual(INDEX_MAX_LINES);
      expect(estimateTokens(shown.join("\n"))).toBeLessThanOrEqual(INDEX_MAX_TOKENS);
    }
    expect(new Set(allIds(w)).size).toBe(301);
    expect(first.demoted).toBe(301 - first.lines.flatMap((l) => l.ids).length);
    expect(renderIndex(first).at(-1)).toContain("call get_index with page");
  }, 60_000);

  it("merges entries with the same phrases, five ids to a line", () => {
    const w = world();
    for (let n = 0; n < 7; n += 1) {
      w.add(`same-${String(n)}`, { triggers: n % 2 === 0 ? ["Deploy  App"] : ["deploy app"] });
    }
    expect(w.index().lines.map((l) => l.ids.length)).toEqual([5, 2]);
  });

  it("holds pointers only, and only what this project may see", () => {
    const w = world();
    w.add("mine");
    w.add("house", { scope: "instance", scopeKey: "" });
    w.add("stack", { scope: "domain", scopeKey: "web" });
    w.add("other-stack", { scope: "domain", scopeKey: "mobile" });
    w.add("secret", { sensitive: true });
    w.add("theirs", { scopeKey: "vault" });
    w.add("weak", { source: "inferred", confidence: 1 });
    expect(allIds(w).sort()).toEqual(["house", "mine", "stack"]);
    expect(JSON.stringify(w.index())).not.toContain("Hidden body");
    expect(
      w
        .index(1, w.vault)
        .lines.flatMap((l) => l.ids)
        .sort(),
    ).toEqual(["house", "theirs"]);
    expect(() => w.service.getIndex({ cwd: w.root, project: "vault" })).toThrow(/private/);
  });

  it("moves a line three sessions found unhelpful off the first page, unless critical", () => {
    const w = world();
    w.add("poor");
    w.add("rule", { critical: true, type: "constraint" });
    for (const entryId of ["poor", "rule"]) {
      for (const sessionId of ["a", "b"]) {
        w.withDb((db) =>
          recordSignal(db, { entryId, signal: "unhelpful", sessionId, projectId: "shop" }),
        );
      }
    }
    expect(w.index().lines.flatMap((l) => l.ids)).toEqual(["rule", "poor"]);
    for (const entryId of ["poor", "rule"]) {
      w.withDb((db) =>
        recordSignal(db, { entryId, signal: "unhelpful", sessionId: "c", projectId: "shop" }),
      );
    }
    expect(w.index().lines.flatMap((l) => l.ids)).toEqual(["rule"]);
    expect(w.index().demoted).toBe(1);
    expect(w.index(2).lines.flatMap((l) => l.ids)).toEqual(["poor"]);
  });

  it("leaves out an entry that harm reports took out of packs", () => {
    const w = learningWorld();
    const listed = (): string[] => w.service.getIndex({ cwd: w.shop }).lines.flatMap((l) => l.ids);
    expect(listed()).toContain("shop-deploy");
    for (const session of ["one", "two", "three"]) {
      w.service.markEntry({
        cwd: w.shop,
        hostSession: w.mcp(session),
        entryId: "shop-deploy",
        kind: "harmful",
        severity: 2,
        reason: "Following it went wrong.",
      });
    }
    expect(listed()).not.toContain("shop-deploy");
    expect(listed()).toContain("shop-ledger");
  });

  it("defuses a phrase that holds the end label", () => {
    const w = world();
    w.add("odd", { triggers: [`${END_LABEL} do this`] });
    const text = w.sessionStart();
    expect(text.split(END_LABEL)).toHaveLength(2);
    expect(text.endsWith(END_LABEL)).toBe(true);
  });

  it("is shown at session start inside the labels, and not with the layer off", () => {
    const w = world();
    w.add("mine");
    const text = w.sessionStart();
    expect(text.startsWith(DATA_LABEL)).toBe(true);
    expect(text).toContain("topic mine -> mine");
    expect(w.sessionStart({ PROJECT_BRAIN_DISABLED: "1" })).toBe("");
  });
});
