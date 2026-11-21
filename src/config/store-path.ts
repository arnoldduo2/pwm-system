import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STORE_ENV } from "./limits.js";
import { hardRefusedRoots, isLocalAbsolute, locationProblem } from "./store-rules.js";

export type StorePathSource = "flag" | "env" | "user-config";

/**
 * Why no store could be found. `not-configured`: nothing names one (run brain setup).
 * `bad-config`: the config file exists but cannot be used. `not-absolute`: PROJECT_BRAIN_HOME is
 * not a full local path. `refused`: the folder is one a store may never be in (store-rules.ts).
 */
export type StorePathFailure = "not-configured" | "bad-config" | "not-absolute" | "refused";

export type StorePathResult =
  | { readonly ok: true; readonly dir: string; readonly source: StorePathSource }
  | {
      readonly ok: false;
      readonly code: StorePathFailure;
      readonly reason: string;
      /** The config file, for `bad-config`. */
      readonly configFile?: string;
    };

export interface StorePathInput {
  /** Value of an explicit --store flag, if given. */
  readonly flag?: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Config file written by `brain setup`; only ever read here. */
  readonly userConfigFile: string;
  /** The home whose host plugin folders are refused. Default: the real home. */
  readonly home?: string | undefined;
}

export const DEV_STORE_DIRNAME = ".project-brain";
const DEV_PACKAGE_NAME = "project-brain";

export function defaultUserConfigFile(home: string = os.homedir()): string {
  return path.join(home, ".config", "project-brain", "config.json");
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

function readJson(file: string): unknown {
  const text = fs.readFileSync(file, "utf8");
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as unknown;
}

function stringField(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" ? nonEmpty(field) : undefined;
}

/**
 * The Project Brain source repository that contains `startDir`, or undefined.
 * An installed plugin sits in a host plugin cache with no such package.json above it.
 * Used by `brain setup` to find the development store (for its optional backup) and to refuse a
 * store inside a source checkout; it never selects a store.
 */
/**
 * True for a working checkout of the source, false for a copy a host installed.
 * A marketplace install clones the whole repo into the host plugin folders, so the package name
 * alone is not enough: the source entry point must be there and the path must not be a plugin store.
 */
function isSourceCheckout(dir: string): boolean {
  const normalised = dir.replaceAll("\\", "/").toLowerCase();
  const pluginStore = ["cache", "marketplaces", "data", "store", "synced"];
  if (pluginStore.some((kind) => `${normalised}/`.includes(`/plugins/${kind}/`))) return false;
  return fs.existsSync(path.join(dir, "src", "index.ts"));
}

export function findDevRepoRoot(startDir: string): string | undefined {
  let dir = path.resolve(startDir);
  for (let depth = 0; depth < 6; depth += 1) {
    const pkg = path.join(dir, "package.json");
    if (fs.existsSync(pkg)) {
      try {
        if (stringField(readJson(pkg), "name") === DEV_PACKAGE_NAME && isSourceCheckout(dir)) {
          return dir;
        }
      } catch {
        // An unreadable package.json is simply not our repo.
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

export { isLocalAbsolute };

// ---------------------------------------------------------------------------------------------
// The config file: one parser, used by resolution, setup and doctor alike
// ---------------------------------------------------------------------------------------------

export const CONFIG_VERSION = 1;

export type UserConfig =
  | { readonly kind: "none" }
  | {
      readonly kind: "ok";
      readonly storeDir: string;
      /** Every field as read, so a rewrite keeps fields this build does not know. */
      readonly fields: Readonly<Record<string, unknown>>;
    }
  /** `problem` completes "The config file <file> ...". */
  | { readonly kind: "bad"; readonly problem: string };

export function parseUserConfig(file: string): UserConfig {
  if (!fs.existsSync(file)) return { kind: "none" };
  let parsed: unknown;
  try {
    parsed = readJson(file);
  } catch {
    return { kind: "bad", problem: "is not valid JSON." };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "bad", problem: "does not hold a JSON object." };
  }
  const fields = parsed as Record<string, unknown>;
  const version = fields["version"] ?? CONFIG_VERSION;
  if (typeof version !== "number" || version > CONFIG_VERSION) {
    return {
      kind: "bad",
      problem: `was written by a newer Project Brain (version ${JSON.stringify(version)}).`,
    };
  }
  const storeDir = stringField(fields, "storeDir");
  if (storeDir === undefined || !isLocalAbsolute(storeDir)) {
    return { kind: "bad", problem: "does not name a store folder as a full local path." };
  }
  return { kind: "ok", storeDir, fields };
}

// ---------------------------------------------------------------------------------------------
// The store record: the store setup last confirmed, kept apart from the config file
// ---------------------------------------------------------------------------------------------

/**
 * Written by `brain setup` beside the config file. A process that finds the config naming a
 * different store than this says so at session start, so a config rewritten behind the owner's
 * back is visible. A same-user process can edit both files: this makes a change visible, it does
 * not make it impossible.
 */
export function storeRecordFile(configFile: string): string {
  return path.join(path.dirname(configFile), "store-history.json");
}

/** The store setup last confirmed, or null when there is no readable record. */
export function readStoreRecord(file: string): string | null {
  try {
    if (!fs.existsSync(file)) return null;
    const dir = stringField(readJson(file), "storeDir");
    return dir !== undefined && isLocalAbsolute(dir) ? dir : null;
  } catch {
    return null;
  }
}

export function storeRecordText(storeDir: string, confirmedAt: Date): string {
  return `${JSON.stringify({ version: 1, storeDir, confirmedAt: confirmedAt.toISOString() }, null, 2)}\n`;
}

// ---------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------

function badConfig(file: string, problem: string): StorePathResult {
  return {
    ok: false,
    code: "bad-config",
    reason: `The config file ${file} ${problem} Fix or remove it, then run brain setup.`,
    configFile: file,
  };
}

/** The folder, once a source has named it, unless the location rules refuse it. */
function checked(input: StorePathInput, dir: string, source: StorePathSource): StorePathResult {
  const refused = hardRefusedRoots({ home: input.home ?? os.homedir(), env: input.env });
  // A config file is written by setup, which refuses a source checkout; a hand-edited one is
  // held to the same rule. --store and PROJECT_BRAIN_HOME may name the dev store on purpose.
  const problem = locationProblem(
    dir,
    refused,
    source === "user-config" ? findDevRepoRoot : undefined,
  );
  if (problem !== null) {
    return {
      ok: false,
      code: "refused",
      reason: `Project Brain will not use the store at ${dir}: ${problem}`,
    };
  }
  return { ok: true, dir, source };
}

/**
 * Where the store lives. First match wins: --store flag, PROJECT_BRAIN_HOME, then the config file
 * `brain setup` writes. With none of those it fails closed: it never invents a location, and
 * there is no fallback to a store inside the source repo (owner decision of 2026-11-21).
 * Whatever names the folder, the location rules (store-rules.ts) are applied before anything
 * opens or creates a store there.
 */
export function resolveStorePath(input: StorePathInput): StorePathResult {
  const flag = nonEmpty(input.flag);
  if (flag !== undefined) return checked(input, path.resolve(flag), "flag");

  const env = nonEmpty(input.env[STORE_ENV]);
  if (env !== undefined) {
    // A relative or ~ path would resolve against each session folder and split the store; a
    // rooted `\foo` depends on the current drive; a share breaks SQLite's write-ahead log.
    if (!isLocalAbsolute(env)) {
      return {
        ok: false,
        code: "not-absolute",
        reason: `${STORE_ENV} must be a full path on a local disk, but is "${env}".`,
      };
    }
    return checked(input, path.resolve(env), "env");
  }

  const file = input.userConfigFile;
  const config = parseUserConfig(file);
  if (config.kind === "bad") return badConfig(file, config.problem);
  if (config.kind === "ok") return checked(input, path.resolve(config.storeDir), "user-config");

  return {
    ok: false,
    code: "not-configured",
    reason: `No store location is configured. Run brain setup in a terminal, or set ${STORE_ENV}.`,
  };
}
