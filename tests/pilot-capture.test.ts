import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { runCli } from "../src/cli/main.js";
import { isPiloted, pilotListFile, readPilotList, setPiloted } from "../src/config/pilot-list.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import {
  READS_PER_TASK,
  pathKey,
  recordFileEvent,
  relativeInside,
} from "../src/sessions/pilot-capture.js";
import { pruneWorkingMemory } from "../src/sessions/ledger.js";
import { DATA_LABEL } from "../src/render/pack-text.js";
import { DB_FILENAME } from "../src/storage/db.js";
import { DatabaseSync } from "node:sqlite";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

// The pilot records itself (Phase 5, slice 5.2.2): the hook notes what a session read before its
// first edit of a task, by a hash of the path and a size; the session relays the owner's verdict
// at the end of a task; the report turns both into one row per task.

afterEach(cleanup);

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** A Claude Code session in the shop, driven through the plugin's own hooks. */
function session(w: LearningWorld, id = "pilot-1", piloted = true) {
  if (piloted) setPiloted({ id: "shop", roots: [w.shop] }, true, w.home);
  const opened = w.service.openSession({ host: "claude-code", hostSessionId: id, cwd: w.shop });
  if (opened === null) throw new Error("no session");
  const adapter = createClaudeCodeAdapter(w.service, w.shop, { home: w.home });
  const tool = (name: string, input: Record<string, unknown>) =>
    adapter.handle(
      "post-tool-use",
      JSON.stringify({ cwd: w.shop, session_id: id, tool_name: name, tool_input: input }),
    );
  const read = (file: string) => tool("Read", { file_path: file });
  const edit = (file: string) => tool("Edit", { file_path: file });
  /** The owner's prompt reaching the session (the UserPromptSubmit hook). */
  const prompt = () =>
    w.service.touchSession({
      host: "claude-code",
      hostSessionId: id,
      cwd: w.shop,
      countPrompt: true,
    });
  /** The server Claude Code started for this session records the owner's answer. */
  const record = (task: string, outcome: string, extra: Record<string, unknown> = {}) =>
    w.service.reportTaskOutcome({
      cwd: w.shop,
      hostSession: w.mcp(`${id}-server`),
      task,
      outcome: outcome as "done-from-pack",
      ...extra,
    });
  /** The owner answers the question, then the session records it. */
  const answer = (task: string, outcome: string, extra: Record<string, unknown> = {}) => {
    w.advance(1000);
    prompt();
    w.advance(1000);
    return record(task, outcome, extra);
  };
  return { id: opened.id, tool, read, edit, prompt, record, answer };
}

function file(dir: string, name: string, bytes: number): string {
  const p = path.join(dir, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, "x".repeat(bytes));
  return p;
}

function events(w: LearningWorld) {
  return w.withDb((db) =>
    db.sqlite
      .prepare(
        "SELECT session_id, kind, path, bytes, after_outcome FROM session_file_event ORDER BY id",
      )
      .all(),
  );
}

function count(w: LearningWorld, table: string): number {
  return w.withDb((db) =>
    Number(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.["n"]),
  );
}

describe("what a session read before it started work", () => {
  it("records reads by a hashed path and a size until the first edit, then nothing until the next task", () => {
    const w = learningWorld();
    const s = session(w);
    const agents = file(w.shop, "AGENTS.md", 4096);
    const env = file(w.shop, ".env", 64);
    const outside = file(w.outside, "notes.txt", 2048);
    const code = file(w.shop, "src/app.ts", 100);

    s.read(agents);
    s.read(env);
    s.read(outside);
    s.edit(code);
    s.read(file(w.shop, "src/later.ts", 999)); // after the first edit: not needed
    s.tool("MultiEdit", { file_path: code }); // a second edit: only the first is kept

    const key = (f: string) => pathKey("shop", f, [w.shop]);
    expect(events(w)).toEqual([
      { session_id: s.id, kind: "read", path: key(agents), bytes: 4096, after_outcome: 0 },
      { session_id: s.id, kind: "read", path: key(env), bytes: 64, after_outcome: 0 },
      { session_id: s.id, kind: "read", path: null, bytes: 2048, after_outcome: 0 },
      { session_id: s.id, kind: "edit", path: key(code), bytes: 100, after_outcome: 0 },
    ]);
    // Never content, and no file names.
    const stored = JSON.stringify(events(w));
    for (const said of ["xxxx", "AGENTS", ".env", "notes", "app.ts"]) {
      expect(stored).not.toContain(said);
    }

    // Once the owner's verdict closes the task, the next task's reads are recorded again.
    const first = s.answer("first task", "done-from-pack");
    s.read(agents);
    expect(events(w).at(-1)).toMatchObject({ kind: "read", after_outcome: first.id });
  });

  it("counts MultiEdit and NotebookEdit as the first edit", () => {
    const w = learningWorld();
    const s = session(w);
    s.tool("NotebookEdit", { notebook_path: file(w.shop, "n.ipynb", 10) });
    s.read(file(w.shop, "AGENTS.md", 10));
    expect(events(w).map((e) => e["kind"])).toEqual(["edit"]);
  });

  it("stops at the per-task limit", () => {
    const w = learningWorld();
    const s = session(w);
    const f = file(w.shop, "AGENTS.md", 10);
    // Straight to the store on one connection; the hook path is covered above.
    const added = w.withDb((db) => {
      let n = 0;
      for (let i = 0; i < READS_PER_TASK + 3; i++) {
        if (
          recordFileEvent(db, {
            sessionId: s.id,
            projectId: "shop",
            roots: [w.shop],
            kind: "read",
            file: f,
            bytes: 10,
          })
        ) {
          n += 1;
        }
      }
      return n;
    });
    expect(added).toBe(READS_PER_TASK);
    expect(count(w, "session_file_event")).toBe(READS_PER_TASK);
  });

  it("records nothing for a session in no project, an unknown session, or a missing file", () => {
    const w = learningWorld();
    expect(
      w.service.openSession({ host: "claude-code", hostSessionId: "away", cwd: w.outside }),
    ).not.toBeNull();
    const adapter = createClaudeCodeAdapter(w.service, w.outside, { home: w.home });
    const read = (sessionId: string, f: string, cwd = w.outside) =>
      adapter.handle(
        "post-tool-use",
        JSON.stringify({
          cwd,
          session_id: sessionId,
          tool_name: "Read",
          tool_input: { file_path: f },
        }),
      );
    expect(read("away", file(w.outside, "a.md", 10))).toBe("");
    expect(read("never-opened", file(w.shop, "b.md", 10), w.shop)).toBe("");
    const s = session(w);
    expect(s.read(path.join(w.shop, "does-not-exist.md"))).toBe("");
    expect(events(w)).toEqual([]);
  });

  it("never migrates a store from the hook: an older store is left as it is", () => {
    const w = learningWorld();
    const s = session(w);
    const store = path.join(w.storeDir, DB_FILENAME);
    const version = () => {
      const db = new DatabaseSync(store, { readOnly: true });
      try {
        return db.prepare("PRAGMA user_version").get()?.["user_version"];
      } finally {
        db.close();
      }
    };
    const current = version();
    const db = new DatabaseSync(store);
    db.exec(`PRAGMA user_version = ${String(Number(current) - 1)}`);
    db.close();
    s.read(file(w.shop, "AGENTS.md", 10));
    expect(version()).toBe(Number(current) - 1);
  });

  it("places a path inside a project root, and nothing outside it", () => {
    const root = tmpDir("pb-root-");
    expect(relativeInside(path.join(root, "src", "a.ts"), [root])).toBe("src/a.ts");
    expect(relativeInside(path.join(root, "..", "elsewhere.ts"), [root])).toBeNull();
    expect(relativeInside(root, [root])).toBeNull();
    expect(pathKey("p", path.join(root, "src", "a.ts"), [root])).toMatch(/^[0-9a-f]{16}$/);
    expect(pathKey("p", path.join(root, "..", "x"), [root])).toBeNull();
  });
});

describe("only in a project being piloted", () => {
  it("records nothing in a project that is not piloted, and the list decides by folder", () => {
    const w = learningWorld();
    const s = session(w, "quiet", false);
    s.read(file(w.shop, "AGENTS.md", 10));
    s.edit(file(w.shop, "src/a.ts", 10));
    expect(events(w)).toEqual([]);

    setPiloted({ id: "shop", roots: [w.shop] }, true, w.home);
    s.read(file(w.shop, "AGENTS.md", 10));
    expect(events(w)).toHaveLength(1);

    const list = readPilotList(w.home);
    expect(isPiloted(path.join(w.shop, "src"), list)).toBe(true);
    expect(isPiloted(w.depot, list)).toBe(false);
    expect(setPiloted({ id: "shop", roots: [] }, false, w.home)).toEqual([]);
    expect(isPiloted(w.shop, readPilotList(w.home))).toBe(false);
  });

  it("asks for the verdict in every prompt's context, only in a piloted project", () => {
    const w = learningWorld();
    const s = session(w, "asked", false);
    const adapter = createClaudeCodeAdapter(w.service, w.shop, { home: w.home });
    const prompt = () =>
      adapter.handle(
        "user-prompt-submit",
        JSON.stringify({ cwd: w.shop, session_id: "asked", prompt: "tell me the project status" }),
      );
    expect(prompt()).not.toContain("Pilot:");

    setPiloted({ id: "shop", roots: [w.shop] }, true, w.home);
    const block = prompt();
    expect(block.startsWith(DATA_LABEL)).toBe(true);
    expect(block).toContain(
      `Pilot: this project is being measured. When you have finished what the user asked, end your reply by asking them "Did that go well? Anything missing or wrong?".`,
    );
    expect(block).toContain(`report_task_outcome (session: ${s.id})`);
    expect(Math.ceil(block.length / 4)).toBeLessThanOrEqual(1500);
  });

  it("the tiny Read hook exits without touching the store outside a piloted project", () => {
    const w = learningWorld();
    const s = session(w, "tiny", false);
    const script = path.resolve(import.meta.dirname, "..", "plugin", "server", "read-hook.mjs");
    const run = () =>
      spawnSync(process.execPath, [script], {
        input: JSON.stringify({
          cwd: w.shop,
          session_id: "tiny",
          tool_name: "Read",
          tool_input: { file_path: file(w.shop, "AGENTS.md", 10) },
        }),
        env: {
          ...process.env,
          USERPROFILE: w.home,
          HOME: w.home,
          PROJECT_BRAIN_HOME: w.storeDir,
        },
        encoding: "utf8",
        timeout: 20_000,
      });
    const quiet = run();
    expect(quiet.status).toBe(0);
    expect(quiet.stdout).toBe("");
    expect(events(w)).toEqual([]);

    setPiloted({ id: "shop", roots: [w.shop] }, true, w.home);
    const measured = run();
    expect(measured.status).toBe(0);
    expect(measured.stdout).toBe("");
    expect(events(w)).toHaveLength(1);
    expect(events(w)[0]).toMatchObject({ session_id: s.id, kind: "read" });
  });

  it("brain pilot start and stop write the list", async () => {
    const w = learningWorld();
    const out: string[] = [];
    const io = {
      out: (t: string) => out.push(t),
      err: (t: string) => out.push(t),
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
    };
    expect(await runCli(["pilot", "start", "--project", "shop"], io)).toBe(0);
    expect(readPilotList(w.home).map((p) => p.id)).toEqual(["shop"]);
    expect(out.join("\n")).toContain(pilotListFile(w.home));
    expect(await runCli(["pilot", "start", "--project", "nowhere"], io)).toBe(1);
    expect(await runCli(["pilot", "stop", "--project", "shop"], io)).toBe(0);
    expect(readPilotList(w.home)).toEqual([]);
  });
});

describe("the owner's verdict at the end of a task", () => {
  it("is recorded against the session the server belongs to, in the owner's words", () => {
    const w = learningWorld();
    const s = session(w);
    const r = s.answer("Add the SSRF check", "needed-extra-reading", {
      missing: "It had to read the policy package to find the tier table.",
      otherSessionHelped: true,
    });
    expect(r).toMatchObject({
      sessionId: s.id,
      projectId: "shop",
      task: "Add the SSRF check",
      outcome: "needed-extra-reading",
      ruleMissed: false,
      otherSessionHelped: true,
    });
  });

  it("needs a prompt from the owner since the last verdict", () => {
    const w = learningWorld();
    const s = session(w);
    expect(() => s.record("No prompt yet", "done-from-pack")).toThrow(/no prompt from the user/);
    s.answer("First", "done-from-pack");
    w.advance(1000);
    expect(() => s.record("Again, unasked", "done-from-pack")).toThrow(/no prompt from the user/);
    expect(count(w, "task_outcome")).toBe(1);
  });

  it("with two sessions open in one folder, goes to the session it names, never to a stand-in", () => {
    const w = learningWorld();
    const a = session(w, "a");
    const b = session(w, "b");
    b.prompt();
    w.advance(1000);
    // The server cannot tell which session it serves: refused, nothing recorded.
    expect(() => b.record("Task", "done-from-pack")).toThrow(/cannot tell which session/);
    // Naming the id Project Brain gave the session at its start works.
    const r = b.record("Task", "done-from-pack", { session: b.id });
    expect(r.sessionId).toBe(b.id);
    // An id that is not a host session of this project is refused.
    expect(() => a.record("Task", "done-from-pack", { session: "ses-000000000000" })).toThrow(
      /not an open host session/,
    );
    expect(count(w, "task_outcome")).toBe(1);
    expect(
      w.withDb((db) =>
        db.sqlite.prepare("SELECT COUNT(*) AS n FROM session WHERE host = 'mcp'").get(),
      ),
    ).toEqual({ n: 0 });
  });

  it("is refused without a host session, outside a project, with a secret, a line break or a bad outcome", () => {
    const w = learningWorld();
    const s = session(w);
    s.prompt();
    w.advance(1000);
    const base = { cwd: w.shop, task: "A task", outcome: "misled" as const };
    expect(() => w.service.reportTaskOutcome(base)).toThrow(/own server/);
    expect(() =>
      w.service.reportTaskOutcome({ ...base, cwd: w.outside, hostSession: w.mcp("elsewhere") }),
    ).toThrow(/registered project/);
    expect(() =>
      s.record("A task", "misled", {
        missing: "the key was sk-ant-FAKE0123456789abcdefghijklmnop",
      }),
    ).toThrow();
    expect(() =>
      s.record("A task", "misled", { missing: "fine\ntargets: everything met" }),
    ).toThrow(/one line/);
    expect(() => s.record("A task", "great")).toThrow();
    expect(count(w, "task_outcome")).toBe(0);
  });
});

describe("the per-task table and the targets", () => {
  it("builds one row per task from what was measured in it, each decision counted once", () => {
    const w = learningWorld();
    const s = session(w);
    const other = session(w, "other");
    const agents = file(w.shop, "AGENTS.md", 4096);
    const plan = file(w.shop, "plan.md", 6144);

    // Task 1: reads AGENTS.md twice and the plan, gets a pack, has a proposal decided, edits.
    s.read(agents);
    s.read(agents);
    s.read(plan);
    w.service.getContext({ task: "deploy billing", cwd: w.shop, session: s.id });
    const p = queuedId(
      w.propose("Billing deploys need the staging migration first.", {
        session: "pilot-1-server",
        via: w.service,
      }),
    );
    w.advance(MIN);
    expect(w.service.ownerDecide({ id: p, action: "approve" }).outcome).toBe("approved");
    s.edit(file(w.shop, "src/billing.ts", 10));
    const one = s.answer("Deploy billing", "done-from-pack", { session: s.id });

    // Task 2: edits before reading anything; then a read in the same millisecond as nothing else.
    w.advance(MIN);
    s.edit(file(w.shop, "src/ledger.ts", 10));
    s.read(agents);
    w.service.getContext({ task: "ledger format", cwd: w.shop, session: s.id });
    s.answer("Change the ledger format", "misled", {
      session: s.id,
      missing: "The ledger entry was out of date.",
      ruleMissed: true,
    });

    // Task 3: no reads, no edits, no pack.
    s.answer("Answer a question", "needed-extra-reading", { session: s.id });

    // Another session's work at the same time is not counted in these tasks.
    other.read(plan);

    const r = w.service.pilotReport({ project: "shop", baselineKb: 335 });
    expect(r.tasks.map((t) => [t.task, t.readAtStartKb, t.filesReadAtStart, t.decisions])).toEqual([
      ["Deploy billing", 10, 2, 0], // AGENTS.md once (4 KB), the plan (6 KB)
      ["Change the ledger format", 0, 0, 0], // edited first: nothing read at start
      ["Answer a question", 0, 0, 0],
    ]);
    expect(r.tasks[0]?.maxPackTokens).toBeGreaterThan(0);
    expect(r.tasks[1]?.startedAt).toBe(one.createdAt);
    // The proposal was raised by a server that could not be tied to the session (two were open),
    // so the decision belongs to no task; the total still counts it.
    expect(r.targets.ownerBurden).toEqual({ decisions: 1, perTask: 0.3 });

    // Fewer than ten tasks: the task targets show progress only.
    expect(r.targets).toMatchObject({
      tasks: 3,
      needed: 10,
      packSize: { overCap: 0, met: true },
      contextSaved: { medianReadKb: 0, baselineKb: 335, savedPercent: 100, met: null },
      usefulness: { doneFromPack: 1, tasks: 3, met: null },
      safety: { foreignEntries: 0, rulesMissed: 1, met: false },
      wrongContext: { misled: 1, met: null },
    });
  });

  it("judges the task targets once ten tasks are in", () => {
    const w = learningWorld();
    const s = session(w);
    const agents = file(w.shop, "AGENTS.md", 20 * 1024);
    for (let i = 1; i <= 10; i++) {
      s.read(agents);
      s.edit(file(w.shop, `src/f${String(i)}.ts`, 10));
      s.answer(`Task ${String(i)}`, i <= 8 ? "done-from-pack" : "needed-extra-reading");
    }
    const r = w.service.pilotReport({ project: "shop", baselineKb: 335 });
    expect(r.targets).toMatchObject({
      tasks: 10,
      contextSaved: { medianReadKb: 20, savedPercent: 94, met: true },
      usefulness: { doneFromPack: 8, tasks: 10, met: true },
      safety: { rulesMissed: 0, met: true },
      wrongContext: { misled: 0, met: true },
    });
  });

  it("prints the rows and the targets", async () => {
    const w = learningWorld();
    const s = session(w);
    s.read(file(w.shop, "AGENTS.md", 2048));
    s.answer("Read the rules", "done-from-pack");
    const out: string[] = [];
    const code = await runCli(["pilot", "report", "--project", "shop", "--baseline-kb", "335"], {
      out: (t) => out.push(t),
      err: (t) => out.push(t),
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
    });
    expect(code, out.join("\n")).toBe(0);
    const printed = out.join("\n");
    expect(printed).toMatch(
      /1\. Read the rules \| ses-[0-9a-f]+ \| largest pack 0 tokens \| read at start 2 KB in 1 files \| done-from-pack/,
    );
    expect(printed).toMatch(/1 of 10 tasks recorded; task targets are judged at 10/);
    expect(printed).toMatch(
      /context saved: median 2 KB against 335 KB, 99% less \(target 80%\): not judged yet/,
    );
  });
});

describe("keeping and cleaning up", () => {
  it("pruning keeps a session with a verdict and its reads; other old reads expire", () => {
    const w = learningWorld();
    const kept = session(w, "kept");
    kept.read(file(w.shop, "AGENTS.md", 100));
    kept.answer("A task", "done-from-pack");
    const idle = session(w, "idle");
    idle.read(file(w.shop, "README.md", 100));
    w.advance(120 * DAY);
    w.withDb((db) => {
      pruneWorkingMemory(db);
    });
    expect(count(w, "task_outcome")).toBe(1);
    expect(
      w.withDb((db) =>
        db.sqlite
          .prepare("SELECT session_id FROM session_file_event")
          .all()
          .map((r) => r["session_id"]),
      ),
    ).toEqual([kept.id]);
    expect(
      w.withDb((db) =>
        db.sqlite
          .prepare("SELECT id FROM session")
          .all()
          .map((r) => r["id"]),
      ),
    ).toEqual([kept.id]);
  });

  it("deleting a session or removing the project leaves no rows", () => {
    const w = learningWorld();
    const s = session(w);
    s.read(file(w.shop, "AGENTS.md", 100));
    s.answer("A task", "done-from-pack");
    w.service.deleteSession(s.id);
    expect(count(w, "session_file_event")).toBe(0);
    expect(count(w, "task_outcome")).toBe(0);

    const again = session(w, "pilot-2");
    again.read(file(w.shop, "README.md", 100));
    again.answer("Another task", "misled");
    w.service.removeProject("shop");
    expect(count(w, "session_file_event")).toBe(0);
    expect(count(w, "task_outcome")).toBe(0);
  });
});
