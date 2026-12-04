import fs from "node:fs";
import path from "node:path";
import { VERSION } from "../config/limits.js";
import { sha256 } from "../safety/hash.js";
import { STORE_SCHEMA } from "../service/brain-service.js";

/**
 * Installing the OpenCode plugin: the built plugin and a copy of brain.mjs go into
 * `<OpenCode config>/plugins/project-brain/` with `install.json`, which records the Node to run
 * and the hash of every file. Sources come from beside the running bundle, never from the current
 * folder. Only a folder carrying our record, with nothing changed or added, is ever replaced, and
 * only listed files are ever removed. OpenCode's own config files are never read or written.
 */

export const PLUGIN_NAME = "project-brain";
export const RECORD = "install.json";
/** Plugin files, relative to `plugin/opencode/`; brain.mjs comes from the bundle itself. */
const PLUGIN_FILES = ["index.js", "package.json", `skills/${PLUGIN_NAME}/SKILL.md`] as const;
const SAFE_PATH = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const RENAME_TRIES = 5;
const RENAME_WAIT_MS = 100;

type Env = Readonly<Record<string, string | undefined>>;
type Rename = (from: string, to: string) => void;

/** The hosts whose plugin folder carries our install record. */
export type PluginHost = "opencode" | "antigravity";

export interface InstallRecord {
  readonly product: typeof PLUGIN_NAME;
  readonly host: PluginHost;
  readonly version: string;
  /** The store schema the installed brain.mjs reads. */
  readonly schema?: number;
  /** Absolute path of the Node that runs the installed brain.mjs. */
  readonly node: string;
  /** SHA-256 of each installed file, by its path inside the folder. */
  readonly files: Readonly<Record<string, string>>;
}

/** OpenCode's config folder: under `XDG_CONFIG_HOME` when set, else `~/.config/opencode`. */
export function opencodeConfigDir(home: string, env: Env): string {
  const xdg = env["XDG_CONFIG_HOME"];
  const base = xdg !== undefined && path.isAbsolute(xdg) ? xdg : path.join(home, ".config");
  return path.join(base, "opencode");
}

export function opencodePluginDir(home: string, env: Env): string {
  return path.join(opencodeConfigDir(home, env), "plugins", PLUGIN_NAME);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRecord(text: string, host: PluginHost): InstallRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value) || value["product"] !== PLUGIN_NAME || value["host"] !== host) {
    return null;
  }
  const { version, node, files } = value;
  if (typeof version !== "string" || typeof node !== "string" || !isRecord(files)) return null;
  const safe = Object.entries(files).every(
    ([file, hash]) => SAFE_PATH.test(file) && file !== RECORD && typeof hash === "string",
  );
  return safe ? (value as unknown as InstallRecord) : null;
}

export type Inspection =
  | { readonly state: "absent"; readonly dir: string }
  | { readonly state: "refused"; readonly dir: string; readonly reason: string }
  | {
      readonly state: "installed";
      readonly dir: string;
      readonly record: InstallRecord;
      /** Listed files whose content is no longer what was installed. */
      readonly changed: readonly string[];
      /** Files and links the record does not list. */
      readonly unknown: readonly string[];
      readonly missing: readonly string[];
    };

/** Every file and link inside `dir`, as forward-slash paths; links are never followed. */
function contents(dir: string, inside = ""): { path: string; link: boolean }[] {
  return fs.readdirSync(path.join(dir, inside), { withFileTypes: true }).flatMap((entry) => {
    const relative = inside === "" ? entry.name : `${inside}/${entry.name}`;
    if (entry.isDirectory()) return contents(dir, relative);
    return [{ path: relative, link: !entry.isFile() }];
  });
}

/** What is in the plugin folder now. Read-only. */
export function inspectOpencodePlugin(home: string, env: Env): Inspection {
  return inspectPluginFolder(opencodePluginDir(home, env), "opencode");
}

/** What is in a plugin folder of `host` now: ours only when it carries our record. Read-only. */
export function inspectPluginFolder(dir: string, host: PluginHost): Inspection {
  const refused = (reason: string): Inspection => ({ state: "refused", dir, reason });
  const found = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (found === undefined) return { state: "absent", dir };
  if (found.isSymbolicLink()) return refused(`${dir} is a link or junction, not a folder.`);
  if (!found.isDirectory()) return refused(`${dir} is not a folder.`);
  const recordFile = path.join(dir, RECORD);
  const record =
    fs.lstatSync(recordFile, { throwIfNoEntry: false })?.isFile() === true
      ? parseRecord(fs.readFileSync(recordFile, "utf8"), host)
      : null;
  if (record === null) {
    return refused(
      `${dir} carries no Project Brain install record (${RECORD}), so it is not known to be ours. Look at it, then remove or rename it yourself.`,
    );
  }
  const present = new Map(contents(dir).map((f) => [f.path, f.link]));
  present.delete(RECORD);
  const changed: string[] = [];
  const missing: string[] = [];
  for (const [file, hash] of Object.entries(record.files)) {
    const link = present.get(file);
    present.delete(file);
    if (link === undefined) missing.push(file);
    else if (link || sha256(fs.readFileSync(path.join(dir, file), "utf8")) !== hash) {
      changed.push(file);
    }
  }
  return { state: "installed", dir, record, changed, missing, unknown: [...present.keys()] };
}

export interface InstallRequest {
  readonly home: string;
  readonly env: Env;
  /** The brain.mjs being run: the plugin's built files are found beside it. */
  readonly bundlePath: string;
  readonly nodePath: string;
}

export type InstallPlan =
  | {
      readonly ok: true;
      readonly dir: string;
      readonly configDir: string;
      readonly record: InstallRecord;
      readonly files: ReadonlyMap<string, string>;
      /** The version being replaced, or null for a new install. */
      readonly replaces: string | null;
    }
  | { readonly ok: false; readonly reason: string };

/** What an install would do, changing nothing. */
export function planOpencodeInstall(request: InstallRequest): InstallPlan {
  const refuse = (reason: string): InstallPlan => ({ ok: false, reason });
  const bundle = path.resolve(request.bundlePath);
  const source = path.resolve(path.dirname(bundle), "..", "opencode");
  const files = new Map<string, string>();
  const wanted: [string, string][] = [
    ["brain.mjs", bundle],
    ...PLUGIN_FILES.map((file): [string, string] => [file, path.join(source, file)]),
  ];
  for (const [file, from] of wanted) {
    if (!fs.existsSync(from)) {
      return refuse(
        `Cannot install the OpenCode plugin: ${from} is missing. Run this command with the brain.mjs of a built Project Brain checkout (pnpm build).`,
      );
    }
    files.set(file, fs.readFileSync(from, "utf8"));
  }
  if (!path.isAbsolute(request.nodePath)) {
    return refuse("Cannot install: the path of the running Node is not absolute.");
  }
  const found = inspectOpencodePlugin(request.home, request.env);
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
    configDir: opencodeConfigDir(request.home, request.env),
    files,
    record: {
      product: PLUGIN_NAME,
      host: "opencode",
      version: VERSION,
      schema: STORE_SCHEMA,
      node: request.nodePath,
      files: Object.fromEntries([...files].map(([file, body]) => [file, sha256(body)])),
    },
    replaces: found.state === "installed" ? found.record.version : null,
  };
}

/** Rename, retrying when Windows reports a file busy (a running OpenCode or a scanner). */
function renameRetrying(rename: Rename, from: string, to: string): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const busy = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!busy || attempt >= RENAME_TRIES) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_WAIT_MS);
    }
  }
}

/**
 * Write the plan: stage the new folder outside `plugins/` (everything inside is discovered by
 * OpenCode), move the old one aside, move the new one in, and put the old one back if that fails.
 */
export function applyOpencodeInstall(
  plan: Extract<InstallPlan, { ok: true }>,
  options: { rename?: Rename } = {},
): void {
  const rename = options.rename ?? fs.renameSync;
  fs.mkdirSync(path.dirname(plan.dir), { recursive: true });
  const staged = fs.mkdtempSync(path.join(plan.configDir, ".project-brain-new-"));
  const aside = `${staged}-old`;
  try {
    for (const [file, body] of plan.files) {
      const target = path.join(staged, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, body, "utf8");
    }
    fs.writeFileSync(path.join(staged, RECORD), `${JSON.stringify(plan.record, null, 2)}\n`);
    const replacing = fs.existsSync(plan.dir);
    if (replacing) renameRetrying(rename, plan.dir, aside);
    try {
      renameRetrying(rename, staged, plan.dir);
    } catch (err) {
      if (!replacing) throw err;
      try {
        renameRetrying(rename, aside, plan.dir);
      } catch (restore) {
        throw new Error(
          `the new install could not be put in place (${reason(err)}) and the old one could not be put back (${reason(restore)}). The old install is left in ${aside}: move it to ${plan.dir}, or delete it and install again.`,
          { cause: restore },
        );
      }
      throw err;
    }
  } finally {
    fs.rmSync(staged, { recursive: true, force: true });
  }
  // The old folder is removed only once the new one is in place.
  try {
    fs.rmSync(aside, { recursive: true, force: true });
  } catch (err) {
    throw new Error(
      `installed, but the old install could not be removed (${reason(err)}). It is left in ${aside}: delete it yourself.`,
      { cause: err },
    );
  }
}

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export type UninstallPlan =
  | { readonly state: "absent"; readonly dir: string }
  | { readonly state: "refused"; readonly reason: string }
  | {
      readonly state: "ready";
      readonly dir: string;
      readonly remove: readonly string[];
      readonly keep: readonly string[];
    };

export function planOpencodeUninstall(home: string, env: Env): UninstallPlan {
  const found = inspectOpencodePlugin(home, env);
  if (found.state === "absent") return found;
  if (found.state === "refused") {
    return { state: "refused", reason: `Refusing to remove it. ${found.reason}` };
  }
  if (found.changed.length > 0) {
    return {
      state: "refused",
      reason: `Refusing to remove ${found.dir}: these files were changed since the install: ${found.changed.join(", ")}. Move them away, then run this again.`,
    };
  }
  const missing = new Set(found.missing);
  return {
    state: "ready",
    dir: found.dir,
    remove: Object.keys(found.record.files).filter((file) => !missing.has(file)),
    keep: found.unknown,
  };
}

/** Remove the listed files and the folders they leave empty; the record goes last. */
export function applyOpencodeUninstall(
  plan: Extract<UninstallPlan, { state: "ready" }>,
  options: { remove?: (file: string) => void } = {},
): void {
  const remove =
    options.remove ??
    ((file: string) => {
      fs.rmSync(file, { force: true });
    });
  const folders = new Set<string>();
  for (const file of [...plan.remove, RECORD]) {
    try {
      remove(path.join(plan.dir, file));
    } catch (err) {
      throw new Error(
        `could not remove ${file} (${reason(err)}). Part of the plugin is left in ${plan.dir}: close OpenCode, then run the uninstall again.`,
        { cause: err },
      );
    }
    for (let at = path.posix.dirname(file); at !== "."; at = path.posix.dirname(at)) {
      folders.add(at);
    }
  }
  const deepestFirst = [...folders].sort((a, b) => b.length - a.length);
  for (const folder of [...deepestFirst, "."]) {
    const full = path.join(plan.dir, folder);
    if (fs.existsSync(full) && fs.readdirSync(full).length === 0) fs.rmdirSync(full);
  }
}
