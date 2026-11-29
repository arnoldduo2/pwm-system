import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listMemoryFiles, refreshMemoryFiles } from "../src/artifacts/memory-files.js";
import { renderPack } from "../src/render/pack-text.js";
import { exportMarkdown } from "../src/storage/export.js";
import { getProject } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// A memory file whose document is kept as a pointer only (the secret check refused it) gets no
// summary: none is stored, none is served, and one stored earlier is blanked at the next refresh
// even when the file has not changed. All values are fake.

afterEach(cleanup);

const TASKS_PATH = ".claude/project-journal/tasks.json";
const LOG_PATH = ".claude/project-journal/execution-log.md";
const QUESTION = "what is the current project status?";

const CLEAN_TASKS = JSON.stringify({ tasks: [{ id: "CleanId1", status: "in-progress" }] });
const CLEAN_LOG = "# Log\n\n## 2026-11-21 09:00 CleanHeading\n\nNothing odd.\n";

// The line that fails the check is elsewhere in the file; the summary line itself looks harmless.
const SECRET_TASKS = JSON.stringify(
  {
    tasks: [
      { id: "FAKEidzebra", status: "in-progress" },
      { id: "B", note: "password: FAKEnotezebra", status: "done" },
    ],
  },
  null,
  2,
);
const SECRET_LOG = [
  "# Log",
  "",
  "## 2026-11-22 09:30 FAKEheadingzebra",
  "",
  "password: FAKElogzebra",
  "",
].join("\n");

function put(w: LearningWorld, rel: string, text: string): string {
  const file = path.join(w.shop, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function refresh(w: LearningWorld) {
  w.withDb((db) => {
    const shop = getProject(db, "shop");
    if (shop === null) throw new Error("no shop");
    refreshMemoryFiles(db, w.storeDir, shop);
  });
}

const stored = (w: LearningWorld): Record<string, string> =>
  w.withDb((db) =>
    Object.fromEntries(
      db.sqlite
        .prepare("SELECT path, summary FROM memory_file WHERE project_id = 'shop'")
        .all()
        .map((r) => [String(r["path"]), String(r["summary"])]),
    ),
  );

/** What an earlier build left behind: a summary on a row whose file has not changed since. */
function plantSummaries(w: LearningWorld) {
  w.withDb((db) => {
    const set = db.sqlite.prepare("UPDATE memory_file SET summary = ? WHERE path = ?");
    set.run("1 of 2 open, 1 in progress (FAKEidzebra)", TASKS_PATH);
    set.run("latest entry: 2026-11-22 09:30 FAKEheadingzebra", LOG_PATH);
  });
}

/** Everything that can carry a memory file's summary to a reader. */
function served(w: LearningWorld): string {
  const pack = w.service.getContext({ task: QUESTION, cwd: w.shop });
  const about = w.service.getContext({ task: "read the execution log and tasks", cwd: w.shop });
  const exported = w.withDb((db) => {
    const result = exportMarkdown(db, w.storeDir);
    return JSON.stringify(result) + readTree(path.join(w.storeDir, "export"));
  });
  return [
    JSON.stringify([pack, about]),
    renderPack(pack),
    renderPack(about),
    JSON.stringify(w.service.listMemoryFiles("shop")),
    JSON.stringify(w.withDb((db) => listMemoryFiles(db, "shop"))),
    JSON.stringify(w.service.listArtifacts({ cwd: w.shop })),
    JSON.stringify(w.service.listSessions({ cwd: w.shop })),
    exported,
  ].join("\n");
}

function readTree(dir: string): string {
  if (!fs.existsSync(dir)) return "";
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((e) =>
      e.isDirectory()
        ? readTree(path.join(dir, e.name))
        : fs.readFileSync(path.join(dir, e.name), "utf8"),
    )
    .join("\n");
}

function secretWorld() {
  const w = learningWorld();
  put(w, TASKS_PATH, SECRET_TASKS);
  put(w, LOG_PATH, SECRET_LOG);
  refresh(w);
  expect(w.service.listArtifacts({ cwd: w.shop }).map((a) => a.status)).toEqual([
    "pointer-only",
    "pointer-only",
  ]);
  return w;
}

describe("a pointer-only memory file has no summary", () => {
  it("stores none and serves none, while the position still counts the task list", () => {
    const w = secretWorld();
    expect(stored(w)).toEqual({ [TASKS_PATH]: "", [LOG_PATH]: "" });
    expect(served(w)).not.toMatch(/zebra/i);
    expect(w.rawStore()).not.toMatch(/zebra/i);
    const pack = w.service.getContext({ task: QUESTION, cwd: w.shop });
    expect(pack.artifacts.length).toBeGreaterThan(0);
    expect(pack.position?.text).toBe("2 items with a status: 1 done, 1 in progress");
  });

  it("does not serve one stored earlier, before any refresh", () => {
    const w = secretWorld();
    plantSummaries(w);
    expect(served(w)).not.toMatch(/zebra/i);
  });

  it("blanks one stored earlier at the next refresh, though the file has not changed", () => {
    const w = secretWorld();
    plantSummaries(w);
    refresh(w);
    expect(stored(w)).toEqual({ [TASKS_PATH]: "", [LOG_PATH]: "" });
  });

  it("blanks it when the project folder is gone", () => {
    const w = secretWorld();
    plantSummaries(w);
    fs.rmSync(w.shop, { recursive: true, force: true });
    refresh(w);
    expect(stored(w)).toEqual({ [TASKS_PATH]: "", [LOG_PATH]: "" });
  });

  it("blanks it when the file has since been deleted", () => {
    const w = secretWorld();
    fs.rmSync(path.join(w.shop, ...LOG_PATH.split("/")));
    refresh(w);
    plantSummaries(w);
    w.service.scanArtifacts();
    expect(served(w)).not.toMatch(/zebra/i);
    refresh(w);
    expect(stored(w)[LOG_PATH]).toBe("");
  });

  it("does so too when an earlier clean copy leaves the document archived", () => {
    const w = learningWorld();
    put(w, LOG_PATH, CLEAN_LOG);
    refresh(w);
    const file = put(w, LOG_PATH, SECRET_LOG);
    refresh(w);
    fs.rmSync(file);
    refresh(w);
    expect(w.service.listArtifacts({ cwd: w.shop }).map((a) => a.status)).toEqual(["archived"]);
    w.withDb((db) => {
      db.sqlite
        .prepare("UPDATE memory_file SET summary = ? WHERE path = ?")
        .run("latest entry: FAKEheadingzebra", LOG_PATH);
    });
    expect(served(w)).not.toMatch(/zebra/i);
    refresh(w);
    expect(stored(w)[LOG_PATH]).toBe("");
  });

  it("drops the summary when a clean file turns secret, and gives one again when it is clean", () => {
    const w = learningWorld();
    put(w, TASKS_PATH, CLEAN_TASKS);
    put(w, LOG_PATH, CLEAN_LOG);
    refresh(w);
    const first = stored(w);
    expect(first[TASKS_PATH]).toContain("CleanId1");
    expect(first[LOG_PATH]).toContain("CleanHeading");
    put(w, LOG_PATH, SECRET_LOG);
    refresh(w);
    expect(stored(w)).toEqual({ ...first, [LOG_PATH]: "" });
    expect(served(w)).not.toMatch(/zebra/i);
    put(w, LOG_PATH, `${CLEAN_LOG}\nOne more line.\n`);
    refresh(w);
    expect(stored(w)).toEqual(first);
  });

  it("leaves a clean file's summary alone, stored and served, also once it is deleted", () => {
    const w = learningWorld();
    put(w, TASKS_PATH, CLEAN_TASKS);
    put(w, LOG_PATH, CLEAN_LOG);
    refresh(w);
    const first = stored(w);
    refresh(w);
    expect(stored(w)).toEqual(first);
    expect(served(w)).toContain("CleanHeading");
    expect(served(w)).toContain("CleanId1");
    fs.rmSync(path.join(w.shop, ...LOG_PATH.split("/")));
    refresh(w);
    expect(stored(w)).toEqual(first);
  });
});
