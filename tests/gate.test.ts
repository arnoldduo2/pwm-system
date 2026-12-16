import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, tmpDir } from "./helpers.js";

// The commit gate (scripts/gate.mjs), driven with a fake runner: no real repo, no real tests.

afterEach(cleanup);

interface Result {
  status: number;
  output: string;
}
type Exec = (cmd: string, args: string[], opts: { clean: boolean }) => Result;
interface Step {
  name: string;
  cmd: string;
  args: string[];
}
interface Gate {
  EXEMPT: RegExp[];
  SAFETY_FILES: string[];
  EVAL_FILES: string[];
  incomplete(output: string, files: string[]): string | null;
  classify(paths: string[]): { exempt: string[]; gated: string[] };
  planSteps(input: {
    staged: string[];
    unstaged: string[];
    untracked: string[];
    ghosts?: string[];
    all?: boolean;
  }): { refuse: string | null; steps: Step[] };
  cleanEnv(env: Record<string, string>): Record<string, string>;
  runGate(input: {
    exec: Exec;
    out: (t: string) => void;
    all?: boolean;
    version?: string;
    exists?: (p: string) => boolean;
  }): number;
}

const root = path.resolve(import.meta.dirname, "..");
// A variable specifier keeps tsc from needing types for the .mjs script.
const gate = (await import(pathToFileURL(path.join(root, "scripts", "gate.mjs")).href)) as Gate;

/**
 * A fake repo: git answers from the lists (NUL-separated, as with -z), every check passes unless
 * named in `failing`. `deleted` are staged deletions.
 */
function world(
  change: {
    staged?: string[];
    unstaged?: string[];
    untracked?: string[];
    deleted?: string[];
    gitFails?: boolean;
  },
  failing: string[] = [],
  /** Vitest's summary as the eval step reads it. */
  summary = " Test Files  5 passed (5)\n      Tests  9 passed (9)\n",
) {
  const stampDir = tmpDir("pb-gate-");
  const ran: { cmd: string; args: string[]; clean: boolean }[] = [];
  const out: string[] = [];
  const exec: Exec = (cmd, args, { clean }) => {
    ran.push({ cmd, args, clean });
    if (cmd === "git") {
      const key = args.join(" ");
      if (change.gitFails === true) return { status: 128, output: "fatal: not a git repository" };
      const z = (list: string[] | undefined) => (list ?? []).map((p) => `${p}\0`).join("");
      const answers: Record<string, string> = {
        "diff --cached --name-only --no-renames -z": z(change.staged),
        "diff --name-only --no-renames -z": z(change.unstaged),
        "ls-files --others --exclude-standard -z": z(change.untracked),
        "diff --cached --name-only --no-renames --diff-filter=D -z": z(change.deleted),
        "write-tree": "abc123tree\n",
        "rev-parse --git-path pb-gate-pass": path.join(stampDir, "pb-gate-pass"),
      };
      const answer = answers[key];
      return answer === undefined
        ? { status: 1, output: `unknown ${key}` }
        : { status: 0, output: answer };
    }
    const joined = args.join(" ");
    const broken = failing.find((f) => joined.includes(f));
    return broken === undefined
      ? { status: 0, output: joined.includes("tests/eval-gate.test.ts") ? summary : "fine" }
      : { status: 1, output: `FAIL in ${broken}` };
  };
  const checks = () => ran.filter((r) => r.cmd !== "git").map((r) => r.args.join(" "));
  const stamp = path.join(stampDir, "pb-gate-pass");
  return { exec, out, ran, checks, stamp };
}

describe("which changes get the full run", () => {
  it("exempts docs and top-level Markdown only, never agent instruction files", () => {
    expect(
      gate.classify([
        "docs/plans/x.md",
        "README.md",
        ".gitignore",
        "CLAUDE.md",
        "AGENTS.md",
        "gemini.md",
        "src/config/limits.ts",
        "plugin/skills/project-brain/SKILL.md",
        "tests/fixtures/benchmark/cases.json",
        "package.json",
        "scripts/gate.mjs",
        "sub/README.md",
      ]),
    ).toEqual({
      exempt: ["docs/plans/x.md", "README.md"],
      gated: [
        ".gitignore",
        "CLAUDE.md",
        "AGENTS.md",
        "gemini.md",
        "src/config/limits.ts",
        "plugin/skills/project-brain/SKILL.md",
        "tests/fixtures/benchmark/cases.json",
        "package.json",
        "scripts/gate.mjs",
        "sub/README.md",
      ],
    });
  });

  it("runs only the secrets check for a docs-only change", () => {
    const plan = gate.planSteps({ staged: ["docs/a.md", "NOTES.md"], unstaged: [], untracked: [] });
    expect(plan.refuse).toBeNull();
    expect(plan.steps.map((s) => s.name)).toEqual(["secrets"]);
  });

  it("runs the full set for any other change, and for --all", () => {
    const full = ["secrets", "bundle", "benchmark", "eval", "safety"];
    const plan = gate.planSteps({ staged: ["src/config/limits.ts"], unstaged: [], untracked: [] });
    expect(plan.steps.map((s) => s.name)).toEqual(full);
    const all = gate.planSteps({ staged: [], unstaged: [], untracked: [], all: true });
    expect(all.steps.map((s) => s.name)).toEqual(full);
    const safety = plan.steps.find((s) => s.name === "safety");
    expect(safety?.args).toEqual(expect.arrayContaining(gate.SAFETY_FILES));
    expect(safety?.args).toContain("--reporter=default");
    expect(safety?.args).not.toContain("tests/mcp-stdio.test.ts");
  });

  it("runs the router's tests among the safety files", () => {
    expect(gate.SAFETY_FILES).toEqual(
      expect.arrayContaining([
        "tests/router.test.ts",
        "tests/route-trace.test.ts",
        "tests/route-escalate.test.ts",
      ]),
    );
  });

  it("names only safety and eval files that exist", () => {
    for (const file of [...gate.SAFETY_FILES, ...gate.EVAL_FILES])
      expect(fs.existsSync(path.join(root, file)), file).toBe(true);
  });

  it("takes an eval run as complete only when every file ran whole", () => {
    const two = ["a.test.ts", "b.test.ts"];
    const ran = (files: string, tests = "Tests  9 passed (9)") =>
      gate.incomplete(` Test Files  ${files}\n      ${tests}\n`, two);
    expect(ran("2 passed (2)")).toBeNull();
    expect(ran("\u001b[32m2 passed\u001b[39m (2)")).toBeNull();
    expect(ran("1 passed (1)")).toMatch(/not all of/);
    expect(ran("1 passed | 1 skipped (2)")).toMatch(/not all of/);
    expect(ran("2 passed (2)", "Tests  8 passed | 1 skipped (9)")).toBe("a test was skipped");
    expect(ran("2 passed (2)", "Tests  8 passed | 1 todo (9)")).toBe("a test was skipped");
    expect(gate.incomplete("", two)).toMatch(/not all of/);
  });
});

describe("refusing a working tree that differs from the commit", () => {
  it("refuses unstaged changes and untracked files outside docs, and kept deletions", () => {
    const plan = gate.planSteps({
      staged: ["src/a.ts"],
      unstaged: ["src/retrieval/rank.ts", "docs/later.md"],
      untracked: ["src/new.ts", "vitest.config.mts", "docs/draft.md"],
      ghosts: ["vitest.config.ts"],
    });
    expect(plan.refuse).toMatch(/not staged: src\/retrieval\/rank\.ts/);
    expect(plan.refuse).toMatch(/untracked: {2}src\/new\.ts/);
    expect(plan.refuse).toMatch(/untracked: {2}vitest\.config\.mts/);
    expect(plan.refuse).toMatch(/deleted in the commit but still on disk: vitest\.config\.ts/);
    expect(plan.refuse).not.toMatch(/docs\/later\.md|docs\/draft\.md/);
    expect(plan.steps).toEqual([]);
  });

  it("allows unstaged and untracked docs", () => {
    const plan = gate.planSteps({
      staged: ["src/a.ts"],
      unstaged: ["docs/later.md"],
      untracked: ["docs/draft.md", "NOTES.md"],
    });
    expect(plan.refuse).toBeNull();
  });

  it("gives a staged deletion of a code file the full run", () => {
    const plan = gate.planSteps({
      staged: ["tests/limits-pin.test.ts"],
      unstaged: [],
      untracked: [],
    });
    expect(plan.steps.map((s) => s.name)).toContain("safety");
  });
});

describe("runGate", () => {
  it("passes a clean change, runs checks without git's variables, and stamps the tree", () => {
    const w = world({ staged: ["src/a.ts"] });
    expect(gate.runGate({ exec: w.exec, out: (t) => w.out.push(t) })).toBe(0);
    expect(w.checks()).toHaveLength(5);
    expect(w.ran.filter((r) => r.cmd !== "git").every((r) => r.clean)).toBe(true);
    expect(w.ran.filter((r) => r.cmd === "git").every((r) => !r.clean)).toBe(true);
    expect(fs.readFileSync(w.stamp, "utf8").trim()).toBe("abc123tree");
    expect(w.out.join("\n")).toMatch(/gate: passed/);
  });

  it("blocks on the first failing check and says which", () => {
    const w = world({ staged: ["src/a.ts"] }, ["plugin/server/brain.mjs"]);
    expect(gate.runGate({ exec: w.exec, out: (t) => w.out.push(t) })).toBe(1);
    expect(w.out.join("\n")).toMatch(/blocked by the benchmark check/);
    expect(w.checks().some((c) => c.includes("tests/security.test.ts"))).toBe(false);
    expect(fs.existsSync(w.stamp)).toBe(false);
  });

  it("blocks a failing safety test", () => {
    const w = world({ staged: ["plugin/skills/project-brain/SKILL.md"] }, [
      "tests/security.test.ts",
    ]);
    expect(gate.runGate({ exec: w.exec, out: (t) => w.out.push(t) })).toBe(1);
    expect(w.out.join("\n")).toMatch(/blocked by the safety check/);
  });

  it("blocks a failing route eval", () => {
    const failed = world({ staged: ["src/a.ts"] }, ["tests/eval-route.test.ts"]);
    expect(gate.runGate({ exec: failed.exec, out: (t) => failed.out.push(t) })).toBe(1);
    expect(failed.out.join("\n")).toMatch(/blocked by the eval check/);
  });

  it("blocks a failing eval, and one that did not run whole", () => {
    const failed = world({ staged: ["src/a.ts"] }, ["tests/eval-gate.test.ts"]);
    expect(gate.runGate({ exec: failed.exec, out: (t) => failed.out.push(t) })).toBe(1);
    expect(failed.out.join("\n")).toMatch(/blocked by the eval check/);

    const skipped = world(
      { staged: ["src/a.ts"] },
      [],
      " Test Files  5 passed (5)\n      Tests  8 passed | 1 skipped (9)\n",
    );
    expect(gate.runGate({ exec: skipped.exec, out: (t) => skipped.out.push(t) })).toBe(1);
    expect(skipped.out.join("\n")).toMatch(/eval FAILED: a test was skipped/);
    expect(fs.existsSync(skipped.stamp)).toBe(false);
  });

  it("refuses a partial staging before running anything", () => {
    const w = world({ staged: ["src/a.ts"], unstaged: ["src/b.ts"] });
    expect(gate.runGate({ exec: w.exec, out: (t) => w.out.push(t) })).toBe(1);
    expect(w.checks()).toEqual([]);
    expect(w.out.join("\n")).toMatch(/Stage, stash or remove/);
  });

  it("reads paths NUL-separated, so a moved file and a non-ASCII name are not exempt", () => {
    // A rename into docs/ is listed under both names (--no-renames), and the source is gated.
    const moved = world({ staged: ["docs/limits.md", "src/config/limits.ts"] });
    expect(gate.runGate({ exec: moved.exec, out: (t) => moved.out.push(t) })).toBe(0);
    expect(moved.checks()).toHaveLength(5);
    // Untracked files are refused by their real names, not quoted or trimmed ones.
    const named = world({ staged: ["src/a.ts"], untracked: ["src/ü.ts", "src/with space .ts"] });
    expect(gate.runGate({ exec: named.exec, out: (t) => named.out.push(t) })).toBe(1);
    expect(named.out.join("\n")).toContain("untracked:  src/ü.ts");
    expect(named.out.join("\n")).toContain("untracked:  src/with space .ts");
  });

  it("refuses a staged deletion whose file is still on disk", () => {
    const w = world({ staged: ["vitest.config.ts"], deleted: ["vitest.config.ts", "src/gone.ts"] });
    const code = gate.runGate({
      exec: w.exec,
      out: (t) => w.out.push(t),
      exists: (p) => p === "vitest.config.ts",
    });
    expect(code).toBe(1);
    expect(w.out.join("\n")).toMatch(/still on disk: vitest\.config\.ts/);
    expect(w.out.join("\n")).not.toMatch(/src\/gone\.ts/);
  });

  it("blocks cleanly when git cannot be read", () => {
    const w = world({ gitFails: true });
    expect(gate.runGate({ exec: w.exec, out: (t) => w.out.push(t) })).toBe(1);
    expect(w.out.join("\n")).toMatch(/could not read the change/);
    expect(w.checks()).toEqual([]);
  });

  it("with --all, asks git nothing and writes no stamp", () => {
    const w = world({});
    expect(gate.runGate({ exec: w.exec, out: (t) => w.out.push(t), all: true })).toBe(0);
    expect(w.ran.filter((r) => r.cmd === "git")).toEqual([]);
    expect(fs.existsSync(w.stamp)).toBe(false);
  });

  it("refuses a Node too old for node:sqlite", () => {
    const w = world({ staged: ["src/a.ts"] });
    expect(gate.runGate({ exec: w.exec, out: (t) => w.out.push(t), version: "22.4.0" })).toBe(1);
    expect(w.ran).toEqual([]);
  });

  it("gives the checks a short allowlisted environment", () => {
    expect(
      gate.cleanEnv({
        GIT_INDEX_FILE: "x",
        GIT_DIR: "y",
        NODE_OPTIONS: "--require evil.js",
        PB_DEBUG: "1",
        VITEST_MAX_THREADS: "1",
        PROJECT_BRAIN_HOME: "h",
        // No check may write the eval baseline it is judged against.
        EVAL_WRITE_BASELINE: "1",
        Path: "p",
        SystemRoot: "w",
        TEMP: "t",
      }),
    ).toEqual({ Path: "p", SystemRoot: "w", TEMP: "t", PB_GATE_FAST: "1" });
  });
});

describe("the --no-verify warning and the installer", () => {
  interface Check {
    warningFor(headTree: string, stamped: string | null): string | null;
  }
  interface Install {
    HOOKS_PATH: string;
    existingHooks(dir: string): string[];
  }
  const scripts = (name: string) => pathToFileURL(path.join(root, "scripts", name)).href;

  it("warns only when the committed tree is not the one the gate passed", async () => {
    const check = (await import(scripts("gate-check-commit.mjs"))) as Check;
    expect(check.warningFor("t1\n", "t1\n")).toBeNull();
    expect(check.warningFor("t2", "t1")).toMatch(/did not pass the Project Brain gate/);
    expect(check.warningFor("t2", "t1")).toMatch(/--no-verify, a rebase or a cherry-pick/);
    expect(check.warningFor("t2", null)).toMatch(/no gate pass is recorded/);
  });

  it("lists hooks the setting would hide, ignoring samples", async () => {
    const install = (await import(scripts("install-hooks.mjs"))) as Install;
    expect(install.HOOKS_PATH).toBe("scripts/hooks");
    const dir = tmpDir("pb-hooks-");
    fs.writeFileSync(path.join(dir, "pre-commit.sample"), "");
    fs.writeFileSync(path.join(dir, "pre-push"), "");
    // A linked hook counts too (a junction: file symlinks need admin rights on Windows).
    fs.symlinkSync(tmpDir("pb-hook-target-"), path.join(dir, "commit-msg"), "junction");
    expect(install.existingHooks(dir)).toEqual(["commit-msg", "pre-push"]);
    expect(install.existingHooks(path.join(dir, "missing"))).toEqual([]);
  });

  it.each([["pre-commit"], ["pre-merge-commit"]])(
    "ships a small %s hook that calls the gate and fails closed without node",
    (name) => {
      const hook = fs.readFileSync(path.join(root, "scripts", "hooks", name), "utf8");
      expect(hook.startsWith("#!/bin/sh\n")).toBe(true);
      expect(hook).not.toContain("\r");
      expect(hook).toMatch(/command -v node[^\n]*exit 1/);
      expect(hook).toMatch(/exec node scripts\/gate\.mjs\n$/);
    },
  );

  it("ships a post-commit hook that only warns", () => {
    const post = fs.readFileSync(path.join(root, "scripts", "hooks", "post-commit"), "utf8");
    expect(post).toMatch(/exec node scripts\/gate-check-commit\.mjs\n$/);
  });
});

describe("the harmful-change proof", () => {
  interface Mutation {
    id: string;
    file: string;
    find?: string;
    replace?: string;
    append?: string;
    caughtBy: RegExp;
  }
  interface Mutations {
    MUTATIONS: Mutation[];
    applyMutation(text: string, m: Mutation): string;
    assertInTemp(dir: string, tmp?: string): void;
    verdict(m: Mutation, status: number, output: string): { ok: boolean; why: string };
    removeCopy(dir: string, tmp?: string): void;
  }
  const load = async () =>
    (await import(
      pathToFileURL(path.join(root, "scripts", "gate-mutations.mjs")).href
    )) as Mutations;

  it("has the nine planned mutations, each applying to exactly one place in this checkout", async () => {
    const mut = await load();
    expect(mut.MUTATIONS.map((m) => m.id)).toEqual([
      "a-critical-not-first",
      "b-cross-project-leak",
      "c-label-dropped",
      "d-cap-raised",
      "e-source-check-removed",
      "f-self-approve-instruction",
      "g-required-rule-removed",
      "h-index-drops-critical",
      "i-reflex-without-proof",
    ]);
    for (const m of mut.MUTATIONS) {
      const text = fs.readFileSync(path.join(root, m.file), "utf8");
      expect(mut.applyMutation(text, m), m.id).not.toBe(text);
    }
  });

  it("refuses a mutation whose text is missing or ambiguous", async () => {
    const mut = await load();
    const m = { id: "x", file: "f", find: "aa", replace: "b", caughtBy: /x/ };
    expect(() => mut.applyMutation("no match", m)).toThrow(/occurs 0 times/);
    expect(() => mut.applyMutation("aa and aa", m)).toThrow(/occurs 2 times/);
    expect(mut.applyMutation("one aa here", m)).toBe("one b here");
  });

  it("works only inside the OS temp folder", async () => {
    const mut = await load();
    const tmp = tmpDir("pb-mut-root-");
    expect(() => {
      mut.assertInTemp(path.join(tmp, "copy"), tmp);
    }).not.toThrow();
    expect(() => {
      mut.assertInTemp(tmp, tmp);
    }).toThrow(/not inside/);
    expect(() => {
      mut.assertInTemp(root, tmp);
    }).toThrow(/not inside/);
  });

  it("counts a mutation as caught only when the gate fails by the expected check", async () => {
    const mut = await load();
    const d = mut.MUTATIONS.find((x) => x.id === "d-cap-raised");
    if (d === undefined) throw new Error("no mutation d");
    expect(mut.verdict(d, 0, "gate: passed").ok).toBe(false);
    // Another file failed, and limits-pin only ran and passed: not credited.
    const elsewhere = [
      " ✓ tests/limits-pin.test.ts (2 tests)",
      " FAIL  tests/other.test.ts > something",
      "gate: commit blocked by the safety check.",
    ].join("\n");
    expect(mut.verdict(d, 1, elsewhere).ok).toBe(false);
    const caught = mut.verdict(
      d,
      1,
      " FAIL  tests/limits-pin.test.ts > pinned limits\ngate: commit blocked by the safety check.",
    );
    expect(caught).toEqual({
      ok: true,
      why: "blocked by the safety check (FAIL tests/limits-pin.test.ts)",
    });
    // Vitest's colour codes, as it prints them when piped, do not hide the FAIL line.
    const coloured =
      "\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m tests/limits-pin.test.ts\u001b[2m > \u001b[22mpinned\n" +
      "gate: commit blocked by the safety check.";
    expect(mut.verdict(d, 1, coloured).ok).toBe(true);
    // Benchmark figures are credited only when non-zero.
    const a = mut.MUTATIONS.find((x) => x.id === "a-critical-not-first");
    if (a === undefined) throw new Error("no mutation a");
    const zero = "ordinary entries kept over an overflowed critical 0 (gate 0)";
    expect(mut.verdict(a, 1, zero).ok).toBe(false);
  });

  it("removes a copy without following its node_modules link", async () => {
    const mut = await load();
    const tmp = tmpDir("pb-mut-tmp-");
    const real = tmpDir("pb-mut-real-");
    fs.writeFileSync(path.join(real, "keep.txt"), "keep");
    const copy = path.join(tmp, "pb-mut-x");
    fs.mkdirSync(copy);
    fs.symlinkSync(real, path.join(copy, "node_modules"), "junction");
    mut.removeCopy(copy, tmp);
    expect(fs.existsSync(copy)).toBe(false);
    expect(fs.readFileSync(path.join(real, "keep.txt"), "utf8")).toBe("keep");
    expect(() => {
      mut.removeCopy(real, tmp);
    }).toThrow(/not inside/);
  });
});
