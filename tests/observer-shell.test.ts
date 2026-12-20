import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TUNING } from "../src/config/tuning.js";
import { snippetFor } from "../src/observer/shell-snippets.js";
import { syncRootsFile } from "../src/observer/spool.js";
import { cleanup, tmpDir } from "./helpers.js";

// The observer block, run in a real Windows PowerShell and a real Git Bash. Everything is a temp
// file: the block is sourced from a temp profile, the shells start without their own profiles,
// and HOME, USERPROFILE and APPDATA point at a temp folder. The "arguments" in the commands below
// are placeholders: the test is that no argument text, whatever it is, reaches the spool.

afterEach(cleanup);

// Starting a real shell is slow on a busy machine; the default 15 s is too tight for these.
vi.setConfig({ testTimeout: 90_000 });

const NL = String.fromCharCode(10);
const TAB = String.fromCharCode(9);
const win = process.platform === "win32";

function findBash(): string | null {
  const candidates = [
    process.env["PB_TEST_BASH"],
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
    win ? undefined : "/bin/bash",
  ];
  for (const c of candidates) if (c !== undefined && c !== "" && fs.existsSync(c)) return c;
  return null;
}

function findPowerShell(): string | null {
  if (!win) return null;
  const file = path.join(
    process.env["SystemRoot"] ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return fs.existsSync(file) ? file : null;
}

const BASH = findBash();
const POWERSHELL = findPowerShell();

/** `C:\x\y` as Git Bash writes it: `/c/x/y`. Elsewhere unchanged. */
function posix(file: string): string {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(file);
  return m === null || !win
    ? file
    : `/${(m[1] ?? "").toLowerCase()}/${(m[2] ?? "").replaceAll("\\", "/")}`;
}

interface Lab {
  home: string;
  root: string;
  inside: string;
  outside: string;
  sibling: string;
  spool: string;
  roots: string;
}

function lab(): Lab {
  const home = tmpDir("pb-shell-home-");
  const base = tmpDir("pb-shell-base-");
  const root = path.join(base, "AppDev");
  const inside = path.join(root, "proj");
  const outside = path.join(base, "elsewhere");
  const sibling = path.join(base, "AppDev2", "proj");
  for (const d of [inside, outside, sibling]) fs.mkdirSync(d, { recursive: true });
  const observe = path.join(home, "observe");
  fs.mkdirSync(observe, { recursive: true });
  const roots = path.join(observe, "roots.txt");
  syncRootsFile({ state: "ok", roots: [root], shell: true, transcripts: true }, roots);
  return { home, root, inside, outside, sibling, spool: path.join(observe, "spool.tsv"), roots };
}

function readSpool(l: Lab): string[][] {
  if (!fs.existsSync(l.spool)) return [];
  return fs
    .readFileSync(l.spool, "utf8")
    .split(NL)
    .filter((x) => x !== "")
    .map((x) => x.split(TAB));
}

let shimDirCache: string | null = null;
function shimDir(): string {
  if (shimDirCache !== null && fs.existsSync(shimDirCache)) return shimDirCache;
  const dir = tmpDir("pb-shell-shims-");
  const shims: Record<string, number> = { pnpm: 3, git: 128, mysql: 1 };
  for (const [name, code] of Object.entries(shims)) {
    fs.writeFileSync(
      path.join(dir, `${name}.cmd`),
      ["@exit /b " + String(code), ""].join(String.fromCharCode(13, 10)),
    );
  }
  shimDirCache = dir;
  return dir;
}

function runPowerShell(l: Lab, profile: string, commands: string[]) {
  const script = [`. '${profile}'`, ...commands, "exit"].join(NL) + NL;
  const result = spawnSync(POWERSHELL ?? "", ["-NoLogo", "-NoProfile"], {
    input: script,
    encoding: "utf8",
    timeout: 90_000,
    env: {
      ...process.env,
      PATH: `${shimDir()}${path.delimiter}${process.env["PATH"] ?? ""}`,
      USERPROFILE: l.home,
      HOME: l.home,
      APPDATA: path.join(l.home, "AppData"),
      XDG_CONFIG_HOME: path.join(l.home, ".config"),
      // With USERPROFILE moved, PowerShell wrote its module cache to a relative folder in the
      // checkout (Microsoft/Windows/PowerShell). Keep it in the temp home.
      PSModuleAnalysisCachePath: path.join(l.home, "ModuleAnalysisCache"),
    },
  });
  return { out: `${result.stdout}${result.stderr}`, status: result.status };
}

function runBash(l: Lab, profile: string, commands: string[]) {
  const script = ["unset HISTFILE", `. '${posix(profile)}'`, ...commands, "exit"].join(NL) + NL;
  const result = spawnSync(BASH ?? "", ["--norc", "--noprofile", "-i"], {
    input: script,
    encoding: "utf8",
    timeout: 90_000,
    env: {
      ...process.env,
      HOME: l.home,
      USERPROFILE: l.home,
      HISTFILE: "",
      XDG_CONFIG_HOME: path.join(l.home, ".config"),
    },
  });
  return { out: `${result.stdout}${result.stderr}`, status: result.status };
}

function psProfile(l: Lab, spool = l.spool): string {
  const file = path.join(tmpDir("pb-shell-prof-"), "profile.ps1");
  fs.writeFileSync(
    file,
    ["function prompt { 'OLD[' + $? + '] ' }", snippetFor("powershell", spool, l.roots), ""].join(
      "\r\n",
    ),
  );
  return file;
}

function bashProfile(l: Lab, spool = l.spool): string {
  const file = path.join(tmpDir("pb-shell-prof-"), "profile.sh");
  fs.writeFileSync(
    file,
    [
      "PS1='PBPROMPT> '",
      "PROMPT_COMMAND='echo SEEN-RC=$?'",
      snippetFor("bash", posix(spool), posix(l.roots)),
      "",
    ].join(NL),
  );
  return file;
}

/** Text that stands in for an argument. It must never appear in the spool. */
const MARK = "PLACEHOLDER7731";

describe.runIf(POWERSHELL !== null)("the block in Windows PowerShell", () => {
  // Real programs, not functions: a PowerShell function leaves $? true whatever it ran, a program
  // that exits non-zero does not. The shims are .cmd files on PATH that exit with a fixed code.
  const fns = "$null";

  it("records program, one subcommand word and the exit code, inside the roots only", () => {
    const l = lab();
    const { out } = runPowerShell(l, psProfile(l), [
      fns,
      `Set-Location '${l.inside}'`,
      "pnpm test",
      "git status",
      "Get-Item nonexistent-zz -ErrorAction SilentlyContinue",
      "Get-Date | Out-Null",
      "mytool zzword",
      "node scriptname",
      `Set-Location '${l.outside}'`,
      "pnpm test",
      `Set-Location '${l.sibling}'`,
      "pnpm install",
    ]);
    const rows = readSpool(l);
    const summary = rows.map((r) => [r[4], r[5], r[3], r[1], r[0]].map((x) => x ?? "").join("|"));
    expect(summary).toContain("pnpm|test|3|powershell|v1");
    expect(summary).toContain("git|status|128|powershell|v1");
    // Only a program with subcommands keeps a word; any other keeps its name alone.
    expect(summary).toContain("Get-Item||1|powershell|v1");
    expect(summary.some((x) => x.startsWith("mytool|"))).toBe(true);
    expect(
      summary.filter((x) => /mytool\|zzword|node\|scriptname|Get-Item\|nonexistent/.test(x)),
    ).toEqual([]);
    expect(summary).toContain("Get-Date||0|powershell|v1");
    expect(rows.every((r) => (r[6] ?? "").toLowerCase().startsWith(l.root.toLowerCase()))).toBe(
      true,
    );
    expect(rows.filter((r) => r[4] === "pnpm")).toHaveLength(1);
    expect(out).toContain("OLD[");
  });

  it("stops appending once the spool is at its size cap", () => {
    const l = lab();
    fs.writeFileSync(l.spool, "x".repeat(TUNING.shellSpoolMaxBytes + 10));
    runPowerShell(l, psProfile(l), [fns, `Set-Location '${l.inside}'`, "pnpm test", "git status"]);
    expect(fs.statSync(l.spool).size).toBe(TUNING.shellSpoolMaxBytes + 10);
  });

  it("a full spool leaves the user's last error alone", () => {
    const l = lab();
    fs.writeFileSync(l.spool, "x".repeat(TUNING.shellSpoolMaxBytes + 10));
    const { out } = runPowerShell(l, psProfile(l), [
      fns,
      `Set-Location '${l.inside}'`,
      "$Error.Clear()",
      "pnpm test",
      'Write-Output "FULL=$(@($Error | Where-Object { "$_" -match \'^full$\' }).Count)"',
    ]);
    expect(out).toContain("FULL=0");
  });

  it("records nothing once the roots file is empty", () => {
    const l = lab();
    fs.writeFileSync(l.roots, "");
    runPowerShell(l, psProfile(l), [fns, `Set-Location '${l.inside}'`, "pnpm test"]);
    expect(readSpool(l)).toEqual([]);
  });

  it("keeps argument text out of the spool, and drops assignments whole", () => {
    const l = lab();
    runPowerShell(l, psProfile(l), [
      fns,
      `Set-Location '${l.inside}'`,
      `curl.exe -H 'X-Header: ${MARK}' http://127.0.0.1:1`,
      `mysql -p${MARK}`,
      `$env:KEY='${MARK}'`,
      `$x = '${MARK}'`,
      `export TOKEN=${MARK}`,
      `git clone https://user:${MARK}@127.0.0.1:1/r`,
      `Set-Variable -Name k -Value ${MARK}`,
      `setx KEY ${MARK}`,
      `echo ${MARK}`,
      `TOKEN=${MARK} pnpm test`,
    ]);
    const text = fs.existsSync(l.spool) ? fs.readFileSync(l.spool, "utf8") : "";
    expect(text).not.toContain(MARK);
    const programs = readSpool(l).map((r) => `${r[4] ?? ""} ${r[5] ?? ""}`.trim());
    expect(programs).toContain("curl");
    expect(programs).toContain("mysql");
    expect(programs).toContain("git clone");
    expect(programs).toContain("echo");
    expect(programs.some((p) => /^(export|setx|set-variable|set)(\s|$)/i.test(p))).toBe(false);
    expect(programs.some((p) => p.includes("pnpm"))).toBe(false);
  });

  it("gives the original prompt the exit status it would have had, and still prints it", () => {
    const l = lab();
    const { out } = runPowerShell(l, psProfile(l), [
      `Set-Location '${l.inside}'`,
      "Get-Item nonexistent-zz -ErrorAction SilentlyContinue",
      "Get-Date | Out-Null",
    ]);
    expect(out).toContain("OLD[False]");
    expect(out).toContain("OLD[True]");
  });

  it("an error in the block changes neither the prompt nor the exit code", () => {
    const l = lab();
    const blocker = path.join(tmpDir("pb-shell-blocker-"), "afile");
    fs.writeFileSync(blocker, "x");
    const { out } = runPowerShell(l, psProfile(l, path.join(blocker, "spool.tsv")), [
      fns,
      `Set-Location '${l.inside}'`,
      "pnpm test",
      "'rc=' + $LASTEXITCODE",
      "Get-Date | Out-Null",
    ]);
    expect(out).toContain("rc=3");
    expect(out).toContain("OLD[True]");
    expect(fs.existsSync(path.join(blocker, "spool.tsv"))).toBe(false);
  });

  it("records nothing while the roots copy is empty or missing", () => {
    const l = lab();
    fs.writeFileSync(l.roots, "");
    runPowerShell(l, psProfile(l), [fns, `Set-Location '${l.inside}'`, "pnpm test"]);
    expect(readSpool(l)).toEqual([]);
    fs.rmSync(l.roots);
    runPowerShell(l, psProfile(l), [fns, `Set-Location '${l.inside}'`, "pnpm test"]);
    expect(readSpool(l)).toEqual([]);
  });

  it("is installed once, however many times the profile is loaded", () => {
    const l = lab();
    const profile = psProfile(l);
    runPowerShell(l, profile, [`. '${profile}'`, fns, `Set-Location '${l.inside}'`, "pnpm test"]);
    expect(readSpool(l).filter((r) => r[4] === "pnpm")).toHaveLength(1);
  });
});

describe.runIf(BASH !== null)("the block in Git Bash", () => {
  const fns = [
    "pnpm() { return 3; }",
    "git() { return 128; }",
    "mysql() { return 1; }",
    "curl() { return 22; }",
  ].join(NL);

  it("records program, one subcommand word and the exit code, inside the roots only", () => {
    const l = lab();
    const { out } = runBash(l, bashProfile(l), [
      fns,
      `cd '${posix(l.inside)}'`,
      "pnpm test",
      "git status",
      "false",
      "true",
      "mytool zzword",
      "node scriptname",
      `cd '${posix(l.outside)}'`,
      "pnpm test",
      `cd '${posix(l.sibling)}'`,
      "pnpm install",
    ]);
    const rows = readSpool(l);
    const summary = rows.map((r) => [r[4], r[5], r[3], r[1], r[0]].map((x) => x ?? "").join("|"));
    expect(summary).toContain("pnpm|test|3|bash|v1");
    expect(summary).toContain("git|status|128|bash|v1");
    expect(summary).toContain("false||1|bash|v1");
    expect(summary).toContain("true||0|bash|v1");
    expect(summary.some((x) => x.startsWith("mytool|"))).toBe(true);
    expect(summary.filter((x) => /mytool\|zzword|node\|scriptname/.test(x))).toEqual([]);
    expect(rows.filter((r) => r[4] === "pnpm")).toHaveLength(1);
    expect(rows.every((r) => (r[6] ?? "").toLowerCase().includes("appdev/proj"))).toBe(true);
    expect(out).toContain("PBPROMPT> ");
  });

  it("stops appending once the spool is at its size cap", () => {
    const l = lab();
    fs.writeFileSync(l.spool, "x".repeat(TUNING.shellSpoolMaxBytes + 10));
    runBash(l, bashProfile(l), [fns, `cd '${posix(l.inside)}'`, "pnpm test", "git status"]);
    expect(fs.statSync(l.spool).size).toBe(TUNING.shellSpoolMaxBytes + 10);
  });

  it("records nothing once the roots file is empty", () => {
    const l = lab();
    fs.writeFileSync(l.roots, "");
    runBash(l, bashProfile(l), [fns, `cd '${posix(l.inside)}'`, "pnpm test"]);
    expect(readSpool(l)).toEqual([]);
  });

  it("keeps argument text out of the spool, and drops assignments whole", () => {
    const l = lab();
    runBash(l, bashProfile(l), [
      fns,
      `cd '${posix(l.inside)}'`,
      `curl -H 'X-Header: ${MARK}' http://127.0.0.1:1`,
      `mysql -p${MARK}`,
      `export TOKEN=${MARK}`,
      `TOKEN=${MARK} pnpm test`,
      `git clone https://user:${MARK}@127.0.0.1:1/r`,
      `set -- ${MARK}`,
      `echo ${MARK}`,
      `declare KEY=${MARK}`,
      `x=${MARK}`,
    ]);
    const text = fs.existsSync(l.spool) ? fs.readFileSync(l.spool, "utf8") : "";
    expect(text).not.toContain(MARK);
    const programs = readSpool(l).map((r) => `${r[4] ?? ""} ${r[5] ?? ""}`.trim());
    expect(programs).toContain("curl");
    expect(programs).toContain("mysql");
    expect(programs).toContain("git clone");
    expect(programs).toContain("echo");
    expect(programs.some((p) => /^(export|set|declare)\b/i.test(p))).toBe(false);
    expect(programs.some((p) => p.includes("pnpm"))).toBe(false);
  });

  it("leaves the exit status for the next prompt command, and still prints the prompt", () => {
    const l = lab();
    const { out } = runBash(l, bashProfile(l), [
      fns,
      `cd '${posix(l.inside)}'`,
      "pnpm test",
      "true",
    ]);
    expect(out).toContain("SEEN-RC=3");
    expect(out).toContain("SEEN-RC=0");
    expect(out).toContain("PBPROMPT> ");
  });

  it("an error in the block changes neither the prompt nor the exit code", () => {
    const l = lab();
    const blocker = path.join(tmpDir("pb-shell-blocker-"), "afile");
    fs.writeFileSync(blocker, "x");
    const { out } = runBash(l, bashProfile(l, path.join(blocker, "spool.tsv")), [
      fns,
      `cd '${posix(l.inside)}'`,
      "pnpm test",
      "echo done",
    ]);
    expect(out).toContain("SEEN-RC=3");
    expect(out).toContain("done");
    expect(fs.existsSync(path.join(blocker, "spool.tsv"))).toBe(false);
  });

  it("records nothing while the roots copy is empty or missing", () => {
    const l = lab();
    fs.writeFileSync(l.roots, "");
    runBash(l, bashProfile(l), [fns, `cd '${posix(l.inside)}'`, "pnpm test"]);
    expect(readSpool(l)).toEqual([]);
    fs.rmSync(l.roots);
    runBash(l, bashProfile(l), [fns, `cd '${posix(l.inside)}'`, "pnpm test"]);
    expect(readSpool(l)).toEqual([]);
  });

  it("is installed once, however many times the profile is loaded", () => {
    const l = lab();
    const profile = bashProfile(l);
    runBash(l, profile, [`. '${posix(profile)}'`, fns, `cd '${posix(l.inside)}'`, "pnpm test"]);
    expect(readSpool(l).filter((r) => r[4] === "pnpm")).toHaveLength(1);
  });
});
