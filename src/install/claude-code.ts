import fs from "node:fs";
import path from "node:path";
import { writeAtomic } from "./write-config.js";

/**
 * `brain install --host claude-code` and `brain uninstall --host claude-code` (Phase 4, slices
 * 4.4.1 and 4.4.2; interfaces note, section F, with owner decision Q1).
 *
 * The repo is registered as a Claude Code plugin marketplace through its git URL
 * (`file:///D:/...`), so Claude Code clones it and installs a copy of committed work only. If
 * Claude Code refuses that form, the owner is offered the in-place directory marketplace instead,
 * with a second typed yes. Every command is shown first and runs only after a typed yes at a
 * terminal; nothing runs without one, whatever `--yes` says. Commands go through an injected
 * `run`, so this file never spawns anything itself and tests stub it. A receipt records what
 * Project Brain did, and uninstall undoes only that: the plugin first, then the marketplace
 * (removing the marketplace first would uninstall the plugin as a side effect).
 *
 * The `claude` that runs is never one found in the folder brain was started in, or in the
 * repo: `where.exe` lists the current folder first, and even `claude --version` would run a
 * planted `claude.cmd` before any yes. Known install locations come first, and every command
 * runs with the user's home as its working folder.
 */

/** One command's outcome. `code` is null when it did not finish (timed out, or never started). */
export interface RunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Why it could not be started or was stopped, if so. */
  readonly error?: string | undefined;
}

export interface RunOptions {
  readonly timeoutMs: number;
  /** The working folder: always a neutral one (the user's home), never where brain was started. */
  readonly cwd: string;
}

export type RunCommand = (
  file: string,
  args: readonly string[],
  options: RunOptions,
) => RunResult | Promise<RunResult>;

/** Each command that changes Claude Code's settings may take this long. */
export const COMMAND_TIMEOUT_MS = 120_000;
/** Lookups (where, --version, the two lists, git show). */
export const QUERY_TIMEOUT_MS = 30_000;

export const RECEIPT_VERSION = 1;
const SCOPE = "user";

/** Beside the user config file: `~/.config/project-brain/claude-code.json`. */
export function claudeCodeReceiptFile(configFile: string): string {
  return path.join(path.dirname(configFile), "claude-code.json");
}

// ---------------------------------------------------------------------------------------------
// Spawning on Windows (flag F8)
// ---------------------------------------------------------------------------------------------

const CMD_SPECIAL = '"%!^&|<>';

/**
 * Why a value cannot be passed through cmd.exe safely, or null. cmd.exe expands `%` and `!`,
 * and `"`, `^`, `&`, `|`, `<`, `>` change how it splits the line; there is no quoting that is
 * safe for all of them, so they are refused instead.
 */
export function unsafeForCmd(value: string): string | null {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127) return "a control character";
    if (CMD_SPECIAL.includes(ch)) return `the character ${ch}`;
  }
  return null;
}

function quoteForCmd(part: string): string {
  return part === "" || /[\s]/.test(part) ? `"${part}"` : part;
}

/** The line cmd.exe runs: the program quoted, arguments quoted when they hold a space. */
export function windowsCommandLine(file: string, args: readonly string[]): string {
  return [`"${file}"`, ...args.map(quoteForCmd)].join(" ");
}

export interface SpawnPlan {
  readonly command: string;
  readonly args: readonly string[];
  /** Pass `windowsVerbatimArguments`: the line is already quoted for cmd.exe. */
  readonly verbatim: boolean;
}

/**
 * How to start `file`. Node 24 refuses to spawn a `.cmd` or `.bat` file directly (EINVAL), so on
 * Windows those go through `cmd.exe /d /s /c "<line>"`: `/d` skips AutoRun, `/s` strips exactly
 * the outer quotes. Every part is checked first, so nothing cmd.exe would reinterpret gets there.
 * Throws on a part that is not safe.
 */
export function spawnPlan(
  file: string,
  args: readonly string[],
  platform: NodeJS.Platform,
  comSpec: string | undefined,
): SpawnPlan {
  for (const part of [file, ...args]) {
    const bad = unsafeForCmd(part);
    if (bad !== null) {
      throw new Error(`Refusing to run ${path.basename(file)}: an argument contains ${bad}.`);
    }
  }
  if (platform === "win32" && /\.(cmd|bat)$/i.test(file)) {
    const shell = comSpec !== undefined && comSpec.trim() !== "" ? comSpec : "cmd.exe";
    return {
      command: shell,
      args: ["/d", "/s", "/c", `"${windowsCommandLine(file, args)}"`],
      verbatim: true,
    };
  }
  return { command: file, args, verbatim: false };
}

/** The `taskkill` arguments that stop a process and everything it started. */
export function killTreeArgs(pid: number): readonly string[] {
  return ["/PID", String(pid), "/T", "/F"];
}

/** The part of a child process the runner uses; Node's ChildProcess fits it. */
export interface ChildLike {
  readonly pid?: number | undefined;
  readonly stdout: { on(event: "data", listener: (chunk: Buffer) => void): unknown } | null;
  readonly stderr: { on(event: "data", listener: (chunk: Buffer) => void): unknown } | null;
  on(event: "close", listener: (code: number | null) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  kill(): boolean;
}

export interface RunnerDeps {
  spawn(
    command: string,
    args: readonly string[],
    options: { readonly cwd: string; readonly windowsVerbatimArguments: boolean },
  ): ChildLike;
  /** Stop a process tree (on Windows, `taskkill /PID <pid> /T /F`). */
  killTree(pid: number): void;
  readonly platform: NodeJS.Platform;
  readonly comSpec: string | undefined;
}

/**
 * The real `run`, over an injected spawn. On a timeout the whole process tree is stopped: a
 * `.cmd` runs under cmd.exe, and killing cmd.exe alone (what spawnSync's timeout does) would
 * leave claude.exe running and holding Claude Code's settings files.
 */
export function makeRunner(deps: RunnerDeps): RunCommand {
  return (file, args, options) =>
    new Promise<RunResult>((resolve) => {
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const text = (chunks: Buffer[]) => Buffer.concat(chunks).toString("utf8");
      let child: ChildLike;
      try {
        const plan = spawnPlan(file, args, deps.platform, deps.comSpec);
        child = deps.spawn(plan.command, plan.args, {
          cwd: options.cwd,
          windowsVerbatimArguments: plan.verbatim,
        });
      } catch (e) {
        resolve({
          code: null,
          stdout: "",
          stderr: "",
          error: e instanceof Error ? e.message : String(e),
        });
        return;
      }
      let settled = false;
      const finish = (result: RunResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        if (deps.platform === "win32" && child.pid !== undefined) {
          try {
            deps.killTree(child.pid);
          } catch {
            // Fall through to the plain kill.
          }
        }
        child.kill();
        finish({
          code: null,
          stdout: text(out),
          stderr: text(err),
          error: `timed out after ${String(Math.round(options.timeoutMs / 1000))} s; the process and its children were stopped`,
        });
      }, options.timeoutMs);
      child.stdout?.on("data", (chunk) => out.push(Buffer.from(chunk)));
      child.stderr?.on("data", (chunk) => err.push(Buffer.from(chunk)));
      child.on("error", (e) => {
        finish({ code: null, stdout: text(out), stderr: text(err), error: e.message });
      });
      child.on("close", (code) => {
        finish({ code, stdout: text(out), stderr: text(err) });
      });
    });
}

// ---------------------------------------------------------------------------------------------
// What is installed, and from where
// ---------------------------------------------------------------------------------------------

/** Names come from the repo's own manifests, never typed. */
export interface PluginIdentity {
  readonly marketplace: string;
  readonly plugin: string;
  /** `<plugin>@<marketplace>`. */
  readonly id: string;
  readonly version: string | null;
}

const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PLUGIN_MANIFEST = "plugin/.claude-plugin/plugin.json";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonText(text: string): unknown {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as unknown;
}

function readJsonFile(file: string): unknown {
  return parseJsonText(fs.readFileSync(file, "utf8"));
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** The marketplace and plugin names from `.claude-plugin/marketplace.json` and `plugin.json`. */
export function readIdentity(repoRoot: string): PluginIdentity | { readonly error: string } {
  const marketFile = path.join(repoRoot, ".claude-plugin", "marketplace.json");
  const pluginFile = path.join(repoRoot, ...PLUGIN_MANIFEST.split("/"));
  try {
    const market = readJsonFile(marketFile);
    const plugin = readJsonFile(pluginFile);
    const marketplace = isObject(market) ? str(market["name"]) : null;
    const pluginName = isObject(plugin) ? str(plugin["name"]) : null;
    const listed =
      isObject(market) && Array.isArray(market["plugins"])
        ? market["plugins"].some((p) => isObject(p) && p["name"] === pluginName)
        : false;
    if (marketplace === null || pluginName === null || !NAME.test(marketplace)) {
      return { error: `${marketFile} or ${pluginFile} has no usable name.` };
    }
    if (!NAME.test(pluginName) || !listed) {
      return { error: `${marketFile} does not list the plugin ${pluginName}.` };
    }
    return {
      marketplace,
      plugin: pluginName,
      id: `${pluginName}@${marketplace}`,
      version: isObject(plugin) ? str(plugin["version"]) : null,
    };
  } catch (err) {
    return {
      error: `Could not read the plugin manifests: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export type MarketplaceMode = "git" | "directory";

export interface MarketplaceSources {
  /** `file:///D:/APPDEV/Agents/pwm-system`: Claude Code clones committed work. */
  readonly git: string;
  /** `D:\APPDEV\Agents\pwm-system`: read in place, working tree and all. */
  readonly directory: string;
}

/** Both sources, built from the repo path (never hard-coded). */
export function marketplaceSources(repoRoot: string): MarketplaceSources {
  const directory = path.resolve(repoRoot);
  const forward = directory.replaceAll("\\", "/");
  return { git: forward.startsWith("/") ? `file://${forward}` : `file:///${forward}`, directory };
}

function sourceKey(value: string): string {
  return value
    .trim()
    .replaceAll("\\", "/")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
}

interface MarketplaceRow {
  readonly name: string;
  /** The source as Claude Code reports it (url, path or repo). */
  readonly source: string;
  readonly candidates: readonly string[];
}

interface PluginRow {
  readonly id: string;
  readonly scope: string;
  readonly enabled: boolean;
  readonly installPath: string | null;
  readonly version: string | null;
  /**
   * The folder Claude Code reports reading the plugin from (`readFromFolder` in `plugin list
   * --json`, seen on 2.1.330 for a directory marketplace). Null when it reports none.
   */
  readonly readFromFolder: string | null;
}

/** JSON from a command: the whole output, or else its last non-empty line (`--json`). */
export function parseJsonOutput(stdout: string): unknown {
  const whole = stdout.trim();
  try {
    return JSON.parse(whole) as unknown;
  } catch {
    const last = whole
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== "")
      .pop();
    if (last === undefined) return null;
    try {
      return JSON.parse(last) as unknown;
    } catch {
      return null;
    }
  }
}

function marketplaceRows(value: unknown): MarketplaceRow[] | null {
  if (!Array.isArray(value)) return null;
  const rows: MarketplaceRow[] = [];
  for (const item of value) {
    if (!isObject(item)) continue;
    const name = str(item["name"]);
    if (name === null) continue;
    const candidates = ["url", "path", "repo", "source"]
      .map((key) => str(item[key]))
      .filter((v): v is string => v !== null);
    const source = str(item["url"]) ?? str(item["path"]) ?? str(item["repo"]) ?? "unknown";
    rows.push({ name, source, candidates });
  }
  return rows;
}

function pluginRows(value: unknown): PluginRow[] | null {
  if (!Array.isArray(value)) return null;
  const rows: PluginRow[] = [];
  for (const item of value) {
    if (!isObject(item)) continue;
    const id = str(item["id"]);
    if (id === null) continue;
    rows.push({
      id,
      scope: str(item["scope"]) ?? "",
      enabled: item["enabled"] === true,
      installPath: str(item["installPath"]),
      version: str(item["version"]),
      readFromFolder: str(item["readFromFolder"]),
    });
  }
  return rows;
}

/** Which of our sources a marketplace was added from, or null when it is someone else's. */
function modeOf(row: MarketplaceRow, sources: MarketplaceSources): MarketplaceMode | null {
  const keys = row.candidates.map(sourceKey);
  if (keys.includes(sourceKey(sources.git))) return "git";
  if (keys.includes(sourceKey(sources.directory))) return "directory";
  return null;
}

// ---------------------------------------------------------------------------------------------
// Receipt
// ---------------------------------------------------------------------------------------------

export interface ClaudeCodeReceipt {
  readonly version: number;
  readonly installedAt: string;
  readonly updatedAt?: string | undefined;
  readonly claudeVersion: string;
  /** False when the run stopped part way (the marketplace added, the plugin not installed). */
  readonly complete: boolean;
  readonly marketplace: {
    readonly name: string;
    readonly source: string;
    readonly mode: MarketplaceMode;
    readonly addedByUs: boolean;
  };
  readonly plugin: {
    readonly id: string;
    readonly scope: string;
    readonly installedByUs: boolean;
    readonly installPath: string | null;
    readonly version: string | null;
    /** Where Claude Code reported reading the plugin from, if it said (see PluginRow). */
    readonly readFromFolder?: string | null | undefined;
  };
  /**
   * The bundle version and store schema of the build that ran the install or the last update.
   * `brain doctor` compares them with the build the brain command runs (version skew).
   */
  readonly build?: { readonly version: string; readonly schema: number } | undefined;
}

/** The receipt, null when there is none, or "bad" when it cannot be read. */
export function readClaudeCodeReceipt(file: string): ClaudeCodeReceipt | null | "bad" {
  if (!fs.existsSync(file)) return null;
  try {
    const value = readJsonFile(file);
    if (
      !isObject(value) ||
      !isObject(value["marketplace"]) ||
      !isObject(value["plugin"]) ||
      typeof value["marketplace"]["addedByUs"] !== "boolean" ||
      typeof value["plugin"]["installedByUs"] !== "boolean"
    ) {
      return "bad";
    }
    return value as unknown as ClaudeCodeReceipt;
  } catch {
    return "bad";
  }
}

function writeReceipt(file: string, receipt: ClaudeCodeReceipt): void {
  writeAtomic(file, `${JSON.stringify(receipt, null, 2)}\n`);
}

// ---------------------------------------------------------------------------------------------
// The commands
// ---------------------------------------------------------------------------------------------

export interface StoreFacts {
  readonly resolved: boolean;
  readonly dir: string | null;
  /** "user-config", "flag" or "env". */
  readonly source: string | null;
  readonly exists: boolean;
  readonly entries: number;
}

export interface ClaudeCodeContext {
  /** The Project Brain source checkout this runs from; the marketplace is that folder. */
  readonly repoRoot: string | undefined;
  readonly configFile: string;
  readonly receiptFile: string;
  readonly store: StoreFacts;
  readonly platform: NodeJS.Platform;
  readonly now: () => Date;
  /** `--yes` was given. It never replaces the typed yes; it only changes the exit code. */
  readonly yes: boolean;
  readonly run: RunCommand;
  /** The user's home: the working folder of every command, and the root of known locations. */
  readonly home: string;
  /** %APPDATA%: npm puts `claude.cmd` in `<appData>\npm`. */
  readonly appData: string;
  /** The folder brain was started in. A `claude` or `git` found under it is never run. */
  readonly cwd: string;
  /** %SystemRoot%, so `where.exe` is the system's own. */
  readonly systemRoot?: string | undefined;
  /** The version and schema of the build running this; recorded in the receipt. */
  readonly build?: { readonly version: string; readonly schema: number } | undefined;
  /** For tests; default fs.existsSync. */
  readonly exists?: ((file: string) => boolean) | undefined;
}

export interface ClaudeCodeUi {
  out(text: string): void;
  err(text: string): void;
  confirm(question: string): Promise<boolean>;
  readonly interactive: boolean;
}

export const NO_TERMINAL_INSTALL =
  "Nothing was run: this needs the owner at an interactive terminal, whatever --yes says. In Git Bash this can happen under mintty; run it from PowerShell or Windows Terminal.";

export const PLUGIN_DIR_WARNING =
  "Stop starting sessions with --plugin-dir; that would load the plugin twice (two blocks per prompt).";

export const ARGS = {
  marketplaceAdd: (source: string) => [
    "plugin",
    "marketplace",
    "add",
    source,
    "--scope",
    SCOPE,
    "--json",
  ],
  install: (id: string) => ["plugin", "install", id, "--scope", SCOPE, "--json"],
  uninstall: (id: string) => ["plugin", "uninstall", id, "--scope", SCOPE, "--json"],
  // No --scope: on 2.1.330 `--scope user` exited 0 and printed success, but the marketplace
  // stayed in ~/.claude/plugins/known_marketplaces.json (it is not a settings.json declaration).
  // Without --scope it is removed "from every scope". The result is checked afterwards anyway.
  marketplaceRemove: (name: string) => ["plugin", "marketplace", "remove", name, "--json"],
  marketplaceUpdate: (name: string) => ["plugin", "marketplace", "update", name, "--json"],
  update: (id: string) => ["plugin", "update", id, "--scope", SCOPE, "--json"],
  marketplaceList: () => ["plugin", "marketplace", "list", "--json"],
  pluginList: () => ["plugin", "list", "--json"],
} as const;

/** `git show HEAD:plugin/.claude-plugin/plugin.json`, with no fsmonitor hook from the repo. */
export function committedManifestArgs(repoRoot: string): readonly string[] {
  return ["-C", repoRoot, "-c", "core.fsmonitor=false", "show", `HEAD:${PLUGIN_MANIFEST}`];
}

/** How a command is shown: `claude` and its arguments, paths and URLs in quotes. */
export function showCommand(args: readonly string[]): string {
  return ["claude", ...args.map((a) => (/^[A-Za-z0-9@._=-]+$/.test(a) ? a : `"${a}"`))].join(" ");
}

function pathKey(file: string, platform: NodeJS.Platform): string {
  const resolved = (platform === "win32" ? path.win32 : path.posix).resolve(file);
  const forward = resolved.replaceAll("\\", "/").replace(/\/+$/, "");
  return platform === "win32" ? forward.toLowerCase() : forward;
}

/** True when `file` is `dir` or inside it. */
export function isInside(file: string, dir: string, platform: NodeJS.Platform): boolean {
  const f = pathKey(file, platform);
  const d = pathKey(dir, platform);
  return f === d || f.startsWith(`${d}/`);
}

/** The claude.exe an npm `claude.cmd` starts, beside it in node_modules. */
function exeBehindCmd(cmd: string): string {
  return path.win32.join(
    path.win32.dirname(cmd),
    "node_modules",
    "@anthropic-ai",
    "claude-code",
    "bin",
    "claude.exe",
  );
}

/**
 * Where a program may be taken from: never the folder brain was started in, never the repo, and
 * never the neutral working folder itself (where.exe searches that one first too).
 */
function trusted(ctx: ClaudeCodeContext, file: string): boolean {
  const untrusted = [ctx.cwd, ...(ctx.repoRoot === undefined ? [] : [ctx.repoRoot])];
  if (untrusted.some((dir) => isInside(file, dir, ctx.platform))) return false;
  return pathKey(path.win32.dirname(file), ctx.platform) !== pathKey(ctx.home, ctx.platform);
}

/** `where.exe <name>`, run as the system's own, each result checked. */
async function whereAll(ctx: ClaudeCodeContext, name: string): Promise<string[]> {
  const where =
    ctx.systemRoot === undefined || ctx.systemRoot.trim() === ""
      ? "where.exe"
      : path.win32.join(ctx.systemRoot, "System32", "where.exe");
  const result = await ctx.run(where, [name], { timeoutMs: QUERY_TIMEOUT_MS, cwd: ctx.home });
  if (result.code !== 0) return [];
  return result.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /\.(cmd|exe)$/i.test(l) && trusted(ctx, l));
}

/**
 * The claude to run, on Windows. Known install locations first, claude.exe before claude.cmd so
 * a timeout can stop it directly; then `where.exe`, with any result in the current folder or the
 * repo dropped. Null when there is none to trust.
 */
export async function findClaude(ctx: ClaudeCodeContext): Promise<string | null> {
  const exists = ctx.exists ?? fs.existsSync;
  const npmCmd = path.win32.join(ctx.appData, "npm", "claude.cmd");
  const known = [
    exeBehindCmd(npmCmd),
    path.win32.join(ctx.home, ".local", "bin", "claude.exe"),
    npmCmd,
  ];
  const fromKnown = known.find((f) => exists(f) && trusted(ctx, f));
  if (fromKnown !== undefined) return fromKnown;
  for (const found of await whereAll(ctx, "claude")) {
    if (/\.cmd$/i.test(found)) {
      const exe = exeBehindCmd(found);
      if (exists(exe) && trusted(ctx, exe)) return exe;
    }
    return found;
  }
  return null;
}

interface Claude {
  readonly file: string;
  readonly version: string;
}

async function locateClaude(ctx: ClaudeCodeContext): Promise<Claude | { readonly error: string }> {
  const file = ctx.platform === "win32" ? await findClaude(ctx) : "claude";
  if (file === null) {
    return {
      error:
        "Claude Code's claude command was not found in a known install location or on PATH (one in the current folder or the repo is never used). Nothing was run.",
    };
  }
  const version = await ctx.run(file, ["--version"], {
    timeoutMs: QUERY_TIMEOUT_MS,
    cwd: ctx.home,
  });
  if (version.code !== 0) {
    return { error: `${file} --version failed. Nothing was run.${detail(version)}` };
  }
  return { file, version: /\d+\.\d+\.\d+/.exec(version.stdout)?.[0] ?? "unknown" };
}

/**
 * The plugin version in the last commit (`git show HEAD:plugin/.claude-plugin/plugin.json`),
 * which is what Claude Code's clone installs. Null when git or the file cannot be read.
 */
export async function committedVersion(ctx: ClaudeCodeContext): Promise<string | null> {
  if (ctx.repoRoot === undefined) return null;
  const git =
    ctx.platform === "win32" ? (await whereAll(ctx, "git")).find((f) => /\.exe$/i.test(f)) : "git";
  if (git === undefined) return null;
  const result = await ctx.run(git, committedManifestArgs(ctx.repoRoot), {
    timeoutMs: QUERY_TIMEOUT_MS,
    cwd: ctx.home,
  });
  if (result.code !== 0) return null;
  try {
    const manifest = parseJsonText(result.stdout);
    return isObject(manifest) ? str(manifest["version"]) : null;
  } catch {
    return null;
  }
}

interface ClaudeState {
  readonly marketplaces: readonly MarketplaceRow[];
  readonly plugins: readonly PluginRow[];
}

async function readState(
  ctx: ClaudeCodeContext,
  claude: Claude,
): Promise<ClaudeState | { readonly error: string }> {
  const options = { timeoutMs: QUERY_TIMEOUT_MS, cwd: ctx.home };
  const markets = await ctx.run(claude.file, ARGS.marketplaceList(), options);
  const plugins = await ctx.run(claude.file, ARGS.pluginList(), options);
  const m = markets.code === 0 ? marketplaceRows(parseJsonOutput(markets.stdout)) : null;
  const p = plugins.code === 0 ? pluginRows(parseJsonOutput(plugins.stdout)) : null;
  if (m === null || p === null) {
    return {
      error: `Could not read what Claude Code has installed. Nothing was run.${detail(m === null ? markets : plugins)}`,
    };
  }
  return { marketplaces: m, plugins: p };
}

/** One short line on why a command failed. */
function detail(result: RunResult): string {
  const parsed = parseJsonOutput(result.stdout);
  const said =
    (isObject(parsed) ? (str(parsed["error"]) ?? str(parsed["message"])) : null) ??
    result.stderr
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== "")
      .pop() ??
    result.error ??
    null;
  const code = result.code === null ? "did not finish" : `exit ${String(result.code)}`;
  return ` (${code}${said === null ? "" : `: ${said}`})`;
}

/**
 * One command and what Claude Code must report afterwards. `check` reads the state again and
 * returns why the step did not take effect, or null. An exit code of 0 alone is not trusted:
 * on 2.1.330 `marketplace remove --scope user` exited 0 and changed nothing.
 */
interface Step {
  readonly args: readonly string[];
  readonly check: (state: ClaudeState) => string | null;
}

/** Runs each step in order and checks it took effect. Returns how many did. */
async function runSteps(
  ctx: ClaudeCodeContext,
  ui: ClaudeCodeUi,
  claude: Claude,
  steps: readonly Step[],
): Promise<{ readonly done: number; readonly failed: boolean }> {
  let done = 0;
  for (const { args, check } of steps) {
    let result: RunResult;
    try {
      result = await ctx.run(claude.file, args, { timeoutMs: COMMAND_TIMEOUT_MS, cwd: ctx.home });
    } catch (err) {
      result = {
        code: null,
        stdout: "",
        stderr: "",
        error: err instanceof Error ? err.message : String(err),
      };
    }
    if (result.code !== 0) {
      ui.err(`Failed: ${showCommand(args)}${detail(result)}`);
      return { done, failed: true };
    }
    const state = await readState(ctx, claude);
    const problem = "error" in state ? state.error : check(state);
    if (problem !== null) {
      ui.err(`Not done: ${showCommand(args)}: claude reported success, but ${problem}.`);
      return { done, failed: true };
    }
    ui.out(`Done: ${showCommand(args)}`);
    done += 1;
  }
  return { done, failed: false };
}

/** The checks each kind of step needs. */
function checks(identity: PluginIdentity, sources: MarketplaceSources) {
  const market = (s: ClaudeState) =>
    s.marketplaces.find((m) => m.name === identity.marketplace && modeOf(m, sources) !== null);
  const plugin = (s: ClaudeState) =>
    s.plugins.find((p) => p.id === identity.id && p.scope === SCOPE);
  return {
    added: (s: ClaudeState) =>
      market(s) === undefined ? `marketplace ${identity.marketplace} is not registered` : null,
    installed: (s: ClaudeState) =>
      plugin(s)?.enabled === true ? null : `${identity.id} is not installed and enabled`,
    uninstalled: (s: ClaudeState) =>
      plugin(s) === undefined ? null : `${identity.id} is still installed`,
    removed: (s: ClaudeState) =>
      s.marketplaces.some((m) => m.name === identity.marketplace)
        ? `the marketplace ${identity.marketplace} is still registered`
        : null,
    present: (s: ClaudeState) =>
      plugin(s) === undefined ? `${identity.id} is no longer installed` : null,
  };
}

interface Prepared {
  readonly identity: PluginIdentity;
  readonly sources: MarketplaceSources;
  readonly claude: Claude;
  readonly state: ClaudeState;
}

/** Everything both commands check before showing anything. Null after saying why not. */
async function prepare(ctx: ClaudeCodeContext, ui: ClaudeCodeUi): Promise<Prepared | null> {
  if (ctx.repoRoot === undefined) {
    ui.err(
      "This runs only from the Project Brain source checkout: the marketplace is that folder. Run it through the brain command setup wrote, or node <repo>/plugin/server/brain.mjs.",
    );
    return null;
  }
  const identity = readIdentity(ctx.repoRoot);
  if ("error" in identity) {
    ui.err(identity.error);
    return null;
  }
  const sources = marketplaceSources(ctx.repoRoot);
  const bad = unsafeForCmd(sources.directory);
  if (bad !== null) {
    ui.err(
      `${sources.directory} contains ${bad}, which cannot be passed to cmd.exe safely. Move the checkout to a path without " % ! ^ & | < >. Nothing was run.`,
    );
    return null;
  }
  const claude = await locateClaude(ctx);
  if ("error" in claude) {
    ui.err(claude.error);
    return null;
  }
  const state = await readState(ctx, claude);
  if ("error" in state) {
    ui.err(state.error);
    return null;
  }
  return { identity, sources, claude, state };
}

/** At a terminal, a typed yes; without one, the plan only. True to go ahead, else the exit code. */
async function typedYes(
  ctx: ClaudeCodeContext,
  ui: ClaudeCodeUi,
  question: string,
): Promise<true | number> {
  if (!ui.interactive) {
    ui.out(NO_TERMINAL_INSTALL);
    return ctx.yes ? 1 : 0;
  }
  if (await ui.confirm(question)) return true;
  ui.err("Not confirmed. Nothing was run.");
  return 1;
}

function storeLine(ctx: ClaudeCodeContext): string {
  return `It finds the store only through ${ctx.configFile} (${ctx.store.dir ?? "not set up"}).`;
}

function sourceText(mode: MarketplaceMode, sources: MarketplaceSources): string[] {
  return mode === "git"
    ? [
        `Claude Code clones the committed work of ${sources.directory} into its plugin cache: uncommitted changes are not installed.`,
        "To ship a change later: commit it, raise the version in plugin/.claude-plugin/plugin.json, commit again, then run brain install --host claude-code to update.",
      ]
    : [
        `The marketplace is this folder, registered in place: Claude Code is expected to read the plugin from ${path.join(sources.directory, "plugin")}, so working-tree changes there can reach new sessions.`,
      ];
}

/** What Claude Code reports about where the plugin is loaded from, in its own terms. */
export function whereLoaded(
  readFromFolder: string | null | undefined,
  installPath: string | null,
): string {
  if (readFromFolder !== null && readFromFolder !== undefined) {
    return `Claude Code reports that it reads the plugin from ${readFromFolder}${installPath === null ? "" : `, and keeps a copy at ${installPath}`}.`;
  }
  return installPath === null
    ? "Claude Code did not report where the plugin is."
    : `Claude Code reports the plugin at ${installPath}.`;
}

function headerOf(claude: Claude): string[] {
  return [`Host: Claude Code ${claude.version}`, `claude: ${claude.file}`];
}

/** `brain install --host claude-code`. */
export async function installClaudeCode(ctx: ClaudeCodeContext, ui: ClaudeCodeUi): Promise<number> {
  const store = ctx.store;
  if (!store.resolved || store.source !== "user-config" || !store.exists) {
    const why =
      store.resolved && store.source !== "user-config"
        ? ` The store here comes from ${store.source === "flag" ? "--store" : "PROJECT_BRAIN_HOME"}, but the installed plugin finds the store only through ${ctx.configFile}.`
        : "";
    ui.err(`Run brain setup first.${why} Nothing was run.`);
    return 1;
  }
  const ready = await prepare(ctx, ui);
  if (ready === null) return 1;
  const { identity, sources, claude, state } = ready;

  const market = state.marketplaces.find((m) => m.name === identity.marketplace);
  const mode = market === undefined ? null : modeOf(market, sources);
  if (market !== undefined && mode === null) {
    ui.err(
      `A marketplace named ${identity.marketplace} is already registered from ${market.source}, not from this repo. It was left alone and nothing was run. If it is stale, remove it with: ${showCommand(ARGS.marketplaceRemove(identity.marketplace))}`,
    );
    return 1;
  }
  const plugin = state.plugins.find((p) => p.id === identity.id && p.scope === SCOPE);
  const header = headerOf(claude);

  if (market !== undefined && mode !== null && plugin !== undefined) {
    if (!plugin.enabled) {
      ui.out(
        [
          ...header,
          `${identity.id} is installed (user scope) but disabled. Enable it with: claude plugin enable ${identity.id} --scope user`,
        ].join("\n"),
      );
      return 0;
    }
    reconcileReceipt(ctx, ui, claude, plugin);
    return update(ctx, ui, ready, mode, plugin, header);
  }

  // Owner decision Q1 was to register the git URL `file:///<repo>` so that only committed work is
  // installed. Claude Code 2.1.330 refuses every local git URL, live on 2026-11-21:
  //   claude plugin marketplace add "file:///D:/APPDEV/Agents/pwm-system" --scope user
  //   -> exit 1: "Invalid marketplace source format. Try: owner/repo, https://..., or ./path"
  // so the fallback the decision allows is used directly: the folder in place, with one yes.
  // A marketplace already registered from the git URL is still recognised (modeOf).
  const addMode: MarketplaceMode = mode ?? "directory";
  const verify = checks(identity, sources);
  const addStep: Step = { args: ARGS.marketplaceAdd(sources.directory), check: verify.added };
  const installStep: Step = { args: ARGS.install(identity.id), check: verify.installed };
  const steps: Step[] = market === undefined ? [addStep, installStep] : [installStep];
  const shown = [
    ...header,
    "These commands will run. Each changes Claude Code's own user settings (~/.claude/settings.json and ~/.claude/plugins/):",
    ...steps.map((s) => `  ${showCommand(s.args)}`),
    ...(market === undefined
      ? [
          "Claude Code 2.1.330 refuses a local git URL (file:///...), so committed-only installs are not possible here; the folder is registered in place.",
        ]
      : [`Already done: marketplace ${identity.marketplace} is registered from this repo.`]),
    ...sourceText(addMode, sources),
    storeLine(ctx),
    PLUGIN_DIR_WARNING,
  ];
  ui.out(shown.join("\n"));
  const go = await typedYes(ctx, ui, "Type yes to run them: ");
  if (go !== true) return go;

  const usedMode = addMode;
  let added = false;
  if (market === undefined) {
    const first = await runSteps(ctx, ui, claude, [addStep]);
    if (first.failed) {
      ui.err("The marketplace was not registered. No receipt was written.");
      return 1;
    }
    added = true;
  }

  const previous = readClaudeCodeReceipt(ctx.receiptFile);
  const earlier = previous === null || previous === "bad" ? null : previous;
  const receipt = (installed: boolean, found: PluginRow | undefined): ClaudeCodeReceipt => ({
    version: RECEIPT_VERSION,
    installedAt: ctx.now().toISOString(),
    claudeVersion: claude.version,
    complete: installed && found !== undefined,
    marketplace: {
      name: identity.marketplace,
      source: usedMode === "git" ? sources.git : sources.directory,
      mode: usedMode,
      addedByUs: added || (earlier?.marketplace.addedByUs ?? false),
    },
    plugin: {
      id: identity.id,
      scope: SCOPE,
      installedByUs: installed,
      installPath: found?.installPath ?? null,
      version: found?.version ?? null,
      readFromFolder: found?.readFromFolder ?? null,
    },
    ...(ctx.build === undefined ? {} : { build: ctx.build }),
  });

  const install = await runSteps(ctx, ui, claude, [installStep]);
  if (install.failed) {
    writeReceipt(ctx.receiptFile, receipt(false, undefined));
    ui.err(
      [
        `The marketplace ${identity.marketplace} is registered, but the plugin was not installed. The marketplace was kept; the receipt at ${ctx.receiptFile} records what was done.`,
        `Retry with: brain install --host claude-code (it skips the marketplace step), or run ${showCommand(ARGS.install(identity.id))} yourself.`,
      ].join("\n"),
    );
    return 1;
  }

  const after = await readState(ctx, claude);
  const found =
    "error" in after
      ? undefined
      : after.plugins.find((p) => p.id === identity.id && p.scope === SCOPE && p.enabled);
  writeReceipt(ctx.receiptFile, receipt(true, found));
  if (found === undefined) {
    ui.err(
      `The install command succeeded, but claude plugin list does not show ${identity.id} enabled at user scope. Check it with: claude plugin list`,
    );
    return 1;
  }
  ui.out(
    [
      `Installed ${identity.id} (user scope, version ${found.version ?? "unknown"}).`,
      whereLoaded(found.readFromFolder, found.installPath),
      `Receipt: ${ctx.receiptFile}`,
      "Start a new Claude Code session, without --plugin-dir, for it to take effect.",
    ].join("\n"),
  );
  return 0;
}

/**
 * The plugin is installed and enabled: bring a receipt that says otherwise (a run that stopped
 * part way, then the printed retry command) in line with what Claude Code reports, so doctor's
 * "stopped part way" clears. A missing receipt is not created: brain install did not install it.
 */
function reconcileReceipt(
  ctx: ClaudeCodeContext,
  ui: ClaudeCodeUi,
  claude: Claude,
  plugin: PluginRow,
): void {
  const previous = readClaudeCodeReceipt(ctx.receiptFile);
  if (previous === null || previous === "bad") return;
  // Installed from the marketplace Project Brain added counts as Project Brain's install.
  const installedByUs = previous.plugin.installedByUs || previous.marketplace.addedByUs;
  if (
    previous.complete &&
    previous.plugin.installedByUs === installedByUs &&
    previous.plugin.installPath === plugin.installPath &&
    previous.plugin.version === plugin.version &&
    (previous.plugin.readFromFolder ?? null) === plugin.readFromFolder
  ) {
    return;
  }
  writeReceipt(ctx.receiptFile, {
    ...previous,
    complete: true,
    claudeVersion: claude.version,
    plugin: {
      ...previous.plugin,
      installedByUs,
      installPath: plugin.installPath,
      version: plugin.version,
      readFromFolder: plugin.readFromFolder,
    },
  });
  ui.out(`The receipt ${ctx.receiptFile} now matches what Claude Code reports.`);
}

/** Installed already: a cloned copy is updated; one read in place has nothing to update. */
async function update(
  ctx: ClaudeCodeContext,
  ui: ClaudeCodeUi,
  ready: Prepared,
  mode: MarketplaceMode,
  plugin: PluginRow,
  header: readonly string[],
): Promise<number> {
  const { sources, claude } = ready;
  const installed = `${ready.identity.id} is installed (user scope, version ${plugin.version ?? "unknown"}).`;
  const ownFolder = path.join(sources.directory, "plugin");
  if (
    mode === "directory" &&
    plugin.readFromFolder !== null &&
    isInside(plugin.readFromFolder, ownFolder, ctx.platform) &&
    isInside(ownFolder, plugin.readFromFolder, ctx.platform)
  ) {
    ui.out(
      [
        ...header,
        installed,
        whereLoaded(plugin.readFromFolder, plugin.installPath),
        "Nothing to update: changes to that folder reach new sessions (or /reload-plugins).",
      ].join("\n"),
    );
    return 0;
  }
  // A git clone installs committed work, so its version is the committed one; a folder in place
  // that Claude Code copies instead is compared with the working tree.
  const target = mode === "git" ? await committedVersion(ctx) : ready.identity.version;
  const identity = { ...ready.identity, version: target };
  const where = mode === "git" ? "the committed plugin.json (HEAD)" : "this checkout's plugin.json";
  const whereTitle = where.charAt(0).toUpperCase() + where.slice(1);
  if (identity.version !== null && identity.version === plugin.version) {
    ui.out(
      [
        ...header,
        installed,
        whereLoaded(plugin.readFromFolder, plugin.installPath),
        `Up to date: ${where} says version ${identity.version} too. Nothing was run.`,
        "To ship a change: raise the version in plugin/.claude-plugin/plugin.json (and commit it, for a git marketplace), then run brain install --host claude-code.",
      ].join("\n"),
    );
    return 0;
  }
  const verify = checks(identity, sources);
  const steps: Step[] = [
    { args: ARGS.marketplaceUpdate(identity.marketplace), check: verify.added },
    { args: ARGS.update(identity.id), check: verify.present },
  ];
  ui.out(
    [
      ...header,
      installed,
      identity.version === null
        ? `${whereTitle} could not be read, so the versions were not compared.`
        : `${whereTitle} says version ${identity.version}.`,
      "These commands will run to update it:",
      ...steps.map((s) => `  ${showCommand(s.args)}`),
      ...sourceText(mode, sources),
      PLUGIN_DIR_WARNING,
    ].join("\n"),
  );
  const go = await typedYes(ctx, ui, "Type yes to run them: ");
  if (go !== true) return go;
  const result = await runSteps(ctx, ui, claude, steps);
  if (result.failed) return 1;
  const after = await readState(ctx, claude);
  const found =
    "error" in after
      ? undefined
      : after.plugins.find((p) => p.id === identity.id && p.scope === SCOPE);
  const previous = readClaudeCodeReceipt(ctx.receiptFile);
  if (previous !== null && previous !== "bad") {
    writeReceipt(ctx.receiptFile, {
      ...previous,
      updatedAt: ctx.now().toISOString(),
      claudeVersion: claude.version,
      plugin: {
        ...previous.plugin,
        installPath: found?.installPath ?? previous.plugin.installPath,
        version: found?.version ?? previous.plugin.version,
        readFromFolder: found?.readFromFolder ?? previous.plugin.readFromFolder ?? null,
      },
      ...(ctx.build === undefined ? {} : { build: ctx.build }),
    });
  }
  const now = found?.version ?? null;
  ui.out(
    now !== null && now !== plugin.version
      ? `Updated. ${identity.id} is now version ${now}. Start a new Claude Code session for it to take effect.`
      : `The update commands ran, but Claude Code still reports version ${now ?? plugin.version ?? "unknown"}: nothing new was installed. Claude Code installs a new copy only when the plugin's version changes.`,
  );
  return 0;
}

/** `brain uninstall --host claude-code`: the plugin first, then the marketplace. */
export async function uninstallClaudeCode(
  ctx: ClaudeCodeContext,
  ui: ClaudeCodeUi,
): Promise<number> {
  const ready = await prepare(ctx, ui);
  if (ready === null) return 1;
  const { identity, sources, claude, state } = ready;
  const read = readClaudeCodeReceipt(ctx.receiptFile);
  const receipt = read === "bad" ? null : read;
  if (read === "bad") {
    ui.err(`The receipt ${ctx.receiptFile} cannot be read; it is treated as missing.`);
  }

  const plugin = state.plugins.find((p) => p.id === identity.id && p.scope === SCOPE);
  const market = state.marketplaces.find((m) => m.name === identity.marketplace);
  const ours = market !== undefined && modeOf(market, sources) !== null;
  const verify = checks(identity, sources);
  const steps: Step[] = [];
  const skipped: string[] = [];
  let pluginKept = false;
  if (plugin !== undefined) {
    // The plugin id names the marketplace: one from someone else's marketplace is theirs.
    const fromOurs = ours || (market === undefined && receipt !== null);
    if (!fromOurs) {
      pluginKept = true;
      skipped.push(
        `${identity.id}: it comes from a marketplace this repo did not register, so it is kept.`,
      );
    } else if (receipt === null || receipt.plugin.installedByUs) {
      steps.push({ args: ARGS.uninstall(identity.id), check: verify.uninstalled });
    } else {
      pluginKept = true;
      skipped.push(`${identity.id}: installed before brain install ran, so it is kept.`);
    }
  }
  if (market !== undefined) {
    if (!ours) {
      skipped.push(
        `marketplace ${identity.marketplace}: registered from ${market.source}, not this repo, so it is kept.`,
      );
    } else if (pluginKept) {
      skipped.push(
        `marketplace ${identity.marketplace}: removing it would also uninstall the kept plugin ${identity.id}, so it is kept too. Remove both yourself if you want them gone.`,
      );
    } else if (receipt === null || receipt.marketplace.addedByUs) {
      steps.push({ args: ARGS.marketplaceRemove(identity.marketplace), check: verify.removed });
    } else {
      skipped.push(
        `marketplace ${identity.marketplace}: registered before brain install ran, so it is kept.`,
      );
    }
  }

  const header = headerOf(claude);
  if (steps.length === 0) {
    ui.out([...header, "Nothing to remove.", ...skipped.map((s) => `Kept: ${s}`)].join("\n"));
    // A kept plugin leaves the marketplace the receipt records in place, so the receipt stays.
    if (receipt !== null && !pluginKept) fs.rmSync(ctx.receiptFile, { force: true });
    return 0;
  }
  ui.out(
    [
      ...header,
      "These commands will run, in this order (removing the marketplace first would uninstall the plugin as a side effect):",
      ...steps.map((s) => `  ${showCommand(s.args)}`),
      ...(receipt === null
        ? [
            `No install receipt was found at ${ctx.receiptFile}: these were not run by brain install.`,
          ]
        : []),
      ...skipped.map((s) => `Kept: ${s}`),
    ].join("\n"),
  );
  const go = await typedYes(ctx, ui, "Type yes to run them: ");
  if (go !== true) return go;

  const result = await runSteps(ctx, ui, claude, steps);
  if (result.failed) {
    const pluginGone = result.done > 0 && steps[0]?.args[1] === "uninstall";
    if (pluginGone && receipt !== null) {
      // The plugin is gone; the marketplace is not. The receipt keeps addedByUs, so the next
      // uninstall still removes the marketplace brain install added.
      writeReceipt(ctx.receiptFile, {
        ...receipt,
        complete: false,
        plugin: {
          ...receipt.plugin,
          installedByUs: false,
          installPath: null,
          readFromFolder: null,
        },
      });
    }
    ui.err(
      [
        `Stopped. Nothing after that command was run${pluginGone ? `; ${identity.id} was uninstalled` : ""}.`,
        receipt === null
          ? "Check with: claude plugin marketplace list"
          : `The receipt ${ctx.receiptFile} still records what brain install added. Run brain uninstall --host claude-code again, or check with: claude plugin marketplace list`,
      ].join("\n"),
    );
    return 1;
  }
  if (!pluginKept && (receipt !== null || fs.existsSync(ctx.receiptFile))) {
    fs.rmSync(ctx.receiptFile, { force: true });
  }
  // Each step was checked against claude's own lists before it counts as removed.
  const removed = steps.map((s) =>
    s.args[1] === "uninstall"
      ? `${identity.id} (user scope)`
      : `marketplace ${identity.marketplace}`,
  );
  const storeText =
    ctx.store.resolved && ctx.store.dir !== null
      ? `the store at ${ctx.store.dir} (${String(ctx.store.entries)} entries)`
      : "the store";
  ui.out(
    [
      `Removed: ${removed.join(", ")}.`,
      ...skipped.map((s) => `Kept: ${s}`),
      `Untouched: ${storeText}, the config file, the brain command (remove it with brain setup --remove-shim), Claude Code's other plugins and settings.`,
      "Start a new Claude Code session for this to take effect.",
    ].join("\n"),
  );
  return 0;
}
