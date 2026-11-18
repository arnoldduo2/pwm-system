import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_LIMITS } from "../src/config/limits.js";
import { packHasContent } from "../src/domain/pack.js";
import { DATA_LABEL, renderPack } from "../src/render/pack-text.js";
import { AccessDeniedError, BrainDisabledError } from "../src/service/brain-service.js";
import { normalisePath } from "../src/storage/store.js";
import { cleanup, loadFixture, testBrain, tmpDir } from "./helpers.js";

afterEach(cleanup);

/** Two real folders registered as projects, one shared and one private, with a little knowledge. */
function twoProjects() {
  const brain = testBrain();
  const shop = tmpDir("pb-shop-");
  const diary = tmpDir("pb-diary-");
  brain.service.seed({
    version: 1,
    domains: ["web"],
    projects: [
      {
        id: "shop",
        name: "Shop Front",
        aliases: ["the shop app"],
        root: shop,
        domains: ["web"],
        purpose: "Online shop.",
      },
      { id: "diary", name: "Private Diary", root: diary, visibility: "private" },
    ],
    entries: [
      {
        id: "shop-deploy",
        scope: "project",
        scopeKey: "shop",
        type: "procedure",
        stability: "decision",
        triggers: ["deploy the shop", "release"],
        fact: "Deploy the shop with the release script.",
      },
      {
        id: "shop-no-fridays",
        scope: "project",
        scopeKey: "shop",
        type: "constraint",
        stability: "decision",
        critical: true,
        triggers: ["deploy the shop", "release"],
        fact: "Never deploy the shop on a Friday.",
      },
      {
        id: "shop-key",
        scope: "project",
        scopeKey: "shop",
        type: "fact",
        stability: "decision",
        sensitive: true,
        triggers: ["payment provider"],
        fact: "The payment provider account is in the owner's name.",
      },
      {
        id: "shop-cart-area",
        scope: "area",
        scopeKey: "shop:src/cart",
        type: "constraint",
        stability: "decision",
        triggers: ["cart totals"],
        fact: "Cart totals are computed in cents.",
      },
      {
        id: "diary-secret",
        scope: "project",
        scopeKey: "diary",
        type: "fact",
        stability: "decision",
        triggers: ["deploy the diary", "release"],
        fact: "The diary is never published.",
      },
      {
        id: "house-rule",
        scope: "instance",
        type: "constraint",
        stability: "decision",
        critical: true,
        triggers: ["release", "push"],
        fact: "Releases need the owner's go-ahead.",
      },
      {
        id: "web-rule",
        scope: "domain",
        scopeKey: "web",
        type: "procedure",
        stability: "decision",
        triggers: ["release"],
        fact: "Web projects run the link checker before a release.",
      },
    ],
  });
  return { ...brain, shop, diary };
}

describe("empty or missing store", () => {
  it("answers honestly without creating anything", () => {
    const brain = testBrain();
    const status = brain.service.status();
    expect(status).toMatchObject({
      enabled: true,
      stage: "read-path",
      knowledge: { projects: 0, entries: 0, artifacts: 0 },
    });
    expect(status.store).toMatchObject({ source: "flag", exists: false, schema: null });
    const pack = brain.service.getContext({ task: "add a migration", cwd: tmpDir() });
    expect(pack.resolution.matchClass).toBe("novel");
    expect(packHasContent(pack)).toBe(false);
    expect(pack.notice).toMatch(/no knowledge yet/);
    expect(brain.service.searchMemory({ query: "x", cwd: "." })).toEqual([]);
    expect(brain.service.findProject("anything")).toEqual([]);
    expect(fs.existsSync(brain.storeDir)).toBe(false);
  });

  it("refuses retrieval when the kill switch is on", () => {
    const brain = testBrain();
    const off = brain.with({ env: { PROJECT_BRAIN_DISABLED: "1" } });
    expect(off.status().enabled).toBe(false);
    expect(() => off.getContext({ task: "x", cwd: "." })).toThrow(BrainDisabledError);
    expect(() => off.searchMemory({ query: "x", cwd: "." })).toThrow(BrainDisabledError);
  });
});

describe("context across the scope ladder", () => {
  it("draws from the project, its domain and the instance, critical first", () => {
    const { service, shop } = twoProjects();
    const pack = service.getContext({ task: "release the shop", cwd: path.join(shop, "src") });
    expect(pack.projectCard).toMatchObject({ registered: true, id: "shop", name: "Shop Front" });
    expect(pack.resolution.matchClass).toBe("known");
    expect(pack.subjectKit.map((e) => e.id)).toEqual([
      "shop-no-fridays",
      "shop-deploy",
      "web-rule",
    ]);
    expect(pack.instanceCard.map((e) => e.id)).toEqual(["house-rule"]);
    expect(pack.subjectKit[0]?.why).toBe('matches "release"');
    expect(pack.resolution.estimatedTokens).toBeLessThanOrEqual(DEFAULT_LIMITS.maxTokens);
  });

  it("is the same for two sessions asking the same thing", () => {
    const { service, shop } = twoProjects();
    const a = service.getContext({ task: "release the shop", cwd: shop });
    const b = service.getContext({ task: "release the shop", cwd: shop });
    // Each resolution records a trace, which moves nothing a pack depends on.
    expect(a).toEqual(b);
  });

  it("gives a session outside any project the instance knowledge only", () => {
    const { service } = twoProjects();
    const pack = service.getContext({ task: "push a release", cwd: tmpDir() });
    expect(pack.projectCard.registered).toBe(false);
    expect([...pack.instanceCard, ...pack.subjectKit].map((e) => e.id)).toEqual(["house-rule"]);
  });

  it("never injects another project's knowledge, even when the words match exactly", () => {
    const { service, shop } = twoProjects();
    const pack = service.getContext({ task: "deploy the diary release", cwd: shop });
    expect(JSON.stringify(pack)).not.toContain("diary-secret");
    expect(JSON.stringify(pack)).not.toContain("never published");
  });

  it("leaves sensitive entries out of packs and search, but returns one when asked for by id", () => {
    const { service, shop } = twoProjects();
    const pack = service.getContext({ task: "which payment provider do we use", cwd: shop });
    expect(JSON.stringify(pack)).not.toContain("shop-key");
    expect(service.searchMemory({ query: "payment provider", cwd: shop })).toEqual([]);
    expect(service.getEntry({ id: "shop-key", cwd: shop }).entry.text).toMatch(/owner's name/);
  });

  it("applies an area entry only when the task or folder is in that area", () => {
    const { service, shop } = twoProjects();
    const ids = (cwd: string, area?: string) =>
      service.getContext({ task: "fix the cart totals", cwd, area }).subjectKit.map((e) => e.id);
    expect(ids(shop)).toEqual([]);
    expect(ids(shop, "src/cart")).toEqual(["shop-cart-area"]);
    expect(ids(path.join(shop, "src", "cart", "components"))).toEqual(["shop-cart-area"]);
    expect(ids(path.join(shop, "src", "checkout"))).toEqual([]);
  });

  it("flags a drifting fact that has gone unconfirmed, and never decays a decision", () => {
    const start = new Date("2026-01-01T00:00:00Z");
    let now = start;
    const brain = testBrain(() => now);
    const root = tmpDir();
    brain.service.seed({
      version: 1,
      projects: [{ id: "p", name: "P", root }],
      entries: [
        {
          id: "where",
          scope: "project",
          scopeKey: "p",
          type: "fact",
          stability: "drift",
          verify: "path exists",
          triggers: ["backup drive"],
          fact: "Backups go to the E: drive.",
        },
        {
          id: "stack",
          scope: "project",
          scopeKey: "p",
          type: "decision",
          stability: "decision",
          triggers: ["backup drive"],
          fact: "Backups are encrypted.",
        },
      ],
    });
    const fresh = brain.service.getContext({ task: "where is the backup drive", cwd: root });
    expect(fresh.subjectKit.find((e) => e.id === "where")).toMatchObject({
      stale: false,
      verify: "path exists",
    });

    now = new Date(start.getTime() + 100 * 86_400_000);
    const later = brain.service.getContext({ task: "where is the backup drive", cwd: root });
    expect(later.subjectKit.find((e) => e.id === "where")?.stale).toBe(true);
    expect(later.subjectKit.find((e) => e.id === "stack")?.stale).toBe(false);
    expect(renderPack(later)).toMatch(/may be out of date; check first: path exists/);
  });
});

describe("asking about another project", () => {
  it("resolves the project from plain words and returns only that project's knowledge", () => {
    const { service, diary, shop } = twoProjects();
    const pack = service.getContext({
      task: "how do I deploy the shop",
      cwd: diary,
      project: "the shop app",
    });
    expect(pack.denied).toBeNull();
    expect(pack.lookup).toMatchObject({ id: "shop", name: "Shop Front", private: false });
    expect(pack.lookup?.root).toBe(normalisePath(shop));
    expect(pack.subjectKit.map((e) => e.id)).toEqual(["shop-no-fridays", "shop-deploy"]);
    expect(pack.instanceCard).toEqual([]);
    expect(pack.projectCard.id).toBe("diary");
    expect(renderPack(pack)).toContain("Asked about another project: Shop Front");
  });

  it("points to a project the task names, without its knowledge, when not asked explicitly", () => {
    const { service } = twoProjects();
    const pack = service.getContext({
      task: "copy the checkout idea from the shop app",
      cwd: tmpDir(),
    });
    expect(pack.mentionedProjects).toEqual([
      expect.objectContaining({ id: "shop", name: "Shop Front", private: false }),
    ]);
    expect(pack.subjectKit).toEqual([]);
    expect(renderPack(pack)).toContain("Other projects this task names");
  });

  it("shows a private project by name only and refuses its knowledge to other projects", () => {
    const { service, shop, diary } = twoProjects();
    const denied = service.getContext({ task: "release", cwd: shop, project: "Private Diary" });
    expect(denied.denied).toBe("private-project");
    expect(denied.lookup).toEqual({
      id: "diary",
      name: "Private Diary",
      root: null,
      purpose: null,
      private: true,
    });
    expect(JSON.stringify(denied)).not.toContain("never published");

    expect(service.findProject("private diary")).toEqual([
      { id: "diary", name: "Private Diary", root: null, purpose: null, private: true },
    ]);
    expect(() => service.getEntry({ id: "diary-secret", cwd: shop })).toThrow(AccessDeniedError);
    expect(() => service.getRevisionHistory({ id: "diary-secret", cwd: shop })).toThrow(
      AccessDeniedError,
    );
    expect(() => service.searchMemory({ query: "release", cwd: shop, project: "diary" })).toThrow(
      AccessDeniedError,
    );
    expect(() => service.listArtifacts({ cwd: shop, project: "diary" })).toThrow(AccessDeniedError);

    // From inside the private project everything works.
    expect(service.getEntry({ id: "diary-secret", cwd: diary }).entry.text).toMatch(
      /never published/,
    );
    expect(
      service.getContext({ task: "release the diary", cwd: diary }).subjectKit.map((e) => e.id),
    ).toContain("diary-secret");
  });

  it("says so when no project matches", () => {
    const { service, shop } = twoProjects();
    const pack = service.getContext({ task: "x", cwd: shop, project: "the moon base" });
    expect(pack.denied).toBe("unknown-project");
    expect(pack.notice).toMatch(/No registered project matches/);
  });
});

describe("explicit lookups by id", () => {
  it("search is bounded and limited to what the session may read", () => {
    const { service, shop } = twoProjects();
    const hits = service.searchMemory({ query: "release deploy", cwd: shop });
    expect(hits.length).toBeLessThanOrEqual(8);
    expect(hits.map((h) => h.id).sort()).toEqual([
      "house-rule",
      "shop-deploy",
      "shop-no-fridays",
      "web-rule",
    ]);
  });

  it("explains superseded entries and unknown ids", () => {
    const brain = testBrain();
    brain.service.seed(loadFixture("seed.json"));
    const old = brain.service.getEntry({ id: "pwm-old-store", cwd: tmpDir() });
    expect(old.note).toMatch(/replaced by pwm-store-location/);
    expect(() => brain.service.getEntry({ id: "nope", cwd: "." })).toThrow(/not found/);
  });

  it("seeding twice adds nothing the second time", () => {
    const brain = testBrain();
    const first = brain.service.seed(loadFixture("seed.json"));
    const second = brain.service.seed(loadFixture("seed.json"));
    expect(first.entriesAdded).toBeGreaterThan(30);
    expect(second).toMatchObject({ entriesAdded: 0, entriesSkipped: first.entriesAdded });
    expect(brain.service.status().knowledge.projects).toBe(6);
  });
});

describe("what the model is shown", () => {
  it("wraps the pack as labelled data, with constraints marked and the class explained", () => {
    const { service, shop } = twoProjects();
    const text = renderPack(service.getContext({ task: "deploy the shop", cwd: shop }));
    expect(text.startsWith(DATA_LABEL)).toBe(true);
    expect(text).toContain("Match: known (the store knows this kind of task)");
    expect(text).toContain(
      "- constraint (critical) [project] Never deploy the shop on a Friday. (shop-no-fridays)",
    );
    expect(text.length).toBeLessThanOrEqual(DEFAULT_LIMITS.maxTokens * 4);
  });

  it("writes readable Markdown views, without sensitive text", () => {
    const { service, storeDir } = twoProjects();
    const result = service.exportMarkdown();
    const shopFile = result.files.find((f) => f.endsWith("project-shop.md")) ?? "";
    const text = fs.readFileSync(shopFile, "utf8");
    expect(text).toContain("### shop-deploy");
    expect(text).toContain("Never deploy the shop on a Friday.");
    expect(text).toContain("_Sensitive: not exported._");
    expect(text).not.toContain("owner's name");
    expect(result.files.every((f) => f.startsWith(path.join(storeDir, "export")))).toBe(true);
  });
});
