import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { refreshMemoryFiles, setMemoryOverride } from "../src/artifacts/memory-files.js";
import { countTaskStatuses, MAX_TASK_BYTES } from "../src/artifacts/position.js";
import { DATA_LABEL, END_LABEL, renderPack } from "../src/render/pack-text.js";
import { estimateTokens } from "../src/retrieval/tokens.js";
import { getProject } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// Owner decision 2026-11-29: a status or progress question always gets the project's position,
// which holds only task counts and fixed status words from tasks.json. No text from any file.

afterEach(cleanup);

const QUESTION = "what is the current project status?";
const TASKS_PATH = ".claude/project-journal/tasks.json";
const LOG_PATH = ".claude/project-journal/execution-log.md";
const NOT_COUNTED = "the task list could not be counted";
const NONE_FOUND = "no task list with statuses was found";

const TASKS = {
  tasks: [
    { id: "P4.3", title: "FAKEtitleZebra", status: "in-progress" },
    { id: "P4.4", status: "not-started" },
    { id: "P5.1", status: "in_progress" },
    { id: "P5.2", status: "Blocked" },
    { id: "P5.3", status: "FAKEstatusZebra" },
    { id: "P1.1", status: "done", note: "FAKEnoteZebra" },
    { id: "P1.2", status: "completed" },
    { id: "P1.3", status: "cancelled" },
  ],
};
const COUNTED =
  "8 items with a status: 2 done, 2 in progress, 1 blocked, 1 not started, 1 cancelled, 1 other";

const LOG = [
  "# Execution log",
  "",
  "## 2026-11-22 09:30 FAKEheadingZebra",
  "",
  "FAKEbodyZebra is open.",
  "",
].join("\n");

function put(root: string, rel: string, text: string): string {
  const file = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function journal(root: string, tasks: unknown = TASKS, log = LOG) {
  put(root, LOG_PATH, log);
  put(root, TASKS_PATH, typeof tasks === "string" ? tasks : JSON.stringify(tasks, null, 2));
}

function refresh(w: LearningWorld, id = "shop") {
  w.withDb((db) => {
    const project = getProject(db, id);
    if (project === null) throw new Error(`no ${id}`);
    refreshMemoryFiles(db, w.storeDir, project);
  });
}

function world(tasks: unknown = TASKS, log = LOG) {
  const w = learningWorld();
  journal(w.shop, tasks, log);
  refresh(w);
  return w;
}

const ask = (w: LearningWorld, task = QUESTION) => w.service.getContext({ task, cwd: w.shop });

/** The position block of the injected text: its heading and the lines under it. */
function block(text: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.startsWith("Project position"));
  if (start < 0) return "";
  let end = start + 1;
  while (end < lines.length && (lines[end] ?? "").startsWith("- ")) end += 1;
  return lines.slice(start, end).join("\n");
}

describe("a status question gets the project's task counts", () => {
  it.each([
    QUESTION,
    "tell me the progress so far",
    "where are we?",
    "what is still pending?",
    "how far is the project?",
    "which tasks are in progress?",
  ])("for: %s", (task) => {
    const pack = ask(world(), task);
    expect(pack.position?.text).toBe(COUNTED);
    expect(pack.resolution.estimatedTokens).toBeLessThanOrEqual(1500);
  });

  it("labels it as data, with its source and change time, and points at the logs", () => {
    const w = world();
    const stamp = new Date("2026-11-22T09:31:00Z");
    fs.utimesSync(path.join(w.shop, ...TASKS_PATH.split("/")), stamp, stamp);
    refresh(w);
    const pack = ask(w);
    const text = renderPack(pack);
    expect(text.startsWith(DATA_LABEL)).toBe(true);
    expect(text.endsWith(END_LABEL)).toBe(true);
    expect(block(text)).toContain("not verified");
    expect(block(text)).toContain("tasks.json");
    expect(block(text)).toContain(COUNTED);
    expect(block(text)).toContain(String(pack.position?.artifactId));
    expect(block(text)).toContain("changed 2026-11-22 09:31 UTC");
    expect(block(text)).toContain("read the project's logs");
    expect(estimateTokens(text)).toBeLessThanOrEqual(1500);
  });

  it("carries no string from any file", () => {
    const pack = ask(world());
    for (const shown of [JSON.stringify(pack.position), block(renderPack(pack))]) {
      expect(shown).not.toContain("Zebra");
      expect(shown).not.toContain("P4.3");
      expect(shown).not.toContain("P5");
      expect(shown).not.toContain("execution-log");
    }
    expect(Object.keys(pack.position ?? {}).sort()).toEqual(["artifactId", "changedAt", "text"]);
  });

  it("counts a task list that is kept as a pointer only, and shows none of it", () => {
    const secrets = {
      "FAKEkey DB_PASS=FAKEkeyzebra": { status: "done" },
      tasks: [
        { id: "DB_PASS=FAKEidzebra", status: "done" },
        { id: "A", title: "password: FAKEtitlezebra", status: "in-progress" },
        { id: "B", note: "PASS: (admin FAKEnotezebra", status: "PASS: (note FAKEstatuszebra" },
        { id: "C", status: "AKIAFAKEFAKEFAKEFAKE" },
      ],
    };
    const log = "# Log\n\n## 2026-11-22 password: FAKEheadzebra\n\npassword: FAKElogzebra\n";
    const w = world(secrets, log);
    const artifacts = w.service.listArtifacts({ cwd: w.shop });
    expect(artifacts.map((a) => a.status)).toEqual(["pointer-only", "pointer-only"]);
    const pack = ask(w);
    expect(pack.position?.text).toBe("5 items with a status: 2 done, 1 in progress, 2 other");
    for (const shown of [JSON.stringify(pack.position), block(renderPack(pack))]) {
      expect(shown).not.toMatch(/zebra/i);
      expect(shown).not.toContain("AKIAFAKE");
      expect(shown).not.toContain("PASS");
    }
    for (const a of artifacts) {
      expect(w.service.getArtifact({ id: a.id, cwd: w.shop }).text).toBe("");
    }
    expect(w.rawStore()).not.toContain("FAKElogzebra");
    expect(w.rawStore()).not.toContain("FAKEnotezebra");
  });

  it("reads the file as it is now, not as it was at the last refresh", () => {
    const w = world();
    journal(w.shop, { tasks: [{ id: "P9", status: "in-progress" }] });
    expect(ask(w).position?.text).toBe("1 item with a status: 1 in progress");
  });

  it("is not given for a piece of work or another kind of question", () => {
    const w = world();
    for (const task of ["fix the status bar colour", "what are the project rules?"]) {
      expect(ask(w, task).position ?? null).toBeNull();
    }
  });

  it("says so when the task list cannot be parsed, and quotes none of it", () => {
    const w = world('[{"status": "done", "id": "FAKEbrokenzebra"');
    const pack = ask(w);
    expect(pack.position?.text).toBe(NOT_COUNTED);
    expect(renderPack(pack)).toContain(NOT_COUNTED);
    expect(JSON.stringify(pack.position)).not.toMatch(/zebra/i);
  });

  it("still answers when there is a log and no task list", () => {
    const w = learningWorld();
    put(w.shop, LOG_PATH, LOG);
    refresh(w);
    const pack = ask(w);
    expect(pack.position).toEqual({ artifactId: null, changedAt: null, text: NONE_FOUND });
    expect(block(renderPack(pack))).toContain("read the project's logs");
    expect(JSON.stringify(pack.position)).not.toMatch(/zebra/i);
  });

  it("takes the journal's list first, and never counts a file with another name", () => {
    const w = world();
    put(w.shop, "docs/other-tasks.json", JSON.stringify([{ status: "done" }]));
    put(w.shop, "tasks.json", JSON.stringify([{ status: "blocked" }]));
    refresh(w);
    expect(ask(w).position?.text).toBe(COUNTED);
    fs.rmSync(path.join(w.shop, ...TASKS_PATH.split("/")));
    expect(ask(w).position?.text).toBe("1 item with a status: 1 blocked");
  });

  it("leaves out a file the owner excluded and a file that is gone", () => {
    const w = world();
    w.withDb((db) => {
      const shop = getProject(db, "shop");
      if (shop === null) throw new Error("no shop");
      setMemoryOverride(db, shop, path.join(w.shop, ...TASKS_PATH.split("/")), "exclude");
    });
    expect(ask(w).position?.text).toBe(NONE_FOUND);
    fs.rmSync(path.join(w.shop, ...LOG_PATH.split("/")));
    expect(ask(w).position ?? null).toBeNull();
  });
});

describe("counting a hostile task list", () => {
  it("counts prototype-named keys and statuses as data", () => {
    const raw = `{
      "__proto__": {"status": "done"},
      "constructor": {"status": "__proto__"},
      "prototype": [{"status": "constructor"}, {"status": "toString"}, {"status": "hasOwnProperty"}]
    }`;
    expect(countTaskStatuses(raw)).toEqual({ done: 1, other: 4 });
    expect(({} as Record<string, unknown>)["status"]).toBeUndefined();
  });

  it("counts a status that is not a word as other", () => {
    const raw = JSON.stringify(
      [1, null, true, ["done"], { status: "done" }, "x".repeat(50_000)].map((status) => ({
        status,
      })),
    );
    expect(countTaskStatuses(raw)).toEqual({ other: 6 });
  });

  it("knows only the listed words", () => {
    const raw = JSON.stringify(
      ["DONE", " Closed ", "to-do", "ON_HOLD", "wip", "wont do", "done!", "nearly done"].map(
        (status) => ({ status }),
      ),
    );
    expect(countTaskStatuses(raw)).toEqual({
      done: 2,
      "not started": 1,
      blocked: 1,
      "in progress": 1,
      cancelled: 1,
      other: 2,
    });
  });

  it.each([
    ["not JSON", "status: done"],
    ["cut short", '[{"status": "done"'],
    ["empty", ""],
    ["nested far past the depth limit", `${"[".repeat(100_000)}${"]".repeat(100_000)}`],
    ["nested too deep but valid", `${'{"a":'.repeat(40)}{"status":"done"}${"}".repeat(40)}`],
    ["too many values", `[${"0,".repeat(150_000)}0]`],
    ["too long", JSON.stringify([{ status: "done", note: "x".repeat(MAX_TASK_BYTES) }])],
  ])("gives nothing, without throwing: %s", (_name, raw) => {
    expect(countTaskStatuses(raw)).toBeNull();
  });

  it("gives an empty count for JSON without statuses, and reads past a byte order mark", () => {
    for (const raw of ["null", "0", '"done"', "[]", '{"a":{"b":1}}']) {
      expect(countTaskStatuses(raw)).toEqual({});
    }
    expect(countTaskStatuses('﻿[{"status":"done"}]')).toEqual({ done: 1 });
  });

  it.each([
    ["huge", JSON.stringify([{ status: "done", note: "x".repeat(MAX_TASK_BYTES + 10) }])],
    ["deeply nested", `${"[".repeat(200_000)}${"]".repeat(200_000)}`],
    ["not text", "\0\0\0\u0001"],
  ])("answers with the fixed words for a file that is %s", (_name, raw) => {
    const w = world();
    put(w.shop, TASKS_PATH, raw);
    const pack = ask(w);
    expect(pack.position?.text).toBe(NOT_COUNTED);
    expect(pack.resolution.estimatedTokens).toBeLessThanOrEqual(1500);
  });
});

describe("the position and other projects", () => {
  const one = [{ status: "blocked" }];
  const COUNT = "1 item with a status: 1 blocked";

  it("never shows another project's position automatically, and a private one never outside", () => {
    const w = learningWorld();
    journal(w.vault, one);
    refresh(w, "vault");
    expect(ask(w).position ?? null).toBeNull();
    const named = w.service.getContext({ task: QUESTION, cwd: w.shop, project: "vault" });
    expect(named.position ?? null).toBeNull();
    const inside = w.service.getContext({ task: QUESTION, cwd: w.vault });
    expect(inside.position?.text).toBe(COUNT);
  });

  it("gives an ordinary project's position only when it is asked about by name", () => {
    const w = learningWorld();
    journal(w.depot, one);
    refresh(w, "depot");
    const automatic = w.service.getContext({ task: "status of the depot?", cwd: w.shop });
    expect(automatic.position ?? null).toBeNull();
    const asked = w.service.getContext({ task: QUESTION, cwd: w.shop, project: "depot" });
    expect(asked.position?.text).toBe(COUNT);
  });
});

describe("the position and the size limit", () => {
  const rule = "always check the ledger before the posting is closed. ".repeat(14);
  function crowded(critical: boolean, withJournal: boolean, count = 8) {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      projects: [],
      entries: Array.from({ length: count }, (_, i) => ({
        id: `rule-${String(i)}`,
        scope: "project",
        scopeKey: "shop",
        type: "constraint",
        stability: "decision",
        critical,
        triggers: ["project status"],
        fact: `Rule ${String(i)}: ${rule}`,
      })),
    });
    if (withJournal) journal(w.shop);
    refresh(w);
    return ask(w);
  }

  it("never displaces a critical constraint", () => {
    expect(crowded(true, true, 1).position?.text).toBe(COUNTED);
    for (const count of [3, 5, 6, 7, 8]) {
      const without = crowded(true, false, count);
      const withPosition = crowded(true, true, count);
      expect(withPosition.subjectKit.map((e) => e.id)).toEqual(without.subjectKit.map((e) => e.id));
      expect(withPosition.resolution.overflowCritical).toEqual(without.resolution.overflowCritical);
      expect(withPosition.resolution.estimatedTokens).toBeLessThanOrEqual(1500);
    }
  });

  it("comes before ordinary entries when the room is short", () => {
    const pack = crowded(false, true);
    expect(pack.position?.text).toBe(COUNTED);
    expect(pack.subjectKit.length).toBeLessThan(8);
    expect(pack.resolution.estimatedTokens).toBeLessThanOrEqual(1500);
  });
});
