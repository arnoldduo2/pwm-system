import fs from "node:fs";
import path from "node:path";
import { DISABLE_ENV, STORE_ENV, VERSION } from "../config/limits.js";
import {
  readStoreRecord,
  resolveStorePath,
  storeRecordFile,
  type StorePathSource,
} from "../config/store-path.js";
import { sameDir } from "../config/store-rules.js";
import { allowlistDir, allowlistFile, loadAllowlist } from "../config/allowlist.js";
import { NOT_SET_UP, storeChangedNotice } from "../render/pack-text.js";
import {
  STORE_FILENAME,
  STORE_SCHEMA,
  diagnoseStore,
  isDisabled,
  type StoreDiagnosis,
} from "../service/brain-service.js";
import { claudeCodeReceiptFile, readClaudeCodeReceipt } from "./claude-code.js";
import { sha256 } from "../safety/hash.js";
import { antigravityPluginDir } from "./antigravity.js";
import { inspectCodex } from "./codex.js";
import { inspectOpencodePlugin, inspectPluginFolder, type Inspection } from "./plugin.js";
import { HOSTS, SERVER_NAME, type HostSpec } from "./hosts.js";
import { readConfig, shimFolder, shimReceipt } from "./setup.js";
import { SHIM_MARKER, shimFiles, shimState } from "./shim.js";

/**
 * `brain doctor` (Phase 4, slice 4.2.1): one screen saying where the store is, whether it is
 * healthy, which hosts are connected and at what level, and what to do about anything wrong.
 * Read-only: the store is looked at through `diagnoseStore` (a read-only connection, never
 * migrated), and every other file is only read. Each problem names the command that fixes it.
 */

export type Level = "ok" | "note" | "problem";

export interface Finding {
  readonly level: Level;
  readonly text: string;
  /** The command, or the one step, that fixes it. */
  readonly fix?: string | undefined;
}

export interface DoctorSection {
  readonly title: string;
  readonly findings: readonly Finding[];
}

export interface DoctorReport {
  readonly sections: readonly DoctorSection[];
  readonly problems: number;
}

export interface DoctorContext {
  /** --store, if given. */
  readonly storeFlag: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly appData: string;
  /** The config file `brain setup` writes. */
  readonly configFile: string;
  /** The bundle being run. */
  readonly bundlePath: string;
  /** The node running it, as the shim would bake it in. */
  readonly nodePath: string;
}

const ok = (text: string): Finding => ({ level: "ok", text });
const note = (text: string, fix?: string): Finding => ({ level: "note", text, fix });
const problem = (text: string, fix: string): Finding => ({ level: "problem", text, fix });

const SOURCE: Readonly<Record<StorePathSource, string>> = {
  flag: "from --store",
  env: `from ${STORE_ENV}`,
  "user-config": "from the config file",
};

function plural(n: number, one: string, many = `${one}s`): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

function sameFile(a: string, b: string): boolean {
  const key = (p: string) => path.resolve(p).replaceAll("\\", "/").toLowerCase();
  return key(a) === key(b);
}

function projectBrain(ctx: DoctorContext): DoctorSection {
  const bundle = fs.existsSync(ctx.bundlePath)
    ? ok(`Version ${VERSION}, bundle ${ctx.bundlePath}`)
    : problem(
        `Version ${VERSION}, but the bundle ${ctx.bundlePath} is missing.`,
        "pnpm build (in the Project Brain source checkout)",
      );
  const kill = isDisabled(ctx.env)
    ? note(
        `The kill switch is on (${DISABLE_ENV}=1): hooks and tools do nothing and the store is not opened.`,
        `Unset ${DISABLE_ENV} to turn Project Brain back on.`,
      )
    : ok("The kill switch is off.");
  return { title: "Project Brain", findings: [bundle, kill] };
}

function configSection(ctx: DoctorContext, storeConfigured: boolean): DoctorSection {
  const config = readConfig(ctx.configFile);
  if (config.kind === "ok") {
    return {
      title: "Config file",
      findings: [ok(`${ctx.configFile} names the store ${config.storeDir}.`)],
    };
  }
  if (config.kind === "bad") {
    return {
      title: "Config file",
      findings: [problem(config.reason, `Fix or remove ${ctx.configFile}, then run: brain setup`)],
    };
  }
  // With --store or PROJECT_BRAIN_HOME the config file is not needed.
  return {
    title: "Config file",
    findings: [
      storeConfigured
        ? note(`${ctx.configFile} is not written; the store comes from elsewhere.`)
        : note(`${ctx.configFile} is not written yet.`, "brain setup"),
    ],
  };
}

/** How to get a damaged store back: the newest backup, or a fresh store elsewhere. */
function restoreFix(dir: string, backups: readonly string[]): string {
  const newest = backups.at(-1);
  const db = path.join(dir, STORE_FILENAME);
  return newest === undefined
    ? `There is no backup beside it. Move ${db} aside, then run: brain setup`
    : `Move ${db} aside, then restore the newest backup: copy "${path.join(dir, newest)}" "${db}"`;
}

function storeFindings(dir: string, source: StorePathSource, diagnosis: StoreDiagnosis): Finding[] {
  const where = `${dir} (${SOURCE[source]})`;
  const { probe, backups } = diagnosis;
  const out: Finding[] = [];
  switch (probe.kind) {
    case "missing":
    case "empty-folder":
    case "missing-store":
      out.push(
        source === "user-config"
          ? problem(
              `The store at ${where} is missing. Nothing is recreated without you.`,
              "brain setup (it offers to create it again, or to choose another folder)",
            )
          : note(`The store at ${where} does not exist yet; the first write creates it.`),
      );
      break;
    case "not-a-folder":
      out.push(problem(`${where} is a file, not a folder.`, "brain setup"));
      break;
    case "foreign":
      out.push(
        problem(
          `${where} cannot be used: ${probe.reason}. It may be damaged.`,
          restoreFix(dir, backups),
        ),
      );
      break;
    case "newer-schema":
      out.push(
        problem(
          `The store at ${where} has schema v${String(probe.schema)}; this build knows v${String(probe.current)}. It was not touched.`,
          "Update Project Brain (git pull, then pnpm build, in the source checkout), then: brain install --host claude-code",
        ),
      );
      break;
    case "store":
      out.push(
        ok(
          `Store at ${where}: ${plural(probe.entries, "entry", "entries")}, ${plural(probe.projects, "project")}.`,
        ),
        probe.schema === probe.current
          ? ok(`Schema v${String(probe.schema)}, current.`)
          : note(
              `Schema v${String(probe.schema)}; this build upgrades it to v${String(probe.current)} the next time it is used, keeping a dated copy beside it.`,
            ),
      );
      break;
  }
  if (diagnosis.integrity !== null) {
    out.push(
      diagnosis.integrity.length === 0
        ? ok("integrity_check: ok.")
        : problem(
            `integrity_check found ${plural(diagnosis.integrity.length, "problem")}: ${diagnosis.integrity.slice(0, 3).join("; ")}`,
            restoreFix(dir, backups),
          ),
    );
  }
  if (diagnosis.fts.length > 0) {
    const bad = diagnosis.fts.filter((f) => f.problems.length > 0);
    out.push(
      bad.length === 0
        ? ok(`Full-text indexes: ${diagnosis.fts.map((f) => f.table).join(", ")} ok.`)
        : problem(
            `Full-text index damaged: ${bad.map((f) => `${f.table} (${f.problems[0] ?? ""})`).join(", ")}.`,
            restoreFix(dir, backups),
          ),
    );
  }
  if (probe.kind !== "missing" && probe.kind !== "not-a-folder") {
    const newest = backups.at(-1);
    out.push(
      newest === undefined
        ? note("No backups beside the store yet.", "brain backup")
        : ok(`${plural(backups.length, "backup")} beside the store; newest ${newest}.`),
    );
  }
  return out;
}

function storeSection(ctx: DoctorContext): { section: DoctorSection; configured: boolean } {
  const store = resolveStorePath({
    flag: ctx.storeFlag,
    env: ctx.env,
    userConfigFile: ctx.configFile,
    home: ctx.home,
  });
  if (!store.ok) {
    const finding =
      store.code === "not-configured"
        ? problem(NOT_SET_UP, "brain setup")
        : store.code === "bad-config"
          ? problem(store.reason, `Fix or remove ${ctx.configFile}, then run: brain setup`)
          : store.code === "refused"
            ? problem(store.reason, "brain setup (at a terminal, to choose another folder)")
            : problem(store.reason, `Set ${STORE_ENV} to a full path, or unset it.`);
    return { section: { title: "Store", findings: [finding] }, configured: false };
  }
  const configured = store.source !== "user-config";
  // A config naming another store than setup last confirmed: shown, never followed silently.
  const recorded =
    store.source === "user-config" ? readStoreRecord(storeRecordFile(ctx.configFile)) : null;
  const changed =
    recorded !== null && !sameDir(recorded, store.dir)
      ? [
          problem(
            storeChangedNotice(recorded, store.dir),
            "brain setup (at a terminal; it shows both and records the one you confirm)",
          ),
        ]
      : [];
  if (isDisabled(ctx.env)) {
    return {
      section: {
        title: "Store",
        findings: [
          ...changed,
          note(
            `Store at ${store.dir} (${SOURCE[store.source]}); not opened, because the kill switch is on.`,
          ),
        ],
      },
      configured,
    };
  }
  return {
    section: {
      title: "Store",
      findings: [...changed, ...storeFindings(store.dir, store.source, diagnoseStore(store.dir))],
    },
    configured,
  };
}

function readJson(file: string): unknown {
  const text = fs.readFileSync(file, "utf8");
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as unknown;
}

function objectAt(value: unknown, key: string): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "object" && field !== null && !Array.isArray(field)
    ? (field as Record<string, unknown>)
    : undefined;
}

function claudeCodeFindings(ctx: DoctorContext, label: string): Finding[] {
  const install = "brain install --host claude-code";
  const file = claudeCodeReceiptFile(ctx.configFile);
  const receipt = readClaudeCodeReceipt(file);
  if (receipt === null) return [note(`${label}: not installed by brain install.`, install)];
  if (receipt === "bad") {
    return [problem(`${label}: the install receipt ${file} cannot be read.`, install)];
  }
  if (!receipt.complete) {
    return [
      problem(
        `${label}: the last install stopped part way (marketplace ${receipt.marketplace.name} added, plugin not installed).`,
        install,
      ),
    ];
  }
  const version = receipt.plugin.version === null ? "" : ` ${receipt.plugin.version}`;
  // What Claude Code reported at install: a folder it reads the plugin from (readFromFolder),
  // and the copy it keeps (installPath). Worded as its report, not as a guarantee.
  const readFrom = receipt.plugin.readFromFolder ?? null;
  const inPlace = receipt.marketplace.mode === "directory";
  const loaded =
    readFrom !== null
      ? `; Claude Code reported reading it from ${readFrom}${receipt.plugin.installPath === null ? "" : ` (copy at ${receipt.plugin.installPath})`}`
      : receipt.plugin.installPath === null
        ? ""
        : `; Claude Code reported it at ${receipt.plugin.installPath}`;
  const out: Finding[] = [
    ok(
      `${label}: plugin ${receipt.plugin.id}${version} installed (${receipt.plugin.scope} scope) from ${receipt.marketplace.source}${inPlace ? " (registered in place)" : ""}${loaded}.`,
    ),
  ];
  // Read-only: the folders Claude Code reported must still be there.
  const where = receipt.plugin.installPath;
  if (where === null || !fs.existsSync(where)) {
    out.push(
      problem(
        `${label}: the installed plugin folder ${where ?? "(not recorded)"} is missing, so Claude Code cannot load it.`,
        install,
      ),
    );
  }
  if (readFrom !== null && !fs.existsSync(readFrom)) {
    out.push(
      problem(
        `${label}: Claude Code reads the plugin from ${readFrom}, which is missing.`,
        install,
      ),
    );
  }
  // Version skew: the brain command runs this working-tree build; Claude Code runs the copy it
  // keeps. When it reports reading this folder in place, it runs the same files: no skew.
  if (readFrom === null) {
    const fix = inPlace
      ? "raise the version in plugin/.claude-plugin/plugin.json, then: brain install --host claude-code (to update)"
      : "commit your changes, then: brain install --host claude-code (to update)";
    if (receipt.plugin.version !== null && receipt.plugin.version !== VERSION) {
      out.push(
        problem(
          `${label}: version skew. The brain command runs bundle version ${VERSION}; Claude Code runs the installed copy, version ${receipt.plugin.version}.`,
          fix,
        ),
      );
    }
    const schema = receipt.build?.schema;
    if (schema !== undefined && schema !== STORE_SCHEMA) {
      out.push(
        problem(
          `${label}: schema skew. The brain command's build uses store schema v${String(STORE_SCHEMA)}; the installed copy was installed with v${String(schema)}${STORE_SCHEMA > schema ? " and would refuse a store this build has upgraded" : ""}.`,
          fix,
        ),
      );
    }
  }
  return out;
}

function jsonMergeFinding(ctx: DoctorContext, host: HostSpec, label: string): Finding {
  const install = `brain install --host ${host.id} --yes`;
  if (host.configFile === undefined || host.serversKey === undefined) {
    return note(`${label}: not checked.`);
  }
  const file = host.configFile({ home: ctx.home, appData: ctx.appData });
  if (!fs.existsSync(file)) return note(`${label}: not registered (${file} does not exist).`);
  let entry: Record<string, unknown> | undefined;
  try {
    entry = objectAt(objectAt(readJson(file), host.serversKey), SERVER_NAME);
  } catch {
    return note(`${label}: ${file} is not plain JSON, so it was not checked.`);
  }
  if (entry === undefined) return note(`${label}: not registered in ${file}.`);
  const args = Array.isArray(entry["args"]) ? (entry["args"] as unknown[]) : [];
  const target = typeof args[0] === "string" ? args[0] : null;
  if (target === null || !fs.existsSync(target)) {
    return problem(
      `${label}: registered in ${file}, but it starts ${target ?? "nothing"}, which is missing.`,
      install,
    );
  }
  if (!sameFile(target, ctx.bundlePath)) {
    return note(`${label}: registered in ${file}, starting another bundle (${target}).`, install);
  }
  return ok(`${label}: registered in ${file}.`);
}

/** The schema of the configured store, read without changing it; null when there is none. */
function installedStoreSchema(ctx: DoctorContext): number | null {
  if (isDisabled(ctx.env)) return null;
  const store = resolveStorePath({
    flag: ctx.storeFlag,
    env: ctx.env,
    userConfigFile: ctx.configFile,
    home: ctx.home,
  });
  if (!store.ok) return null;
  const { probe } = diagnoseStore(store.dir);
  return probe.kind === "store" || probe.kind === "newer-schema" ? probe.schema : null;
}

/** A plugin folder carrying our install record (OpenCode, Antigravity). */
function pluginFindings(
  ctx: DoctorContext,
  label: string,
  found: Inspection,
  install: string,
): Finding[] {
  if (found.state === "absent") {
    return [note(`${label}: not installed (no plugin folder at ${found.dir}).`, install)];
  }
  if (found.state === "refused") {
    return [problem(`${label}: ${found.reason}`, `Remove that folder, then: ${install}`)];
  }
  const { record, changed, missing, unknown, dir } = found;
  const again = (why: string): Finding[] => [
    problem(`${label}: ${why} Install it again: ${install}`, install),
  ];
  const wrong = [
    ...changed.map((file) => `${file} was changed`),
    ...missing.map((file) => `${file} is missing`),
    ...unknown.map((file) => `${file} is not ours`),
    ...(fs.existsSync(record.node) ? [] : [`its Node ${record.node} is missing`]),
  ];
  if (wrong.length > 0) {
    return [
      problem(
        `${label}: installed at ${dir}, but ${wrong.join("; ")}.`,
        `Move changed or unknown files away, then: ${install}`,
      ),
    ];
  }
  const store = installedStoreSchema(ctx);
  if (store !== null && record.schema !== undefined && store > record.schema) {
    return again(
      `the installed copy cannot read the store: it reads schema v${String(record.schema)} and the store is at v${String(store)}.`,
    );
  }
  const running = fs.existsSync(ctx.bundlePath)
    ? sha256(fs.readFileSync(ctx.bundlePath, "utf8"))
    : null;
  if (running !== null && record.files["brain.mjs"] !== running) {
    return again(`the copy installed at ${dir} is not the brain.mjs you are running.`);
  }
  const proof = "Files match; delivery is proven only by the live check, not here.";
  const text = `${label}: plugin ${record.version} installed at ${dir}. ${proof}`;
  return [record.version === VERSION ? ok(text) : note(text, install)];
}

/**
 * Codex: whether it already runs a copy of our Claude plugin, and whether our own hooks are in its
 * hook list. Reads only (src/install/codex.ts); never `auth.json`, and nothing is shown of
 * `config.toml` but a count.
 */
function codexFindings(ctx: DoctorContext, label: string): Finding[] {
  const found = inspectCodex(ctx.home, ctx.env);
  const install = "brain install --host codex (prints the hooks; it writes nothing)";
  const out: Finding[] = [];
  const copy = found.imported;
  if (copy !== null) {
    const trusted =
      found.trustEntries > 0
        ? ` Codex's config.toml has ${plural(found.trustEntries, "hook-trust header")} naming it (only counted; whether those hooks run is shown by the live check).`
        : "";
    out.push(
      note(
        `${label}: a copy of the Claude Code plugin is in Codex's plugin cache (${copy.dir}).${trusted}`,
        "your call: remove it in Codex's own plugin settings if you did not mean to run it there",
      ),
    );
    if (copy.hostName === "claude-code") {
      out.push(
        note(
          `${label}: the copy's server names itself claude-code, so Codex sessions through it are recorded as Claude Code sessions and get a full pack.`,
        ),
      );
    }
    if (copy.chatApproval) {
      out.push(
        note(
          `${label}: the copy registers the chat approval tools. Nothing in Codex asks you first, so they refuse every call; they approve nothing.`,
        ),
      );
    }
  }
  const hooks = found.hooks;
  if (hooks.state === "ours") {
    const missing = [...hooks.bundles, ...hooks.nodes].filter((file) => !fs.existsSync(file));
    const other = hooks.bundles.filter((file) => !sameFile(file, ctx.bundlePath));
    if (missing.length > 0) {
      out.push(
        problem(`${label}: hooks.json starts ${missing.join(", ")}, which is missing.`, install),
      );
    } else if (other.length > 0) {
      out.push(
        note(
          `${label}: hooks.json starts another bundle (${other.join(", ")}), not the brain.mjs you are running.`,
          install,
        ),
      );
    } else {
      out.push(
        ok(
          `${label}: our hooks are in hooks.json and start this bundle. Whether Codex trusts and runs them is shown only by the live check.`,
        ),
      );
    }
  } else if (hooks.state === "unreadable") {
    out.push(note(`${label}: Codex's hooks.json is not plain JSON, so it was not checked.`));
  } else {
    out.push(
      note(
        `${label}: no Project Brain hooks of its own in Codex's hooks.json (MCP tools only).`,
        install,
      ),
    );
  }
  return out;
}

function hostsSection(ctx: DoctorContext): DoctorSection {
  const findings = HOSTS.flatMap((host) => {
    const label = `${host.id} (level ${host.today})`;
    if (host.id === "claude-code") return claudeCodeFindings(ctx, label);
    if (host.id === "opencode") {
      const found = inspectOpencodePlugin(ctx.home, ctx.env);
      return pluginFindings(ctx, label, found, "brain install --host opencode --yes");
    }
    if (host.id === "antigravity") {
      const found = inspectPluginFolder(antigravityPluginDir(ctx.home), "antigravity");
      return pluginFindings(ctx, label, found, "brain install --host antigravity --yes");
    }
    if (host.id === "codex") return codexFindings(ctx, label);
    if (host.method === "json-merge") return [jsonMergeFinding(ctx, host, label)];
    // Not a problem, so no fix line: one line per host keeps the report to one screen.
    return [
      note(
        `${label}: keeps its own MCP settings, not checked here (brain install --host ${host.id} shows how).`,
      ),
    ];
  });
  return {
    title: "Hosts (A = tools and a snippet, B = context injected automatically)",
    findings,
  };
}

/** The bundle a `brain.cmd` written by setup starts, or null. */
function shimTarget(file: string): string | null {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, "utf8");
  if (!text.includes(SHIM_MARKER)) return null;
  return /^"[^"]+" "([^"]+)" %\*\r?$/m.exec(text)?.[1] ?? null;
}

function shimSection(ctx: DoctorContext): DoctorSection {
  const dir = shimFolder(ctx.appData);
  const title = "The brain command";
  const made = shimFiles(dir, ctx.nodePath, ctx.bundlePath);
  if (!made.ok) return { title, findings: [note(made.reason)] };
  const state = shimState(made.files);
  const receipt = fs.existsSync(shimReceipt(ctx.configFile)) ? "" : " (no receipt from setup)";
  switch (state) {
    case "current":
      return {
        title,
        findings: [ok(`brain.cmd and brain in ${dir} start this bundle${receipt}.`)],
      };
    case "missing":
      return {
        title,
        findings: [
          note(`Not written; run Project Brain with node <bundle> instead.`, "brain setup"),
        ],
      };
    case "foreign":
      return {
        title,
        findings: [note(`A brain command in ${dir} was not written by setup. It is left alone.`)],
      };
    case "ours": {
      const target = shimTarget(path.join(dir, "brain.cmd"));
      return {
        title,
        findings: [
          target !== null && !fs.existsSync(target)
            ? problem(
                `The brain command in ${dir} starts ${target}, which is missing.`,
                "brain setup (it rewrites the brain command)",
              )
            : note(
                `The brain command in ${dir} is out of date or partly missing${receipt}.`,
                "brain setup (it rewrites the brain command)",
              ),
        ],
      };
    }
  }
}

/** What the observer may watch (wave 4): the hand-edited allowlist, read and never written. */
function allowlistSection(ctx: DoctorContext): DoctorSection {
  const dir = allowlistDir(ctx.home);
  const found = loadAllowlist(dir);
  const file = allowlistFile(dir);
  if (found.state === "absent") {
    return {
      title: "Observer allowlist",
      findings: [
        note(
          "No allowlist file: shell capture is off, and registered projects are watched by transcript as before.",
          `to allow observation, run brain bootstrap apply with an answers file (docs/bootstrap-prompt.md), or write ${file} by hand`,
        ),
      ],
    };
  }
  if (found.state === "invalid") {
    return {
      title: "Observer allowlist",
      findings: [
        problem(
          `${found.problem}. Nothing is observed until it is fixed.`,
          `correct ${file}, or delete it to go back to transcript watching only`,
        ),
      ],
    };
  }
  return {
    title: "Observer allowlist",
    findings: [
      ok(
        `${plural(found.roots.length, "root")}; shell capture ${found.shell ? "on" : "off"}; transcript watching ${found.transcripts ? "on" : "off"}.`,
      ),
    ],
  };
}

/** Build the report. Reads only; writes nothing anywhere. */
export function runDoctor(ctx: DoctorContext): DoctorReport {
  const store = storeSection(ctx);
  const sections = [
    projectBrain(ctx),
    store.section,
    configSection(ctx, store.configured),
    hostsSection(ctx),
    shimSection(ctx),
    allowlistSection(ctx),
  ];
  const problems = sections.flatMap((s) => s.findings).filter((f) => f.level === "problem");
  return { sections, problems: problems.length };
}

const MARK: Readonly<Record<Level, string>> = {
  ok: "ok     ",
  note: "note   ",
  problem: "PROBLEM",
};

export function renderDoctor(report: DoctorReport): string {
  const lines: string[] = [`Project Brain doctor (schema v${String(STORE_SCHEMA)} build)`];
  for (const section of report.sections) {
    lines.push("", section.title);
    for (const f of section.findings) {
      lines.push(`  ${MARK[f.level]}  ${f.text}`);
      if (f.fix !== undefined) lines.push(`           fix: ${f.fix}`);
    }
  }
  lines.push(
    "",
    report.problems === 0
      ? "No problems found."
      : `${plural(report.problems, "problem")} found. Each shows the command that fixes it.`,
  );
  return lines.join("\n");
}
