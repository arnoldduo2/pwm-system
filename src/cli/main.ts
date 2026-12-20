import fs from "node:fs";
import path from "node:path";
import { STORE_ENV, VERSION } from "../config/limits.js";
import { defaultUserConfigFile, findDevRepoRoot } from "../config/store-path.js";
import { ARTIFACT_KINDS, type ArtifactKind } from "../domain/entry.js";
import { publicPack } from "../domain/pack.js";
import {
  claudeCodeReceiptFile,
  installClaudeCode,
  uninstallClaudeCode,
  type RunCommand,
} from "../install/claude-code.js";
import {
  applyOpencodeInstall,
  applyOpencodeUninstall,
  planOpencodeInstall,
  planOpencodeUninstall,
} from "../install/plugin.js";
import {
  HOSTS,
  HOST_ENV,
  INSTRUCTIONS_SNIPPET,
  SERVER_NAME,
  findHost,
  hostEnv,
  type HostSpec,
  type McpEntry,
} from "../install/hosts.js";
import { installAntigravity, uninstallAntigravity } from "../install/antigravity.js";
import { codexPlanLines } from "../install/codex.js";
import { renderDoctor, runDoctor } from "../install/doctor.js";
import { runObserve } from "./observe.js";
import {
  ANSWERS_MAX_BYTES,
  BootstrapAnswers,
  folderRefusal,
  mergeAllowlist,
  projectIdFor,
} from "../install/bootstrap.js";
import { runSetup, setupPaths, validateStorePath } from "../install/setup.js";
import {
  applyInstall,
  applyUninstall,
  backupPath,
  describeChange,
  planInstall,
  planUninstall,
  readIfExists,
  type UninstallOutcome,
} from "../install/write-config.js";
import { CHAT_APPROVAL_ENV, CHAT_APPROVAL_VALUE, type McpOptions } from "../mcp/server.js";
import { createClaudeCodeAdapter } from "../plugins/claude-code/hooks.js";
import { createAntigravityAdapter } from "../plugins/antigravity/adapter.js";
import { createCodexAdapter } from "../plugins/codex/adapter.js";
import { createOpenCodeAdapter } from "../plugins/opencode/adapter.js";
import type { Handoff } from "../domain/action.js";
import { traceList, traceReport } from "../render/trace-text.js";
import { adviceOf } from "../render/action-text.js";
import { runBenchmark } from "../service/benchmark.js";
import { pilotListFile, setPiloted } from "../config/pilot-list.js";
import {
  allowlistDir,
  allowlistFile,
  insideAllowlist,
  loadAllowlist,
} from "../config/allowlist.js";
import { MEMORY_ROLES, type MemoryRole, type RefreshResult } from "../domain/memory-files.js";
import { inline } from "../render/pack-text.js";
import { renderClassCard } from "../render/pack-text.js";
import { renderCaptureReport } from "../service/capture-report.js";
import { renderPilotReport } from "../service/pilot-report.js";
import { STORE_SCHEMA, createBrainService, type BrainService } from "../service/brain-service.js";
import { PortInUseError, UiRunningError } from "../ui/lock.js";
import { PageFilesMissingError } from "../ui/static.js";
import type { StartUiOptions } from "../ui/types.js";
import type { LinkChange } from "../memory/link-warnings.js";
import type { OwnerQueueItem } from "../service/learning-ops.js";
import type { WeeklyItem } from "../service/learning-pass-ops.js";

/** Everything the CLI touches outside its own logic, so tests can stand in for it. */
export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  readStdin(): Promise<string>;
  startMcp(service: BrainService, cwd: string, options: McpOptions): Promise<void>;
  /** Serve the local web UI and keep running (`brain ui`). Absent in a host that cannot. */
  startUi?(service: BrainService, options: StartUiOptions): Promise<void>;
  /** Ask the person at the terminal to type "yes". Always false when there is no terminal. */
  confirm(question: string): Promise<boolean>;
  /**
   * Ask the person at the terminal for one line. Absent, or answering "" without a terminal:
   * `brain review` then only lists what is waiting.
   */
  ask?(question: string): Promise<string>;
  /** True only when a person is at an interactive terminal (stdin and stdout are both a TTY). */
  readonly interactive: boolean;
  /** The clock, when a test needs to set it. */
  readonly now?: (() => Date) | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly moduleDir: string;
  /** Absolute path of the bundle being run; what a host is told to launch. */
  readonly bundlePath: string;
  /** The Node an installed plugin is told to run. Default: the one running this command. */
  readonly nodePath?: string | undefined;
  readonly home: string;
  readonly appData: string;
  /** %LOCALAPPDATA%. Default: `<home>\AppData\Local`. */
  readonly localAppData?: string | undefined;
  /**
   * Run a program and wait for it (`brain install --host claude-code` runs Claude Code's own
   * plugin commands through it). Absent: those commands are shown, never run.
   */
  readonly run?: RunCommand | undefined;
}

/** Every command the switch in `runCli` handles, for tests that must cover each one. */
export const CLI_COMMANDS = [
  "hook",
  "mcp",
  "setup",
  "status",
  "doctor",
  "benchmark",
  "context",
  "constraints",
  "check",
  "handoff",
  "skill",
  "board",
  "verify",
  "card",
  "decisions",
  "reverse",
  "search",
  "entry",
  "history",
  "find",
  "index",
  "projects",
  "project",
  "seed",
  "track",
  "artifacts",
  "artifact",
  "sessions",
  "session",
  "scan",
  "export",
  "review",
  "close",
  "why",
  "archive",
  "depends",
  "dispute",
  "settle",
  "reinstate",
  "aging",
  "forget",
  "backup",
  "approve",
  "reject",
  "undo",
  "mark",
  "confirm",
  "contradict",
  "import",
  "promote",
  "pilot",
  "trace",
  "capture",
  "allowlist",
  "observe",
  "bootstrap",
  "learned",
  "files",
  "grant",
  "grants",
  "revoke",
  "hosts",
  "install",
  "uninstall",
  "ui",
  "help",
] as const;

const VALUE_FLAGS = new Set([
  "store",
  "session",
  "cwd",
  "role",
  "evidence",
  "host",
  "config",
  "id",
  "batch",
  "except",
  "name",
  "alias",
  "domain",
  "purpose",
  "kind",
  "phase",
  "project",
  "since",
  "baseline-kb",
  "title",
  "section",
  "area",
  "version",
  "confidence",
  "reason",
  "trigger",
  "severity",
  "category",
  "page",
  "fixtures",
  "note",
  "shell",
  "profile",
  "limit",
  "expected",
  "port",
]);
const SWITCHES = new Set([
  "yes",
  "week",
  "weekly",
  "help",
  "private",
  "supersede",
  "keep-both",
  "dispute",
  "no-block",
  "block",
  "remove-shim",
  "backup-dev",
  "json",
  "all",
  "refresh",
  "failed",
  "no-open",
]);

interface ParsedArgs {
  readonly positionals: readonly string[];
  readonly values: ReadonlyMap<string, string>;
  readonly switches: ReadonlySet<string>;
}

/**
 * Strict on purpose: a forgotten value or a mistyped option stops the command instead of being
 * guessed at, because `install --yes` writes to another program's config file.
 * Everything after a bare `--` is taken as plain text.
 */
function parseArgs(argv: readonly string[]): ParsedArgs | { readonly error: string } {
  const positionals: string[] = [];
  const values = new Map<string, string>();
  const switches = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq < 0 ? arg.slice(2) : arg.slice(2, eq);
    const inlineValue = eq < 0 ? undefined : arg.slice(eq + 1);
    if (VALUE_FLAGS.has(name)) {
      let value = inlineValue;
      if (value === undefined) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) {
          return { error: `--${name} needs a value.` };
        }
        value = next;
        i += 1;
      }
      if (value.trim() === "") return { error: `--${name} needs a value.` };
      values.set(name, value);
    } else if (SWITCHES.has(name)) {
      if (inlineValue !== undefined) return { error: `--${name} does not take a value.` };
      switches.add(name);
    } else {
      return {
        error: `Unknown option --${name}. Put free text that contains "--" after a bare "--".`,
      };
    }
  }
  return { positionals, values, switches };
}

const HELP = [
  "Project Brain",
  "",
  "Ask",
  '  brain context "<task>" [--project <name>] [--area <folder>] [--role <role>]',
  "                                  the context pack an agent would get for a task",
  '  brain constraints "<task>" [--project <name>] [--area <folder>] [--role <role>]',
  "                                  the same pack, narrowed to constraints",
  '  brain check "<command>"         what a command risks and which constraints touch it',
  "  brain handoff                   commands waiting for you to run (at a terminal: all projects)",
  '  brain handoff done <n> [--failed] [--note "..."]    you ran it',
  '  brain handoff park|cancel <n> [--note "..."]        set it aside, or drop it',
  "  brain card [--project id]       the short card of a project (--json for the data)",
  "  brain project stack <id> <item>...    say what a project is built with",
  "  brain decisions [--project id]  decisions and where each is in its life",
  '  brain reverse <id> --reason "..."     take a decision back',
  "  brain board                     findings of other sessions still waiting here",
  "  brain verify <p> --evidence file|tool:<pointer>    you checked a finding",
  "  brain skill <id>                a skill and how its uses went",
  '  brain skill outcome <id> success|failed [--note "..."]    how a use went',
  '  brain skill note <id> "..."     your own note beside a skill',
  '  brain search "<topic>" [--project <name>]',
  "  brain index [--project <name>] [--page <n>]",
  "                                  task phrases and the entries they point at, best first",
  "  brain entry <id>                one entry in full",
  "  brain history <id>              how an entry changed",
  '  brain find "<words>"            which registered project is meant, and where it lives',
  "  brain status                    where the store is and what it holds",
  "  brain doctor                    is everything healthy? store, hosts, config file and the",
  "                                  brain command, each problem with the command that fixes it;",
  "                                  reads only",
  "  brain benchmark [--fixtures <dir>]",
  "                                  run the retrieval benchmark against a fresh temporary store",
  "                                  (never the configured one); default fixtures: the source",
  "                                  checkout's tests/fixtures/benchmark",
  "",
  "Plans and documents",
  "  brain track <file> [--kind plan|workflow|spec|report|other] [--phase <p>] [--title <t>]",
  "  brain artifacts [--project <name>]",
  "  brain artifact <id> [--section <heading>] [--version <n>]",
  "  brain scan                      re-check tracked files; archive changed or vanished ones",
  "",
  "Sessions",
  "  brain sessions [--project <name>]   live and recent sessions, with their latest checkpoint",
  "  brain session <ses-id | rec-id>     one session, or one saved session record in full",
  "  brain session delete <ses-id> --yes remove a session and everything it wrote",
  "",
  "Learning (proposals wait for review; nothing is trusted until approved)",
  "  brain review --weekly           the weekly review: new, decayed, archived, disputed and unchecked;",
  "                                  approve (stated, confidence 5), edit or delete each; without a terminal it only lists",
  "  brain review [--project <id>] [--kind discovery|mark|flag]",
  "                                  walk what is waiting, most urgent first, and settle each;",
  "                                  without a terminal it only lists",
  '  brain close <item> restored|confirmed|rejected [--reason "..."]',
  "                                  settle a review item a mark raised: restored or confirmed",
  "                                  keeps the mark, rejected strikes it out",
  "  brain why <entry-id | pN>       where an entry or proposal came from, and its whole history",
  "  brain approve <n> [--confidence 1-5] [--id <entry-id>]",
  "  brain approve --batch <id> [--except n,n]   settle a phase-zero batch together (reject --batch too)",
  "                                  [--supersede | --keep-both | --dispute]",
  '  brain reject <n> [--reason "..."] [--no-block]',
  "  brain undo <n>                  reverse an approval, or lift the block a rejection left",
  "  brain ui [--port <n>] [--no-open]  open the local web page over your store (it reads the store",
  "                                  and makes the owner changes you confirm there; needs a terminal;",
  "                                  Enter prints a fresh link, Ctrl+C stops)",
  '  brain mark <entry-id> helpful|harmful [--severity 1-5] [--reason "..."]   your own feedback',
  "  brain confirm <entry-id>        you confirm an entry still holds: it is trusted more",
  "  brain contradict <entry-id>     you say an entry is wrong now: it is trusted less",
  "  brain import <file.md>          turn edits to an exported file into proposals",
  '  brain promote <rec-id> <n> --trigger "phrase | phrase"   raise a recorded decision',
  "  brain grant <approver|reviewer> <name> [--project <id>]  let a named agent decide",
  "  brain grants                    list grants (never the token)",
  "  brain revoke <name>",
  "  approve, reject, undo, mark, close, grant, grants and revoke need you at an interactive",
  "  terminal, whatever PROJECT_BRAIN_GRANT holds. A grant works only inside the agent it was",
  "  given to, through that agent's own MCP server.",
  "",
  "Controls (each needs you at an interactive terminal, except backup)",
  "  brain archive <entry-id> [--block]   take an entry out of use; --block also stops its",
  "                                  text being proposed again in the same scope",
  "  brain depends <entry-id> <on-entry-id>",
  "                                  record that one entry rests on another: when that one is a",
  "                                  bedrock fact and changes, this one is checked again",
  "  brain trace list [--session <id>] [--limit n]",
  "                                  one line per task: what it retrieved, ran and wrote",
  "  brain trace show <trace-id> [--expected <entry-id>]",
  "                                  the timeline of one task and a hint at what went wrong",
  "  brain learned [--week] [--session <id>]",
  "                                  what the session-end learning pass wrote: entry, kind, state",
  "  brain aging                     what the next ageing sweep would archive, and what packs",
  "                                  leave out as too little trusted; changes nothing",
  "  brain reinstate <entry-id>      bring back an archived or replaced entry",
  "  brain dispute <a> <b>           record that two entries disagree; both are offered, marked",
  "  brain settle <winner> <loser>   answer a dispute: the loser is replaced by the winner",
  "  brain forget <entry-id> [--category privacy|mistake|other]",
  "                                  privacy deletion: the text is removed and blocked everywhere",
  "  brain backup                    a dated copy of the store beside it; never overwritten",
  "",
  "Owner",
  "  brain project add <folder> --id <id> --name <name> [--alias a,b] [--domain x,y]",
  "                    [--purpose <text>] [--private]",
  "  brain project remove <id>       remove a project and everything it holds (backup first)",
  "  brain projects",
  "  brain files --project <id> [--all] [--refresh]   a project's memory files: role and why",
  "  brain files include <file> [--role <role>] | brain files exclude <file>",
  "  brain pilot report --project <id> [--since <date>] [--baseline-kb <n>] [--json]",
  "                                  the pilot's numbers and targets, read-only",
  "  brain pilot start|stop --project <id>   measure (or stop measuring) a project's sessions",
  "  brain capture report [--project <id>] [--json]",
  "                                  how often the end-of-task ask led to proposals, and how many",
  "                                  were approved, against the pass marks; counts only",
  "  brain allowlist show            what the observer may watch (the hand-edited allowlist.json)",
  "  brain allowlist check <path>    whether a folder is inside it, and which root",
  "  brain bootstrap apply <file>    take in the answers an agent wrote (projects, allowlist, facts), a y/n for each",
  "  brain observe install|uninstall|status --shell powershell|bash [--profile <file>]",
  "                                  show, then (at a terminal, after a typed yes) add or remove",
  "                                  the marked shell-profile block that notes commands run in",
  "                                  allowlisted folders (program word and exit code only)",
  "  brain seed <file.json>          load curated, owner-approved knowledge",
  "  brain export                    write readable Markdown views into the store",
  "",
  "Setup",
  "  brain setup [--store <dir>] [--backup-dev] [--yes]",
  "                                  choose where the store lives, create it and write the",
  "                                  config file; at a terminal it asks and shows every write",
  "                                  first. Without one, --yes only creates a fresh store when",
  "                                  nothing is configured yet",
  '  brain setup --remove-shim       remove the "brain" command setup wrote',
  "",
  "Hosts",
  "  brain hosts",
  "  brain install --host <id> [--config <file>] [--yes]",
  "  brain uninstall --host <id> [--config <file>] [--yes]",
  "  brain install --host opencode [--yes]  copy the OpenCode plugin and brain.mjs into OpenCode's",
  "                                  plugins folder; shows the plan first. uninstall removes it",
  "  brain install --host antigravity [--yes]  install the Antigravity plugin (MCP server and",
  "                                  skill) with agy plugin install; shows the plan first.",
  "                                  uninstall runs agy plugin uninstall",
  "  brain install --host claude-code    register this repo as a Claude Code plugin marketplace",
  "                                  (committed work only) and install the plugin, or update it;",
  "                                  shows Claude Code's commands and runs them only after a",
  "                                  typed yes at a terminal. uninstall removes the plugin, then",
  "                                  the marketplace",
  "  brain mcp                      run the MCP server on stdio (hosts start this)",
  "  brain hook <event> [--host <id>] host lifecycle hook (reads the event JSON on stdin)",
  "",
  "  --store <dir>   use this store folder    --cwd <dir>   act as if run from this folder",
].join("\n");

/** The queue as the owner reads it: each command whole, on its own lines, ready to copy. */
function handoffList(waiting: readonly Handoff[]): string {
  return waiting
    .map((h) => {
      const note = h.note === "" ? "" : `\n   note: ${h.note}`;
      const command = h.command.split("\n").join("\n     ");
      return `${String(h.id)}. [${h.state}] ${h.projectId ?? "no project"}: ${h.reason}\n     ${command}${note}`;
    })
    .join("\n");
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function forward(file: string): string {
  return file.replaceAll("\\", "/");
}

function hostList(): string {
  const rows = HOSTS.map(
    (h) =>
      `  ${h.id.padEnd(16)} today ${h.today}  possible ${h.potential}  ${h.method.padEnd(10)} ${h.name}`,
  );
  return [
    "A = tools plus an instructions snippet. B = context is injected automatically.",
    ...rows,
  ].join("\n");
}

function mcpEntry(io: CliIo, store: string | undefined, host?: HostSpec): McpEntry {
  const base = { command: "node", args: [forward(io.bundlePath), "mcp"] };
  // A plugin host's own .mcp.json names the host; every other entry carries PROJECT_BRAIN_HOST
  // so its server adopts sessions only from that host (and says what that host misses).
  const env = {
    ...(host === undefined || host.method === "plugin" ? {} : hostEnv(host.id)),
    ...(store === undefined ? {} : { [STORE_ENV]: forward(path.resolve(store)) }),
  };
  return Object.keys(env).length === 0 ? base : { ...base, env };
}

function snippetAdvice(host: HostSpec): string[] {
  if (host.today === "B") return [];
  const where = host.instructionsFile ?? "the host's custom instructions";
  return [
    "",
    `This host gets the tools but nothing is injected automatically. Add this to ${where}:`,
    INSTRUCTIONS_SNIPPET,
  ];
}

const UNINSTALL_RESULT: Readonly<Record<UninstallOutcome, string>> = {
  nothing: "Nothing to remove.",
  "restored-original": "Removed. The file is back exactly as it was before the install.",
  "deleted-file": "Removed. The install had created this file, so it was deleted.",
  "removed-entry":
    "Removed our entry only, because the file was edited after the install. The pre-install copy, if any, is still at {backup}.",
};

function install(args: ParsedArgs, io: CliIo, removing: boolean): number {
  const id = args.values.get("host");
  if (id === "opencode") return openCode(args, io, removing);
  const host = id === undefined ? undefined : findHost(id);
  if (host === undefined) {
    io.err(`Name a host with --host <id>.\n${hostList()}`);
    return 2;
  }
  // A store path written into (or printed for) a host config is held to setup's own rules (S2).
  const storeArg = removing ? undefined : args.values.get("store");
  let storeDir: string | undefined;
  if (storeArg !== undefined) {
    const check = validateStorePath(
      storeArg,
      setupPaths({
        home: io.home,
        appData: io.appData,
        localAppData: io.localAppData ?? path.join(io.home, "AppData", "Local"),
        env: io.env,
        moduleDir: io.moduleDir,
      }),
    );
    if (!check.ok) {
      io.err(`${check.reason}\nNothing was written.`);
      return 1;
    }
    storeDir = check.dir;
  }
  const entry = mcpEntry(io, storeDir, host);
  const lines: string[] = [`Host: ${host.name}`, ...host.notes.map((n) => `Note: ${n}`)];

  if (
    host.method === "json-merge" &&
    host.configFile !== undefined &&
    host.serversKey !== undefined
  ) {
    const file =
      args.values.get("config") ?? host.configFile({ home: io.home, appData: io.appData });
    const before = readIfExists(file);
    const plan = removing
      ? planUninstall(before, host.serversKey, SERVER_NAME)
      : planInstall(before, host.serversKey, SERVER_NAME, entry, host.entryExtras);
    lines.push(`Config file: ${file}`, describeChange(plan));
    if (!plan.ok) {
      io.err(lines.join("\n"));
      return 1;
    }
    if (!plan.changed) {
      io.out(lines.join("\n"));
      return 0;
    }
    if (!args.switches.has("yes")) {
      lines.push("", "Nothing was written. Run the same command with --yes to apply it.");
    } else if (storeDir !== undefined && !io.interactive) {
      // Pointing a host at a store decides what its sessions trust: the owner's call.
      lines.push(
        "",
        `Writing a store path into ${host.name}'s config needs the owner at an interactive terminal. Nothing was written.`,
      );
      io.err(lines.join("\n"));
      return 1;
    } else {
      try {
        if (removing) {
          const outcome = applyUninstall(file, plan);
          lines.push("", UNINSTALL_RESULT[outcome].replace("{backup}", backupPath(file)));
        } else {
          applyInstall(file, plan);
          const kept =
            before === null || plan.hadEntry
              ? ""
              : ` The file as it was is kept at ${backupPath(file)}.`;
          lines.push("", `Written.${kept}`);
        }
      } catch (err) {
        lines.push(
          "",
          `Could not write the file: ${err instanceof Error ? err.message : String(err)}`,
        );
        io.err(lines.join("\n"));
        return 1;
      }
    }
  } else if (removing) {
    lines.push(
      `Remove "${SERVER_NAME}" with the host's own MCP command or settings; this tool did not edit that host.`,
    );
  } else if (host.method === "host-cli" && host.cliCommand !== undefined) {
    lines.push(
      "Run this yourself (the host manages its own config file):",
      `  ${host.cliCommand(entry)}`,
    );
  } else {
    lines.push(...(host.manualSteps?.(entry) ?? []));
  }

  // Hosts we do not edit get the store location as a separate, explicit step.
  const storeEnv = entry.env?.[STORE_ENV];
  if (!removing && storeEnv !== undefined && host.method !== "json-merge") {
    lines.push(
      `Also set the environment variable ${STORE_ENV}=${storeEnv} for that server in the host's MCP settings; without it the server will not find the store.`,
    );
  }
  const hostName = entry.env?.[HOST_ENV];
  if (!removing && hostName !== undefined && host.method !== "json-merge") {
    lines.push(
      `Also set the environment variable ${HOST_ENV}=${hostName} for that server, so it knows which host started it.`,
    );
  }

  if (host.id === "codex") {
    // Print only: Codex's hooks.json and config.toml are never written, and each hook needs the
    // owner's trust in Codex itself.
    lines.push(
      ...(removing
        ? [
            "Also remove the Project Brain hooks you added to Codex's hooks.json (every command that ends in --host codex); this tool did not edit that file.",
          ]
        : codexPlanLines({
            home: io.home,
            env: io.env,
            nodePath: io.nodePath ?? process.execPath,
            bundlePath: path.resolve(io.bundlePath),
          })),
    );
  }

  if (!removing) lines.push(...snippetAdvice(host));
  io.out(lines.join("\n"));
  return 0;
}

/**
 * `brain install|uninstall --host opencode`: show what would be copied or removed, and do it only
 * with --yes (src/install/plugin.ts holds the rules).
 */
function openCode(args: ParsedArgs, io: CliIo, removing: boolean): number {
  if (args.values.has("config") || args.values.has("store")) {
    io.err(
      "OpenCode takes no --config or --store: the plugin folder follows XDG_CONFIG_HOME, and the brain finds its store from `brain setup` (or PROJECT_BRAIN_HOME in OpenCode's environment). Nothing was written.",
    );
    return 2;
  }
  const yes = args.switches.has("yes");
  const lines = ["Host: OpenCode", ...(findHost("opencode")?.notes ?? []).map((n) => `Note: ${n}`)];
  try {
    if (removing) {
      const plan = planOpencodeUninstall(io.home, io.env);
      if (plan.state === "refused") {
        io.err([...lines, plan.reason, "Nothing was removed."].join("\n"));
        return 1;
      }
      if (plan.state === "absent") {
        lines.push(`Nothing to remove: ${plan.dir} does not exist.`);
      } else {
        lines.push(
          `Folder: ${plan.dir}`,
          `Files to remove: ${plan.remove.join(", ")}, install.json`,
        );
        if (plan.keep.length > 0) {
          lines.push(`Kept, because this tool did not install them: ${plan.keep.join(", ")}`);
        }
        if (yes) applyOpencodeUninstall(plan);
        lines.push(
          "",
          yes
            ? "Removed. Restart OpenCode."
            : "Nothing was removed. Run the same command with --yes to apply it.",
        );
      }
    } else {
      const plan = planOpencodeInstall({
        home: io.home,
        env: io.env,
        bundlePath: io.bundlePath,
        nodePath: io.nodePath ?? process.execPath,
      });
      if (!plan.ok) {
        io.err([...lines, plan.reason, "Nothing was written."].join("\n"));
        return 1;
      }
      lines.push(
        `Folder: ${plan.dir}`,
        plan.replaces === null
          ? "A new install."
          : `Replaces the installed version ${plan.replaces} with ${plan.record.version}.`,
        `Files: ${[...plan.files.keys()].join(", ")}, install.json`,
        `The plugin runs inside every OpenCode project, using ${plan.record.node} and the copy of brain.mjs. To upgrade, run this command again.`,
      );
      if (yes) applyOpencodeInstall(plan);
      lines.push(
        "",
        yes
          ? "Installed. Restart OpenCode, then check with: brain doctor"
          : "Nothing was written. Run the same command with --yes to apply it.",
      );
    }
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    io.err(
      [...lines, `Could not finish: ${why}`, "Close OpenCode and run the command again."].join(
        "\n",
      ),
    );
    return 1;
  }
  io.out(lines.join("\n"));
  return 0;
}

/**
 * `brain install|uninstall --host antigravity`: show the plan, and with --yes install or remove
 * the plugin through Antigravity's own agy (src/install/antigravity.ts holds the rules).
 */
async function antigravity(args: ParsedArgs, io: CliIo, removing: boolean): Promise<number> {
  if (args.values.has("config") || args.values.has("store")) {
    io.err(
      "Antigravity takes no --config or --store: agy installs the plugin, and the brain finds its store from `brain setup`. Nothing was written.",
    );
    return 2;
  }
  const host = findHost("antigravity");
  const repoRoot = findDevRepoRoot(io.moduleDir);
  const ctx = {
    home: io.home,
    localAppData: io.localAppData ?? path.join(io.home, "AppData", "Local"),
    // A program is never taken from the folder brain was started in, or from the repo.
    untrusted: [io.cwd, ...(repoRoot === undefined ? [] : [repoRoot])],
    bundlePath: io.bundlePath,
    nodePath: io.nodePath ?? process.execPath,
    platform: process.platform,
    systemRoot: io.env["SystemRoot"] ?? io.env["SYSTEMROOT"],
    yes: args.switches.has("yes"),
    run: io.run,
  };
  const result = removing ? await uninstallAntigravity(ctx) : await installAntigravity(ctx);
  const lines = [
    `Host: ${host?.name ?? "Google Antigravity"}`,
    ...(host?.notes ?? []).map((n) => `Note: ${n}`),
    ...result.lines,
    ...(removing || result.code !== 0 || host === undefined ? [] : snippetAdvice(host)),
  ];
  if (result.code === 0) io.out(lines.join("\n"));
  else io.err(lines.join("\n"));
  return result.code;
}

/**
 * `brain install|uninstall --host claude-code`: Claude Code's own plugin commands, shown and run
 * only after a typed yes at a terminal (src/install/claude-code.ts holds the logic).
 */
async function claudeCode(
  args: ParsedArgs,
  io: CliIo,
  service: BrainService,
  removing: boolean,
): Promise<number> {
  const status = service.status();
  if (args.values.has("config")) {
    io.err("--config does not apply to claude-code: Claude Code's own commands edit its settings.");
    return 2;
  }
  if (io.run === undefined) {
    io.err("This build cannot run Claude Code's commands. Nothing was run.");
    return 1;
  }
  const configFile = defaultUserConfigFile(io.home);
  const ctx = {
    repoRoot: findDevRepoRoot(io.moduleDir),
    configFile,
    receiptFile: claudeCodeReceiptFile(configFile),
    store: {
      resolved: status.store.resolved,
      dir: status.store.dir,
      source: status.store.source,
      exists: status.store.exists,
      entries: status.knowledge.entries,
    },
    platform: process.platform,
    now: io.now ?? (() => new Date()),
    yes: args.switches.has("yes"),
    run: io.run,
    // Every command runs from the home folder; a claude found in io.cwd or the repo never runs.
    home: io.home,
    appData: io.appData,
    cwd: io.cwd,
    systemRoot: io.env["SystemRoot"] ?? io.env["SYSTEMROOT"],
    build: { version: VERSION, schema: STORE_SCHEMA },
  };
  const ui = {
    out: (t: string) => {
      io.out(t);
    },
    err: (t: string) => {
      io.err(t);
    },
    confirm: (q: string) => io.confirm(q),
    interactive: io.interactive,
  };
  return removing ? uninstallClaudeCode(ctx, ui) : installClaudeCode(ctx, ui);
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

/** The one option an answer names: the whole word, or a start of it that fits no other. */
function pick<T extends string>(answer: string, options: readonly T[]): T | null {
  const typed = answer.trim().toLowerCase();
  if (typed === "") return null;
  // A number picks the option at that place in the list: 1 is the first.
  if (/^[0-9]+$/.test(typed)) return options[Number(typed) - 1] ?? null;
  const exact = options.find((o) => o === typed);
  if (exact !== undefined) return exact;
  const starts = options.filter((o) => o.startsWith(typed));
  return starts.length === 1 ? (starts[0] ?? null) : null;
}

/**
 * The choices as the owner sees them: each with its number, and its first letter when no other
 * choice starts with the same one ("1 approve (a) / 2 reject (r) / 3 skip (s) ...").
 */
export function menu(options: readonly string[]): string {
  return options
    .map((o, i) => {
      const letter = o.charAt(0);
      const unique = options.filter((x) => x.startsWith(letter)).length === 1;
      return `${String(i + 1)} ${o}${unique ? ` (${letter})` : ""}`;
    })
    .join(" / ");
}

/**
 * `brain review` at a terminal: show each waiting item, most urgent first, and settle it on the
 * owner's word. The typed answer is the confirmation; there is no way through here without a
 * person at the keyboard.
 */
/**
 * The weekly review at a terminal: each group in turn, one item at a time. Approve, edit and
 * delete are the owner's own words: approve sets source stated and confidence 5, edit writes a
 * new revision of what the owner types, delete archives (`brain reinstate` brings it back).
 */
async function walkWeekly(
  service: BrainService,
  io: CliIo,
  ask: (question: string) => Promise<string>,
): Promise<number> {
  const view = service.weeklyReview();
  if (view.routes !== undefined) io.out(view.routes);
  const groups: [string, readonly WeeklyItem[], boolean][] = [
    ["New or approved since the last review", view.newEntries, true],
    ["Trust lost with age", view.decayed, true],
    ["Archived since the last review", view.archived, false],
    ["Disagreeing entries (settle with brain settle)", view.disputed, false],
    ["Findings nobody has checked", view.unverified, false],
  ];
  if (groups.every(([, items]) => items.length === 0)) {
    io.out("Nothing is waiting for the weekly review.");
    return 0;
  }
  for (const [title, items, actionable] of groups) {
    if (items.length === 0) continue;
    io.out(`
${title}: ${String(items.length)}`);
    let position = 0;
    for (const item of items) {
      position += 1;
      for (;;) {
        io.out(
          `
${String(position)} of ${String(items.length)}  ${item.ref}${item.unconfirmed === true ? " (unconfirmed)" : ""}`,
        );
        if (item.text !== "") io.out(`  ${item.text}`);
        io.out(
          `  ${item.why}${item.source === undefined ? "" : `; source ${item.source}, confidence ${String(item.confidence ?? 0)}`}`,
        );
        const options = actionable
          ? ["approve", "edit", "delete", "skip", "why", "quit"]
          : ["skip", "why", "quit"];
        const typed = (await ask(`${menu(options)}: `)).trim();
        // Return alone passes over the item, as "skip" does.
        const answer = typed === "" ? "skip" : pick(typed, options);
        if (answer === null) {
          io.out(`Type one of: ${options.join(", ")}.`);
          continue;
        }
        if (answer === "quit") {
          io.out("Stopped. The review is not marked as finished.");
          return 0;
        }
        if (answer === "skip") break;
        try {
          if (answer === "why") {
            io.out(json(item.kind === "entry" ? service.why(item.ref) : item));
            continue;
          }
          if (answer === "approve") {
            io.out(json(service.weeklyApprove({ entryId: item.ref })));
          } else if (answer === "edit") {
            const text = (await ask("New text: ")).trim();
            if (text === "") {
              io.out("Nothing typed; left as it is.");
              continue;
            }
            io.out(json(service.weeklyEdit({ entryId: item.ref, text })));
          } else {
            io.out(json(service.archiveEntry({ id: item.ref })));
          }
        } catch (err) {
          io.out(err instanceof Error ? err.message : "That could not be done.");
          continue;
        }
        break;
      }
    }
  }
  io.out(json(service.weeklyFinish()));
  return 0;
}

async function walkQueue(
  service: BrainService,
  io: CliIo,
  queue: readonly OwnerQueueItem[],
  ask: (question: string) => Promise<string>,
): Promise<number> {
  if (queue.length === 0) {
    io.out("Nothing is waiting for review.");
    return 0;
  }
  let settled = 0;
  let position = 0;
  const announced = new Set<string>();
  walk: for (const listed of queue) {
    position += 1;
    if (listed.batch !== undefined && !announced.has(listed.batch.id)) {
      announced.add(listed.batch.id);
      io.out(
        `
Phase-zero batch ${listed.batch.id}${listed.batch.note === "" ? "" : `: ${listed.batch.note}`}
` +
          `${String(listed.batch.waiting)} waiting. To settle them together: brain approve --batch ${listed.batch.id} [--except n,n] (or brain reject --batch ${listed.batch.id}).`,
      );
    }
    // Read it afresh: an earlier answer in this walk may already have closed it.
    const detail = service.ownerItem(listed.id);
    if (detail.state === "closed") continue;
    const proposal = detail.proposal?.status === "open" ? detail.proposal : null;
    const restatement = detail.reason === "unsure-restatement" && proposal !== null;
    // Raised by a failed check: there is no mark and no proposal behind it.
    const checkFlag =
      detail.reason === "needs-owner" &&
      detail.proposalId === null &&
      detail.feedbackId === null &&
      detail.entryId !== null;
    const choices: readonly string[] = checkFlag
      ? ["dismiss", "retire"]
      : restatement
        ? ["same", "new"]
        : detail.feedbackId !== null
          ? ["restore", "strike", "retire"]
          : proposal === null
            ? []
            : detail.reason === "conflict"
              ? ["supersede", "keep-both", "reject", "dispute"]
              : ["approve", "reject"];
    const options = [...choices, "skip", "why", "quit"];
    io.out(`\nItem ${String(position)} of ${String(queue.length)}`);
    io.out(service.describeItem(listed.id));
    if (checkFlag) {
      io.out(
        "A check of this entry failed. dismiss: close the flag (it returns if the check still fails). retire: archive the entry. To correct it, propose a revision.",
      );
    } else if (restatement) {
      io.out(
        "same: it restates the entry, so it counts as a confirmation and the proposal is withdrawn. new: it is something new and waits as a proposal.",
      );
    } else if (detail.feedbackId !== null) {
      io.out(
        "restore: the mark stays counted and stops holding the entry. strike: the mark is struck out. retire: archive the entry.",
      );
    }
    let unclear = 0;
    for (;;) {
      const choice = pick(await ask(`${menu(options)}: `), options);
      if (choice === null) {
        // Nobody answering (a closed terminal, say) must not spin for ever.
        unclear += 1;
        if (unclear >= 3) break walk;
        io.out(`Type one of: ${options.join(", ")}.`);
        continue;
      }
      unclear = 0;
      if (choice === "quit") break walk;
      if (choice === "skip") break;
      try {
        const change: LinkChange | null =
          choice === "retire"
            ? { action: "archive", entryId: detail.entryId ?? "" }
            : choice === "supersede" && proposal !== null
              ? { action: "approve", proposalId: proposal.id, onConflict: "supersede" }
              : choice === "approve" && proposal !== null
                ? { action: "approve", proposalId: proposal.id }
                : null;
        const warning = change === null ? null : service.linkWarning(change);
        if (warning !== null) {
          io.out(warning);
          if (!(await io.confirm(`Type yes to ${choice} all the same: `))) {
            io.err("Not confirmed. Nothing was changed.");
            continue;
          }
        }
        if (choice === "why") {
          const subject = detail.entryId ?? `p${String(detail.proposalId ?? 0)}`;
          io.out(json(service.why(subject)));
          continue;
        }
        if (choice === "dismiss") {
          service.ownerCloseItem({ id: detail.id, outcome: "rejected" });
        } else if (choice === "same" || choice === "new") {
          service.ownerCloseItem({
            id: detail.id,
            outcome: choice === "same" ? "confirmed" : "rejected",
          });
        } else if (choice === "restore" || choice === "strike") {
          service.ownerCloseItem({
            id: detail.id,
            outcome: choice === "restore" ? "restored" : "rejected",
          });
        } else if (choice === "retire") {
          io.out(json(service.archiveEntry({ id: detail.entryId ?? "" })));
        } else if (proposal !== null) {
          const result = service.ownerDecide({
            id: proposal.id,
            action: choice === "reject" ? "reject" : "approve",
            onConflict:
              choice === "supersede" || choice === "keep-both" || choice === "dispute"
                ? choice
                : undefined,
          });
          io.out(json(result));
          // A refusal (a stale revision, say) leaves the item where it was.
          if (result.outcome === "refused") continue;
        }
        settled += 1;
        io.out(`Done: ${choice}.`);
        break;
      } catch (err) {
        io.err(err instanceof Error ? err.message : String(err));
      }
    }
  }
  const left = service.ownerQueue().length;
  io.out(`\n${String(settled)} settled. ${String(left)} still waiting.`);
  return 0;
}

/** Runs one command. Returns the exit code, or null when a server was started and must keep running. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number | null> {
  const args = parseArgs(argv);
  if ("error" in args) {
    // A hook must stay silent and succeed even when it is called wrongly.
    if (argv[0] === "hook") return 0;
    io.err(`${args.error}\n${HELP}`);
    return 2;
  }
  const [command, ...rest] = args.positionals;
  const flag = (name: string) => args.values.get(name);
  // The config file is the one under io.home, never the real home's by accident (F6). There is
  // no dev fallback: hooks, the MCP server and the CLI all need a configured store, --store or
  // PROJECT_BRAIN_HOME.
  const service = createBrainService({
    env: io.env,
    storeFlag: command === "setup" ? undefined : flag("store"),
    home: io.home,
    now: io.now,
    // A hook must not hold a session up waiting for another writer.
    ...(command === "hook" ? { busyTimeoutMs: 500 } : {}),
  });
  const cwd = flag("cwd") ?? io.cwd;
  /**
   * Where a read is asked from. At a terminal the owner may name any folder. Without one the
   * caller may be an agent's shell, so the folder the process really runs in is the trusted one
   * and `--cwd` is only a claim: it can select an ordinary project, never open a private one.
   */
  const reader = io.interactive ? { cwd } : { cwd: io.cwd, claimedCwd: flag("cwd") };
  const words = rest.join(" ").trim();
  const need = (value: string, usage: string): string | null => {
    if (value !== "") return value;
    io.err(`Usage: ${usage}`);
    return null;
  };

  if (command === "hook") {
    // A hook must never fail or block the host's session, whatever happens.
    try {
      // Claude Code's hooks name no host; a host this build does not know gets silence.
      const host = flag("host") ?? "claude-code";
      const create =
        host === "claude-code"
          ? createClaudeCodeAdapter
          : host === "opencode"
            ? createOpenCodeAdapter
            : host === "codex"
              ? createCodexAdapter
              : host === "antigravity"
                ? createAntigravityAdapter
                : null;
      if (create === null) return 0;
      const adapter = create(service, cwd, { home: io.home });
      const text = adapter.handle(rest[0] ?? "", await io.readStdin());
      if (text !== "") io.out(text);
    } catch {
      // Stay silent.
    }
    return 0;
  }
  if (command === "mcp") {
    await io.startMcp(service, cwd, {
      chatApproval: io.env[CHAT_APPROVAL_ENV]?.trim() === CHAT_APPROVAL_VALUE,
      host: io.env[HOST_ENV],
    });
    return null;
  }

  /** A proposal number from the command line, or null after saying what was expected. */
  const proposalNumber = (value: string | undefined, usage: string): number | null => {
    if (value !== undefined && /^[1-9][0-9]{0,8}$/.test(value)) return Number(value);
    io.err(`Usage: ${usage}`);
    return null;
  };
  /** Owner commands that change what is trusted need a person, not a shell tool call. */
  const ownerAtTerminal = (what: string): boolean => {
    if (io.interactive) return true;
    io.err(`${what} needs the owner at an interactive terminal. Nothing was changed.`);
    return false;
  };
  const confirmed = async (question: string): Promise<boolean> => {
    if (await io.confirm(question)) return true;
    io.err("Not confirmed. Nothing was changed.");
    return false;
  };
  /** Said before the question, where the step would leave a critical rule harder to reach. */
  const warnOfLinks = (service: BrainService, change: LinkChange): void => {
    const warning = service.linkWarning(change);
    if (warning !== null) io.out(warning);
  };

  try {
    switch (command) {
      case "setup":
        return await runSetup(
          {
            store: flag("store"),
            yes: args.switches.has("yes"),
            backupDev: args.switches.has("backup-dev"),
            removeShim: args.switches.has("remove-shim"),
            home: io.home,
            appData: io.appData,
            localAppData: io.localAppData ?? path.join(io.home, "AppData", "Local"),
            env: io.env,
            moduleDir: io.moduleDir,
            bundlePath: io.bundlePath,
            nodePath: process.execPath,
            configFile: defaultUserConfigFile(io.home),
            now: io.now ?? (() => new Date()),
          },
          {
            out: (t) => {
              io.out(t);
            },
            err: (t) => {
              io.err(t);
            },
            confirm: (q) => io.confirm(q),
            interactive: io.interactive,
            ...(io.ask === undefined ? {} : { ask: io.ask.bind(io) }),
          },
        );
      case "status":
        io.out(json(service.status()));
        return 0;
      case "doctor": {
        // Read-only: it never calls the service's read or write, which would migrate the store.
        const report = runDoctor({
          storeFlag: flag("store"),
          env: io.env,
          home: io.home,
          appData: io.appData,
          configFile: defaultUserConfigFile(io.home),
          bundlePath: io.bundlePath,
          nodePath: process.execPath,
        });
        io.out(renderDoctor(report));
        return report.problems === 0 ? 0 : 1;
      }
      case "benchmark": {
        const repo = findDevRepoRoot(io.moduleDir);
        const given = flag("fixtures");
        const fixtures =
          given !== undefined
            ? path.resolve(cwd, given)
            : repo === undefined
              ? undefined
              : path.join(repo, "tests", "fixtures", "benchmark");
        if (fixtures === undefined || !fs.existsSync(path.join(fixtures, "cases.json"))) {
          io.err(
            `No benchmark fixtures found${fixtures === undefined ? "" : ` in ${fixtures}`}. Run it from the source checkout, or name the folder: brain benchmark --fixtures <dir>`,
          );
          return 1;
        }
        const run = runBenchmark(fixtures);
        io.out(run.lines.join("\n"));
        return run.passed ? 0 : 1;
      }
      case "context":
      case "constraints": {
        const task = need(words, `brain ${command} "<task>"`);
        if (task === null) return 2;
        const request = {
          task,
          ...reader,
          role: flag("role"),
          area: flag("area"),
          project: flag("project"),
        };
        const pack =
          command === "context" ? service.getContext(request) : service.getConstraints(request);
        io.out(json(publicPack(pack)));
        return 0;
      }
      case "check": {
        const line = need(words, 'brain check "<command>"');
        if (line === null) return 2;
        const check = service.checkAction({ ...reader, tool: "Bash", input: { command: line } });
        io.out(json({ ...adviceOf(check), ...check }));
        return 0;
      }
      case "handoff": {
        const [step, number] = rest;
        if (step === undefined || step === "list") {
          const waiting = service.listHandoffs({ ...reader, everywhere: io.interactive });
          if (args.switches.has("json")) io.out(json(waiting));
          else io.out(waiting.length === 0 ? "No commands are waiting." : handoffList(waiting));
          return 0;
        }
        const usage = 'brain handoff done|park|cancel <n> [--failed] [--note "..."]';
        const id = proposalNumber(number, usage);
        if (id === null) return 2;
        const note = flag("note");
        if (step === "park") {
          const parked = io.interactive
            ? service.ownerSetHandoff({ id, state: "parked", note })
            : service.parkHandoff({ ...reader, id, note: note ?? "" });
          io.out(json(parked));
          return 0;
        }
        if (step !== "done" && step !== "cancel") {
          io.err(`Usage: ${usage}`);
          return 2;
        }
        if (!ownerAtTerminal(`brain handoff ${step}`)) return 1;
        const changed = service.ownerSetHandoff({
          id,
          state: step === "done" ? "done" : "cancelled",
          ...(step === "done" ? { worked: !args.switches.has("failed") } : {}),
          note,
        });
        io.out(json(changed));
        return 0;
      }
      case "skill": {
        const usage =
          'brain skill <id> | brain skill outcome <id> success|failed [--note "..."] | brain skill note <id> "..."';
        const [step, id, value] = rest;
        if (step === "outcome") {
          if (id === undefined || value === undefined) {
            io.err(`Usage: ${usage}`);
            return 2;
          }
          if (!ownerAtTerminal("brain skill outcome")) return 1;
          const done = service.ownerSkillOutcome({
            entryId: id,
            outcome: value,
            note: flag("note"),
          });
          io.out(json(done));
          return done.outcome === "recorded" ? 0 : 1;
        }
        if (step === "note") {
          if (id === undefined || value === undefined) {
            io.err(`Usage: ${usage}`);
            return 2;
          }
          if (!ownerAtTerminal("brain skill note")) return 1;
          io.out(json(service.ownerSkillNote({ entryId: id, note: value })));
          return 0;
        }
        const wanted = need(step ?? "", usage);
        if (wanted === null) return 2;
        const view = service.getEntry({ id: wanted, ...reader });
        if (view.record === undefined) {
          io.err(`${wanted} is not a skill.`);
          return 1;
        }
        io.out(json(view));
        return 0;
      }
      case "card": {
        const found = service.classCard({ ...reader, project: flag("project") });
        const wanted = found === null ? "No registered project here." : renderClassCard(found);
        if (args.switches.has("json")) io.out(json(found ?? "No registered project here."));
        else io.out(Array.isArray(wanted) ? wanted.join("\n") : wanted);
        return 0;
      }
      case "decisions": {
        io.out(json(service.decisions({ ...reader, project: flag("project") })));
        return 0;
      }
      case "reverse": {
        const usage = 'brain reverse <decision id> --reason "..."';
        const id = need(rest[0] ?? "", usage);
        if (id === null) return 2;
        const reason = flag("reason") ?? "";
        if (reason.trim() === "") {
          io.err(`Usage: ${usage}`);
          return 2;
        }
        if (!ownerAtTerminal("brain reverse")) return 1;
        io.out(json(service.reverseDecision({ entryId: id, reason })));
        return 0;
      }
      case "board": {
        io.out(json(service.board(reader)));
        return 0;
      }
      case "verify": {
        const usage = "brain verify <proposal> --evidence file|tool:<what you checked>";
        const id = proposalNumber(rest[0], usage);
        if (id === null) return 2;
        const given = flag("evidence") ?? "";
        const colon = given.indexOf(":");
        if (colon < 1) {
          io.err(`Usage: ${usage}`);
          return 2;
        }
        if (!ownerAtTerminal("brain verify")) return 1;
        const done = service.ownerVerifyFinding({
          proposalId: id,
          evidence: { kind: given.slice(0, colon), pointer: given.slice(colon + 1) },
        });
        io.out(json(done));
        return done.outcome === "refused" ? 1 : 0;
      }
      case "search": {
        const query = need(words, 'brain search "<topic>"');
        if (query === null) return 2;
        io.out(json(service.searchMemory({ query, ...reader, project: flag("project") })));
        return 0;
      }
      case "index": {
        const page = flag("page");
        if (page !== undefined && !/^[1-9][0-9]{0,3}$/.test(page)) {
          io.err("Usage: brain index [--project <name>] [--page <n>]");
          return 2;
        }
        const number = page === undefined ? undefined : Number(page);
        io.out(json(service.getIndex({ ...reader, project: flag("project"), page: number })));
        return 0;
      }
      case "entry": {
        const id = need(rest[0] ?? "", "brain entry <id>");
        if (id === null) return 2;
        io.out(json(service.getEntry({ id, ...reader })));
        return 0;
      }
      case "history": {
        const id = need(rest[0] ?? "", "brain history <id>");
        if (id === null) return 2;
        io.out(json(service.getRevisionHistory({ id, ...reader })));
        return 0;
      }
      case "find":
        io.out(json(service.findProject(words)));
        return 0;
      case "files": {
        if (rest[0] === "include" || rest[0] === "exclude") {
          const target = need(rest[1] ?? "", `brain files ${rest[0]} <file>`);
          if (target === null) return 2;
          const role = flag("role");
          if (role !== undefined && !(MEMORY_ROLES as readonly string[]).includes(role)) {
            io.err(`--role must be one of: ${MEMORY_ROLES.join(", ")}.`);
            return 2;
          }
          const done = service.setMemoryOverride({
            file: path.resolve(cwd, target),
            choice: rest[0],
            role: role as MemoryRole | undefined,
          });
          const refreshed = service.refreshMemoryFiles({ project: done.project });
          io.out(
            `${rest[0] === "include" ? "Included" : "Excluded"} ${done.path} in ${done.project}.`,
          );
          if (refreshed !== null) io.out(renderRefresh(refreshed));
          return 0;
        }
        const project = flag("project") ?? "";
        if (project === "") {
          io.err(
            "Usage: brain files --project <id> [--all] [--refresh] | brain files include <file> [--role <role>] | brain files exclude <file>",
          );
          return 2;
        }
        if (args.switches.has("refresh")) {
          const refreshed = service.refreshMemoryFiles({ project });
          if (refreshed !== null) io.out(renderRefresh(refreshed));
        }
        const rows = service
          .listMemoryFiles(project)
          .filter((r) => args.switches.has("all") || (r.role !== "skipped" && !r.missing));
        if (args.switches.has("json")) {
          io.out(json(rows));
          return 0;
        }
        io.out(
          [
            `Memory files of ${project}${args.switches.has("all") ? " (all candidates)" : ""}:`,
            ...rows.map(
              (r) =>
                `  ${r.role.padEnd(9)} ${inline(r.path)}${r.missing ? " [gone; archived copy kept]" : ""} - ${inline(r.reason)}${r.override === null ? "" : ` (${r.override}d by you)`}${r.summary === "" ? "" : ` | ${inline(r.summary)}`}`,
            ),
            rows.length === 0 ? "  none yet: run brain files --project <id> --refresh" : "",
          ]
            .filter((l) => l !== "")
            .join("\n"),
        );
        return 0;
      }
      case "pilot": {
        const project = flag("project") ?? "";
        if ((rest[0] === "start" || rest[0] === "stop") && project !== "") {
          const found = service.listProjects().find((p) => p.id === project);
          if (found === undefined) {
            io.err(`Project ${project} is not registered. See brain projects.`);
            return 1;
          }
          const on = rest[0] === "start";
          const list = setPiloted({ id: found.id, roots: found.roots }, on, io.home);
          io.out(
            [
              on
                ? `Measuring ${found.id}: sessions there now record what they read before their first edit (names hashed, sizes only), and ask for your verdict at the end of a task.`
                : `Stopped measuring ${found.id}.`,
              `Piloted now: ${list.map((p) => p.id).join(", ") || "none"} (${pilotListFile(io.home)}).`,
            ].join("\n"),
          );
          return 0;
        }
        if (rest[0] !== "report" || project === "") {
          io.err(
            "Usage: brain pilot report --project <id> [--since <date>] [--baseline-kb <n>] [--json] | brain pilot start --project <id> | brain pilot stop --project <id>",
          );
          return 2;
        }
        const rawBaseline = flag("baseline-kb");
        const baselineKb = rawBaseline === undefined ? undefined : Number(rawBaseline);
        if (baselineKb !== undefined && !(Number.isFinite(baselineKb) && baselineKb > 0)) {
          io.err("--baseline-kb must be a positive number of KB.");
          return 2;
        }
        const report = service.pilotReport({ project, since: flag("since"), baselineKb });
        io.out(args.switches.has("json") ? json(report) : renderPilotReport(report).join("\n"));
        return 0;
      }
      case "capture": {
        if (rest[0] !== "report") {
          io.err("Usage: brain capture report [--project <id>] [--json]");
          return 2;
        }
        const report = service.captureReport({ ...reader, project: flag("project") });
        io.out(
          args.switches.has("json")
            ? json(report)
            : renderCaptureReport(report, flag("project")?.trim() ?? "all projects").join("\n"),
        );
        return 0;
      }
      case "allowlist": {
        // Never opens the store; the allowlist is edited by hand.
        const dir = allowlistDir(io.home);
        const found = loadAllowlist(dir);
        // A root removed by hand stops being watched by the shells at once, not at the next reading.
        try {
          service.syncShellRoots();
        } catch {
          io.err(
            "The shells' copy of the allowlist could not be updated; the next reading tries again.",
          );
        }
        if (rest[0] === "show" && rest.length === 1) {
          if (found.state === "absent") {
            io.out(
              `No allowlist file (${allowlistFile(dir)}): shell capture is off; registered projects are watched by transcript as before.`,
            );
            return 0;
          }
          if (found.state === "invalid") {
            io.err(
              `${found.problem}. Nothing is observed until it is fixed (${allowlistFile(dir)}).`,
            );
            return 1;
          }
          io.out(
            [
              `Allowlist ${allowlistFile(dir)}`,
              `  shell capture: ${found.shell ? "on" : "off"}; transcript watching: ${found.transcripts ? "on" : "off"}`,
              ...(found.roots.length === 0
                ? ["  no roots: nothing is observed"]
                : found.roots.map((r) => `  ${r}`)),
            ].join("\n"),
          );
          return 0;
        }
        if (rest[0] === "check" && rest.length === 2 && rest[1] !== undefined) {
          if (found.state === "absent") {
            io.out(`No allowlist file: shell capture is off, nothing is allowlisted.`);
            return 1;
          }
          if (found.state === "invalid") {
            io.err(`${found.problem}. Nothing is observed until it is fixed.`);
            return 1;
          }
          const where = path.resolve(io.cwd, rest[1]);
          const root = insideAllowlist(found.roots, where);
          io.out(
            root === null ? `${where} is not inside the allowlist.` : `${where} is inside ${root}.`,
          );
          return root === null ? 1 : 0;
        }
        io.err("Usage: brain allowlist show | brain allowlist check <path>");
        return 2;
      }
      case "observe":
        return await runObserve(
          rest[0],
          { shell: flag("shell"), profile: flag("profile") },
          {
            out: (t) => {
              io.out(t);
            },
            err: (t) => {
              io.err(t);
            },
            confirm: (q) => io.confirm(q),
            interactive: io.interactive,
            home: io.home,
            now: io.now,
          },
        );
      case "projects":
        io.out(json(service.listProjects()));
        return 0;
      case "project": {
        if (rest[0] === "remove") {
          const target = need(rest[1] ?? "", "brain project remove <id>");
          if (target === null) return 2;
          if (!ownerAtTerminal("brain project remove")) return 1;
          const p = service.previewRemoveProject(target);
          const lines = [
            `Removing project ${p.projectId} deletes, for good:`,
            `  ${String(p.entries.length)} entr${p.entries.length === 1 ? "y" : "ies"}${p.entries.length === 0 ? "" : ` (${p.entries.join(", ")})`}, with their history; their wording is blocked from being learned again`,
            `  ${String(p.proposals)} proposal(s), ${String(p.marks)} mark(s), ${String(p.reviewItems)} review item(s)`,
            `  ${String(p.sessions)} session(s), ${String(p.sessionRecords)} session record(s), ${String(p.activityNotes)} activity note(s)`,
            `  ${String(p.artifacts)} tracked document(s) and their archived copies, ${String(p.traces)} retrieval trace(s)`,
            ...(p.grants.length === 0
              ? []
              : [`  grants limited to it, which stop working: ${p.grants.join(", ")}`]),
            ...(p.keptEntries.length === 0
              ? []
              : [
                  `Kept: entries outside it that its proposals created: ${p.keptEntries.join(", ")}`,
                ]),
            "A backup of the store is made beside it first; the backup still holds the project.",
            "Files in the project's own folder are not touched.",
          ];
          io.out(lines.join("\n"));
          warnOfLinks(service, { action: "remove-project", projectId: p.projectId });
          if (!(await confirmed(`Type yes to remove project ${p.projectId}: `))) return 1;
          io.out(json(service.removeProject(target)));
          return 0;
        }
        if (rest[0] === "stack") {
          const target = need(rest[1] ?? "", "brain project stack <id> <item>...");
          if (target === null) return 2;
          if (!ownerAtTerminal("brain project stack")) return 1;
          io.out(json(service.setProjectStack({ projectId: target, items: rest.slice(2) })));
          return 0;
        }
        const folder = rest[0] === "add" ? (rest[1] ?? "") : "";
        const id = flag("id") ?? "";
        const name = flag("name") ?? "";
        if (folder === "" || id === "" || name === "") {
          io.err(
            "Usage: brain project add <folder> --id <id> --name <name> [--alias a,b] [--domain x,y] [--purpose <text>] [--private]",
          );
          return 2;
        }
        const root = path.resolve(cwd, folder);
        if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
          io.err(`${root} is not a folder.`);
          return 1;
        }
        const saved = service.saveProject({
          id,
          name,
          root,
          aliases: list(flag("alias")),
          domains: list(flag("domain")),
          purpose: flag("purpose") ?? "",
          visibility: args.switches.has("private") ? "private" : "shared-on-request",
        });
        io.out(json(saved));
        const found = service.refreshMemoryFiles({ project: saved.id });
        if (found !== null) io.out(renderRefresh(found));
        return 0;
      }
      case "seed": {
        const file = need(rest[0] ?? "", "brain seed <file.json>");
        if (file === null) return 2;
        const data: unknown = JSON.parse(fs.readFileSync(path.resolve(cwd, file), "utf8"));
        io.out(json(service.seed(data)));
        return 0;
      }
      case "track": {
        const file = need(rest[0] ?? "", "brain track <file> [--kind <kind>] [--phase <p>]");
        if (file === null) return 2;
        const kind = flag("kind");
        if (kind !== undefined && !(ARTIFACT_KINDS as readonly string[]).includes(kind)) {
          io.err(`--kind must be one of: ${ARTIFACT_KINDS.join(", ")}.`);
          return 2;
        }
        io.out(
          json(
            service.trackArtifact({
              file,
              cwd,
              kind: kind as ArtifactKind | undefined,
              phase: flag("phase"),
              title: flag("title"),
              host: "cli",
              // The person at the command line is the owner.
              owner: true,
            }),
          ),
        );
        return 0;
      }
      case "artifacts":
        io.out(json(service.listArtifacts({ ...reader, project: flag("project") })));
        return 0;
      case "artifact": {
        const id = need(rest[0] ?? "", "brain artifact <id> [--section <heading>]");
        if (id === null) return 2;
        const version = flag("version");
        if (version !== undefined && !/^[1-9]\d*$/.test(version)) {
          io.err("--version must be a whole number from 1.");
          return 2;
        }
        io.out(
          json(
            service.getArtifact({
              id,
              ...reader,
              section: flag("section"),
              version: version === undefined ? undefined : Number(version),
            }),
          ),
        );
        return 0;
      }
      case "sessions":
        io.out(json(service.listSessions({ ...reader, project: flag("project") })));
        return 0;
      case "session": {
        if (rest[0] === "delete") {
          const target = need(rest[1] ?? "", "brain session delete <ses-id> --yes");
          if (target === null) return 2;
          if (!args.switches.has("yes")) {
            io.out(
              `This removes session ${target} and every checkpoint, record and note it wrote. It cannot be undone. Run again with --yes to do it.`,
            );
            return 0;
          }
          io.out(json(service.deleteSession(target)));
          return 0;
        }
        const id = need(rest[0] ?? "", "brain session <ses-id | rec-id>");
        if (id === null) return 2;
        io.out(json(service.getSession({ ...reader, id })));
        return 0;
      }
      case "scan":
        io.out(json(service.scanArtifacts()));
        return 0;
      case "export":
        io.out(json(service.exportMarkdown()));
        return 0;
      case "review": {
        if (args.switches.has("weekly")) {
          // Changing anything needs a person. A shell tool call, or a script, only gets the view.
          if (!io.interactive || io.ask === undefined) {
            io.out(json(service.weeklyReview({ cwd: io.cwd })));
            return 0;
          }
          return await walkWeekly(service, io, io.ask.bind(io));
        }
        const kind = flag("kind");
        if (kind !== undefined && !["discovery", "mark", "flag"].includes(kind)) {
          io.err("--kind must be one of: discovery, mark, flag.");
          return 2;
        }
        const queue = service.ownerQueue({
          project: flag("project"),
          kind: kind as "discovery" | "mark" | "flag" | undefined,
        });
        // Settling needs a person. A shell tool call, or a script, only gets the list.
        if (!io.interactive || io.ask === undefined) {
          io.out(json(queue));
          return 0;
        }
        return await walkQueue(service, io, queue, io.ask.bind(io));
      }
      case "close": {
        const usage = 'brain close <item number> restored|confirmed|rejected [--reason "..."]';
        const id = proposalNumber(rest[0], usage);
        if (id === null) return 2;
        const outcome = rest[1] ?? "";
        if (outcome === "retired") {
          io.err(
            "To retire an entry, archive it: brain archive <entry-id>. Its review items close as retired.",
          );
          return 2;
        }
        if (outcome !== "restored" && outcome !== "confirmed" && outcome !== "rejected") {
          io.err(`Usage: ${usage}`);
          return 2;
        }
        if (!ownerAtTerminal("brain close")) return 1;
        io.out(service.describeItem(id));
        if (!(await confirmed(`Type yes to close review item ${String(id)} as ${outcome}: `))) {
          return 1;
        }
        service.ownerCloseItem({ id, outcome, reason: flag("reason") });
        io.out(json({ item: id, outcome }));
        return 0;
      }
      case "why": {
        const id = need(rest[0] ?? "", "brain why <entry-id | pN>");
        if (id === null) return 2;
        // Without a terminal the caller is not known to be the owner, so the ordinary read
        // rule applies, from the folder the process runs in (never --cwd): a private
        // project's content is refused from outside it.
        io.out(json(io.interactive ? service.why(id) : service.why(id, { cwd: io.cwd })));
        return 0;
      }
      case "archive": {
        const id = need(rest[0] ?? "", "brain archive <entry-id> [--block]");
        if (id === null) return 2;
        if (!ownerAtTerminal("brain archive")) return 1;
        const block = args.switches.has("block");
        warnOfLinks(service, { action: "archive", entryId: id });
        const question = `Type yes to archive ${id}${block ? " and block its text from being proposed again" : ""}: `;
        if (!(await confirmed(question))) return 1;
        io.out(json(service.archiveEntry({ id, block })));
        return 0;
      }
      case "depends": {
        const usage = "brain depends <entry-id> <on-entry-id>";
        const id = need(rest[0] ?? "", usage);
        const on = id === null ? null : need(rest[1] ?? "", usage);
        if (id === null || on === null) return 2;
        if (!ownerAtTerminal("brain depends")) return 1;
        const question = `Type yes to record that ${id} rests on ${on}: `;
        if (!(await confirmed(question))) return 1;
        io.out(json(service.addDependency({ entryId: id, onId: on })));
        return 0;
      }
      case "dispute": {
        const usage = "brain dispute <entry-id> <entry-id>";
        const first = need(rest[0] ?? "", usage);
        const second = first === null ? null : need(rest[1] ?? "", usage);
        if (first === null || second === null) return 2;
        if (!ownerAtTerminal("brain dispute")) return 1;
        const question = `Type yes to record that ${first} and ${second} disagree: `;
        if (!(await confirmed(question))) return 1;
        io.out(json(service.openDispute({ first, second })));
        return 0;
      }
      case "settle": {
        const usage = "brain settle <winner-id> <loser-id>";
        const winner = need(rest[0] ?? "", usage);
        const loser = winner === null ? null : need(rest[1] ?? "", usage);
        if (winner === null || loser === null) return 2;
        if (!ownerAtTerminal("brain settle")) return 1;
        warnOfLinks(service, { action: "settle", winner, loser });
        const question = `Type yes to keep ${winner} and replace ${loser} with it: `;
        if (!(await confirmed(question))) return 1;
        io.out(json(service.settleDispute({ winner, loser })));
        return 0;
      }
      case "confirm":
      case "contradict": {
        const id = need(rest[0] ?? "", `brain ${command} <entry-id>`);
        if (id === null) return 2;
        if (!ownerAtTerminal(`brain ${command}`)) return 1;
        if (!(await confirmed(`Type yes to ${command} ${id}: `))) return 1;
        const signal = command === "confirm" ? "approved-at-review" : "overridden";
        const result = service.ownerSignal({ entryId: id, signal });
        io.out(json(result));
        return result.outcome === "recorded" ? 0 : 1;
      }
      case "reinstate": {
        const id = need(rest[0] ?? "", "brain reinstate <entry-id>");
        if (id === null) return 2;
        if (!ownerAtTerminal("brain reinstate")) return 1;
        warnOfLinks(service, { action: "reinstate", entryId: id });
        const question = `Type yes to bring ${id} back into use. It replaces a later version of itself, never an entry that won a dispute against it: `;
        if (!(await confirmed(question))) return 1;
        io.out(json(service.reinstate({ id })));
        return 0;
      }
      case "bootstrap": {
        const usage = "brain bootstrap apply <answers file>";
        if (rest[0] !== "apply" || rest[1] === undefined || rest.length !== 2) {
          io.err(`Usage: ${usage}`);
          return 2;
        }
        if (!ownerAtTerminal("brain bootstrap apply")) return 1;
        if (io.ask === undefined) {
          io.err("brain bootstrap apply needs to ask you about each item. Nothing was changed.");
          return 1;
        }
        const ask = io.ask.bind(io);
        const file = path.resolve(cwd, rest[1]);
        let answers: BootstrapAnswers;
        try {
          if (fs.statSync(file).size > ANSWERS_MAX_BYTES) {
            io.err(`${file} is larger than 256 KB. Nothing was changed.`);
            return 2;
          }
          const raw = fs.readFileSync(file, "utf8");
          const parsed = BootstrapAnswers.safeParse(
            JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw),
          );
          if (!parsed.success) {
            const why = parsed.error.issues
              .slice(0, 3)
              .map((i) => `${i.path.join(".") || "file"}: ${i.message}`)
              .join("; ");
            io.err(`The answers file does not fit the schema (${why}). Nothing was changed.`);
            return 2;
          }
          answers = parsed.data;
        } catch {
          io.err(`${file} could not be read as JSON. Nothing was changed.`);
          return 2;
        }
        let refused = 0;
        const refuse = (what: string, why: string): void => {
          refused += 1;
          io.out(`Refused ${what}: ${why}`);
        };
        const yes = async (question: string): Promise<boolean> =>
          /^y(es)?$/i.test((await ask(`${question} [y/n] `)).trim());
        const known = service.listProjects();
        const taken = new Set(known.map((p) => p.id));
        const sameRoot = (a: string, b: string): boolean =>
          process.platform === "win32"
            ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
            : path.resolve(a) === path.resolve(b);
        // Folders to register: those already registered need nothing.
        const projectPlan: { root: string; id: string; add: boolean; accepted: boolean }[] = [];
        for (const root of answers.projectRoots) {
          const why = folderRefusal(root, io.home);
          if (why !== null) {
            refuse("project folder", why);
            continue;
          }
          const existing = known.find((p) => p.roots.some((r) => sameRoot(r, root)));
          if (existing !== undefined) {
            projectPlan.push({ root, id: existing.id, add: false, accepted: true });
            io.out(`Already registered as project ${existing.id}: ${root}`);
            continue;
          }
          const id = projectIdFor(root, taken);
          taken.add(id);
          const accepted = await yes(`Register ${path.resolve(root)} as project ${id}?`);
          projectPlan.push({ root, id, add: true, accepted });
        }
        const allowRoots: string[] = [];
        const current = loadAllowlist(allowlistDir(io.home));
        for (const root of answers.allowlist.roots) {
          const why = folderRefusal(root, io.home);
          if (why !== null) {
            refuse("allowlist folder", why);
            continue;
          }
          if (current.state === "ok" && current.roots.some((r) => sameRoot(r, root))) {
            io.out(`Already in the allowlist: ${root}`);
            continue;
          }
          if (await yes(`Let the observer watch ${path.resolve(root)}?`)) allowRoots.push(root);
        }
        const shellOn =
          answers.allowlist.shell && !(current.state === "ok" && current.shell)
            ? await yes("Turn shell capture on (program names only, never arguments)?")
            : false;
        const transcriptsOff =
          !answers.allowlist.transcripts && !(current.state === "ok" && !current.transcripts)
            ? await yes("Turn transcript watching off?")
            : false;
        const facts: { projectId: string; text: string; triggers: string[] }[] = [];
        for (const fact of answers.facts) {
          const problem = service.checkBootstrapFact(fact.text);
          if (problem !== null) {
            refuse("fact", `${problem}.`);
            continue;
          }
          const named =
            fact.project ??
            (answers.projectRoots.length === 1 ? answers.projectRoots[0] : undefined);
          const byRoot = projectPlan.find((p) => named !== undefined && sameRoot(p.root, named));
          const target =
            byRoot ?? (named === undefined ? undefined : known.find((p) => p.id === named));
          if (named === undefined || target === undefined) {
            refuse("fact", "it names no project the answers or the store know.");
            continue;
          }
          if (byRoot !== undefined && !byRoot.accepted) {
            io.out(`Skipped a fact: its project ${byRoot.id} was not added.`);
            continue;
          }
          const projectId = target.id;
          if (await yes(`Keep as a fact of project ${projectId}: "${fact.text}"?`)) {
            facts.push({ projectId, text: fact.text, triggers: fact.triggers });
          }
        }
        // Everything has been answered; only now is anything written.
        const done: Record<string, unknown> = {};
        const added = projectPlan.filter((p) => p.add && p.accepted);
        for (const p of added) {
          service.saveProject({
            id: p.id,
            name: path.basename(path.resolve(p.root)),
            root: path.resolve(p.root),
            aliases: [],
            domains: [],
            purpose: "",
            visibility: "shared-on-request",
          });
        }
        if (added.length > 0) done["projects"] = added.map((p) => p.id);
        if (allowRoots.length > 0 || shellOn || transcriptsOff) {
          const merged = mergeAllowlist(allowlistDir(io.home), {
            roots: allowRoots,
            shellOn,
            transcriptsOff,
          });
          done["allowlistRoots"] = merged.added;
          if (shellOn) done["shell"] = "on";
          if (transcriptsOff) done["transcripts"] = "off";
        }
        if (facts.length > 0) done["facts"] = service.applyBootstrapFacts(facts);
        io.out(Object.keys(done).length === 0 ? "Nothing was written." : json(done));
        return refused > 0 ? 1 : 0;
      }
      case "trace": {
        const usage =
          "brain trace list [--session <id>] [--limit n] | brain trace show <trace-id> [--expected <entry-id>]";
        const [step, id] = rest;
        if (step === "list") {
          const limit = flag("limit");
          if (limit !== undefined && !/^[1-9]\d{0,2}$/.test(limit)) {
            io.err("--limit must be a number from 1 to 999.");
            return 2;
          }
          const sessionId = flag("session");
          const traces = service.listTraces({
            ...reader,
            ...(sessionId === undefined ? {} : { sessionId }),
            ...(limit === undefined ? {} : { limit: Number(limit) }),
          });
          io.out(args.switches.has("json") ? json(traces) : traceList(traces));
          return 0;
        }
        if (step !== "show" || id === undefined) {
          io.err(`Usage: ${usage}`);
          return 2;
        }
        const expected = flag("expected");
        const report = service.showTrace({
          ...reader,
          traceId: id,
          ...(expected === undefined ? {} : { expected }),
        });
        io.out(args.switches.has("json") ? json(report) : traceReport(report));
        return 0;
      }
      case "learned": {
        // Entry ids of every project, private ones included: for the owner only.
        if (!ownerAtTerminal("brain learned")) return 1;
        const session = flag("session");
        const since = args.switches.has("week")
          ? new Date(
              (io.now ?? (() => new Date()))().getTime() - 7 * 24 * 60 * 60 * 1000,
            ).toISOString()
          : undefined;
        const writes = service.learnedWrites({
          ...(session === undefined ? {} : { sessionId: session }),
          ...(since === undefined ? {} : { since }),
        });
        io.out(
          json(
            writes.map((w) => ({
              id: w.id,
              entry: w.entryId,
              kind: w.kind,
              state:
                w.undoneAt !== null
                  ? "undone"
                  : w.kind === "new"
                    ? w.confirmedAt === null
                      ? "unconfirmed"
                      : "confirmed"
                    : w.kind === "conflict"
                      ? "disputed"
                      : "counted",
              proposal: w.proposalId,
              session: w.sessionId,
              at: w.at,
            })),
          ),
        );
        return 0;
      }
      case "aging":
        // Ids of every project, private ones included: for the owner only.
        if (!ownerAtTerminal("brain aging")) return 1;
        io.out(json(service.agingPreview()));
        return 0;
      case "forget": {
        const id = need(
          rest[0] ?? "",
          "brain forget <entry-id> [--category privacy|mistake|other]",
        );
        if (id === null) return 2;
        const category = flag("category") ?? "privacy";
        if (!["privacy", "mistake", "other"].includes(category)) {
          io.err("--category must be one of: privacy, mistake, other.");
          return 2;
        }
        if (!ownerAtTerminal("brain forget")) return 1;
        warnOfLinks(service, { action: "forget", entryId: id });
        const question = `This removes the text of ${id} for good, with the proposals, marks and assessments that quote it, and blocks it everywhere. It cannot be undone. Type yes to forget ${id}: `;
        if (!(await confirmed(question))) return 1;
        io.out(json(service.forgetEntry({ id, category })));
        return 0;
      }
      case "backup":
        io.out(json(service.backup()));
        return 0;
      case "ui": {
        if (!ownerAtTerminal("brain ui")) return 2;
        const portText = flag("port");
        if (
          portText !== undefined &&
          (!/^[0-9]{1,5}$/.test(portText) || Number(portText) > 65535)
        ) {
          io.err("Usage: brain ui [--port <n>] [--no-open]");
          return 2;
        }
        // Read-only: a store at an older schema is left for `brain status` to bring up to date.
        const store = service.uiStore();
        if (!store.current) {
          io.err(
            `The store is at schema ${String(store.schema)}; this build expects ${String(STORE_SCHEMA)}. Run "brain status" from a terminal first. Nothing was changed.`,
          );
          return 2;
        }
        if (io.startUi === undefined) {
          io.err("brain ui is not available here.");
          return 2;
        }
        try {
          await io.startUi(service, {
            port: portText === undefined ? undefined : Number(portText),
            open: !args.switches.has("no-open"),
          });
        } catch (err) {
          if (
            !(err instanceof UiRunningError) &&
            !(err instanceof PortInUseError) &&
            !(err instanceof PageFilesMissingError)
          ) {
            throw err;
          }
          io.err(err.message);
          return 2;
        }
        // The server keeps the process alive.
        return null;
      }
      case "approve":
      case "reject": {
        const batchId = flag("batch");
        if (batchId !== undefined) {
          // Several proposals at once, each still its own decision, revision and audit event.
          if (!ownerAtTerminal(`brain ${command} --batch`)) return 1;
          const excepted = (flag("except") ?? "")
            .split(",")
            .map((n) => n.trim())
            .filter((n) => n !== "");
          if (excepted.some((n) => !/^[1-9][0-9]{0,8}$/.test(n))) {
            io.err("--except takes proposal numbers separated by commas, such as 12,14.");
            return 2;
          }
          const batch = service.ownerBatch(batchId);
          const skip = new Set(excepted.map(Number));
          const known = new Set(batch.items.map((i) => i.proposalId));
          const stray = [...skip].filter((n) => !known.has(n));
          if (stray.length > 0) {
            io.err(`Not in batch ${batch.id}: ${stray.join(", ")}. Nothing was changed.`);
            return 2;
          }
          const chosen = batch.items.filter((i) => i.status === "open" && !skip.has(i.proposalId));
          if (chosen.length === 0) {
            io.out("Nothing in that batch is waiting for a decision.");
            return 0;
          }
          for (const item of chosen) io.out(service.describeProposal(item.proposalId, command));
          const left = batch.items.filter((i) => i.status === "open").length - chosen.length;
          const question = `Type yes to ${command} ${String(chosen.length)} proposals of batch ${batch.id}${left > 0 ? ` (${String(left)} stay waiting)` : ""}: `;
          if (!(await confirmed(question))) return 1;
          let refused = 0;
          for (const item of chosen) {
            const result = service.ownerDecide({
              id: item.proposalId,
              action: command,
              reason: flag("reason"),
              confidence: undefined,
              entryId: undefined,
              onConflict: undefined,
              block: !args.switches.has("no-block"),
            });
            io.out(json(result));
            if (result.outcome === "refused") refused += 1;
          }
          return refused > 0 ? 1 : 0;
        }
        const id = proposalNumber(rest[0], `brain ${command} <proposal number>`);
        if (id === null) return 2;
        const answers = (["supersede", "keep-both", "dispute"] as const).filter((s) =>
          args.switches.has(s),
        );
        const both = answers.length > 1;
        const confidence = flag("confidence");
        if (both || (confidence !== undefined && !/^[1-5]$/.test(confidence))) {
          io.err(
            both
              ? "Give only one of --supersede, --keep-both or --dispute."
              : "--confidence is 1 to 5.",
          );
          return 2;
        }
        // Owner decision of 2026-11-20: the command line decides for the owner only, at a real
        // terminal. A grant in PROJECT_BRAIN_GRANT is ignored here; an approver agent decides
        // through its own MCP server's decide_proposal, where its session can be told.
        if (!ownerAtTerminal(`brain ${command}`)) return 1;
        io.out(service.describeProposal(id, command));
        if (command === "approve") {
          warnOfLinks(service, { action: "approve", proposalId: id, onConflict: answers[0] });
        }
        if (!(await confirmed(`Type yes to ${command} proposal ${String(id)}: `))) return 1;
        const result = service.ownerDecide({
          id,
          action: command,
          reason: flag("reason"),
          confidence: confidence === undefined ? undefined : Number(confidence),
          entryId: command === "approve" ? flag("id") : undefined,
          onConflict: answers[0],
          block: !args.switches.has("no-block"),
        });
        io.out(json(result));
        return result.outcome === "refused" ? 1 : 0;
      }
      case "undo": {
        const id = proposalNumber(rest[0], "brain undo <proposal number>");
        if (id === null) return 2;
        if (!ownerAtTerminal("brain undo")) return 1;
        warnOfLinks(service, { action: "undo", proposalId: id });
        if (!(await confirmed(`Type yes to undo proposal ${String(id)}: `))) return 1;
        const result = service.ownerUndo(id);
        io.out(json(result));
        return result.outcome === "refused" ? 1 : 0;
      }
      case "mark": {
        const usage = 'brain mark <entry-id> helpful|harmful [--severity 1-5] [--reason "..."]';
        const entryId = need(rest[0] ?? "", usage);
        if (entryId === null) return 2;
        const kind = rest[1] ?? "";
        const severity = flag("severity");
        if (
          (kind !== "helpful" && kind !== "harmful") ||
          (severity !== undefined && !/^[1-5]$/.test(severity))
        ) {
          io.err(`Usage: ${usage}`);
          return 2;
        }
        if (kind === "harmful" && (severity === undefined || flag("reason") === undefined)) {
          io.err("A harmful mark needs --severity 1-5 and --reason.");
          return 2;
        }
        if (!ownerAtTerminal("brain mark")) return 1;
        if (!(await confirmed(`Type yes to mark ${entryId} as ${kind}: `))) return 1;
        const result = service.ownerMark({
          entryId,
          kind,
          severity: severity === undefined ? undefined : Number(severity),
          reason: flag("reason"),
          sourceClass: "stated",
        });
        io.out(json(result));
        return result.outcome === "refused" ? 1 : 0;
      }
      case "import": {
        const file = need(rest[0] ?? "", "brain import <file.md>");
        if (file === null) return 2;
        io.out(json(service.importMarkdown(path.resolve(cwd, file))));
        return 0;
      }
      case "promote": {
        const triggers = (flag("trigger") ?? "")
          .split("|")
          .map((t) => t.trim())
          .filter((t) => t !== "");
        const index = rest[1] ?? "";
        if (rest[0] === undefined || !/^[0-9]{1,3}$/.test(index) || triggers.length === 0) {
          io.err(
            'Usage: brain promote <rec-id> <decision number, from 0> --trigger "phrase | phrase"',
          );
          return 2;
        }
        io.out(
          json(
            service.promoteRecord({ recordId: rest[0], decisionIndex: Number(index), triggers }),
          ),
        );
        return 0;
      }
      case "grant": {
        const [role, name] = rest;
        if (role === undefined || name === undefined) {
          io.err("Usage: brain grant <approver|reviewer> <name> [--project <id>]");
          return 2;
        }
        if (!ownerAtTerminal("brain grant")) return 1;
        const reach = flag("project") ?? "every project that is not private";
        if (!(await confirmed(`Type yes to give "${name}" the ${role} role for ${reach}: `))) {
          return 1;
        }
        const made = service.createGrant({ role, name, project: flag("project") });
        io.out(json(made.grant));
        io.out(`Token (shown once, never stored): ${made.token}`);
        io.out("Set it as PROJECT_BRAIN_GRANT in that agent's MCP server configuration.");
        io.out(
          "Anyone who can read that configuration can use the grant. End it with brain revoke.",
        );
        return 0;
      }
      case "grants":
        if (!ownerAtTerminal("brain grants")) return 1;
        io.out(json(service.listGrants()));
        return 0;
      case "revoke": {
        const name = need(rest[0] ?? "", "brain revoke <name>");
        if (name === null) return 2;
        if (!ownerAtTerminal("brain revoke")) return 1;
        if (!(await confirmed(`Type yes to revoke the grant "${name}": `))) return 1;
        io.out(json(service.revokeGrant(name)));
        return 0;
      }
      case "hosts":
        io.out(hostList());
        return 0;
      case "install":
        if (flag("host") === "antigravity") return await antigravity(args, io, false);
        return flag("host") === "claude-code"
          ? await claudeCode(args, io, service, false)
          : install(args, io, false);
      case "uninstall":
        if (flag("host") === "antigravity") return await antigravity(args, io, true);
        return flag("host") === "claude-code"
          ? await claudeCode(args, io, service, true)
          : install(args, io, true);
      case undefined:
      case "help":
        io.out(HELP);
        return 0;
      default:
        io.err(`Unknown command "${command}".\n${HELP}`);
        return 2;
    }
  } catch (err) {
    io.err(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

/** What a memory-file refresh found, in one or two lines. */
function renderRefresh(r: RefreshResult): string {
  const roles = Object.entries(r.memory)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k} ${String(v)}`)
    .join(", ");
  const total = Object.values(r.memory).reduce((n, v) => n + v, 0);
  return [
    `${String(total)} memory files in ${r.project}${roles === "" ? "" : `: ${roles}`}; ${String(r.skipped)} skipped (see brain files --project ${r.project} --all).`,
    `Read ${String(r.read)} new or changed, ${String(r.changed)} with new content, ${String(r.archived)} gone${r.complete ? "" : "; time ran out, the rest follows next time"}.`,
  ].join("\n");
}
