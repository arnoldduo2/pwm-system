import fs from "node:fs";
import path from "node:path";
import { VERSION } from "../config/limits.js";
import { findDevRepoRoot } from "../config/store-path.js";
import { writeAtomic } from "./write-config.js";

/** The folder OpenCode loads plugins from: `~/.config/opencode/plugins/project-brain/`. */
export const PLUGIN_NAME = "project-brain";

export function opencodePluginDir(home: string): string {
  return path.join(home, ".config", "opencode", "plugins", PLUGIN_NAME);
}

export function opencodeBrainFile(pluginDir: string): string {
  return path.join(pluginDir, "brain.json");
}

export interface BrainMarker {
  /** Absolute path of the rebuilt `plugin/server/brain.mjs` bundle. */
  readonly bundle: string;
  /** The bundle version this install was made from. */
  readonly version: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isBrainMarker(value: unknown): value is BrainMarker {
  return (
    isObject(value) &&
    typeof value.bundle === "string" &&
    value.bundle !== "" &&
    typeof value.version === "string" &&
    value.version !== ""
  );
}

/** The version marker left inside an installed plugin, or null when there is none usable. */
export function readBrainMarker(pluginDir: string): BrainMarker | null {
  const file = opencodeBrainFile(pluginDir);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return isBrainMarker(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function sourceDir(repoRoot: string): string {
  return path.join(repoRoot, "plugin", "opencode");
}

function bundleFile(repoRoot: string): string {
  return path.join(repoRoot, "plugin", "server", "brain.mjs");
}

/** Where the `plugin/opencode/` sources live: the dev checkout, found from `process.cwd()`. */
function repoRoot(): string {
  return findDevRepoRoot(process.cwd()) ?? process.cwd();
}

/**
 * `brain install --host opencode`: copy `plugin/opencode/*` into the OpenCode plugins folder and
 * write the `brain.json` version marker. Idempotent: a reinstall replaces the files, and an
 * install older than this build's bundle is replaced (and announced).
 */
export function installOpencodePlugin(home: string): void {
  const root = repoRoot();
  const source = sourceDir(root);
  if (!fs.existsSync(path.join(source, "index.ts"))) {
    throw new Error(
      `Cannot install the OpenCode plugin: ${source} is missing. Run from the Project Brain source checkout.`,
    );
  }
  const bundle = bundleFile(root);
  if (!fs.existsSync(bundle)) {
    throw new Error(
      `Cannot install the OpenCode plugin: ${bundle} is missing. Run pnpm build first (Task 7 rebuilds it).`,
    );
  }

  const target = opencodePluginDir(home);
  const previous = readBrainMarker(target);
  if (previous !== null && previous.version !== VERSION) {
    console.log(
      `Replacing an older Project Brain OpenCode plugin (${previous.version}) with ${VERSION}.`,
    );
  }

  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(source, target, { recursive: true });
  writeAtomic(
    opencodeBrainFile(target),
    `${JSON.stringify({ bundle: path.resolve(bundle), version: VERSION }, null, 2)}\n`,
  );
}

/**
 * `brain uninstall --host opencode`: remove the installed plugin, but only when it carries the
 * `brain.json` version marker this command wrote. Unmarked directories are refused.
 */
export function uninstallOpencodePlugin(home: string): void {
  const target = opencodePluginDir(home);
  if (!fs.existsSync(target)) return;
  if (readBrainMarker(target) === null) {
    throw new Error(
      `Refusing to remove ${target}: it carries no Project Brain version marker (brain.json).`,
    );
  }
  fs.rmSync(target, { recursive: true, force: true });
}
