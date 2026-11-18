import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STORE_ENV } from "./limits.js";

export type StorePathSource = "flag" | "env" | "user-config" | "dev-repo";

export type StorePathResult =
  | { readonly ok: true; readonly dir: string; readonly source: StorePathSource }
  | { readonly ok: false; readonly reason: string };

export interface StorePathInput {
  /** Value of an explicit --store flag, if given. */
  readonly flag?: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Config file written by the installer; only ever read here. */
  readonly userConfigFile: string;
  /** Directory of the running module (source file or bundle). */
  readonly moduleDir: string;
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
 * An installed plugin sits in a host plugin cache with no such package.json above it,
 * so the dev fallback can only ever apply while building in this repo.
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

/** A relative or ~ path would resolve against each session folder and split the store. */
function notAbsolute(what: string, value: string): StorePathResult {
  return { ok: false, reason: `${what} must be an absolute path, but is "${value}".` };
}

/**
 * Where the store lives. First match wins: --store flag, PROJECT_BRAIN_HOME, the installer
 * config file, then `<repo>/.project-brain` when running from the source repo.
 * With none of those it fails closed: it never invents a location.
 */
export function resolveStorePath(input: StorePathInput): StorePathResult {
  const flag = nonEmpty(input.flag);
  if (flag !== undefined) return { ok: true, dir: path.resolve(flag), source: "flag" };

  const env = nonEmpty(input.env[STORE_ENV]);
  if (env !== undefined) {
    if (!path.isAbsolute(env)) return notAbsolute(STORE_ENV, env);
    return { ok: true, dir: path.resolve(env), source: "env" };
  }

  if (fs.existsSync(input.userConfigFile)) {
    let configured: string | undefined;
    try {
      configured = stringField(readJson(input.userConfigFile), "storeDir");
    } catch {
      return {
        ok: false,
        reason: `The config file ${input.userConfigFile} is not valid JSON. Fix or remove it.`,
      };
    }
    if (configured !== undefined) {
      if (!path.isAbsolute(configured))
        return notAbsolute(`storeDir in ${input.userConfigFile}`, configured);
      return { ok: true, dir: path.resolve(configured), source: "user-config" };
    }
  }

  const repo = findDevRepoRoot(input.moduleDir);
  if (repo !== undefined) {
    return { ok: true, dir: path.join(repo, DEV_STORE_DIRNAME), source: "dev-repo" };
  }

  return {
    ok: false,
    reason: `No store location is configured. Set ${STORE_ENV} or run the Project Brain setup.`,
  };
}
