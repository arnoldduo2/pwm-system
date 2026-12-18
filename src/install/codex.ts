import fs from "node:fs";
import path from "node:path";
import { SERVER_NAME } from "./hosts.js";

/**
 * Codex: what `brain install --host codex` prints and what `brain doctor` looks at. Nothing here
 * writes. The hooks go into `~/.codex/hooks.json` by the owner's hand, and Codex then asks the owner
 * to trust each hook; this build never writes `config.toml`, a trust entry or `hooks.json`, and
 * never opens `auth.json`.
 */

/** The four hooks Codex gets, with Codex's own event names (tests/fixtures/hosts/manifest.json). */
const HOOKS: readonly { event: string; name: string; matcher?: string }[] = [
  { event: "SessionStart", name: "session-start" },
  { event: "UserPromptSubmit", name: "user-prompt-submit" },
  {
    event: "PreToolUse",
    name: "pre-tool-check",
    matcher: "^Bash$|^mcp__.*__(delete|remove|trash|send|publish|pay|buy|purchase)([_-].*)?$",
  },
  { event: "PostToolUse", name: "tool-result", matcher: "^Bash$" },
];

const TIMEOUT_SECONDS = 10;

/** What marks a hook group as ours: a quoted bundle path, then `hook <event> --host codex`. */
const OURS = /" hook [a-z-]+ --host codex\s*$/;

type Env = Readonly<Record<string, string | undefined>>;
type Json = Record<string, unknown>;

/** Codex's own folder: `CODEX_HOME` when it is an absolute path, else `~/.codex`. */
export function codexHome(home: string, env: Env): string {
  const set = env["CODEX_HOME"];
  return set !== undefined && path.isAbsolute(set) ? set : path.join(home, ".codex");
}

const forward = (file: string): string => file.replaceAll("\\", "/");

/**
 * The hooks, as `hooks.json` holds them. Each runs one fixed command, the recorded Node and the
 * bundle by absolute path. Codex runs it through a shell (cmd.exe /C by default on Windows), but
 * nothing in it is looked up on PATH or in the project folder.
 */
export function codexHooksSnippet(nodePath: string, bundlePath: string): Json {
  const run = (name: string): string =>
    `"${forward(nodePath)}" "${forward(bundlePath)}" hook ${name} --host codex`;
  const hooks: Record<string, unknown[]> = {};
  for (const { event, name, matcher } of HOOKS) {
    hooks[event] = [
      {
        ...(matcher === undefined ? {} : { matcher }),
        hooks: [
          {
            type: "command",
            command: run(name),
            commandWindows: run(name),
            timeout: TIMEOUT_SECONDS,
          },
        ],
      },
    ];
  }
  return { hooks };
}

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOurs(group: unknown): boolean {
  if (!isRecord(group) || !Array.isArray(group["hooks"]) || group["hooks"].length === 0) {
    return false;
  }
  return group["hooks"].every((hook: unknown) => {
    const command = isRecord(hook) ? hook["command"] : undefined;
    return typeof command === "string" && OURS.test(command);
  });
}

/**
 * `existing` with our four hook groups added to its `hooks`: any group of ours already there is
 * replaced, every other entry is left exactly as it was. Null when `existing` is not an object
 * with an object (or no) `hooks`, so a file we do not understand is never rewritten in the
 * owner's view either.
 */
export function mergeCodexHooks(existing: unknown, snippet: Json): Json | null {
  if (!isRecord(existing)) return null;
  const current = existing["hooks"];
  if (current !== undefined && !isRecord(current)) return null;
  const ours = snippet["hooks"] as Record<string, unknown[]>;
  const hooks: Record<string, unknown> = { ...current };
  for (const [event, groups] of Object.entries(ours)) {
    const there: unknown = hooks[event];
    if (there !== undefined && !Array.isArray(there)) return null;
    const kept = (there as unknown[] | undefined) ?? [];
    hooks[event] = [...kept.filter((group) => !isOurs(group)), ...groups];
  }
  return { ...existing, hooks };
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function mergedOrNull(text: string, snippet: Json): Json | null {
  try {
    return mergeCodexHooks(JSON.parse(text) as unknown, snippet);
  } catch {
    return null;
  }
}

export interface CodexPlanRequest {
  readonly home: string;
  readonly env: Env;
  readonly nodePath: string;
  readonly bundlePath: string;
}

/** The lines `brain install --host codex` adds to what it prints. It reads, and writes nothing. */
export function codexPlanLines(request: CodexPlanRequest): string[] {
  const file = path.join(codexHome(request.home, request.env), "hooks.json");
  const snippet = codexHooksSnippet(request.nodePath, request.bundlePath);
  const lines = [
    "",
    `Hooks (not written by this tool): add these to ${file}. Codex then asks you to trust each hook.`,
    "Trust one only if it shows exactly these two paths. They add context to Codex; they never approve or block anything.",
    JSON.stringify(snippet, null, 2),
  ];
  const existing = readText(file);
  if (existing !== null) {
    const merged = mergedOrNull(existing, snippet);
    lines.push(
      merged === null
        ? `${file} exists but is not a hooks file this tool understands: merge the hooks by hand.`
        : `${file} exists. Merged with yours (every other entry unchanged; nothing was written):\n${JSON.stringify(merged, null, 2)}`,
    );
  }
  lines.push(
    "This path is the bundle you are running now: rebuilding it changes what Codex runs.",
    "Hook events and replies are documented by Codex, not yet seen on a running host. Run the live checklist in docs/evidence/vision-wave5c.md before relying on them.",
  );
  return lines;
}

export interface CodexInspection {
  /** Codex's folder (`~/.codex` unless CODEX_HOME says otherwise). */
  readonly home: string;
  /** Our Claude plugin, as Codex copied it into its plugin cache; null when there is none. */
  readonly imported: {
    readonly dir: string;
    /** The PROJECT_BRAIN_HOST the copy's MCP entry sets, if it names one. */
    readonly hostName: string | null;
    /** The copy's MCP entry sets PROJECT_BRAIN_CHAT_APPROVAL. */
    readonly chatApproval: boolean;
    /** The copy carries hooks of its own. */
    readonly hasHooks: boolean;
  } | null;
  /** Hook-trust entries in config.toml for the imported copy: how many, never their content. */
  readonly trustEntries: number;
  /** Our hooks in hooks.json: where they start, or why there are none. */
  readonly hooks:
    | { readonly state: "absent" }
    | { readonly state: "unreadable" }
    | { readonly state: "none-of-ours" }
    | {
        readonly state: "ours";
        readonly bundles: readonly string[];
        readonly nodes: readonly string[];
      };
}

const MAX_ENTRIES = 400;
const MAX_DEPTH = 6;

/** Files named `name` under `dir`, a bounded walk that never follows a link out of it. */
function findFiles(dir: string, name: string): string[] {
  const found: string[] = [];
  let seen = 0;
  const walk = (current: string, depth: number): void => {
    if (depth > MAX_DEPTH || seen >= MAX_ENTRIES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      seen += 1;
      if (seen > MAX_ENTRIES) return;
      const full = path.join(current, entry.name);
      if (entry.isFile() && entry.name === name) found.push(full);
      else if (entry.isDirectory() && !entry.isSymbolicLink()) walk(full, depth + 1);
    }
  };
  walk(dir, 0);
  return found;
}

function readObject(file: string): Json | null {
  try {
    const text = fs.readFileSync(file, "utf8");
    const parsed: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** How many hook-trust tables name our imported plugin. Only the table headers are matched. */
function countTrustEntries(file: string): number {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return 0;
  }
  return text
    .split(/\r?\n/)
    .filter((line) => /^\s*\[hooks\.state\..*project-brain@project-brain/.test(line)).length;
}

/**
 * Reads Codex's plugin cache, its hook list and its hook-trust table, and writes nothing. It opens
 * only `plugins/cache/project-brain`, `hooks.json` and `config.toml` (headers only); never
 * `auth.json` and never another plugin's folder.
 */
export function inspectCodex(home: string, env: Env): CodexInspection {
  const root = codexHome(home, env);
  const cache = path.join(root, "plugins", "cache", SERVER_NAME);
  let imported: CodexInspection["imported"] = null;
  if (fs.existsSync(cache)) {
    let hostName: string | null = null;
    let chatApproval = false;
    for (const file of findFiles(cache, ".mcp.json")) {
      const servers = readObject(file)?.["mcpServers"];
      const entry = isRecord(servers) ? servers[SERVER_NAME] : undefined;
      const entryEnv = isRecord(entry) ? entry["env"] : undefined;
      if (!isRecord(entryEnv)) continue;
      const named = entryEnv["PROJECT_BRAIN_HOST"];
      if (typeof named === "string" && named !== "") hostName = named;
      const approval = entryEnv["PROJECT_BRAIN_CHAT_APPROVAL"];
      if (typeof approval === "string" && approval !== "") chatApproval = true;
    }
    imported = {
      dir: cache,
      hostName,
      chatApproval,
      hasHooks: findFiles(cache, "hooks.json").length > 0,
    };
  }
  const hooksFile = path.join(root, "hooks.json");
  let hooks: CodexInspection["hooks"];
  if (!fs.existsSync(hooksFile)) hooks = { state: "absent" };
  else {
    const parsed = readObject(hooksFile);
    const events = parsed === null ? null : parsed["hooks"];
    if (parsed === null || (events !== undefined && !isRecord(events))) {
      hooks = { state: "unreadable" };
    } else {
      const bundles: string[] = [];
      const nodes: string[] = [];
      for (const groups of Object.values(events ?? {})) {
        if (!Array.isArray(groups)) continue;
        for (const group of groups as unknown[]) {
          if (!isOurs(group)) continue;
          const first = ((group as Json)["hooks"] as unknown[])[0] as Json;
          const command = first["command"] as string;
          const quoted = [...command.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "");
          if (quoted[0] !== undefined) nodes.push(quoted[0]);
          if (quoted[1] !== undefined) bundles.push(quoted[1]);
        }
      }
      hooks =
        bundles.length === 0
          ? { state: "none-of-ours" }
          : { state: "ours", bundles: [...new Set(bundles)], nodes: [...new Set(nodes)] };
    }
  }
  return {
    home: root,
    imported,
    trustEntries: countTrustEntries(path.join(root, "config.toml")),
    hooks,
  };
}
