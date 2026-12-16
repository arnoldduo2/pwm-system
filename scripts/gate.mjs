// The commit gate (Phase 5, stage 5.1). Run by the pre-commit and pre-merge-commit hooks, or:
//   node scripts/gate.mjs          check what is staged
//   node scripts/gate.mjs --all    run every check, whatever changed (used by gate-mutations.mjs)
//
// Every commit runs the secrets check. A commit that touches anything but docs runs the full set:
// the stale-bundle test, the benchmark scorecard, the eval ratchet and the instruction rules, and
// one Vitest run of the safety tests. The checks
// run on the working tree, so the gate refuses while unstaged changes, untracked files or a staged
// deletion still on disk could make the tree differ from what is being committed. On success it
// records the tree it passed, so the post-commit hook can warn about a commit that skipped it.
//
// The gate runs its own working-tree copy: a commit that weakens this file or its lists is gated
// by the weakened version. Such changes need a person's review (docs/operating-policy.md).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntryPoint } from "./lib/entry.mjs";

/**
 * Paths no shipped code or test reads: only the secrets check. Top-level agent instruction files
 * (CLAUDE.md, AGENTS.md, GEMINI.md) are not exempt, because hosts load them as instructions.
 * docs/ is exempt from the code checks, but it is agent-facing (tracked plans reach packs), and
 * the gate does not review prose.
 */
export const EXEMPT = [/^docs\//, /^(?!(?:CLAUDE|AGENTS|GEMINI)\.md$)[^/]+\.md$/i];

/** The tests that guard scope, safety, approvals, the pack cap and the plugin's instructions. */
export const SAFETY_FILES = [
  "tests/benchmark.test.ts",
  "tests/benchmark-fixtures.test.ts",
  "tests/security.test.ts",
  "tests/session-security.test.ts",
  "tests/learning-security.test.ts",
  "tests/proposals.test.ts",
  "tests/redact.test.ts",
  "tests/no-bypass.test.ts",
  "tests/hooks.test.ts",
  "tests/contract.test.ts",
  "tests/project-remove.test.ts",
  "tests/service.test.ts",
  "tests/plugin-prose.test.ts",
  "tests/limits-pin.test.ts",
  "tests/executables.test.ts",
  "tests/planted-program.test.ts",
  "tests/pointer-summary.test.ts",
  "tests/position.test.ts",
  "tests/secret-verdict.test.ts",
  "tests/review-reader.test.ts",
  "tests/review-reader-again.test.ts",
  "tests/review-silence.test.ts",
  "tests/review-temp.test.ts",
  "tests/review-rules.test.ts",
  "tests/review-hostfolder.test.ts",
  // The router's rules: the lanes, what is recorded and hidden, and the hand-up (wave 5b).
  "tests/router.test.ts",
  "tests/route-trace.test.ts",
  "tests/route-escalate.test.ts",
];

/**
 * The evals (wave 5a): retrieval against the committed baseline, and the rules every instruction
 * must still hold; and the router's lanes against theirs (wave 5b). Every file must run whole: a missing file or a skipped test fails the step.
 * They check that rules are written, not that a model follows them, and cover files in this
 * repository, not entries changed in a store.
 */
export const EVAL_FILES = [
  "tests/eval-fixtures.test.ts",
  "tests/eval-gate.test.ts",
  "tests/eval-instructions.test.ts",
  "tests/route-fixtures.test.ts",
  "tests/eval-route.test.ts",
];

const MIN_NODE = [22, 5];

/** Why a passing Vitest run of `files` still did not run all of them, or null when it did. */
export function incomplete(output, files) {
  // eslint-disable-next-line no-control-regex
  const plain = output.replace(/\u001b\[[0-9;]*m/g, "");
  const n = String(files.length);
  if (!new RegExp(`^\\s*Test Files\\s+${n} passed \\(${n}\\)`, "m").test(plain)) {
    return `not all of ${files.join(", ")} ran`;
  }
  return /^\s*Tests\s.*\b(?:skipped|todo)\b/m.test(plain) ? "a test was skipped" : null;
}

export function isExempt(file) {
  return EXEMPT.some((re) => re.test(file));
}

/** Split changed paths into exempt ones and ones that need the full run. */
export function classify(paths) {
  const exempt = [];
  const gated = [];
  for (const p of paths) (isExempt(p) ? exempt : gated).push(p);
  return { exempt, gated };
}

/**
 * What the gate will do for this change. `refuse` is set when the working tree could differ from
 * what is committed in a way the checks would see. `ghosts` are staged deletions whose file is
 * still on disk.
 */
export function planSteps({ staged, unstaged, untracked, ghosts = [], all = false }) {
  if (!all) {
    const dirty = unstaged.filter((p) => !isExempt(p));
    const loose = untracked.filter((p) => !isExempt(p));
    const kept = ghosts.filter((p) => !isExempt(p));
    if (dirty.length > 0 || loose.length > 0 || kept.length > 0) {
      return {
        refuse: [
          "The gate tests the working tree, and it differs from what is staged:",
          ...dirty.map((p) => `  not staged: ${p}`),
          ...loose.map((p) => `  untracked:  ${p}`),
          ...kept.map((p) => `  deleted in the commit but still on disk: ${p}`),
          "Stage, stash or remove these first. Nothing was committed.",
        ].join("\n"),
        steps: [],
      };
    }
  }
  const node = process.execPath;
  const vitest = path.join("node_modules", "vitest", "vitest.mjs");
  const secrets = { name: "secrets", cmd: node, args: ["scripts/check-secrets.mjs"] };
  const full = all || classify(staged).gated.length > 0;
  if (!full) return { refuse: null, steps: [secrets] };
  return {
    refuse: null,
    steps: [
      secrets,
      { name: "bundle", cmd: node, args: [vitest, "run", "tests/bundle.test.ts"] },
      {
        name: "benchmark",
        cmd: node,
        args: ["plugin/server/brain.mjs", "benchmark", "--fixtures", "tests/fixtures/benchmark"],
        show: true,
      },
      {
        name: "eval",
        cmd: node,
        args: [vitest, "run", "--reporter=default", "--disableConsoleIntercept", ...EVAL_FILES],
        files: EVAL_FILES,
        show: true,
      },
      {
        name: "safety",
        cmd: node,
        args: [vitest, "run", "--reporter=default", ...SAFETY_FILES],
      },
    ],
  };
}

/** The only variables the checks see, matched without regard to case (Windows varies it). */
const ALLOWED_ENV = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "NUMBER_OF_PROCESSORS",
  "LANG",
  "LC_ALL",
]);

/**
 * The environment for checks: a short allowlist. Git's variables (set inside a hook) would confuse
 * tests, and NODE_OPTIONS, debug switches or VITEST_* could weaken them.
 */
export function cleanEnv(env) {
  return {
    ...Object.fromEntries(Object.entries(env).filter(([k]) => ALLOWED_ENV.has(k.toUpperCase()))),
    // Shortens the rows that wait out a lock to measure latency; the full suite runs them whole.
    PB_GATE_FAST: "1",
  };
}

/** Paths from a `git ... -z` listing: NUL-separated, never quoted or trimmed. */
function paths(text) {
  return text.split("\0").filter((p) => p !== "");
}

/**
 * Run the gate. `exec(cmd, args, { clean })` runs a program from the repo root and returns
 * `{ status, output }`; `clean` asks for the allowlisted environment. Returns the exit code.
 */
export function runGate({
  exec,
  out,
  all = false,
  version = process.versions.node,
  exists = fs.existsSync,
}) {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major < MIN_NODE[0] || (major === MIN_NODE[0] && minor < MIN_NODE[1])) {
    out(`gate: Node ${version} is too old; node:sqlite needs ${MIN_NODE.join(".")} or newer.`);
    return 1;
  }
  const git = (...args) => {
    const r = exec("git", args, { clean: false });
    if (r.status !== 0) throw new GitError(args, r.output);
    return r.output;
  };
  let plan;
  try {
    // --no-renames lists a moved file under both names, so a move into docs/ is not exempt.
    const list = (...args) => paths(git(...args));
    plan = planSteps({
      staged: all ? [] : list("diff", "--cached", "--name-only", "--no-renames", "-z"),
      unstaged: all ? [] : list("diff", "--name-only", "--no-renames", "-z"),
      untracked: all ? [] : list("ls-files", "--others", "--exclude-standard", "-z"),
      ghosts: all
        ? []
        : list("diff", "--cached", "--name-only", "--no-renames", "--diff-filter=D", "-z").filter(
            (p) => exists(p),
          ),
      all,
    });
  } catch (err) {
    if (!(err instanceof GitError)) throw err;
    out(`gate: ${err.message}\ngate: commit blocked: the gate could not read the change.`);
    return 1;
  }
  if (plan.refuse !== null) {
    out(plan.refuse);
    return 1;
  }
  for (const step of plan.steps) {
    const r = exec(step.cmd, step.args, { clean: true });
    if (r.status !== 0) {
      out(`gate: ${step.name} FAILED`);
      out(r.output.trimEnd());
      out(`gate: commit blocked by the ${step.name} check.`);
      return 1;
    }
    const missed = step.files === undefined ? null : incomplete(r.output, step.files);
    if (missed !== null) {
      out(`gate: ${step.name} FAILED: ${missed}`);
      out(r.output.trimEnd());
      out(`gate: commit blocked by the ${step.name} check.`);
      return 1;
    }
    out(`gate: ${step.name} ok`);
    if (step.show === true) out(r.output.trimEnd());
  }
  if (!all) {
    // The tree being committed, for the post-commit warning. It is written before the commit
    // message is entered, so an aborted message leaves a stamp for this tree: a warning only.
    try {
      const tree = git("write-tree").trim();
      const stamp = git("rev-parse", "--git-path", "pb-gate-pass").trim();
      fs.writeFileSync(stamp, `${tree}\n`);
    } catch (err) {
      if (!(err instanceof GitError)) throw err;
      out(`gate: passed, but the pass could not be recorded (${err.message}).`);
    }
  }
  out(`gate: passed (${plan.steps.map((s) => s.name).join(", ")}).`);
  return 0;
}

class GitError extends Error {
  constructor(args, output) {
    super(`git ${args.join(" ")} failed: ${output.trim()}`);
    this.name = "GitError";
  }
}

/** Every check runs from the repo root, wherever the gate was started. */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function realExec(cmd, args, { clean }) {
  const r = spawnSync(cmd, args, {
    cwd: repoRoot,
    encoding: "utf8",
    env: clean ? cleanEnv(process.env) : process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) return { status: 1, output: String(r.error) };
  return { status: r.status ?? 1, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = runGate({
    exec: realExec,
    out: (t) => console.log(t),
    all: process.argv.includes("--all"),
    exists: (p) => fs.existsSync(path.join(repoRoot, p)),
  });
}
