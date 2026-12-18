import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { VERSION } from "../config/limits.js";
import { sha256 } from "../safety/hash.js";
import { STORE_SCHEMA } from "../service/brain-service.js";
import { isInside, QUERY_TIMEOUT_MS, COMMAND_TIMEOUT_MS, type RunCommand } from "./claude-code.js";
import { HOST_ENV, SERVER_NAME } from "./hosts.js";
import { inspectPluginFolder, PLUGIN_NAME, RECORD, type InstallRecord } from "./plugin.js";

/**
 * `brain install|uninstall --host antigravity`: a self-contained Antigravity plugin
 * (`plugin.json`, `mcp_config.json`, a copy of brain.mjs and the skill, plus our `install.json`)
 * is staged in a temporary folder and installed with Antigravity's own `agy plugin install`,
 * which copies it to `~/.gemini/config/plugins/project-brain/`. Removal is `agy plugin
 * uninstall project-brain`, which deletes that whole folder, so it runs only when the folder holds
 * exactly the files we installed. Only a folder carrying our record is ever replaced or removed.
 * Antigravity's own config files are never written; `~/.gemini/config/mcp_config.json` is read
 * only to say whether an older install left a `project-brain` entry there.
 *
 * Hooks: not installed. The owner decided (2026-12-18) that this installer stays print-only for hooks until a
 * live check shows how Antigravity reads a plugin's `hooks.json`: it prints the file's text (context-only
 * hooks at SessionStart, PreInvocation and PostToolUse on `run_command`) and writes nothing of it, so the
 * plugin's files and `install.json` never hold one. The host stays level A and the agent is still told to
 * call `register_session` and `get_context`. Antigravity's shared `~/.gemini/config/hooks.json` is never
 * touched.
 */

const HOST = "antigravity";
/** Files copied from `plugin/antigravity/`; brain.mjs comes from the bundle itself. */
const STATIC_FILES = ["plugin.json", `skills/${PLUGIN_NAME}/SKILL.md`] as const;
const MCP_CONFIG = "mcp_config.json";
const HOOKS_FILE = "hooks.json";
const HOOK_TIMEOUT_SECONDS = 10;
/**
 * `agy` renames folders into place, and Windows often reports one busy ("Access is denied")
 * while Antigravity or a scanner looks at it: seen live, it took up to three tries.
 */
const INSTALL_TRIES = 5;
const RETRY_WAIT_MS = 2000;

export function antigravityConfigDir(home: string): string {
  return path.join(home, ".gemini", "config");
}

export function antigravityPluginDir(home: string): string {
  return path.join(antigravityConfigDir(home), "plugins", PLUGIN_NAME);
}

/** The MCP config an older (json-merge) install wrote to. Read only, never written. */
export function antigravityMcpConfigFile(home: string): string {
  return path.join(antigravityConfigDir(home), "mcp_config.json");
}

/**
 * The plugin's MCP server: the recorded Node runs the copy of brain.mjs. Antigravity expands
 * `${PLUGIN_ROOT}` in args (not in command), and runs the command without a shell.
 */
export function antigravityMcpConfig(nodePath: string): string {
  const servers = {
    [SERVER_NAME]: {
      command: nodePath,
      args: ["${PLUGIN_ROOT}/brain.mjs", "mcp"],
      env: { [HOST_ENV]: HOST },
    },
  };
  return `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`;
}

/**
 * Whether `mcp_config.json` already registers a `project-brain` server (an older install). Only
 * that one key is looked at: the file holds other servers' secrets, and nothing of it is shown.
 */
export function legacyMcpEntry(home: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(antigravityMcpConfigFile(home), "utf8"));
  } catch {
    return false;
  }
  if (typeof parsed !== "object" || parsed === null) return false;
  const servers = (parsed as Record<string, unknown>)["mcpServers"];
  return typeof servers === "object" && servers !== null && Object.hasOwn(servers, SERVER_NAME);
}

export const LEGACY_NOTICE = (home: string): string =>
  `Note: ${antigravityMcpConfigFile(home)} also registers a "${SERVER_NAME}" server, left by an older install. With the plugin it would run twice: remove that entry yourself (agy mcp remove ${SERVER_NAME}, or Antigravity's MCP settings). It was not changed.`;

const forward = (file: string): string => file.replaceAll("\\", "/");

/**
 * The plugin's hooks: each runs one fixed command, the recorded Node and the plugin's own copy of
 * brain.mjs by absolute path (never `./brain.mjs`, which would depend on the working folder). No
 * pre-tool hook: its reply must carry a `decision`, and nothing here answers one until a live
 * check shows what Antigravity does with it. The commands are quoted; whether Antigravity runs
 * them through a shell is not documented, so the live check says whether they start.
 */
export function antigravityHooksConfig(nodePath: string, pluginDir: string): string {
  const run = (event: string): string =>
    `"${forward(nodePath)}" "${forward(path.join(pluginDir, "brain.mjs"))}" hook ${event} --host ${HOST}`;
  const command = (event: string) => ({
    type: "command",
    command: run(event),
    timeout: HOOK_TIMEOUT_SECONDS,
  });
  const config = {
    [SERVER_NAME]: {
      enabled: true,
      SessionStart: [command("session-start")],
      PreInvocation: [command("pre-invocation")],
      PostToolUse: [{ matcher: "run_command", hooks: [command("post-tool-use")] }],
    },
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

export interface AntigravityInstallRequest {
  readonly home: string;
  /** The brain.mjs being run: the plugin's files are found beside it. */
  readonly bundlePath: string;
  readonly nodePath: string;
}

export type AntigravityInstallPlan =
  | {
      readonly ok: true;
      readonly dir: string;
      readonly record: InstallRecord;
      readonly files: ReadonlyMap<string, string>;
      /** The version being replaced, or null for a new install. */
      readonly replaces: string | null;
      readonly legacy: boolean;
    }
  | { readonly ok: false; readonly reason: string };

/** What an install would do, changing nothing. */
export function planAntigravityInstall(request: AntigravityInstallRequest): AntigravityInstallPlan {
  const refuse = (reason: string): AntigravityInstallPlan => ({ ok: false, reason });
  const bundle = path.resolve(request.bundlePath);
  const source = path.resolve(path.dirname(bundle), "..", "antigravity");
  if (!path.isAbsolute(request.nodePath)) {
    return refuse("Cannot install: the path of the running Node is not absolute.");
  }
  const files = new Map<string, string>();
  const wanted: [string, string][] = [
    ["brain.mjs", bundle],
    ...STATIC_FILES.map((file): [string, string] => [file, path.join(source, file)]),
  ];
  for (const [file, from] of wanted) {
    if (!fs.existsSync(from)) {
      return refuse(
        `Cannot install the Antigravity plugin: ${from} is missing. Run this command with the brain.mjs of a built Project Brain checkout (pnpm build).`,
      );
    }
    files.set(file, fs.readFileSync(from, "utf8"));
  }
  files.set(MCP_CONFIG, antigravityMcpConfig(request.nodePath));
  const found = inspectPluginFolder(antigravityPluginDir(request.home), HOST);
  if (found.state === "refused") return refuse(`Refusing to replace it. ${found.reason}`);
  if (found.state === "installed") {
    const mine = [...found.changed, ...found.unknown];
    if (mine.length > 0) {
      return refuse(
        `Refusing to replace ${found.dir}: changed or unknown files would be lost: ${mine.join(", ")}. Move them away, then run this again.`,
      );
    }
  }
  return {
    ok: true,
    dir: found.dir,
    files,
    record: {
      product: PLUGIN_NAME,
      host: HOST,
      version: VERSION,
      schema: STORE_SCHEMA,
      node: request.nodePath,
      files: Object.fromEntries([...files].map(([file, body]) => [file, sha256(body)])),
    },
    replaces: found.state === "installed" ? found.record.version : null,
    legacy: legacyMcpEntry(request.home),
  };
}

export type AntigravityUninstallPlan =
  | { readonly state: "absent"; readonly dir: string; readonly legacy: boolean }
  | { readonly state: "refused"; readonly reason: string }
  | {
      readonly state: "ready";
      readonly dir: string;
      readonly remove: readonly string[];
      readonly legacy: boolean;
    };

/**
 * `agy plugin uninstall` deletes the whole folder, so it may run only when the folder holds
 * nothing but the files we installed, unchanged.
 */
export function planAntigravityUninstall(home: string): AntigravityUninstallPlan {
  const found = inspectPluginFolder(antigravityPluginDir(home), HOST);
  const legacy = legacyMcpEntry(home);
  if (found.state === "absent") return { ...found, legacy };
  if (found.state === "refused") {
    return { state: "refused", reason: `Refusing to remove it. ${found.reason}` };
  }
  if (found.changed.length > 0 || found.unknown.length > 0) {
    const listed = [...found.changed, ...found.unknown].join(", ");
    return {
      state: "refused",
      reason: `Refusing to remove ${found.dir}: Antigravity's uninstall deletes the whole folder, and these files were changed or added since the install: ${listed}. Move them away, then run this again.`,
    };
  }
  const missing = new Set(found.missing);
  return {
    state: "ready",
    dir: found.dir,
    remove: Object.keys(found.record.files).filter((file) => !missing.has(file)),
    legacy,
  };
}

/** Write the plan into a fresh folder named after the plugin, for `agy plugin install`. */
export function stageAntigravityPlugin(
  plan: Extract<AntigravityInstallPlan, { ok: true }>,
  tmpRoot: string,
): string {
  const parent = fs.mkdtempSync(path.join(tmpRoot, "pb-antigravity-"));
  const dir = path.join(parent, PLUGIN_NAME);
  for (const [file, body] of plan.files) {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body, "utf8");
  }
  fs.writeFileSync(path.join(dir, RECORD), `${JSON.stringify(plan.record, null, 2)}\n`);
  return dir;
}

export interface AntigravityContext {
  readonly home: string;
  /** %LOCALAPPDATA%, where Antigravity installs agy. */
  readonly localAppData: string;
  /** Folders a program is never taken from: where brain was started, and the repo. */
  readonly untrusted: readonly string[];
  readonly bundlePath: string;
  readonly nodePath: string;
  readonly platform: NodeJS.Platform;
  /** %SystemRoot%, so `where.exe` is the system's own. */
  readonly systemRoot: string | undefined;
  readonly yes: boolean;
  /** Absent: nothing can be run, so nothing is installed or removed. */
  readonly run: RunCommand | undefined;
  /** Where the plugin is staged. Default: the system's temp folder. */
  readonly tmpRoot?: string | undefined;
  /** Wait between install tries. Default two seconds. */
  readonly retryWaitMs?: number | undefined;
  readonly exists?: ((file: string) => boolean) | undefined;
}

export interface AntigravityResult {
  readonly code: number;
  readonly lines: readonly string[];
}

/** Where a program may be taken from: never the folders named untrusted, nor the home folder. */
function trusted(ctx: AntigravityContext, file: string): boolean {
  if (ctx.untrusted.some((dir) => isInside(file, dir, ctx.platform))) return false;
  return path.win32.dirname(file).toLowerCase() !== path.win32.resolve(ctx.home).toLowerCase();
}

/**
 * The agy to run: its own install location first, then `where.exe agy` with any result in an
 * untrusted folder dropped. On other systems, `agy` from PATH. Null when there is none to trust.
 */
export async function findAgy(ctx: AntigravityContext): Promise<string | null> {
  if (ctx.platform !== "win32") return "agy";
  const exists = ctx.exists ?? fs.existsSync;
  const known = path.win32.join(ctx.localAppData, "agy", "bin", "agy.exe");
  if (exists(known) && trusted(ctx, known)) return known;
  if (ctx.run === undefined) return null;
  const where =
    ctx.systemRoot === undefined || ctx.systemRoot.trim() === ""
      ? "where.exe"
      : path.win32.join(ctx.systemRoot, "System32", "where.exe");
  const result = await ctx.run(where, ["agy"], { timeoutMs: QUERY_TIMEOUT_MS, cwd: ctx.home });
  if (result.code !== 0) return null;
  return (
    result.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => /\.exe$/i.test(l) && trusted(ctx, l)) ?? null
  );
}

function output(result: { stdout: string; stderr: string; error?: string | undefined }): string {
  return [result.error, result.stderr.trim(), result.stdout.trim()]
    .filter((t): t is string => t !== undefined && t !== "")
    .join("\n");
}

const NO_AGY =
  "Antigravity's agy command was not found in its install folder or on PATH (one in the current folder or the repo is never used).";

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function installAntigravity(ctx: AntigravityContext): Promise<AntigravityResult> {
  const lines: string[] = [];
  const fail = (...why: string[]): AntigravityResult => ({ code: 1, lines: [...lines, ...why] });
  const plan = planAntigravityInstall({
    home: ctx.home,
    bundlePath: ctx.bundlePath,
    nodePath: ctx.nodePath,
  });
  if (!plan.ok) return fail(plan.reason, "Nothing was written.");
  lines.push(
    `Folder: ${plan.dir}`,
    plan.replaces === null
      ? "A new install."
      : `Replaces the installed version ${plan.replaces} with ${plan.record.version}.`,
    `Files: ${[...plan.files.keys()].join(", ")}, ${RECORD}`,
    `Its MCP server runs ${plan.record.node} with the copy of brain.mjs, as ${HOST_ENV}=${HOST}. To upgrade, run this command again.`,
    `Runs: agy plugin install <a temporary copy of the plugin>`,
    "",
    `Hooks (not installed): the plugin carries none. After the live check in docs/evidence/vision-wave5c.md, save this as ${HOOKS_FILE} in ${plan.dir}. It adds context at SessionStart, PreInvocation and after each run_command, and never approves, denies or asks. The shape (a group named after the plugin, the timeout unit) follows Antigravity's docs and has not been seen working:`,
    antigravityHooksConfig(plan.record.node, plan.dir).trimEnd(),
  );
  if (plan.legacy) lines.push(LEGACY_NOTICE(ctx.home));
  if (!ctx.yes) {
    return {
      code: 0,
      lines: [...lines, "", "Nothing was written. Run the same command with --yes to apply it."],
    };
  }
  const run = ctx.run;
  const agy = run === undefined ? null : await findAgy(ctx);
  if (run === undefined || agy === null) return fail(NO_AGY, "Nothing was written.");
  const staged = stageAntigravityPlugin(plan, ctx.tmpRoot ?? os.tmpdir());
  try {
    for (let attempt = 1; ; attempt += 1) {
      const result = await run(agy, ["plugin", "install", staged], {
        timeoutMs: COMMAND_TIMEOUT_MS,
        cwd: ctx.home,
      });
      if (result.code === 0) break;
      const said = output(result);
      const busy = /access is denied|being used by another process/i.test(said);
      if (!busy || attempt >= INSTALL_TRIES) {
        return fail(`agy plugin install failed:`, said === "" ? "(no output)" : said);
      }
      await sleep(ctx.retryWaitMs ?? RETRY_WAIT_MS);
    }
  } finally {
    fs.rmSync(path.dirname(staged), { recursive: true, force: true });
  }
  const after = inspectPluginFolder(plan.dir, HOST);
  const exact =
    after.state === "installed" &&
    after.record.files["brain.mjs"] === plan.record.files["brain.mjs"] &&
    after.changed.length + after.missing.length + after.unknown.length === 0;
  if (!exact) {
    return fail(
      `agy reported success, but ${plan.dir} does not hold exactly what was installed. Check it with: brain doctor`,
    );
  }
  return {
    code: 0,
    lines: [
      ...lines,
      "",
      "Installed. Antigravity picks up a new plugin without a restart; after an upgrade, restart the server from its MCP Servers settings. Check with: brain doctor",
    ],
  };
}

export async function uninstallAntigravity(ctx: AntigravityContext): Promise<AntigravityResult> {
  const lines: string[] = [];
  const fail = (...why: string[]): AntigravityResult => ({ code: 1, lines: [...lines, ...why] });
  const plan = planAntigravityUninstall(ctx.home);
  if (plan.state === "refused") return fail(plan.reason, "Nothing was removed.");
  if (plan.legacy) lines.push(LEGACY_NOTICE(ctx.home));
  if (plan.state === "absent") {
    return { code: 0, lines: [...lines, `Nothing to remove: ${plan.dir} does not exist.`] };
  }
  lines.push(
    `Folder: ${plan.dir}`,
    `Files to remove: ${plan.remove.join(", ")}, ${RECORD}`,
    `Runs: agy plugin uninstall ${PLUGIN_NAME}`,
  );
  if (!ctx.yes) {
    return {
      code: 0,
      lines: [...lines, "", "Nothing was removed. Run the same command with --yes to apply it."],
    };
  }
  const run = ctx.run;
  const agy = run === undefined ? null : await findAgy(ctx);
  if (run === undefined || agy === null) return fail(NO_AGY, "Nothing was removed.");
  const result = await run(agy, ["plugin", "uninstall", PLUGIN_NAME], {
    timeoutMs: COMMAND_TIMEOUT_MS,
    cwd: ctx.home,
  });
  if (result.code !== 0) {
    const said = output(result);
    return fail("agy plugin uninstall failed:", said === "" ? "(no output)" : said);
  }
  if (fs.existsSync(plan.dir)) {
    return fail(
      `agy reported success, but ${plan.dir} is still there. Close Antigravity and run this again.`,
    );
  }
  return { code: 0, lines: [...lines, "", "Removed."] };
}
