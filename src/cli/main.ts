import fs from "node:fs";
import path from "node:path";
import { STORE_ENV } from "../config/limits.js";
import { ARTIFACT_KINDS, type ArtifactKind } from "../domain/entry.js";
import {
  HOSTS,
  INSTRUCTIONS_SNIPPET,
  SERVER_NAME,
  findHost,
  type HostSpec,
  type McpEntry,
} from "../install/hosts.js";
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
import { createClaudeCodeAdapter } from "../plugins/claude-code/hooks.js";
import { createBrainService, type BrainService } from "../service/brain-service.js";

/** Everything the CLI touches outside its own logic, so tests can stand in for it. */
export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  readStdin(): Promise<string>;
  startMcp(service: BrainService, cwd: string): Promise<void>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly moduleDir: string;
  /** Absolute path of the bundle being run; what a host is told to launch. */
  readonly bundlePath: string;
  readonly home: string;
  readonly appData: string;
}

const VALUE_FLAGS = new Set([
  "store",
  "cwd",
  "role",
  "host",
  "config",
  "id",
  "name",
  "alias",
  "domain",
  "purpose",
  "kind",
  "phase",
  "project",
  "title",
  "section",
  "area",
  "version",
]);
const SWITCHES = new Set(["yes", "help", "private"]);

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
  '  brain search "<topic>" [--project <name>]',
  "  brain entry <id>                one entry in full",
  "  brain history <id>              how an entry changed",
  '  brain find "<words>"            which registered project is meant, and where it lives',
  "  brain status                    where the store is and what it holds",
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
  "Owner",
  "  brain project add <folder> --id <id> --name <name> [--alias a,b] [--domain x,y]",
  "                    [--purpose <text>] [--private]",
  "  brain projects",
  "  brain seed <file.json>          load curated, owner-approved knowledge",
  "  brain export                    write readable Markdown views into the store",
  "",
  "Hosts",
  "  brain hosts",
  "  brain install --host <id> [--config <file>] [--yes]",
  "  brain uninstall --host <id> [--config <file>] [--yes]",
  "  brain mcp                       run the MCP server on stdio (hosts start this)",
  "  brain hook <event>              host lifecycle hook (reads the event JSON on stdin)",
  "",
  "  --store <dir>   use this store folder    --cwd <dir>   act as if run from this folder",
].join("\n");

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

function mcpEntry(io: CliIo, store: string | undefined): McpEntry {
  const base = { command: "node", args: [forward(io.bundlePath), "mcp"] };
  return store === undefined
    ? base
    : { ...base, env: { [STORE_ENV]: forward(path.resolve(store)) } };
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
  const host = id === undefined ? undefined : findHost(id);
  if (host === undefined) {
    io.err(`Name a host with --host <id>.\n${hostList()}`);
    return 2;
  }
  const entry = mcpEntry(io, args.values.get("store"));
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
  const storeDir = entry.env?.[STORE_ENV];
  if (!removing && storeDir !== undefined && host.method !== "json-merge") {
    lines.push(
      `Also set the environment variable ${STORE_ENV}=${storeDir} for that server in the host's MCP settings; without it the server will not find the store.`,
    );
  }

  if (!removing) lines.push(...snippetAdvice(host));
  io.out(lines.join("\n"));
  return 0;
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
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
  const service = createBrainService({
    env: io.env,
    moduleDir: io.moduleDir,
    storeFlag: flag("store"),
    home: io.home,
    // A hook must not hold a session up waiting for another writer.
    ...(command === "hook" ? { busyTimeoutMs: 500 } : {}),
  });
  const cwd = flag("cwd") ?? io.cwd;
  const words = rest.join(" ").trim();
  const need = (value: string, usage: string): string | null => {
    if (value !== "") return value;
    io.err(`Usage: ${usage}`);
    return null;
  };

  if (command === "hook") {
    // A hook must never fail or block the host's session, whatever happens.
    try {
      const adapter = createClaudeCodeAdapter(service, cwd);
      const text = adapter.handle(rest[0] ?? "", await io.readStdin());
      if (text !== "") io.out(text);
    } catch {
      // Stay silent.
    }
    return 0;
  }
  if (command === "mcp") {
    await io.startMcp(service, cwd);
    return null;
  }

  try {
    switch (command) {
      case "status":
        io.out(json(service.status()));
        return 0;
      case "context": {
        const task = need(words, 'brain context "<task>"');
        if (task === null) return 2;
        io.out(
          json(
            service.getContext({
              task,
              cwd,
              role: flag("role"),
              area: flag("area"),
              project: flag("project"),
            }),
          ),
        );
        return 0;
      }
      case "search": {
        const query = need(words, 'brain search "<topic>"');
        if (query === null) return 2;
        io.out(json(service.searchMemory({ query, cwd, project: flag("project") })));
        return 0;
      }
      case "entry": {
        const id = need(rest[0] ?? "", "brain entry <id>");
        if (id === null) return 2;
        io.out(json(service.getEntry({ id, cwd })));
        return 0;
      }
      case "history": {
        const id = need(rest[0] ?? "", "brain history <id>");
        if (id === null) return 2;
        io.out(json(service.getRevisionHistory({ id, cwd })));
        return 0;
      }
      case "find":
        io.out(json(service.findProject(words)));
        return 0;
      case "projects":
        io.out(json(service.listProjects()));
        return 0;
      case "project": {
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
        io.out(
          json(
            service.saveProject({
              id,
              name,
              root,
              aliases: list(flag("alias")),
              domains: list(flag("domain")),
              purpose: flag("purpose") ?? "",
              visibility: args.switches.has("private") ? "private" : "shared-on-request",
            }),
          ),
        );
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
        io.out(json(service.listArtifacts({ cwd, project: flag("project") })));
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
              cwd,
              section: flag("section"),
              version: version === undefined ? undefined : Number(version),
            }),
          ),
        );
        return 0;
      }
      case "sessions":
        io.out(json(service.listSessions({ cwd, project: flag("project") })));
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
        io.out(json(service.getSession({ cwd, id })));
        return 0;
      }
      case "scan":
        io.out(json(service.scanArtifacts()));
        return 0;
      case "export":
        io.out(json(service.exportMarkdown()));
        return 0;
      case "hosts":
        io.out(hostList());
        return 0;
      case "install":
        return install(args, io, false);
      case "uninstall":
        return install(args, io, true);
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
