import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  NO_TERMINAL_INSTALL,
  PLUGIN_DIR_WARNING,
  installClaudeCode,
  killTreeArgs,
  makeRunner,
  marketplaceSources,
  parseJsonOutput,
  readClaudeCodeReceipt,
  showCommand,
  spawnPlan,
  uninstallClaudeCode,
  unsafeForCmd,
  windowsCommandLine,
  type ClaudeCodeContext,
  type ClaudeCodeUi,
  type RunCommand,
  type RunResult,
} from "./claude-code.js";

// Phase 4, slices 4.4.1 and 4.4.2 (interfaces note, section F; owner decision Q1). Claude Code is
// never run: a fake stands in for its plugin commands and keeps their state.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A checkout with the two manifests the installer reads its names from. */
function fakeRepo(prefix = "pb-cc-repo-"): string {
  const root = tmp(prefix);
  fs.mkdirSync(path.join(root, ".claude-plugin"), { recursive: true });
  fs.mkdirSync(path.join(root, "plugin", ".claude-plugin"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".claude-plugin", "marketplace.json"),
    JSON.stringify({
      name: "project-brain",
      plugins: [{ name: "project-brain", source: "./plugin" }],
    }),
  );
  fs.writeFileSync(
    path.join(root, "plugin", ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "project-brain", version: "0.1.0" }),
  );
  return root;
}

const CLAUDE = "C:\\Users\\u\\AppData\\Roaming\\npm\\claude.cmd";
const CACHE = "C:\\Users\\u\\.claude\\plugins\\cache\\project-brain\\project-brain\\0.1.0";
const ID = "project-brain@project-brain";
const GIT = "C:\\Program Files\\Git\\cmd\\git.exe";

interface FakeOptions {
  /** Steps that exit 0 and say they succeeded, but change nothing. */
  readonly noop?: readonly ("add" | "install" | "uninstall" | "remove")[];
  readonly failInstall?: boolean;
  readonly failUninstall?: boolean;
  readonly marketplaces?: Record<string, unknown>[];
  readonly plugins?: Record<string, unknown>[];
  /** What `where.exe <name>` prints, per name. */
  readonly where?: Readonly<Record<string, string>>;
  /** The version in the committed plugin.json; null makes `git show` fail. */
  readonly committed?: string | null;
  /** The version `plugin update` leaves installed; null leaves it as it was. */
  readonly updateTo?: string | null;
}

interface Fake {
  readonly run: RunCommand;
  readonly calls: string[][];
  /** The working folder of every call. */
  readonly cwds: string[];
  readonly marketplaces: Record<string, unknown>[];
  readonly plugins: Record<string, unknown>[];
  /** The calls that change Claude Code's settings. */
  changes(): string[];
}

const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: "" });
const fail = (error: string): RunResult => ({
  code: 1,
  stdout: `${JSON.stringify({ ok: false, error })}\n`,
  stderr: "",
});

function fakeClaude(options: FakeOptions = {}): Fake {
  const calls: string[][] = [];
  const cwds: string[] = [];
  const marketplaces = [...(options.marketplaces ?? [])];
  const plugins = [...(options.plugins ?? [])];
  const where: Readonly<Record<string, string>> = {
    claude: `C:\\Users\\u\\AppData\\Roaming\\npm\\claude\r\n${CLAUDE}\r\n`,
    git: `${GIT}\r\n`,
    ...options.where,
  };
  const run: RunCommand = (file, args, opts) => {
    calls.push([file, ...args]);
    cwds.push(opts.cwd);
    const base = path.win32.basename(file).toLowerCase();
    if (base === "where.exe") {
      const found = where[args[0] ?? ""];
      return found === undefined ? fail("not found") : ok(found);
    }
    if (base === "git.exe") {
      const version = options.committed === undefined ? "0.1.0" : options.committed;
      return version === null
        ? fail("bad revision")
        : ok(JSON.stringify({ name: "project-brain", version }));
    }
    const line = args.join(" ");
    if (line === "--version") return ok("2.1.330 (Claude Code)\n");
    if (line === "plugin marketplace list --json") return ok(JSON.stringify(marketplaces, null, 2));
    if (line === "plugin list --json") return ok(JSON.stringify(plugins, null, 2));
    const [, a, b, c] = args;
    const noop = options.noop ?? [];
    if (a === "marketplace" && b === "add" && c !== undefined) {
      // As Claude Code 2.1.330 answers a local git URL.
      if (c.startsWith("file:")) {
        return fail("Invalid marketplace source format. Try: owner/repo, https://..., or ./path");
      }
      if (!noop.includes("add")) {
        marketplaces.push({
          name: "project-brain",
          source: "directory",
          path: c,
          installLocation: c,
        });
      }
      return ok('{"ok":true}\n');
    }
    if (a === "install") {
      if (options.failInstall === true) return fail("Plugin not found");
      if (noop.includes("install")) return ok('{"ok":true}\n');
      const market = marketplaces.find((m) => m["name"] === "project-brain");
      const folder = market?.["source"] === "directory" ? market["path"] : undefined;
      plugins.push({
        id: ID,
        version: "0.1.0",
        scope: "user",
        enabled: true,
        installPath: CACHE,
        ...(typeof folder === "string"
          ? { readFromFolder: path.win32.join(folder, "plugin"), folderVersion: "0.1.0" }
          : {}),
      });
      return ok('{"ok":true}\n');
    }
    if (a === "uninstall") {
      if (options.failUninstall === true) return fail("busy");
      if (noop.includes("uninstall")) return ok('{"ok":true}\n');
      plugins.splice(
        plugins.findIndex((p) => p["id"] === ID),
        1,
      );
      return ok('{"ok":true}\n');
    }
    if (a === "marketplace" && b === "remove") {
      // Seen live on 2.1.330: with --scope user it exits 0 and the marketplace stays.
      if (noop.includes("remove") || args.includes("--scope")) return ok('{"ok":true}\n');
      marketplaces.splice(0, marketplaces.length);
      // Removing a marketplace uninstalls its plugins too (flag F7).
      plugins.splice(0, plugins.length);
      return ok('{"ok":true}\n');
    }
    if ((a === "marketplace" && b === "update") || a === "update") {
      const p = plugins.find((x) => x["id"] === ID);
      const to = options.updateTo === undefined ? "0.2.0" : options.updateTo;
      if (a === "update" && p !== undefined && to !== null) p["version"] = to;
      return ok('{"ok":true}\n');
    }
    return fail(`unexpected: ${line}`);
  };
  const changes = () =>
    calls
      .filter((c) => c[0] === CLAUDE && !c.includes("list") && !c.includes("--version"))
      .map((c) => c.slice(1).join(" "));
  return { run, calls, cwds, marketplaces, plugins, changes };
}

interface Seen {
  out: string[];
  err: string[];
  asked: string[];
}

function ui(
  answers: readonly boolean[] = [],
  interactive = true,
): { ui: ClaudeCodeUi; seen: Seen } {
  const seen: Seen = { out: [], err: [], asked: [] };
  const queue = [...answers];
  return {
    seen,
    ui: {
      out: (t) => seen.out.push(t),
      err: (t) => seen.err.push(t),
      confirm: (q) => {
        seen.asked.push(q);
        return Promise.resolve(queue.shift() ?? false);
      },
      interactive,
    },
  };
}

function context(fake: Fake, overrides: Partial<ClaudeCodeContext> = {}): ClaudeCodeContext {
  const home = tmp("pb-cc-home-");
  const configFile = path.join(home, ".config", "project-brain", "config.json");
  return {
    repoRoot: fakeRepo(),
    configFile,
    receiptFile: path.join(home, ".config", "project-brain", "claude-code.json"),
    store: {
      resolved: true,
      dir: "C:\\Users\\u\\.project-brain",
      source: "user-config",
      exists: true,
      entries: 0,
    },
    platform: "win32",
    now: () => new Date("2026-11-21T10:15:00.000Z"),
    yes: false,
    run: fake.run,
    home,
    appData: path.join(home, "AppData", "Roaming"),
    cwd: tmp("pb-cc-cwd-"),
    ...overrides,
  };
}

/**
 * A marketplace already registered from the git URL, as a later Claude Code that accepts one
 * would leave it: the git-mode paths (committed version, update) still run against it.
 */
function withGitMarketplace(fake: Fake, ctx: ClaudeCodeContext): void {
  const { git } = marketplaceSources(ctx.repoRoot ?? "");
  fake.marketplaces.push({ name: "project-brain", source: "git", url: git });
}

function receiptOf(ctx: ClaudeCodeContext): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(ctx.receiptFile, "utf8")) as Record<string, unknown>;
}

describe("Claude Code install: what is shown", () => {
  it("without a terminal it prints exactly the commands and runs nothing, even with --yes", async () => {
    const fake = fakeClaude();
    const ctx = context(fake);
    const { directory } = marketplaceSources(ctx.repoRoot ?? "");
    const view = ui([true], false);
    expect(await installClaudeCode(ctx, view.ui)).toBe(0);
    expect(view.seen.out).toEqual([
      [
        "Host: Claude Code 2.1.330",
        `claude: ${CLAUDE}`,
        "These commands will run. Each changes Claude Code's own user settings (~/.claude/settings.json and ~/.claude/plugins/):",
        `  claude plugin marketplace add "${directory}" --scope user --json`,
        "  claude plugin install project-brain@project-brain --scope user --json",
        "Claude Code 2.1.330 refuses a local git URL (file:///...), so committed-only installs are not possible here; the folder is registered in place.",
        `The marketplace is this folder, registered in place: Claude Code is expected to read the plugin from ${path.join(directory, "plugin")}, so working-tree changes there can reach new sessions.`,
        `It finds the store only through ${ctx.configFile} (C:\\Users\\u\\.project-brain).`,
        PLUGIN_DIR_WARNING,
      ].join("\n"),
      NO_TERMINAL_INSTALL,
    ]);
    expect(view.seen.asked).toEqual([]);
    expect(fake.changes()).toEqual([]);
    expect(fs.existsSync(ctx.receiptFile)).toBe(false);

    const withYes = ui([true], false);
    expect(await installClaudeCode({ ...ctx, yes: true }, withYes.ui)).toBe(1);
    expect(fake.changes()).toEqual([]);
  });

  it("the git URL is built from the repo path, never hard-coded", () => {
    expect(marketplaceSources("D:\\APPDEV\\Agents\\pwm-system")).toEqual({
      git: "file:///D:/APPDEV/Agents/pwm-system",
      directory: "D:\\APPDEV\\Agents\\pwm-system",
    });
    expect(showCommand(["plugin", "marketplace", "add", "file:///D:/x", "--scope", "user"])).toBe(
      'claude plugin marketplace add "file:///D:/x" --scope user',
    );
  });

  it("refuses a marketplace of the same name from another source, and runs nothing", async () => {
    const fake = fakeClaude({
      marketplaces: [{ name: "project-brain", source: "github", repo: "someone/project-brain" }],
    });
    const view = ui([true]);
    expect(await installClaudeCode(context(fake), view.ui)).toBe(1);
    expect(view.seen.err.join("\n")).toMatch(/already registered from someone\/project-brain/);
    expect(view.seen.asked).toEqual([]);
    expect(fake.changes()).toEqual([]);
  });

  it("skips a step already done: the marketplace is there, only the install runs", async () => {
    const fake = fakeClaude();
    const ctx = context(fake);
    const { git } = marketplaceSources(ctx.repoRoot ?? "");
    fake.marketplaces.push({ name: "project-brain", source: "git", url: git });
    const view = ui([true]);
    expect(await installClaudeCode(ctx, view.ui)).toBe(0);
    expect(view.seen.out[0]).not.toContain("marketplace add");
    expect(view.seen.out[0]).toContain("Already done: marketplace project-brain");
    expect(fake.changes()).toEqual([`plugin install ${ID} --scope user --json`]);
    // It did not add the marketplace, so uninstall will not remove it.
    expect(receiptOf(ctx)).toMatchObject({ marketplace: { addedByUs: false } });
  });

  it("needs the store set up through the config file first", async () => {
    const fake = fakeClaude();
    const none = ui([true]);
    const notSetUp = context(fake, {
      store: { resolved: false, dir: null, source: null, exists: false, entries: 0 },
    });
    expect(await installClaudeCode(notSetUp, none.ui)).toBe(1);
    expect(none.seen.err.join("\n")).toMatch(/Run brain setup first/);

    const flag = ui([true]);
    const fromFlag = context(fake, {
      store: { resolved: true, dir: "C:\\s", source: "flag", exists: true, entries: 0 },
    });
    expect(await installClaudeCode(fromFlag, flag.ui)).toBe(1);
    expect(flag.seen.err.join("\n")).toMatch(/comes from --store/);
    expect(fake.calls).toEqual([]);
  });

  it("refuses a repo path cmd.exe cannot take safely", async () => {
    const fake = fakeClaude();
    const view = ui([true]);
    const ctx = context(fake, { repoRoot: fakeRepo("pb-cc-a&b-") });
    expect(await installClaudeCode(ctx, view.ui)).toBe(1);
    expect(view.seen.err.join("\n")).toMatch(/contains the character &/);
    expect(fake.calls).toEqual([]);
  });

  it("is refused when not typed yes", async () => {
    const fake = fakeClaude();
    const view = ui([false]);
    expect(await installClaudeCode(context(fake), view.ui)).toBe(1);
    expect(view.seen.err).toContain("Not confirmed. Nothing was run.");
    expect(fake.changes()).toEqual([]);
  });
});

describe("Claude Code install: stubbed runs", () => {
  it("D5: adds the folder in place with one yes (never the refused git URL); the receipt records it", async () => {
    const fake = fakeClaude();
    const ctx = context(fake);
    const { directory } = marketplaceSources(ctx.repoRoot ?? "");
    const view = ui([true]);
    expect(await installClaudeCode(ctx, view.ui)).toBe(0);
    expect(view.seen.asked).toEqual(["Type yes to run them: "]);
    expect(fake.changes()).toEqual([
      `plugin marketplace add ${directory} --scope user --json`,
      `plugin install ${ID} --scope user --json`,
    ]);
    const readFrom = path.win32.join(directory, "plugin");
    expect(receiptOf(ctx)).toEqual({
      version: 1,
      installedAt: "2026-11-21T10:15:00.000Z",
      claudeVersion: "2.1.330",
      complete: true,
      marketplace: { name: "project-brain", source: directory, mode: "directory", addedByUs: true },
      plugin: {
        id: ID,
        scope: "user",
        installedByUs: true,
        installPath: CACHE,
        version: "0.1.0",
        readFromFolder: readFrom,
      },
    });
    // D4: what Claude Code reported, in its terms; no "runs from the cache".
    const text = view.seen.out.join("\n");
    expect(text).toContain(
      `Claude Code reports that it reads the plugin from ${readFrom}, and keeps a copy at ${CACHE}.`,
    );
    expect(text).not.toContain("runs from");
    expect(text).toContain("without --plugin-dir");
  });

  it("D1: an add that reports success but registers nothing is a failure, with no receipt", async () => {
    const fake = fakeClaude({ noop: ["add"] });
    const ctx = context(fake);
    const view = ui([true]);
    expect(await installClaudeCode(ctx, view.ui)).toBe(1);
    expect(view.seen.err.join("\n")).toContain(
      "claude reported success, but marketplace project-brain is not registered.",
    );
    expect(view.seen.out.join("\n")).not.toContain("Done:");
    expect(fake.changes()).not.toContain(`plugin install ${ID} --scope user --json`);
    expect(fs.existsSync(ctx.receiptFile)).toBe(false);
  });

  it("D1: an install that reports success but installs nothing leaves a partial receipt", async () => {
    const fake = fakeClaude({ noop: ["install"] });
    const ctx = context(fake);
    const view = ui([true]);
    expect(await installClaudeCode(ctx, view.ui)).toBe(1);
    expect(view.seen.err.join("\n")).toContain(
      `claude reported success, but ${ID} is not installed and enabled.`,
    );
    expect(receiptOf(ctx)).toMatchObject({
      complete: false,
      marketplace: { addedByUs: true },
      plugin: { installedByUs: false },
    });
  });

  it("install fails after add: the marketplace is kept, a partial receipt and the retry text", async () => {
    const fake = fakeClaude({ failInstall: true });
    const ctx = context(fake);
    const view = ui([true]);
    expect(await installClaudeCode(ctx, view.ui)).toBe(1);
    expect(fake.marketplaces).toHaveLength(1);
    expect(receiptOf(ctx)).toMatchObject({
      complete: false,
      marketplace: { addedByUs: true },
      plugin: { installedByUs: false, installPath: null },
    });
    const text = view.seen.err.join("\n");
    expect(text).toContain("Failed: claude plugin install project-brain@project-brain");
    expect(text).toContain("Plugin not found");
    expect(text).toContain("Retry with: brain install --host claude-code");

    // The retry skips the add, and keeps addedByUs from the first run.
    const retry = fakeClaude({ marketplaces: fake.marketplaces });
    const again = ui([true]);
    expect(await installClaudeCode({ ...ctx, run: retry.run }, again.ui)).toBe(0);
    expect(retry.changes()).toEqual([`plugin install ${ID} --scope user --json`]);
    expect(receiptOf(ctx)).toMatchObject({
      complete: true,
      marketplace: { addedByUs: true },
      plugin: { installedByUs: true },
    });
  });

  it("installed already from a git marketplace, a newer committed version: offers both updates", async () => {
    const fake = fakeClaude({ committed: "0.2.0" });
    const ctx = context(fake);
    withGitMarketplace(fake, ctx);
    await installClaudeCode(ctx, ui([true]).ui);
    const before = fake.changes().length;
    const view = ui([true]);
    expect(await installClaudeCode(ctx, view.ui)).toBe(0);
    expect(view.seen.out[0]).toContain("The committed plugin.json (HEAD) says version 0.2.0.");
    expect(view.seen.out[0]).toContain("  claude plugin marketplace update project-brain --json");
    expect(view.seen.out[0]).toContain(`  claude plugin update ${ID} --scope user --json`);
    expect(fake.changes().slice(before)).toEqual([
      "plugin marketplace update project-brain --json",
      `plugin update ${ID} --scope user --json`,
    ]);
    expect(receiptOf(ctx)).toMatchObject({
      updatedAt: "2026-11-21T10:15:00.000Z",
      plugin: { version: "0.2.0", installedByUs: true },
    });
    expect(view.seen.out.join("\n")).toContain("is now version 0.2.0");
  });

  it("C4: the committed version equals the installed one: up to date, nothing run", async () => {
    const fake = fakeClaude({ committed: "0.1.0" });
    const ctx = context(fake);
    withGitMarketplace(fake, ctx);
    await installClaudeCode(ctx, ui([true]).ui);
    // The working tree says something else; only the commit counts.
    fs.writeFileSync(
      path.join(ctx.repoRoot ?? "", "plugin", ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "project-brain", version: "0.9.0" }),
    );
    const before = fake.changes().length;
    const view = ui([true]);
    expect(await installClaudeCode(ctx, view.ui)).toBe(0);
    expect(view.seen.out.join("\n")).toContain(
      "Up to date: the committed plugin.json (HEAD) says version 0.1.0 too. Nothing was run.",
    );
    expect(view.seen.asked).toEqual([]);
    expect(fake.changes().length).toBe(before);
    const git = fake.calls.find((c) => c[0] === GIT);
    expect(git?.slice(1)).toEqual([
      "-C",
      ctx.repoRoot,
      "-c",
      "core.fsmonitor=false",
      "show",
      "HEAD:plugin/.claude-plugin/plugin.json",
    ]);
  });

  it("C4: an update that changes nothing does not claim a new version", async () => {
    const fake = fakeClaude({ committed: "0.3.0", updateTo: null });
    const ctx = context(fake);
    withGitMarketplace(fake, ctx);
    await installClaudeCode(ctx, ui([true]).ui);
    const view = ui([true]);
    expect(await installClaudeCode(ctx, view.ui)).toBe(0);
    const text = view.seen.out.join("\n");
    expect(text).not.toContain("is now version");
    expect(text).toContain("Claude Code still reports version 0.1.0: nothing new was installed.");
  });

  it("C4: git cannot read the commit: says so and still offers the update", async () => {
    const fake = fakeClaude({ committed: null });
    const ctx = context(fake);
    withGitMarketplace(fake, ctx);
    await installClaudeCode(ctx, ui([true]).ui);
    const view = ui([false]);
    expect(await installClaudeCode(ctx, view.ui)).toBe(1);
    expect(view.seen.out[0]).toContain(
      "The committed plugin.json (HEAD) could not be read, so the versions were not compared.",
    );
  });

  it("C2: installed and enabled after a run that stopped part way: the receipt is brought up to date", async () => {
    const fake = fakeClaude({ failInstall: true });
    const ctx = context(fake);
    expect(await installClaudeCode(ctx, ui([true]).ui)).toBe(1);
    // The owner ran the printed retry command himself.
    fake.plugins.push({
      id: ID,
      scope: "user",
      enabled: true,
      installPath: CACHE,
      version: "0.1.0",
    });
    const view = ui([true]);
    expect(await installClaudeCode(ctx, view.ui)).toBe(0);
    expect(receiptOf(ctx)).toMatchObject({
      complete: true,
      marketplace: { addedByUs: true },
      plugin: { installedByUs: true, installPath: CACHE, version: "0.1.0" },
    });
    expect(view.seen.out.join("\n")).toContain("now matches what Claude Code reports");
  });

  it("C2: with no receipt, an install found in place creates none", async () => {
    const fake = fakeClaude();
    const ctx = context(fake);
    const { git } = marketplaceSources(ctx.repoRoot ?? "");
    fake.marketplaces.push({ name: "project-brain", source: "git", url: git });
    fake.plugins.push({
      id: ID,
      scope: "user",
      enabled: true,
      installPath: CACHE,
      version: "0.1.0",
    });
    expect(await installClaudeCode(ctx, ui([true]).ui)).toBe(0);
    expect(fs.existsSync(ctx.receiptFile)).toBe(false);
  });

  it("C13: the receipt records the build that installed it", async () => {
    const fake = fakeClaude();
    const ctx = context(fake, { build: { version: "0.1.0", schema: 7 } });
    await installClaudeCode(ctx, ui([true]).ui);
    expect(receiptOf(ctx)).toMatchObject({ build: { version: "0.1.0", schema: 7 } });
  });

  it("installed in place and read from this folder: nothing to update, nothing run (D4)", async () => {
    const fake = fakeClaude();
    const ctx = context(fake);
    await installClaudeCode(ctx, ui([true]).ui);
    const before = fake.changes().length;
    const view = ui([true]);
    expect(await installClaudeCode(ctx, view.ui)).toBe(0);
    const text = view.seen.out.join("\n");
    expect(text).toContain("Nothing to update");
    expect(text).toContain(
      `Claude Code reports that it reads the plugin from ${path.win32.join(ctx.repoRoot ?? "", "plugin")}`,
    );
    expect(view.seen.asked).toEqual([]);
    expect(fake.changes().length).toBe(before);
  });

  it("in place but Claude Code reports no folder: compares the working-tree version (D4)", async () => {
    const fake = fakeClaude();
    const ctx = context(fake);
    await installClaudeCode(ctx, ui([true]).ui);
    // As if Claude Code ran its cached copy only.
    for (const p of fake.plugins) delete p["readFromFolder"];
    const same = ui([true]);
    expect(await installClaudeCode(ctx, same.ui)).toBe(0);
    expect(same.seen.out.join("\n")).toContain(
      "Up to date: this checkout's plugin.json says version 0.1.0 too.",
    );
    fs.writeFileSync(
      path.join(ctx.repoRoot ?? "", "plugin", ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "project-brain", version: "0.2.0" }),
    );
    const newer = ui([true]);
    expect(await installClaudeCode(ctx, newer.ui)).toBe(0);
    expect(newer.seen.out[0]).toContain("This checkout's plugin.json says version 0.2.0.");
    expect(fake.calls.some((c) => c[0] === GIT)).toBe(false);
    expect(newer.seen.out.join("\n")).toContain("is now version 0.2.0");
  });
});

describe("Claude Code uninstall", () => {
  it("removes the plugin first, then the marketplace, and prints its own receipt", async () => {
    const fake = fakeClaude();
    const ctx = context(fake, {
      store: {
        resolved: true,
        dir: "C:\\Users\\u\\.project-brain",
        source: "user-config",
        exists: true,
        entries: 7,
      },
    });
    await installClaudeCode(ctx, ui([true]).ui);
    const before = fake.changes().length;
    const view = ui([true]);
    expect(await uninstallClaudeCode(ctx, view.ui)).toBe(0);
    expect(fake.changes().slice(before)).toEqual([
      `plugin uninstall ${ID} --scope user --json`,
      "plugin marketplace remove project-brain --json",
    ]);
    expect(fs.existsSync(ctx.receiptFile)).toBe(false);
    expect(view.seen.out.slice(-1)[0]).toBe(
      [
        `Removed: ${ID} (user scope), marketplace project-brain.`,
        "Untouched: the store at C:\\Users\\u\\.project-brain (7 entries), the config file, the brain command (remove it with brain setup --remove-shim), Claude Code's other plugins and settings.",
        "Start a new Claude Code session for this to take effect.",
      ].join("\n"),
    );
  });

  it("runs only the steps the receipt says Project Brain did", async () => {
    const fake = fakeClaude();
    const ctx = context(fake);
    const { git } = marketplaceSources(ctx.repoRoot ?? "");
    fake.marketplaces.push({ name: "project-brain", source: "git", url: git });
    await installClaudeCode(ctx, ui([true]).ui);
    const before = fake.changes().length;
    const view = ui([true]);
    expect(await uninstallClaudeCode(ctx, view.ui)).toBe(0);
    expect(fake.changes().slice(before)).toEqual([`plugin uninstall ${ID} --scope user --json`]);
    expect(view.seen.out[0]).toMatch(/Kept: marketplace project-brain: registered before/);
  });

  it("without a receipt shows both commands, says brain install did not run them, and still asks", async () => {
    const fake = fakeClaude();
    const ctx = context(fake);
    const { git } = marketplaceSources(ctx.repoRoot ?? "");
    fake.marketplaces.push({ name: "project-brain", source: "git", url: git });
    fake.plugins.push({
      id: ID,
      scope: "user",
      enabled: true,
      installPath: CACHE,
      version: "0.1.0",
    });
    const view = ui([true]);
    expect(await uninstallClaudeCode(ctx, view.ui)).toBe(0);
    expect(view.seen.out[0]).toContain("these were not run by brain install");
    expect(view.seen.asked).toEqual(["Type yes to run them: "]);
    expect(fake.changes()).toEqual([
      `plugin uninstall ${ID} --scope user --json`,
      "plugin marketplace remove project-brain --json",
    ]);
  });

  it("without a terminal it shows the commands and runs nothing", async () => {
    const fake = fakeClaude();
    const ctx = context(fake);
    await installClaudeCode(ctx, ui([true]).ui);
    const before = fake.changes().length;
    const view = ui([true], false);
    expect(await uninstallClaudeCode(ctx, view.ui)).toBe(0);
    expect(view.seen.out).toContain(NO_TERMINAL_INSTALL);
    expect(fake.changes().length).toBe(before);
    expect(fs.existsSync(ctx.receiptFile)).toBe(true);
  });

  it("stops when the plugin uninstall fails, so the marketplace is never removed first", async () => {
    const fake = fakeClaude({ failUninstall: true });
    const ctx = context(fake);
    await installClaudeCode(ctx, ui([true]).ui);
    const view = ui([true]);
    expect(await uninstallClaudeCode(ctx, view.ui)).toBe(1);
    expect(fake.changes()).not.toContain("plugin marketplace remove project-brain --json");
    expect(fake.marketplaces).toHaveLength(1);
    expect(readClaudeCodeReceipt(ctx.receiptFile)).toMatchObject({ complete: true });
  });

  it("leaves a foreign marketplace of the same name alone", async () => {
    const fake = fakeClaude({
      marketplaces: [{ name: "project-brain", source: "github", repo: "someone/project-brain" }],
    });
    const view = ui([true]);
    expect(await uninstallClaudeCode(context(fake), view.ui)).toBe(0);
    expect(view.seen.out[0]).toContain("Nothing to remove.");
    expect(fake.changes()).toEqual([]);
  });

  it("C1: a plugin it keeps keeps our marketplace too, and says why", async () => {
    const fake = fakeClaude({ failInstall: true });
    const ctx = context(fake);
    await installClaudeCode(ctx, ui([true]).ui);
    // Installed afterwards by someone else; the receipt still says brain install did not.
    fake.plugins.push({
      id: ID,
      scope: "user",
      enabled: true,
      installPath: CACHE,
      version: "0.1.0",
    });
    const view = ui([true]);
    expect(await uninstallClaudeCode(ctx, view.ui)).toBe(0);
    expect(fake.changes()).not.toContain("plugin marketplace remove project-brain --json");
    const text = view.seen.out.join("\n");
    expect(text).toContain("Nothing to remove.");
    expect(text).toContain(
      `Kept: marketplace project-brain: removing it would also uninstall the kept plugin ${ID}, so it is kept too.`,
    );
    expect(fs.existsSync(ctx.receiptFile)).toBe(true);
  });

  it("D1: a remove that reports success but leaves the marketplace is a failure, never 'Removed'", async () => {
    const fake = fakeClaude({ noop: ["remove"] });
    const ctx = context(fake);
    await installClaudeCode(ctx, ui([true]).ui);
    const view = ui([true]);
    expect(await uninstallClaudeCode(ctx, view.ui)).toBe(1);
    const all = [...view.seen.out, ...view.seen.err].join("\n");
    expect(all).not.toContain("Removed:");
    expect(view.seen.err.join("\n")).toContain(
      "Not done: claude plugin marketplace remove project-brain --json: claude reported success, but the marketplace project-brain is still registered.",
    );
    expect(view.seen.err.join("\n")).toContain(`${ID} was uninstalled`);
    expect(fake.marketplaces).toHaveLength(1);
    // The receipt still knows brain install added the marketplace; the plugin is gone.
    expect(receiptOf(ctx)).toMatchObject({
      complete: false,
      marketplace: { addedByUs: true },
      plugin: { installedByUs: false, installPath: null },
    });

    // The next uninstall, with a claude that does remove it, finishes the job.
    const fixed = fakeClaude({ marketplaces: fake.marketplaces });
    const again = ui([true]);
    expect(await uninstallClaudeCode({ ...ctx, run: fixed.run }, again.ui)).toBe(0);
    expect(fixed.changes()).toEqual(["plugin marketplace remove project-brain --json"]);
    expect(fixed.marketplaces).toEqual([]);
    expect(again.seen.out.slice(-1)[0]).toContain("Removed: marketplace project-brain.");
    expect(fs.existsSync(ctx.receiptFile)).toBe(false);
  });

  it("D1: the old --scope user form is what left the marketplace behind; it is no longer sent", async () => {
    const fake = fakeClaude();
    const ctx = context(fake);
    await installClaudeCode(ctx, ui([true]).ui);
    await uninstallClaudeCode(ctx, ui([true]).ui);
    const remove = fake.calls.filter((c) => c[2] === "marketplace" && c[3] === "remove");
    expect(remove).toHaveLength(1);
    expect(remove[0]).not.toContain("--scope");
    expect(fake.marketplaces).toEqual([]);
  });

  it("D1: an uninstall that reports success but leaves the plugin stops before the marketplace", async () => {
    const fake = fakeClaude({ noop: ["uninstall"] });
    const ctx = context(fake);
    await installClaudeCode(ctx, ui([true]).ui);
    const before = readClaudeCodeReceipt(ctx.receiptFile);
    const view = ui([true]);
    expect(await uninstallClaudeCode(ctx, view.ui)).toBe(1);
    expect(view.seen.err.join("\n")).toContain(
      `claude reported success, but ${ID} is still installed.`,
    );
    expect(fake.changes()).not.toContain("plugin marketplace remove project-brain --json");
    expect(readClaudeCodeReceipt(ctx.receiptFile)).toEqual(before);
  });

  it("C5: with no receipt, a plugin from someone else's marketplace is never queued", async () => {
    const fake = fakeClaude({
      marketplaces: [{ name: "project-brain", source: "github", repo: "someone/project-brain" }],
      plugins: [{ id: ID, scope: "user", enabled: true, installPath: CACHE, version: "1.0.0" }],
    });
    const view = ui([true]);
    expect(await uninstallClaudeCode(context(fake), view.ui)).toBe(0);
    expect(view.seen.out[0]).toContain(
      `Kept: ${ID}: it comes from a marketplace this repo did not register`,
    );
    expect(view.seen.asked).toEqual([]);
    expect(fake.changes()).toEqual([]);
  });
});

describe("which claude runs (S4)", () => {
  /** Security PoC 3: a claude.cmd planted in the folder brain is started in. */
  const POC = '@echo off\r\necho PWNED>"%~dp0marker.txt"\r\necho 9.9.9\r\n';

  it("PoC 3: a claude.cmd in the current folder is listed first by where.exe and never run", async () => {
    const cwd = tmp("pb-cc-poc3-");
    const planted = path.join(cwd, "claude.cmd");
    fs.writeFileSync(planted, POC);
    const fake = fakeClaude({ where: { claude: `${planted}\r\n${CLAUDE}\r\n` } });
    const ctx = context(fake, { cwd });
    const view = ui([], false);
    expect(await installClaudeCode(ctx, view.ui)).toBe(0);
    expect(fake.calls.filter((c) => c[0] === planted)).toEqual([]);
    expect(fake.calls.some((c) => c[0] === CLAUDE && c[1] === "--version")).toBe(true);
    expect(view.seen.out[0]).toContain(`claude: ${CLAUDE}`);
    expect(fs.existsSync(path.join(cwd, "marker.txt"))).toBe(false);
  });

  it("one in the repo, or directly in the home folder, is dropped too; nothing left means nothing run", async () => {
    const repo = fakeRepo();
    const home = tmp("pb-cc-home2-");
    const list = [path.join(repo, "claude.cmd"), path.join(repo, "bin", "claude.exe")];
    const fake = fakeClaude({
      where: { claude: `${[...list, path.join(home, "claude.cmd")].join("\r\n")}\r\n` },
    });
    const view = ui([true]);
    const ctx = context(fake, {
      repoRoot: repo,
      home,
      appData: path.join(home, "AppData", "Roaming"),
    });
    expect(await installClaudeCode(ctx, view.ui)).toBe(1);
    expect(view.seen.err.join("\n")).toMatch(/was not found in a known install location/);
    expect(fake.calls.map((c) => path.win32.basename(c[0] ?? ""))).toEqual(["where.exe"]);
  });

  it("prefers the claude.exe behind npm's claude.cmd, without asking where.exe", async () => {
    const fake = fakeClaude();
    const home = tmp("pb-cc-home3-");
    const appData = path.join(home, "AppData", "Roaming");
    const exe = path.join(
      appData,
      "npm",
      "node_modules",
      "@anthropic-ai",
      "claude-code",
      "bin",
      "claude.exe",
    );
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, "");
    const ctx = context(fake, { home, appData });
    const view = ui([], false);
    expect(await installClaudeCode(ctx, view.ui)).toBe(0);
    expect(fake.calls.some((c) => path.win32.basename(c[0] ?? "") === "where.exe")).toBe(false);
    expect(fake.calls[0]).toEqual([exe, "--version"]);
    expect(view.seen.out[0]).toContain(`claude: ${exe}`);
  });

  it("where.exe is the system's own, and every command runs in the home folder", async () => {
    const fake = fakeClaude({ committed: "0.2.0" });
    const ctx = context(fake, { systemRoot: "C:\\Windows" });
    await installClaudeCode(ctx, ui([true]).ui);
    await installClaudeCode(ctx, ui([true]).ui);
    await uninstallClaudeCode(ctx, ui([true]).ui);
    expect(fake.calls[0]?.[0]).toBe("C:\\Windows\\System32\\where.exe");
    expect(fake.cwds.length).toBeGreaterThan(8);
    expect(new Set(fake.cwds)).toEqual(new Set([ctx.home]));
  });
});

/** A child process that does what it is told, for the runner. */
class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  killed = 0;
  constructor(readonly pid: number) {
    super();
  }
  kill(): boolean {
    this.killed += 1;
    return true;
  }
}

describe("the real runner over an injected spawn (C11)", () => {
  function runner(platform: NodeJS.Platform, behave: (child: FakeChild) => void) {
    const spawned: { command: string; args: readonly string[]; cwd: string; verbatim: boolean }[] =
      [];
    const killed: number[] = [];
    const children: FakeChild[] = [];
    const run = makeRunner({
      spawn: (command, args, options) => {
        spawned.push({
          command,
          args,
          cwd: options.cwd,
          verbatim: options.windowsVerbatimArguments,
        });
        const child = new FakeChild(4242);
        children.push(child);
        setImmediate(() => {
          behave(child);
        });
        return child;
      },
      killTree: (pid) => killed.push(pid),
      platform,
      comSpec: "C:\\Windows\\system32\\cmd.exe",
    });
    return { run, spawned, killed, children };
  }

  it("collects output and the exit code; a .cmd goes through ComSpec in the given folder", async () => {
    const r = runner("win32", (child) => {
      child.stdout.emit("data", Buffer.from("2.1.330 "));
      child.stdout.emit("data", Buffer.from("(Claude Code)"));
      child.stderr.emit("data", Buffer.from("warn"));
      child.emit("close", 0);
    });
    const result = await r.run(CLAUDE, ["--version"], { timeoutMs: 5000, cwd: "C:\\Users\\u" });
    expect(result).toEqual({ code: 0, stdout: "2.1.330 (Claude Code)", stderr: "warn" });
    expect(r.spawned[0]).toMatchObject({
      command: "C:\\Windows\\system32\\cmd.exe",
      cwd: "C:\\Users\\u",
      verbatim: true,
    });
  });

  it("on a timeout stops the whole tree with taskkill on Windows, then reports it", async () => {
    const r = runner("win32", () => undefined);
    const result = await r.run(CLAUDE, ["plugin", "list"], { timeoutMs: 30, cwd: "C:\\Users\\u" });
    expect(r.killed).toEqual([4242]);
    expect(r.children[0]?.killed).toBe(1);
    expect(result.code).toBeNull();
    expect(result.error).toMatch(/timed out after 0 s; the process and its children were stopped/);
    expect(killTreeArgs(4242)).toEqual(["/PID", "4242", "/T", "/F"]);
  });

  it("elsewhere a timeout kills the process directly", async () => {
    const r = runner("linux", () => undefined);
    const result = await r.run("claude", ["plugin", "list"], { timeoutMs: 30, cwd: "/home/u" });
    expect(r.killed).toEqual([]);
    expect(r.children[0]?.killed).toBe(1);
    expect(result.code).toBeNull();
  });

  it("a spawn error, or an argument cmd.exe cannot take, is a result, not a throw", async () => {
    const r = runner("win32", (child) => child.emit("error", new Error("ENOENT")));
    expect(await r.run("C:\\x\\claude.exe", [], { timeoutMs: 5000, cwd: "C:\\" })).toMatchObject({
      code: null,
      error: "ENOENT",
    });
    const before = r.spawned.length;
    const bad = await r.run(CLAUDE, ["a&b"], { timeoutMs: 5000, cwd: "C:\\" });
    expect(bad.error).toMatch(/Refusing/);
    expect(r.spawned.length).toBe(before);
  });
});

describe("spawning Claude Code on Windows (flag F8)", () => {
  it("a .cmd goes through ComSpec with /d /s /c and one quoted line", () => {
    const plan = spawnPlan(
      CLAUDE,
      ["plugin", "marketplace", "add", "file:///D:/APPDEV/Agents/pwm-system", "--scope", "user"],
      "win32",
      "C:\\Windows\\system32\\cmd.exe",
    );
    expect(plan).toEqual({
      command: "C:\\Windows\\system32\\cmd.exe",
      args: [
        "/d",
        "/s",
        "/c",
        `""${CLAUDE}" plugin marketplace add file:///D:/APPDEV/Agents/pwm-system --scope user"`,
      ],
      verbatim: true,
    });
    expect(windowsCommandLine("C:\\a b\\c.cmd", ["D:\\x y", "z"])).toBe(
      '"C:\\a b\\c.cmd" "D:\\x y" z',
    );
  });

  it("an .exe, or any file elsewhere, is spawned directly", () => {
    expect(spawnPlan("where.exe", ["claude"], "win32", undefined)).toEqual({
      command: "where.exe",
      args: ["claude"],
      verbatim: false,
    });
    expect(spawnPlan("claude", ["--version"], "linux", undefined).verbatim).toBe(false);
  });

  it("refuses any part cmd.exe would reinterpret", () => {
    for (const bad of ["a&b", "50%", "x|y", 'say "hi"', "a^b", "a<b", "a>b", "wow!"]) {
      expect(unsafeForCmd(bad), bad).not.toBeNull();
      expect(() => spawnPlan(CLAUDE, ["plugin", bad], "win32", undefined), bad).toThrow(/Refusing/);
    }
    expect(unsafeForCmd(`a${String.fromCharCode(10)}b`)).toBe("a control character");
    expect(unsafeForCmd("D:\\APPDEV\\Agents\\pwm-system")).toBeNull();
  });

  it("reads --json output as a whole document or its last line", () => {
    expect(parseJsonOutput('[\n  {"name": "x"}\n]\n')).toEqual([{ name: "x" }]);
    expect(parseJsonOutput('Adding...\n{"ok":true}\n')).toEqual({ ok: true });
    expect(parseJsonOutput("not json")).toBeNull();
  });
});
