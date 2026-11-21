import fs from "node:fs";
import path from "node:path";
import { sha256 } from "../safety/hash.js";
import type { McpEntry } from "./hosts.js";

export type ConfigPlan =
  | {
      readonly ok: true;
      readonly changed: boolean;
      /** File text before; null when the file does not exist. */
      readonly before: string | null;
      /** File text after the change. */
      readonly after: string;
      readonly summary: string;
      /** The lines being added (+) or removed (-), for the user to approve. */
      readonly detail: readonly string[];
      /** True when the file already had an entry under our name before this change. */
      readonly hadEntry: boolean;
    }
  | { readonly ok: false; readonly reason: string };

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseConfig(text: string | null): JsonObject | string {
  if (text === null || text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return "The config file is not plain JSON (it may contain comments). It was left untouched; add the server by hand.";
  }
  return isObject(parsed)
    ? parsed
    : "The config file does not hold a JSON object. It was left untouched.";
}

/** The indentation the file already uses, so a rewrite keeps its look. Two spaces by default. */
function indentOf(text: string | null): string {
  const match = /^([ \t]+)\S/m.exec(text ?? "");
  return match?.[1] ?? "  ";
}

function serialise(config: JsonObject, indent: string): string {
  return `${JSON.stringify(config, null, indent)}\n`;
}

function entryObject(entry: McpEntry, extras: Readonly<Record<string, string>>): JsonObject {
  return {
    ...extras,
    command: entry.command,
    args: [...entry.args],
    ...(entry.env === undefined ? {} : { env: { ...entry.env } }),
  };
}

function detailLines(sign: "+" | "-", name: string, value: unknown): string[] {
  return `"${name}": ${JSON.stringify(value, null, 2)}`
    .split("\n")
    .map((line) => `${sign} ${line}`);
}

const KEPT = "Every other setting keeps its value; the file is rewritten as standard JSON.";

/** The change that registers `name` under `serversKey`, changing no other setting in the file. */
export function planInstall(
  before: string | null,
  serversKey: string,
  name: string,
  entry: McpEntry,
  extras: Readonly<Record<string, string>> = {},
): ConfigPlan {
  const config = parseConfig(before);
  if (typeof config === "string") return { ok: false, reason: config };
  const existing = config[serversKey];
  if (existing !== undefined && !isObject(existing)) {
    return {
      ok: false,
      reason: `"${serversKey}" in the config file is not an object. It was left untouched.`,
    };
  }
  const servers: JsonObject = { ...(existing ?? {}) };
  const wanted = entryObject(entry, extras);
  const previous = servers[name];
  if (before !== null && JSON.stringify(previous) === JSON.stringify(wanted)) {
    return {
      ok: true,
      changed: false,
      before,
      after: before,
      summary: `"${name}" is already registered.`,
      detail: [],
      hadEntry: true,
    };
  }
  servers[name] = wanted;
  const verb = previous === undefined ? "Add" : "Update";
  return {
    ok: true,
    changed: true,
    before,
    after: serialise({ ...config, [serversKey]: servers }, indentOf(before)),
    summary: `${verb} "${name}" under "${serversKey}". ${KEPT}`,
    detail: [
      ...(previous === undefined ? [] : detailLines("-", name, previous)),
      ...detailLines("+", name, wanted),
    ],
    hadEntry: previous !== undefined,
  };
}

/** The change that removes `name`, changing no other setting in the file. */
export function planUninstall(before: string | null, serversKey: string, name: string): ConfigPlan {
  if (before === null) {
    return {
      ok: true,
      changed: false,
      before,
      after: "",
      summary: "There is no config file; nothing to remove.",
      detail: [],
      hadEntry: false,
    };
  }
  const config = parseConfig(before);
  if (typeof config === "string") return { ok: false, reason: config };
  const existing = config[serversKey];
  if (!isObject(existing) || !(name in existing)) {
    return {
      ok: true,
      changed: false,
      before,
      after: before,
      summary: `"${name}" is not registered.`,
      detail: [],
      hadEntry: false,
    };
  }
  const servers = Object.fromEntries(Object.entries(existing).filter(([key]) => key !== name));
  return {
    ok: true,
    changed: true,
    before,
    after: serialise({ ...config, [serversKey]: servers }, indentOf(before)),
    summary: `Remove "${name}" from "${serversKey}".`,
    detail: detailLines("-", name, existing[name]),
    hadEntry: true,
  };
}

export function backupPath(file: string): string {
  return `${file}.project-brain.bak`;
}

/** Records what the install wrote, so uninstall can tell whether the file was edited since. */
export function receiptPath(file: string): string {
  return `${file}.project-brain.receipt.json`;
}

interface Receipt {
  readonly hash: string;
  /** True when the install created the file, so uninstall may delete it again. */
  readonly created: boolean;
}

function hashOf(text: string): string {
  return sha256(text);
}

function readReceipt(file: string): Receipt | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(receiptPath(file), "utf8"));
    if (!isObject(parsed) || typeof parsed["hash"] !== "string") return null;
    return { hash: parsed["hash"], created: parsed["created"] === true };
  } catch {
    return null;
  }
}

export function readIfExists(file: string): string | null {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

const RENAME_RETRIES = 5;
const RENAME_WAIT_MS = 100;

/** Wait without an event loop: setup and install are short synchronous runs. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Rename, retrying a few times over half a second when Windows reports the target busy: an
 * antivirus scanner or indexer briefly holding a freshly written file causes EPERM or EBUSY.
 */
function renameWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= RENAME_RETRIES - 1 || (code !== "EPERM" && code !== "EBUSY")) throw err;
      pause(RENAME_WAIT_MS);
    }
  }
}

/**
 * Replace a file in one step, keeping its permissions and following a symlink to its target.
 * The text goes to a temporary file in the same folder, is flushed to disk, then renamed over
 * the target, so a crash leaves either the old file or the new one, never half of either.
 */
export function writeAtomic(file: string, text: string): void {
  const exists = fs.existsSync(file);
  const target = exists ? fs.realpathSync(file) : file;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.project-brain.tmp`;
  try {
    const fd = fs.openSync(tmp, "w");
    try {
      fs.writeFileSync(fd, text, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (exists) fs.chmodSync(tmp, fs.statSync(target).mode);
    renameWithRetry(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Write an install plan. When the file did not yet have our entry, the file as it was is saved
 * beside it as the backup, replacing any older backup that no longer matches reality.
 */
export function applyInstall(file: string, plan: ConfigPlan): void {
  if (!plan.ok || !plan.changed) return;
  const earlier = readReceipt(file);
  if (plan.before !== null && !plan.hadEntry) {
    fs.writeFileSync(backupPath(file), plan.before, "utf8");
    fs.chmodSync(backupPath(file), fs.statSync(file).mode);
  }
  writeAtomic(file, plan.after);
  const created = plan.before === null || (plan.hadEntry && earlier?.created === true);
  const receipt: Receipt = { hash: hashOf(plan.after), created };
  fs.writeFileSync(receiptPath(file), `${JSON.stringify(receipt)}\n`, "utf8");
}

export type UninstallOutcome = "nothing" | "restored-original" | "deleted-file" | "removed-entry";

/**
 * Write an uninstall plan. If the file is still exactly what the install wrote, the original is
 * put back byte for byte (or the file is deleted, if the install created it). If the user has
 * edited it since, only our entry is removed and the backup is left in place for them.
 */
export function applyUninstall(file: string, plan: ConfigPlan): UninstallOutcome {
  if (!plan.ok || !plan.changed || plan.before === null) return "nothing";
  const receipt = readReceipt(file);
  const untouched = receipt !== null && receipt.hash === hashOf(plan.before);
  const backup = backupPath(file);
  let outcome: UninstallOutcome;
  if (untouched && receipt.created) {
    fs.rmSync(file, { force: true });
    fs.rmSync(backup, { force: true });
    outcome = "deleted-file";
  } else if (untouched && fs.existsSync(backup)) {
    writeAtomic(file, fs.readFileSync(backup, "utf8"));
    fs.rmSync(backup, { force: true });
    outcome = "restored-original";
  } else {
    writeAtomic(file, plan.after);
    outcome = "removed-entry";
  }
  fs.rmSync(receiptPath(file), { force: true });
  return outcome;
}

/** What the plan would do, in a form the user can approve. */
export function describeChange(plan: ConfigPlan): string {
  if (!plan.ok) return plan.reason;
  return [plan.summary, ...plan.detail].join("\n");
}
