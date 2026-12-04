import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  classify,
  listCandidates,
  refreshMemoryFiles,
  secretLikeName,
  summarize,
} from "../src/artifacts/memory-files.js";
import { runCli, type CliIo } from "../src/cli/main.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { getProject } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// A project's memory files (Phase 5, stage 5.3): found and kept current like git; given a role
// with a reason; pointed at, with a one-line summary, when a question is about them.

afterEach(cleanup);

/** A line break, written out so it survives every editor and shell. */
const NL = String.fromCharCode(10);

const TASKS = {
  phases: [
    {
      id: "P4",
      tasks: [
        { id: "P4.3", title: "App scanner", status: "in_progress" },
        { id: "P4.4", title: "Browser", status: "pending" },
        { id: "P4.1", title: "Base tools", status: "done" },
      ],
    },
    { id: "P5", tasks: [{ id: "P5.1", title: "Personas", status: "pending" }] },
  ],
};

function write(root: string, rel: string, text: string): string {
  const p = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
}

/** The shop laid out like a real project with a journal. */
function journal(root: string) {
  write(root, "AGENTS.md", "# AGENTS.md\n\nRules for agents.\n");
  write(
    root,
    ".claude/project-journal/execution-log.md",
    "# Execution log\n\n## 2026-11-20 P4.2 done\n\ntext\n\n## 2026-11-22 P4.3 fix round\n\ntext\n",
  );
  write(root, ".claude/project-journal/tasks.json", JSON.stringify(TASKS));
  write(
    root,
    ".claude/project-journal/plan.md",
    "# Plan\n\n## Decisions\n\n### 2026-11-14 Stack\n",
  );
  write(
    root,
    ".claude/project-journal/flags.md",
    "# Flags\n\n- [ ] Docker for CI\n- [x] Old one\n",
  );
  write(
    root,
    ".claude/project-journal/implementation-plan.md",
    "# Implementation plan\n\n## P4 apps (current)\n",
  );
  write(root, "docs/specs/product.md", "# Product spec\n");
  write(root, "README.md", "# Shop\n");
  write(root, "package.json", JSON.stringify({ name: "shop" }));
  write(root, "src/notes.md", "# Code notes\n");
  write(root, "node_modules/x/README.md", "# dep\n");
  write(root, ".env.md", "# not a secret really\n");
  write(root, ".vscode/settings.json", "{}");
}

function rows(w: LearningWorld) {
  return w.withDb((db) =>
    db.sqlite
      .prepare(
        "SELECT path, role, missing FROM memory_file WHERE project_id = 'shop' ORDER BY path",
      )
      .all()
      .map((r) => [r["path"], r["role"], r["missing"]]),
  );
}

function refresh(w: LearningWorld, budgetMs?: number) {
  return w.withDb((db) => {
    const project = getProject(db, "shop");
    if (project === null) throw new Error("no shop");
    return refreshMemoryFiles(db, w.storeDir, project, budgetMs === undefined ? {} : { budgetMs });
  });
}

describe("finding candidates, like git", () => {
  it("lists documents and JSON, never dependencies, build output or other hidden folders", () => {
    const root = tmpDir("pb-mem-walk-");
    journal(root);
    write(root, ".idea/workspace.json", "{}");
    write(root, "dist/out.md", "# built\n");
    const found = listCandidates(root);
    expect(found).toContain(".claude/project-journal/tasks.json");
    expect(found).toContain("AGENTS.md");
    expect(found.some((f) => f.startsWith("node_modules/"))).toBe(false);
    expect(found.some((f) => f.startsWith("dist/"))).toBe(false);
    expect(found.some((f) => f.startsWith(".idea/"))).toBe(false);
  });

  it("in a git checkout, asks git, so .gitignore is honoured", () => {
    const root = tmpDir("pb-mem-git-");
    journal(root);
    write(root, "private-notes.md", "# ignored\n");
    write(root, ".gitignore", "private-notes.md\nnode_modules/\n");
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
    );
    expect(spawnSync("git", ["init", "-q"], { cwd: root, env }).status).toBe(0);
    const found = listCandidates(root);
    expect(found).toContain("README.md");
    expect(found).not.toContain("private-notes.md");
  });
});

describe("roles and reasons", () => {
  it.each([
    ["AGENTS.md", "rules"],
    ["CLAUDE.md", "rules"],
    [".agents/AGENTS.md", "rules"],
    [".agents/2026-11-12-claude-phase0.md", "status"],
    [".agents/README.md", "reference"],
    [".claude/project-journal/execution-log.md", "status"],
    ["CHANGELOG.md", "reference"],
    ["docs/plans/P3-B-rulings.md", "decisions"],
    ["docs/plans/A2UI-research.md", "reference"],
    ["docs/spikes/P0.3/engine-RESULT.md", "reference"],
    ["spikes/engine/requirements.core.txt", "skipped"],
    ["docs/explanation.md", "reference"],
    ["docs/inspect-tools.md", "reference"],
    ["src/orders/mock-orders.json", "skipped"],
    ["reference/mission-control-video/transcript.md", "skipped"],
    [".claude/project-journal/tasks.json", "tasks"],
    ["docs/todo.md", "tasks"],
    [".claude/project-journal/flags.md", "flags"],
    [".claude/project-journal/discoveries.md", "flags"],
    [".claude/project-journal/plan.md", "decisions"],
    ["docs/adr/0001-store.md", "decisions"],
    [".claude/project-journal/implementation-plan.md", "plan"],
    ["docs/plans/P4-base-tools.md", "plan"],
    [".claude/project-journal/workflow.md", "plan"],
    ["docs/specs/vision-os-desktop.md", "spec"],
    ["docs/design/hud.md", "spec"],
    ["README.md", "reference"],
    ["docs/dependencies.md", "reference"],
    [".claude/project-journal/stack.json", "reference"],
    ["package.json", "skipped"],
    ["tsconfig.base.json", "skipped"],
    ["src/notes.md", "skipped"],
    ["tests/fixtures/benchmark/cases.json", "skipped"],
    [".vscode/settings.json", "skipped"],
    ["schemas/order.schema.json", "skipped"],
    ["data/colours.json", "skipped"],
  ])("%s is %s", (rel, role) => {
    const content =
      rel.endsWith("stack.json") || rel.endsWith("colours.json")
        ? JSON.stringify({ electron: "41", red: "#f00" })
        : rel.endsWith(".json")
          ? JSON.stringify(TASKS)
          : "# x\n";
    const c = classify(rel, () => content);
    expect(c.role).toBe(role);
    expect(c.reason.length).toBeGreaterThan(0);
  });

  it("treats a JSON file with status items as a task list, whatever its name", () => {
    expect(classify("docs/backlog-p5.json", () => JSON.stringify(TASKS)).role).toBe("tasks");
    expect(classify("docs/milestones.json", () => JSON.stringify(TASKS)).role).toBe("tasks");
  });

  it("never records a file with a secret-like name", () => {
    for (const name of [
      ".env",
      ".env.local",
      "prod.env.json",
      "deploy.key",
      "cert.pem",
      "vault.kdbx",
      "secrets.json",
      "aws-credentials.md",
      "auth.json",
      "api-keys.txt",
      "keys.json",
      "keystore.json",
      "wallet.json",
      "service-account-prod.json",
      "firebase-adminsdk-x1.json",
    ]) {
      expect(secretLikeName(name), name).toBe(true);
    }
    expect(secretLikeName("README.md")).toBe(false);
  });
});

describe("summaries", () => {
  it("counts a task list and names what is in progress", () => {
    expect(summarize("tasks", "tasks.json", JSON.stringify(TASKS))).toBe(
      "3 of 4 open, 1 in progress (P4.3)",
    );
  });

  it("gives a log's latest dated entry, a checklist's counts and a plan's current section", () => {
    expect(
      summarize(
        "status",
        "log.md",
        "# Log\n## 2026-11-20 older\n## 2026-11-22 newest\n## 2026-11-21 middle\n",
      ),
    ).toBe("latest entry: 2026-11-22 newest");
    expect(summarize("flags", "flags.md", "# Flags\n- [ ] one\n- [ ] two\n- [x] three\n")).toBe(
      "2 open, 1 done",
    );
    expect(summarize("plan", "plan.md", "# Plan\n## P3 done\n## P4 apps (current)\n")).toBe(
      "Plan; now: P4 apps (current)",
    );
    expect(summarize("reference", "README.md", "# Shop\n")).toBe("Shop");
    // Same-day entries out of time order: the latest time wins.
    const sameDay = [
      "# Log",
      "## 2026-11-21 13:00 base",
      "## 2026-11-21 15:00 merged",
      "## 2026-11-21 12:00 swarms",
    ];
    expect(summarize("status", "log.md", sameDay.join(NL))).toBe(
      "latest entry: 2026-11-21 15:00 merged",
    );
    // A secret-like line elsewhere does not hide the summary; a secret-like summary is never shown.
    const log = ["# Log", "## 2026-11-22 newest", "key sk-ant-FAKE0123456789abcdefghijklmnop"];
    expect(summarize("status", "log.md", log.join("\n"))).toBe("latest entry: 2026-11-22 newest");
    const bad = ["# Log", "## 2026-11-22 sk-ant-FAKE0123456789abcdefghijklmnop"];
    expect(summarize("status", "log.md", bad.join("\n"))).toBe("");
  });
});

describe("keeping current, like git status", () => {
  it("records each file's role, reads only what changed, versions edits and archives deletions", () => {
    const w = learningWorld();
    journal(w.shop);
    const first = refresh(w);
    expect(first.complete).toBe(true);
    expect(first.memory).toEqual({
      decisions: 1,
      flags: 1,
      plan: 1,
      reference: 1,
      rules: 1,
      spec: 1,
      status: 1,
      tasks: 1,
    });
    expect(rows(w)).toContainEqual([".claude/project-journal/tasks.json", "tasks", 0]);
    expect(rows(w)).toContainEqual(["package.json", "skipped", 0]);
    // No row for a secret-like name, and nothing from dependencies.
    expect(rows(w).some(([p]) => p === ".env.md")).toBe(false);
    expect(rows(w).some(([p]) => String(p).startsWith("node_modules"))).toBe(false);

    // Nothing changed: nothing is read.
    expect(refresh(w)).toMatchObject({ read: 0, changed: 0 });

    // An edit: one file read, one new version.
    write(
      w.shop,
      ".claude/project-journal/execution-log.md",
      "# Execution log\n\n## 2026-11-23 P4.3 resumed\n",
    );
    expect(refresh(w)).toMatchObject({ read: 1, changed: 1 });

    // A deletion: archived, with its copy kept.
    fs.rmSync(path.join(w.shop, ".claude", "project-journal", "flags.md"));
    expect(refresh(w)).toMatchObject({ archived: 1 });
    expect(rows(w)).toContainEqual([".claude/project-journal/flags.md", "flags", 1]);
  });

  it("stops when its time is up and carries on next time", () => {
    const w = learningWorld();
    journal(w.shop);
    const partial = refresh(w, -1);
    expect(partial.complete).toBe(false);
    expect(partial.read).toBe(3); // always a few, so a slow listing cannot stall it for good
    expect(refresh(w).complete).toBe(true);
  });

  it("keeps a file with secret-like content as a pointer: never copied, with no summary", () => {
    const w = learningWorld();
    const lines = [
      "# Deploy plan",
      "## Steps (current)",
      "key sk-ant-FAKE0123456789abcdefghijklmnop",
    ];
    write(w.shop, "docs/plans/deploy-plan.md", lines.join("\n"));
    refresh(w);
    const row = w.withDb((db) =>
      db.sqlite
        .prepare("SELECT role, summary FROM memory_file WHERE path = 'docs/plans/deploy-plan.md'")
        .get(),
    );
    expect(row).toEqual({ role: "plan", summary: "" });
    const artifact = w.service
      .listArtifacts({ cwd: w.shop })
      .find((a) => a.originPath.endsWith("deploy-plan.md"));
    expect(artifact).toMatchObject({
      status: "pointer-only",
      title: "deploy-plan.md",
      versions: 0,
    });
    expect(w.rawStore()).not.toContain("sk-ant-FAKE0123456789");
  });

  it("leaves out a project registered inside this one, and redacts card numbers in summaries", () => {
    const w = learningWorld();
    journal(w.shop);
    const inner = path.join(w.shop, "inner");
    write(inner, "docs/plans/inner-plan.md", "# Inner plan" + NL);
    w.service.saveProject({ id: "inner", name: "Inner", root: inner, visibility: "private" });
    write(w.shop, "docs/plans/pay.md", ["# Pay with 4111 1111 1111 1111", "## Steps"].join(NL));
    refresh(w);
    expect(rows(w).some(([p]) => String(p).startsWith("inner/"))).toBe(false);
    const summary = w.withDb((db) =>
      db.sqlite.prepare("SELECT summary FROM memory_file WHERE path = 'docs/plans/pay.md'").get(),
    );
    expect(String(summary?.["summary"])).not.toContain("4111 1111");
  });

  it("refreshes from the session-start hook, and never migrates the store from there", () => {
    const w = learningWorld();
    journal(w.shop);
    const adapter = createClaudeCodeAdapter(w.service, w.shop, { home: w.home });
    // A session start reads for a short, fixed time and leaves the rest. It always reads at
    // least three new files, so two starts record more than five however busy the machine is.
    adapter.handle("session-start", JSON.stringify({ cwd: w.shop, session_id: "s1" }));
    expect(rows(w).length).toBeGreaterThanOrEqual(3);
    adapter.handle("session-start", JSON.stringify({ cwd: w.shop, session_id: "s2" }));
    expect(rows(w).length).toBeGreaterThan(5);
  });
});

describe("pointers in packs", () => {
  it("points a status question at the log and the task list, with what they hold now", () => {
    const w = learningWorld();
    journal(w.shop);
    refresh(w);
    const pack = w.service.getContext({ task: "tell me the current project status", cwd: w.shop });
    expect(pack.artifacts.map((a) => a.role)).toEqual(["status", "tasks"]);
    expect(pack.artifacts[0]?.summary).toBe("latest entry: 2026-11-22 P4.3 fix round");
    expect(pack.artifacts[1]?.summary).toBe("3 of 4 open, 1 in progress (P4.3)");
    expect(pack.resolution.estimatedTokens).toBeLessThanOrEqual(1500);
    const rules = w.service.getContext({ task: "what are the project rules", cwd: w.shop });
    expect(rules.artifacts[0]?.role).toBe("rules");
  });

  it("takes one file of each wanted role before a second of any", () => {
    const w = learningWorld();
    journal(w.shop);
    write(w.shop, ".agents/2026-11-13-handoff.md", "# Handoff" + NL);
    refresh(w);
    const pack = w.service.getContext({ task: "tell me the current project status", cwd: w.shop });
    expect(pack.artifacts.map((a) => a.role)).toEqual(["status", "tasks"]);
  });

  it("gives a coding task no status pointers", () => {
    const w = learningWorld();
    journal(w.shop);
    refresh(w);
    const pack = w.service.getContext({ task: "deploy billing", cwd: w.shop });
    expect(pack.artifacts.some((a) => a.role === "status" || a.role === "tasks")).toBe(false);
  });

  it("shows nothing of a private project's files to another project", () => {
    const w = learningWorld();
    journal(w.vault);
    w.withDb((db) => {
      const vault = getProject(db, "vault");
      if (vault === null) throw new Error("no vault");
      refreshMemoryFiles(db, w.storeDir, vault);
    });
    const pack = w.service.getContext({
      task: "status of the vault",
      cwd: w.shop,
      project: "vault",
    });
    expect(pack.artifacts).toEqual([]);
  });
});

describe("the owner's corrections and the commands", () => {
  function cli(w: LearningWorld, cwd = w.outside) {
    const out: string[] = [];
    const io: CliIo = {
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      readStdin: () => Promise.resolve("{}"),
      startMcp: () => Promise.resolve(),
      env: { PROJECT_BRAIN_HOME: w.storeDir },
      cwd,
      moduleDir: tmpDir("pb-module-"),
      bundlePath: path.join(w.storeDir, "brain.mjs"),
      home: w.home,
      appData: w.home,
      confirm: () => Promise.resolve(false),
      interactive: false,
      now: w.clock,
    };
    return { io, out };
  }

  it("brain files lists roles and reasons; exclude and include change them and stick", async () => {
    const w = learningWorld();
    journal(w.shop);
    write(w.shop, "notes/ideas.txt", "Ideas\n");
    const c = cli(w);
    expect(await runCli(["files", "--project", "shop", "--refresh"], c.io)).toBe(0);
    const listed = c.out.join("\n");
    expect(listed).toMatch(/tasks\s+\.claude\/project-journal\/tasks\.json - .* \| 3 of 4 open/);
    expect(listed).not.toMatch(/package\.json/);

    const x = cli(w);
    expect(await runCli(["files", "exclude", path.join(w.shop, "README.md")], x.io)).toBe(0);
    expect(rows(w)).toContainEqual(["README.md", "skipped", 0]);
    const i = cli(w);
    expect(
      await runCli(
        ["files", "include", path.join(w.shop, "notes", "ideas.txt"), "--role", "decisions"],
        i.io,
      ),
    ).toBe(0);
    expect(rows(w)).toContainEqual(["notes/ideas.txt", "decisions", 0]);
    // A later refresh keeps both choices.
    write(w.shop, "README.md", "# Shop, edited\n");
    refresh(w);
    expect(rows(w)).toContainEqual(["README.md", "skipped", 0]);
    expect(rows(w)).toContainEqual(["notes/ideas.txt", "decisions", 0]);

    const bad = cli(w);
    expect(await runCli(["files", "include", path.join(w.outside, "x.md")], bad.io)).toBe(1);
  });

  it("brain project add finds the memory files at once", async () => {
    const w = learningWorld();
    const root = tmpDir("pb-mem-new-");
    journal(root);
    const c = cli(w);
    expect(await runCli(["project", "add", root, "--id", "fresh", "--name", "Fresh"], c.io)).toBe(
      0,
    );
    expect(c.out.join("\n")).toMatch(/8 memory files in fresh: decisions 1, flags 1, plan 1/);
  });

  it("removing the project removes its memory files", () => {
    const w = learningWorld();
    journal(w.shop);
    refresh(w);
    w.service.removeProject("shop");
    expect(rows(w)).toEqual([]);
  });
});

describe("review fixes", () => {
  it("dates each file by its own last change, so the newest plan is the one changed last", () => {
    const w = learningWorld();
    const older = write(w.shop, "docs/plans/a-old-plan.md", "# Old plan" + NL);
    const newer = write(w.shop, "docs/plans/z-current-plan.md", "# Current plan" + NL);
    const zOlder = write(w.shop, "docs/plans/zz-older-plan.md", "# Even older plan" + NL);
    fs.utimesSync(older, new Date("2026-10-01"), new Date("2026-10-01"));
    fs.utimesSync(newer, new Date("2026-11-20"), new Date("2026-11-20"));
    fs.utimesSync(zOlder, new Date("2026-09-01"), new Date("2026-09-01"));
    refresh(w);
    const pack = w.service.getContext({ task: "what is the current plan?", cwd: w.shop });
    expect(pack.artifacts[0]?.title).toBe("Current plan");
    expect(pack.artifacts[0]?.changedAt?.slice(0, 10)).toBe("2026-11-20");
  });

  it.each([
    ["fix the status bar color", ["status", "tasks"]],
    ["plan the refactor of the settings page", ["plan"]],
    ["add a stage to the onboarding flow", ["plan"]],
  ])("does not treat a piece of work as a question: %s", (task, notRoles) => {
    const w = learningWorld();
    journal(w.shop);
    write(w.shop, "docs/design/onboarding.md", "# Onboarding flow" + NL + "## Stages" + NL);
    write(w.shop, "docs/plans/settings-page-plan.md", "# Settings page refactor plan" + NL);
    refresh(w);
    const pack = w.service.getContext({ task, cwd: w.shop });
    for (const role of notRoles) {
      expect(
        pack.artifacts.filter((a) => a.role === role && !/settings|onboarding/i.test(a.title)),
        role,
      ).toEqual([]);
    }
  });

  it("keeps a slot for what a question names, beside the role's files", () => {
    const w = learningWorld();
    journal(w.shop);
    write(w.shop, "docs/design/onboarding.md", "# Onboarding flow design" + NL);
    refresh(w);
    const pack = w.service.getContext({
      task: "what is the status of the onboarding flow design?",
      cwd: w.shop,
    });
    expect(pack.artifacts.map((a) => a.title)).toContain("Onboarding flow design");
    expect(pack.artifacts.some((a) => a.role === "status")).toBe(true);
  });

  it("an excluded file leaves packs and document lists; a deleted one comes back when restored", () => {
    const w = learningWorld();
    journal(w.shop);
    refresh(w);
    const log = path.join(w.shop, ".claude", "project-journal", "execution-log.md");
    w.service.setMemoryOverride({ file: log, choice: "exclude" });
    refresh(w);
    const pack = w.service.getContext({ task: "what is the current status?", cwd: w.shop });
    expect(pack.artifacts.some((a) => a.path.endsWith("execution-log.md"))).toBe(false);
    expect(
      w.service
        .listArtifacts({ cwd: w.shop })
        .some((a) => a.originPath.endsWith("execution-log.md")),
    ).toBe(false);

    const flags = path.join(w.shop, ".claude", "project-journal", "flags.md");
    const text = fs.readFileSync(flags, "utf8");
    fs.rmSync(flags);
    refresh(w);
    expect(rows(w)).toContainEqual([".claude/project-journal/flags.md", "flags", 1]);
    fs.writeFileSync(flags, text);
    refresh(w);
    expect(rows(w)).toContainEqual([".claude/project-journal/flags.md", "flags", 0]);
  });

  it("refuses to include what the scan can never find, and matches case on Windows", () => {
    const w = learningWorld();
    journal(w.shop);
    refresh(w);
    expect(() =>
      w.service.setMemoryOverride({
        file: path.join(w.shop, "notes", "keep.yaml"),
        choice: "include",
      }),
    ).toThrow(/only \.md/);
    expect(() =>
      w.service.setMemoryOverride({
        file: path.join(w.shop, "node_modules", "x", "README.md"),
        choice: "include",
      }),
    ).toThrow(/never scanned/);
    if (process.platform === "win32") {
      const done = w.service.setMemoryOverride({
        file: path.join(w.shop, "readme.MD"),
        choice: "exclude",
      });
      expect(done.path).toBe("README.md");
    }
  });

  it("keeps the title and phase the owner gave a document tracked by hand", () => {
    const w = learningWorld();
    const plan = write(w.shop, "docs/plans/p9-plan.md", "# P9 plan" + NL);
    w.service.trackArtifact({
      file: plan,
      cwd: w.shop,
      title: "Release plan",
      phase: "Phase 9",
      owner: true,
    });
    write(w.shop, "docs/plans/p9-plan.md", "# P9 plan" + NL + "## Edited" + NL);
    refresh(w);
    const found = w.service
      .listArtifacts({ cwd: w.shop })
      .find((a) => a.originPath.endsWith("p9-plan.md"));
    expect(found).toMatchObject({ title: "Release plan", phase: "Phase 9" });
  });

  it("puts memory-like places first, so the cap never pushes them out", () => {
    const root = tmpDir("pb-mem-rank-");
    write(root, "aaa/data.json", "{}");
    write(root, "docs/plan.md", "# Plan" + NL);
    write(root, ".claude/project-journal/tasks.json", "{}");
    write(root, "README.md", "# R" + NL);
    expect(listCandidates(root)).toEqual([
      "README.md",
      ".claude/project-journal/tasks.json",
      "docs/plan.md",
      "aaa/data.json",
    ]);
  });
});
