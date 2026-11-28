import fs from "node:fs";
import path from "node:path";
import {
  CONFIG_VERSION,
  DEV_STORE_DIRNAME,
  findDevRepoRoot,
  parseUserConfig,
  readStoreRecord,
  resolveStorePath,
  storeRecordFile,
  storeRecordText,
} from "../config/store-path.js";
import {
  VAULT_ROOTS,
  existingAncestors,
  hardRefusedRoots,
  isLocalAbsolute,
  locationProblem,
  normalise,
  sameDir,
  type RefusedRoot,
} from "../config/store-rules.js";
import {
  STORE_FILENAME,
  STORE_SCHEMA,
  createBrainService,
  initStore,
  probeStore,
  type StoreProbe,
} from "../service/brain-service.js";
import { claudeCodeReceiptFile } from "./claude-code.js";
import { HOSTS } from "./hosts.js";
import {
  hasShimReceipt,
  removeShim,
  shimFiles,
  shimState,
  writeShim,
  type ShimFile,
} from "./shim.js";
import { writeAtomic } from "./write-config.js";

export { VAULT_ROOTS, sameDir, type RefusedRoot };

/**
 * `brain setup`: choose where the real store lives, create it empty, and write the config file
 * every Project Brain process on this PC reads. Planning is pure; `applyPlan` does the writes in
 * a fixed order. The command line only asks and prints. Setup never imports storage: it creates
 * and probes the store through the service.
 */

const MAX_PATH_LENGTH = 200;
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const BAD_NAME_CHARS = /[<>:"|?*]/;

export const NO_TERMINAL =
  "No interactive terminal was detected. In Git Bash this can happen under mintty; run brain setup from PowerShell or Windows Terminal.";

export function defaultStoreDir(home: string): string {
  return path.join(home, ".project-brain");
}

export interface SetupPaths {
  readonly home: string;
  /** Folders a store may never be in, or under, each with the reason shown. */
  readonly refused: readonly RefusedRoot[];
  /** The Project Brain source checkout this is running from, if any. */
  readonly devRepoRoot: string | undefined;
}

export interface SetupPathsInput {
  readonly home: string;
  readonly appData: string;
  readonly localAppData: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly moduleDir: string;
  /** For tests; default VAULT_ROOTS. */
  readonly vaultRoots?: readonly string[] | undefined;
}

/**
 * Every folder the path rules refuse, from the injected home and environment: the ones refused
 * everywhere (store-rules.ts, the same list resolution applies at run time), plus the temporary
 * folders and the running source checkout, which setup alone refuses.
 */
export function setupPaths(input: SetupPathsInput): SetupPaths {
  const hostPaths = {
    home: input.home,
    appData: input.appData,
    xdgConfigHome: input.env["XDG_CONFIG_HOME"],
  };
  const refused: RefusedRoot[] = hardRefusedRoots({
    home: input.home,
    env: input.env,
    vaultRoots: input.vaultRoots,
    pluginDirs: HOSTS.flatMap((host) => host.pluginDirs?.(hostPaths) ?? []),
  });
  const add = (dir: string | undefined, why: string) => {
    if (dir === undefined || dir.trim() === "" || !isLocalAbsolute(dir)) return;
    if (!refused.some((r) => sameDir(r.dir, dir))) refused.push({ dir, why });
  };
  for (const dir of [
    input.env["TEMP"],
    input.env["TMP"],
    path.join(input.localAppData, "Temp"),
    // The fixed default too, so an environment without TEMP cannot unlock it.
    path.join(input.home, "AppData", "Local", "Temp"),
  ]) {
    add(dir, "a temporary folder, which gets cleaned out.");
  }
  const devRepoRoot = findDevRepoRoot(input.moduleDir);
  add(devRepoRoot, "the Project Brain source checkout. The real store lives outside it.");
  return { home: input.home, refused, devRepoRoot };
}

function gitWorkingTree(dir: string): string | undefined {
  return existingAncestors(dir).find((a) => fs.existsSync(path.join(a, ".git")));
}

export type PathCheck =
  | {
      readonly ok: true;
      readonly dir: string;
      /** `missing`, `empty-folder` or `store`: anything else is refused. */
      readonly probe: StoreProbe;
      readonly warnings: readonly string[];
    }
  | { readonly ok: false; readonly reason: string };

function refuse(reason: string): PathCheck {
  return { ok: false, reason };
}

function segmentProblem(segment: string): string | null {
  if (segment === "." || segment === "..") return null;
  if (RESERVED_NAME.test(segment)) return `"${segment}" is a name Windows reserves for a device`;
  if (/[. ]$/.test(segment)) return `"${segment}" ends in a dot or a space`;
  if (BAD_NAME_CHARS.test(segment)) return `"${segment}" contains one of < > : " | ? *`;
  for (let i = 0; i < segment.length; i += 1) {
    if (segment.charCodeAt(i) < 32) return `"${segment}" contains a control character`;
  }
  return null;
}

/**
 * Whether `raw` (typed, or from --store) may hold the store. Empty means the default folder.
 * Every rule names itself in the refusal.
 */
export function validateStorePath(raw: string, paths: SetupPaths): PathCheck {
  let input = raw.trim();
  // Explorer's "Copy as path" wraps the path in quotes.
  if (input.length >= 2 && input.startsWith('"') && input.endsWith('"')) {
    input = input.slice(1, -1).trim();
  }
  const fallback = defaultStoreDir(paths.home);
  if (input === "") input = fallback;
  if (input.startsWith("~") || /%[^%]*%/.test(input) || input.includes("$")) {
    return refuse(
      `${input} uses ~, %VAR% or $VAR, which are not expanded here. Type the full path, for example ${fallback}.`,
    );
  }
  if (/^[\\/]{2}[?.][\\/]/.test(input)) {
    return refuse(`${input} is a device path. Type an ordinary full path such as ${fallback}.`);
  }
  if (/^[\\/]{2}/.test(input)) {
    return refuse(
      `${input} is a network path. The store needs a folder on a local disk: SQLite's write-ahead log breaks on network file systems.`,
    );
  }
  if (/^[A-Za-z]:(?![\\/])/.test(input)) {
    return refuse(
      `${input} is relative to that drive's current folder. Type the full path, with a \\ after the drive letter.`,
    );
  }
  if (!/^[A-Za-z]:[\\/]/.test(input)) {
    return refuse(
      `${input} is not a full path. Type one that starts with a drive, like ${fallback}.`,
    );
  }
  if (input.length > MAX_PATH_LENGTH) {
    return refuse(
      `The path is ${String(input.length)} characters long; at most ${String(MAX_PATH_LENGTH)} are allowed, because the store adds file names of its own.`,
    );
  }
  for (const segment of input.slice(3).split(/[\\/]/)) {
    const problem = segment === "" ? null : segmentProblem(segment);
    if (problem !== null) return refuse(`${input} cannot be used: ${problem}.`);
  }

  const dir = normalise(input);
  if (dir.length <= 3) {
    return refuse(`${dir} is a drive root. Choose a folder on it, such as ${dir}ProjectBrain.`);
  }
  // The same check resolution applies at run time, plus setup's own roots and any checkout.
  const problem = locationProblem(dir, paths.refused, findDevRepoRoot);
  if (problem !== null) return refuse(problem);

  const probe = probeStore(dir);
  if (probe.kind === "not-a-folder") return refuse(`${dir} is a file, not a folder.`);
  if (probe.kind === "newer-schema") {
    return refuse(
      `${dir} holds a store written by a newer Project Brain (schema ${String(probe.schema)}; this build knows ${String(probe.current)}). Update Project Brain first.`,
    );
  }
  if (probe.kind === "foreign") {
    return refuse(`${dir} is not empty and not a Project Brain store: ${probe.reason}.`);
  }
  const warnings: string[] = [];
  const tree = gitWorkingTree(dir);
  if (tree !== undefined) {
    warnings.push(
      `${dir} is inside the git working tree at ${tree}: make sure it is ignored, so the store is never committed.`,
    );
  }
  return { ok: true, dir, probe, warnings };
}

// ---------------------------------------------------------------------------------------------
// The config file
// ---------------------------------------------------------------------------------------------

export type ConfigState =
  | { readonly kind: "none" }
  | {
      readonly kind: "ok";
      readonly storeDir: string;
      /** Every field as read, so a rewrite keeps fields this build does not know. */
      readonly fields: Readonly<Record<string, unknown>>;
    }
  | { readonly kind: "bad"; readonly reason: string };

export { CONFIG_VERSION };

/** The config file through the one parser resolution and doctor use too. */
export function readConfig(file: string): ConfigState {
  const config = parseUserConfig(file);
  if (config.kind !== "bad") return config;
  return {
    kind: "bad",
    reason: `The config file ${file} ${config.problem} Setup will not rewrite it: fix or remove it, then run brain setup again.`,
  };
}

export function configText(
  storeDir: string,
  setupAt: Date,
  kept: Readonly<Record<string, unknown>> = {},
): string {
  const rest = Object.fromEntries(
    Object.entries(kept).filter(([k]) => k !== "version" && k !== "storeDir" && k !== "setupAt"),
  );
  const config = { version: CONFIG_VERSION, storeDir, setupAt: setupAt.toISOString(), ...rest };
  return `${JSON.stringify(config, null, 2)}\n`;
}

// ---------------------------------------------------------------------------------------------
// Deciding and planning
// ---------------------------------------------------------------------------------------------

/**
 * - fresh: no config, and the target is new or an empty folder.
 * - fresh-existing: no config, and the target already holds a store.
 * - already: the config names this store and it is there.
 * - change: the config names a different store.
 * - recreate: the config names this store, and it has gone.
 */
export type Situation = "fresh" | "fresh-existing" | "already" | "change" | "recreate";

export function situationOf(
  config: Exclude<ConfigState, { kind: "bad" }>,
  check: Extract<PathCheck, { ok: true }>,
): Situation {
  if (config.kind === "none") return check.probe.kind === "store" ? "fresh-existing" : "fresh";
  if (!sameDir(config.storeDir, check.dir)) return "change";
  return check.probe.kind === "store" ? "already" : "recreate";
}

/**
 * Without a terminal, setup may only create a fresh store where no config exists (F4), and only
 * when nothing shows an earlier setup (S1). "already" never reaches here: it writes nothing.
 */
const REFUSED_WITHOUT_TERMINAL: Readonly<Record<Exclude<Situation, "fresh" | "already">, string>> =
  {
    "fresh-existing":
      "Using an existing store needs the owner at a terminal: it decides what every session trusts. Nothing was written.",
    change: "Changing the store needs the owner at a terminal. Nothing was written.",
    recreate:
      "The configured store is missing. Creating it again needs the owner at a terminal. Nothing was written.",
  };

/**
 * Files that show Project Brain was set up on this PC before. With any of them, a missing config
 * file is not a fresh start: it may have been deleted to let a shell call repoint every session,
 * so a non-interactive setup refuses (S1).
 */
export function earlierSetupEvidence(home: string, configFile: string): string[] {
  const traces: [string, string][] = [
    [storeRecordFile(configFile), "the record of the store setup last confirmed"],
    [shimReceipt(configFile), "the brain command's receipt"],
    [claudeCodeReceiptFile(configFile), "the Claude Code install receipt"],
    [path.join(defaultStoreDir(home), STORE_FILENAME), "a store in the default folder"],
  ];
  return traces.filter(([file]) => fs.existsSync(file)).map(([file, what]) => `${file} (${what})`);
}

export interface SetupPlan {
  readonly storeDir: string;
  readonly situation: Exclude<Situation, "already">;
  readonly probe: StoreProbe;
  /** The store the config named before, which is kept untouched. */
  readonly previous: string | null;
  /** The development store to back up first, when the owner asked for it. */
  readonly devBackup: { readonly dir: string; readonly probe: StoreProbe } | null;
  /** Null when the config already names this store. */
  readonly config: { readonly file: string; readonly text: string } | null;
  /** The store record written after the config (S1): the store the owner confirmed. */
  readonly record: { readonly file: string; readonly text: string };
  readonly shim: { readonly files: readonly ShimFile[]; readonly receipt: string } | null;
  readonly warnings: readonly string[];
}

function storeCounts(probe: StoreProbe): string {
  return probe.kind === "store"
    ? `${String(probe.entries)} entries, ${String(probe.projects)} projects, schema v${String(probe.schema)}`
    : "";
}

function indent(text: string, by: string): string[] {
  return text
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => `${by}${line}`);
}

/** The one summary of every write, shown before the typed yes. */
export function describePlan(plan: SetupPlan, schema: number = STORE_SCHEMA): string[] {
  const lines = ["This will:"];
  let n = 0;
  const step = (text: string) => {
    n += 1;
    lines.push(`  ${String(n)}. ${text}`);
  };
  if (plan.devBackup !== null) {
    step(
      `Back up ${path.join(plan.devBackup.dir, STORE_FILENAME)} to a dated copy beside it (${STORE_FILENAME}.v<schema>-<time>.manual.bak).`,
    );
  }
  if (plan.probe.kind === "store") {
    const upgrade =
      plan.probe.schema < plan.probe.current
        ? ` It is upgraded to schema v${String(plan.probe.current)}; a copy as it was is kept beside it.`
        : "";
    step(`Use the existing store at ${plan.storeDir} (${storeCounts(plan.probe)}).${upgrade}`);
  } else if (plan.situation === "recreate") {
    step(
      `Create the store again at ${plan.storeDir}, empty (${STORE_FILENAME}, schema v${String(schema)}). The configured store there is missing.`,
    );
  } else {
    step(
      `Create ${plan.storeDir} and an empty store in it (${STORE_FILENAME}, schema v${String(schema)}).`,
    );
  }
  if (plan.config !== null) {
    step(`Write ${plan.config.file}:`);
    lines.push(...indent(plan.config.text, "       "));
  }
  step(`Record this store as the one you confirmed, in ${plan.record.file}.`);
  if (plan.previous !== null) {
    lines.push(`     Sessions stop using the store at ${plan.previous}; it is kept untouched.`);
  }
  if (plan.shim !== null) {
    const [cmd, sh] = plan.shim.files;
    step(`Write ${cmd?.path ?? ""} and ${sh?.path ?? ""} (shown in full below).`);
  }
  lines.push(
    "After this, every Project Brain session on this PC uses this store. Uninstall never deletes it.",
    "The folder must be on a local disk, not a mapped network drive.",
    ...plan.warnings.map((w) => `Note: ${w}`),
  );
  if (plan.shim !== null) {
    for (const file of plan.shim.files) {
      lines.push("", `${file.path}:`, ...indent(file.text, "  "));
    }
  }
  return lines;
}

export interface ApplyDeps {
  readonly home: string;
  readonly now: () => Date;
  readonly out: (text: string) => void;
  /** The roots the path was checked against, checked again once the folder exists (S6). */
  readonly refused: readonly RefusedRoot[];
}

/**
 * Create the folder, then look at where it really landed before any store is opened in it: a
 * junction or symlink swapped in after the path was checked is caught here (S6).
 */
function makeStoreFolder(dir: string, refused: readonly RefusedRoot[]): void {
  fs.mkdirSync(dir, { recursive: true });
  const real = fs.realpathSync.native(dir);
  // The real path resolves every junction and symlink on the way, ancestors included.
  for (const spelling of [dir, real]) {
    const problem = locationProblem(spelling, refused, findDevRepoRoot);
    if (problem !== null) throw new Error(problem);
  }
}

/**
 * Do the writes in order: backup, store, config, shim. Each result is printed; a failure stops
 * the run and says what was already done. The config is written only after the store opened
 * and migrated, and is then proven by resolving through it, so a half run never points sessions
 * at a missing store.
 */
export function applyPlan(plan: SetupPlan, deps: ApplyDeps): boolean {
  const done: string[] = [];
  const attempt = (what: string, work: () => string): boolean => {
    try {
      const result = work();
      deps.out(result);
      done.push(what);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      deps.out(`Stopped while trying to ${what}: ${message}`);
      deps.out(done.length === 0 ? "Nothing was written." : `Already done: ${done.join("; ")}.`);
      return false;
    }
  };
  if (plan.devBackup !== null) {
    const dev = plan.devBackup.dir;
    const ok = attempt(`back up the development store`, () => {
      const service = createBrainService({
        env: {},
        storeFlag: dev,
        home: deps.home,
        now: deps.now,
      });
      return `Backed up the development store to ${service.backup().file}.`;
    });
    if (!ok) return false;
  }
  const created = attempt(`create the store at ${plan.storeDir}`, () => {
    makeStoreFolder(plan.storeDir, deps.refused);
    const probe = initStore(plan.storeDir, deps.now);
    if (probe.kind !== "store") throw new Error("the store did not open after it was created");
    return `The store at ${plan.storeDir} is ready (${storeCounts(probe)}).`;
  });
  if (!created) return false;
  const config = plan.config;
  if (config !== null) {
    const written = attempt(`write ${config.file}`, () => {
      writeAtomic(config.file, config.text);
      // A written config is a proven config: resolve through it alone and look at the store.
      const resolved = resolveStorePath({ env: {}, userConfigFile: config.file, home: deps.home });
      if (
        !resolved.ok ||
        resolved.source !== "user-config" ||
        !sameDir(resolved.dir, plan.storeDir)
      ) {
        throw new Error("the config file was written but does not resolve to the new store");
      }
      if (probeStore(resolved.dir).kind !== "store") {
        throw new Error("the config file was written but the store it names does not open");
      }
      return `Wrote ${config.file}.`;
    });
    if (!written) return false;
  }
  const recorded = attempt(`write ${plan.record.file}`, () => {
    writeAtomic(plan.record.file, plan.record.text);
    return `Recorded ${plan.storeDir} as the store you confirmed.`;
  });
  if (!recorded) return false;
  const shim = plan.shim;
  if (shim !== null) {
    const wrote = attempt("write the brain command", () => {
      writeShim(shim.files, shim.receipt);
      return `Wrote ${shim.files.map((f) => f.path).join(" and ")}. Open a new terminal to use it.`;
    });
    if (!wrote) return false;
  }
  deps.out("Done. Check it with: brain doctor");
  return true;
}

// ---------------------------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------------------------

export interface SetupUi {
  out(text: string): void;
  err(text: string): void;
  ask?(question: string): Promise<string>;
  confirm(question: string): Promise<boolean>;
  readonly interactive: boolean;
}

export interface SetupOptions {
  /** --store, if given. */
  readonly store: string | undefined;
  readonly yes: boolean;
  readonly backupDev: boolean;
  readonly removeShim: boolean;
  readonly home: string;
  readonly appData: string;
  readonly localAppData: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly moduleDir: string;
  readonly bundlePath: string;
  /** The node that runs this, baked into the shim. */
  readonly nodePath: string;
  readonly configFile: string;
  readonly now: () => Date;
  /** For tests; default VAULT_ROOTS. */
  readonly vaultRoots?: readonly string[] | undefined;
}

/** Where setup puts the `brain` command: npm's folder, already on PATH. */
export function shimFolder(appData: string): string {
  return path.join(appData, "npm");
}

/** The receipt `--remove-shim` works from, beside the config file. */
export function shimReceipt(configFile: string): string {
  return path.join(path.dirname(configFile), "shim.json");
}

type ShimOffer =
  | { readonly kind: "offer"; readonly files: readonly ShimFile[] }
  | { readonly kind: "none"; readonly note: string | null };

function shimOffer(options: SetupOptions): ShimOffer {
  const dir = shimFolder(options.appData);
  if (!fs.existsSync(dir)) {
    return {
      kind: "none",
      note: `No brain command offered: ${dir} (npm's folder on PATH) does not exist.`,
    };
  }
  const made = shimFiles(dir, options.nodePath, options.bundlePath);
  if (!made.ok) return { kind: "none", note: made.reason };
  const state = shimState(made.files);
  if (state === "current") return { kind: "none", note: null };
  if (state === "foreign") {
    return {
      kind: "none",
      note: `A brain command that setup did not write is already in ${dir}. It is left alone.`,
    };
  }
  return { kind: "offer", files: made.files };
}

const yesTyped = (answer: string) => answer.trim().toLowerCase() === "yes";

/** `brain setup --remove-shim`: owner only, at a terminal, with a typed yes. */
async function removeShimCommand(options: SetupOptions, ui: SetupUi): Promise<number> {
  if (!ui.interactive) {
    ui.err(
      "brain setup --remove-shim needs the owner at an interactive terminal. Nothing was changed.",
    );
    return 1;
  }
  const receipt = shimReceipt(options.configFile);
  if (!hasShimReceipt(receipt)) {
    ui.out(`Setup has not written a brain command (no receipt at ${receipt}). Nothing to remove.`);
    return 0;
  }
  // Only the two fixed files, compared with what setup writes for this bundle and node. The
  // paths in the receipt are never used: a forged receipt cannot point removal anywhere else.
  const made = shimFiles(shimFolder(options.appData), options.nodePath, options.bundlePath);
  if (!made.ok) {
    ui.err(`${made.reason} Nothing was changed.`);
    return 1;
  }
  ui.out(
    [
      "This removes these files, each only if it is exactly what setup writes for this bundle:",
      ...made.files.map((f) => `  ${f.path}`),
    ].join("\n"),
  );
  if (!(await ui.confirm("Type yes to remove them: "))) {
    ui.err("Not confirmed. Nothing was changed.");
    return 1;
  }
  const result = removeShim(made.files, receipt);
  ui.out(
    [
      result.removed.length === 0 ? "Removed nothing." : `Removed: ${result.removed.join(", ")}.`,
      ...(result.kept.length === 0 ? [] : [`Left in place: ${result.kept.join(", ")}.`]),
      "Setup never edited PATH, so there is nothing to undo there.",
    ].join("\n"),
  );
  return 0;
}

function devStore(paths: SetupPaths): { readonly dir: string; readonly probe: StoreProbe } | null {
  if (paths.devRepoRoot === undefined) return null;
  const dir = path.join(paths.devRepoRoot, DEV_STORE_DIRNAME);
  if (!fs.existsSync(path.join(dir, STORE_FILENAME))) return null;
  return { dir, probe: probeStore(dir) };
}

function plan(
  options: SetupOptions,
  config: Exclude<ConfigState, { kind: "bad" }>,
  check: Extract<PathCheck, { ok: true }>,
  situation: Exclude<Situation, "already">,
  extras: {
    devBackup: SetupPlan["devBackup"];
    shim: readonly ShimFile[] | null;
  },
): SetupPlan {
  const rewrite = situation !== "recreate";
  return {
    storeDir: check.dir,
    situation,
    probe: check.probe,
    previous: config.kind === "ok" && situation === "change" ? config.storeDir : null,
    devBackup: extras.devBackup,
    config: rewrite
      ? {
          file: options.configFile,
          text: configText(check.dir, options.now(), config.kind === "ok" ? config.fields : {}),
        }
      : null,
    record: {
      file: storeRecordFile(options.configFile),
      text: storeRecordText(check.dir, options.now()),
    },
    shim:
      extras.shim === null
        ? null
        : { files: extras.shim, receipt: shimReceipt(options.configFile) },
    warnings: check.warnings,
  };
}

function alreadyText(check: Extract<PathCheck, { ok: true }>): string {
  const entries = check.probe.kind === "store" ? check.probe.entries : 0;
  return `Already set up: store at ${check.dir} (${String(entries)} entries).`;
}

/** Runs `brain setup`. Returns the exit code. */
export async function runSetup(options: SetupOptions, ui: SetupUi): Promise<number> {
  if (options.removeShim) return removeShimCommand(options, ui);
  const paths = setupPaths(options);
  const config = readConfig(options.configFile);
  if (config.kind === "bad") {
    ui.err(config.reason);
    return 1;
  }
  const configured = config.kind === "ok" ? config.storeDir : null;
  const fallback = configured ?? defaultStoreDir(options.home);
  const apply = (p: SetupPlan) =>
    applyPlan(p, {
      home: options.home,
      now: options.now,
      out: (t) => {
        ui.out(t);
      },
      refused: paths.refused,
    })
      ? 0
      : 1;
  const ask = ui.interactive ? ui.ask?.bind(ui) : undefined;

  if (ask === undefined) {
    // No terminal: an agent's shell may be the caller. Only a fresh store with no config.
    const check = validateStorePath(options.store ?? fallback, paths);
    if (!check.ok) {
      ui.err(`${check.reason}\nNothing was written.`);
      return 1;
    }
    const situation = situationOf(config, check);
    if (situation === "already") {
      ui.out(alreadyText(check));
      return 0;
    }
    const dev = options.backupDev ? devStore(paths) : null;
    const p = plan(options, config, check, situation, { devBackup: dev, shim: null });
    const traces =
      situation === "fresh" ? earlierSetupEvidence(options.home, options.configFile) : [];
    const refusal =
      situation !== "fresh"
        ? REFUSED_WITHOUT_TERMINAL[situation]
        : traces.length > 0
          ? [
              "There is no config file, but Project Brain was set up here before:",
              ...traces.map((t) => `  ${t}`),
              "Setting it up again needs the owner at a terminal. Nothing was written.",
            ].join("\n")
          : null;
    if (!options.yes || refusal !== null) {
      const next =
        refusal ??
        "Nothing was written. Run the same command with --yes to do it, or run brain setup at a terminal.";
      const lines = [...describePlan(p), "", next, NO_TERMINAL];
      if (options.backupDev && dev === null)
        lines.push("There is no development store to back up.");
      if (options.yes) {
        ui.err(lines.join("\n"));
        return 1;
      }
      ui.out(lines.join("\n"));
      return 0;
    }
    return apply(p);
  }

  ui.out("Project Brain setup");
  ui.out("Where should the store live? It holds what Project Brain learns. It stays on this PC.");
  if (configured !== null && !fs.existsSync(path.join(configured, STORE_FILENAME))) {
    ui.out(
      `The configured store at ${configured} is missing. Press Enter to create it again there.`,
    );
  }
  let check: Extract<PathCheck, { ok: true }> | null = null;
  for (let attempt = 0; attempt < 3 && check === null; attempt += 1) {
    const typed =
      attempt === 0 && options.store !== undefined
        ? options.store
        : await ask(`Press Enter for ${fallback}, or type a full path: `);
    const result = validateStorePath(typed.trim() === "" ? fallback : typed, paths);
    if (result.ok) check = result;
    else ui.err(result.reason);
  }
  if (check === null) {
    ui.err("Three paths were refused. Nothing was written.");
    return 1;
  }
  const situation = situationOf(config, check);
  const offer = shimOffer(options);

  if (situation === "already") {
    ui.out(alreadyText(check));
    // The owner at a terminal acknowledges a store the record does not show yet (S1).
    const recordFile = storeRecordFile(options.configFile);
    const recorded = readStoreRecord(recordFile);
    if (recorded === null || !sameDir(recorded, check.dir)) {
      ui.out(
        recorded === null
          ? `No record says you confirmed this store. It would be recorded in ${recordFile}.`
          : `The store changed from ${recorded} to ${check.dir} since setup last confirmed it. Confirming records ${check.dir} in ${recordFile}.`,
      );
      if (!(await ui.confirm(`Type yes to confirm ${check.dir} as the store: `))) {
        ui.err("Not confirmed. Nothing was changed.");
        return 1;
      }
      writeAtomic(recordFile, storeRecordText(check.dir, options.now()));
      ui.out(`Recorded ${check.dir} as the store you confirmed.`);
    }
    if (offer.kind === "none") {
      if (offer.note !== null) ui.out(offer.note);
      return 0;
    }
    const answer = await ask(
      'Add a "brain" command you can run from any folder? Type yes, or Enter to skip: ',
    );
    if (!yesTyped(answer)) return 0;
    ui.out(
      [
        "This will write:",
        ...offer.files.flatMap((f) => ["", `${f.path}:`, ...indent(f.text, "  ")]),
      ].join("\n"),
    );
    if (!(await ui.confirm("Type yes to write them: "))) {
      ui.err("Not confirmed. Nothing was changed.");
      return 1;
    }
    try {
      writeShim(offer.files, shimReceipt(options.configFile));
    } catch (err) {
      ui.err(err instanceof Error ? err.message : String(err));
      return 1;
    }
    ui.out(`Wrote ${offer.files.map((f) => f.path).join(" and ")}. Open a new terminal to use it.`);
    return 0;
  }

  if (situation === "change" && configured !== null) {
    ui.out(
      `The store is now ${configured}. It would become ${check.dir}; the old store is kept untouched.`,
    );
  }
  const dev = devStore(paths);
  let devBackup: SetupPlan["devBackup"] = null;
  if (dev !== null) {
    const counts =
      dev.probe.kind === "store"
        ? ` (${String(dev.probe.entries)} entries, ${String(dev.probe.projects)} projects)`
        : "";
    ui.out(`A development store is at ${dev.dir}${counts}.`);
    const wanted =
      options.backupDev ||
      yesTyped(
        await ask(
          "The real store will not use it. Make a dated backup beside it, for comparison? Type yes, or Enter to skip: ",
        ),
      );
    if (wanted) devBackup = dev;
  }
  let shim: readonly ShimFile[] | null = null;
  if (offer.kind === "offer") {
    const answer = await ask(
      'Add a "brain" command you can run from any folder? Type yes, or Enter to skip: ',
    );
    if (yesTyped(answer)) shim = offer.files;
  } else if (offer.note !== null) {
    ui.out(offer.note);
  }
  const p = plan(options, config, check, situation, { devBackup, shim });
  ui.out(describePlan(p).join("\n"));
  if (!(await ui.confirm("Type yes to do all of this: "))) {
    ui.err("Not confirmed. Nothing was changed.");
    return 1;
  }
  return apply(p);
}
