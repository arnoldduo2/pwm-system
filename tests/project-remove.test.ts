import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

// brain project remove: the owner takes a whole project out of the store, with a backup first.

afterEach(cleanup);

const SHOP_TEXT = "billing service after running";
const QUOTE = "The quokka invoices are numbered per branch, never across branches.";

/** The shop with something in every table a project touches. No id holds the word "quokka". */
function busyShop(w: LearningWorld) {
  const made = w.service.ownerDecide({
    id: queuedId(w.propose(QUOTE, { session: "worker", triggers: ["invoice numbering"] })),
    action: "approve",
    entryId: "shop-numbering",
  });
  if (made.outcome !== "approved") throw new Error(JSON.stringify(made));
  const waiting = queuedId(
    w.propose("The quokka till prints two receipts.", { session: "worker" }),
  );
  const mark = w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp("marker"),
    entryId: "shop-pnpm",
    kind: "harmful",
    severity: 2,
    reason: "The quokka script used npm once.",
  });
  // A mark raised in the shop against an entry that is not the shop's.
  w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp("marker"),
    entryId: "house-english",
    kind: "helpful",
  });
  const record = w.service.saveSessionRecord({
    cwd: w.shop,
    hostSession: w.mcp("worker"),
    title: "Quokka invoices",
    achieved: ["Numbered the quokka invoices"],
    entries: ["shop-numbering"],
  }).record;
  const plan = path.join(w.shop, "plan.md");
  fs.writeFileSync(plan, "# Quokka plan\n\nNumber the invoices per branch.\n");
  const tracked = w.service.trackArtifact({ file: plan, cwd: w.shop, owner: true });
  const grant = w.service.createGrant({ role: "reviewer", name: "shop-checker", project: "shop" });
  w.service.getContext({ task: "invoice numbering", cwd: w.shop });
  // The depot has its own proposal, which must survive.
  const depotWaiting = queuedId(
    w.propose("Depot forklifts are charged overnight.", { cwd: w.depot, session: "depot" }),
  );
  return { waiting, mark, record, tracked, grant, depotWaiting };
}

function count(w: LearningWorld, sql: string, ...params: string[]): number {
  return w.withDb((db) => {
    const row = db.sqlite.prepare(sql).get(...params);
    return Number(row?.["n"] ?? 0);
  });
}

function backups(w: LearningWorld): string[] {
  return fs.readdirSync(w.storeDir).filter((f) => f.endsWith(".manual.bak"));
}

describe("removeProject", () => {
  it("takes out everything of the project and leaves the others alone", () => {
    const w = learningWorld();
    const shop = busyShop(w);
    expect(w.rawStore().toLowerCase()).toContain("quokka");

    const report = w.service.removeProject("shop");

    expect(report.projectId).toBe("shop");
    expect(report.entries).toEqual([
      "shop-deploy",
      "shop-ledger",
      "shop-numbering",
      "shop-pnpm",
      "shop-vat",
    ]);
    expect(report.blocked).toBeGreaterThanOrEqual(5);
    expect(report.proposals).toBeGreaterThanOrEqual(2);
    expect(report.marks).toBe(2);
    expect(report.sessions).toBeGreaterThanOrEqual(2);
    expect(report.sessionRecords).toBe(1);
    expect(report.artifacts).toBe(1);
    expect(report.grants).toEqual(["shop-checker"]);
    expect(report.keptEntries).toEqual([]);

    // Gone from every table and from every byte of the store.
    expect(w.service.listProjects().map((p) => p.id)).toEqual(["depot", "vault"]);
    expect(count(w, "SELECT COUNT(*) AS n FROM entry WHERE id LIKE 'shop-%'")).toBe(0);
    expect(count(w, "SELECT COUNT(*) AS n FROM entry_fts WHERE entry_id LIKE 'shop-%'")).toBe(0);
    expect(count(w, "SELECT COUNT(*) AS n FROM proposal WHERE project_id = 'shop'")).toBe(0);
    expect(count(w, "SELECT COUNT(*) AS n FROM session WHERE project_id = 'shop'")).toBe(0);
    expect(count(w, "SELECT COUNT(*) AS n FROM artifact")).toBe(0);
    expect(count(w, "SELECT COUNT(*) AS n FROM retrieval_trace WHERE project_id = 'shop'")).toBe(0);
    expect(count(w, "SELECT COUNT(*) AS n FROM tombstone WHERE category = 'project-removed'")).toBe(
      5,
    );
    // The backup made first still holds the project: it is the way back. It is set aside before
    // the live files are read byte by byte.
    expect(path.dirname(report.backup)).toBe(w.storeDir);
    expect(fs.readFileSync(report.backup).toString("latin1").toLowerCase()).toContain("quokka");
    fs.renameSync(report.backup, path.join(w.outside, "set-aside.bak"));
    expect(w.rawStore().toLowerCase()).not.toContain("quokka");
    expect(w.rawStore()).not.toContain(SHOP_TEXT);
    expect(fs.existsSync(path.join(w.storeDir, "artifacts", "shop"))).toBe(false);

    // The others are untouched, and the helpful mark on the instance entry is gone with the shop.
    expect(w.service.getEntry({ cwd: w.depot, id: "depot-pallets" }).entry.state).toBe("active");
    expect(w.service.getEntry({ cwd: w.depot, id: "house-english" }).entry.state).toBe("active");
    expect(
      count(w, "SELECT COUNT(*) AS n FROM proposal WHERE id = ?", String(shop.depotWaiting)),
    ).toBe(1);
    expect(count(w, "SELECT COUNT(*) AS n FROM feedback_event")).toBe(0);
    expect(count(w, "SELECT COUNT(*) AS n FROM audit_event WHERE kind = 'project.removed'")).toBe(
      1,
    );
  });

  it("blocks the removed wording from being learned again, in any project", () => {
    const w = learningWorld();
    busyShop(w);
    w.service.removeProject("shop");
    const again = w.propose(QUOTE, { cwd: w.depot, session: "depot-again" });
    expect(again.outcome).toBe("blocked");
  });

  it("a dry run reports the same and changes nothing", () => {
    const w = learningWorld();
    busyShop(w);
    const before = w.rawStore();
    const preview = w.service.previewRemoveProject("shop");
    expect(preview.entries).toHaveLength(5);
    expect(preview.artifacts).toBe(1);
    expect(w.service.listProjects().map((p) => p.id)).toContain("shop");
    expect(count(w, "SELECT COUNT(*) AS n FROM entry WHERE project_id = 'shop'")).toBe(5);
    expect(count(w, "SELECT COUNT(*) AS n FROM blocked_content")).toBe(0);
    expect(fs.existsSync(path.join(w.storeDir, "artifacts", "shop"))).toBe(true);
    expect(backups(w)).toEqual([]);
    expect(w.rawStore().toLowerCase()).toContain("quokka");
    expect(before.length).toBeGreaterThan(0);

    const removed = w.service.removeProject("shop");
    expect(removed).toEqual({ ...preview, backup: removed.backup });
  });

  it("refuses, changing nothing, when an entry outside points into the project", () => {
    const w = learningWorld();
    w.withDb((db) =>
      db.sqlite
        .prepare("UPDATE entry SET variant_of = 'shop-pnpm' WHERE id = 'depot-pallets'")
        .run(),
    );
    expect(() => w.service.removeProject("shop")).toThrow(/depot-pallets/);
    expect(w.service.listProjects().map((p) => p.id)).toContain("shop");
    expect(count(w, "SELECT COUNT(*) AS n FROM entry WHERE project_id = 'shop'")).toBe(4);
  });

  it("says when a project was already removed, instead of only not found", () => {
    const w = learningWorld();
    w.service.removeProject("depot");
    const made = backups(w);
    expect(() => w.service.previewRemoveProject("depot")).toThrow(/already removed on 2026-11-20/);
    expect(() => w.service.removeProject("depot")).toThrow(/already removed/);
    expect(backups(w)).toEqual(made);
  });

  it("refuses an unknown project without making a backup", () => {
    const w = learningWorld();
    expect(() => w.service.removeProject("nowhere")).toThrow(/not found/);
    expect(() => w.service.previewRemoveProject("nowhere")).toThrow(/not found/);
    expect(backups(w)).toEqual([]);
  });
});

describe("brain project remove", () => {
  function cli(w: LearningWorld, overrides: Partial<CliIo> = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const io: CliIo = {
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      readStdin: () => Promise.resolve("{}"),
      startMcp: () => Promise.resolve(),
      env: { PROJECT_BRAIN_HOME: w.storeDir },
      cwd: w.outside,
      moduleDir: tmpDir("pb-module-"),
      bundlePath: path.join(w.storeDir, "brain.mjs"),
      home: w.home,
      appData: w.home,
      confirm: () => Promise.resolve(false),
      interactive: false,
      now: w.clock,
      ...overrides,
    };
    return { io, out, err };
  }

  it("needs the owner at a terminal", async () => {
    const w = learningWorld();
    const c = cli(w);
    expect(await runCli(["project", "remove", "depot"], c.io)).toBe(1);
    expect(c.err.join("\n")).toMatch(/interactive terminal/);
    expect(w.service.listProjects().map((p) => p.id)).toContain("depot");
  });

  it("shows what goes and changes nothing without a yes", async () => {
    const w = learningWorld();
    const c = cli(w, { interactive: true });
    expect(await runCli(["project", "remove", "depot"], c.io)).toBe(1);
    expect(c.out.join("\n")).toMatch(/1 entry \(depot-pallets\)/);
    expect(c.err.join("\n")).toMatch(/Not confirmed/);
    expect(w.service.listProjects().map((p) => p.id)).toContain("depot");
    expect(backups(w)).toEqual([]);
  });

  it("removes the project on a yes", async () => {
    const w = learningWorld();
    const c = cli(w, { interactive: true, confirm: () => Promise.resolve(true) });
    expect(await runCli(["project", "remove", "depot"], c.io)).toBe(0);
    expect(w.service.listProjects().map((p) => p.id)).not.toContain("depot");
    expect(backups(w)).toHaveLength(1);
  });
});
