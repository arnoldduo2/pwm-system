import fs from "node:fs";
import path from "node:path";
import { sha256 } from "../safety/hash.js";
import { writeAtomic } from "./write-config.js";

/**
 * The `brain` command: two small files in a folder already on PATH (owner decision of
 * 2026-11-21: `%APPDATA%\npm`). `brain.cmd` serves PowerShell and cmd; `brain` (LF endings, no
 * extension) serves Git Bash, which does not run a `.cmd` by its bare name. Both call the bundle
 * with the absolute node that ran setup, so another `node` earlier on PATH cannot be picked up.
 *
 * Removal never trusts a file list from disk: only the two fixed paths in the shim folder are
 * considered, and each is deleted only when it is exactly what setup would write now.
 */

export const SHIM_MARKER = "project-brain shim v1";
const REMOVE_HINT = "Written by brain setup; remove with: brain setup --remove-shim";

export interface ShimFile {
  readonly path: string;
  readonly text: string;
}

/** Characters that break `cmd` quoting, or that `cmd` would expand, inside a quoted path. */
const CMD_UNSAFE = /["%!^&|<>]/;
/** Characters `sh` still expands inside double quotes. */
const SH_UNSAFE = /[$`]/;

/** The shim files for `dir`, or why they cannot be written. Pure. */
export function shimFiles(
  dir: string,
  nodePath: string,
  bundlePath: string,
):
  | { readonly ok: true; readonly files: readonly ShimFile[] }
  | { readonly ok: false; reason: string } {
  for (const [what, value] of [
    ["The node path", nodePath],
    ["The bundle path", bundlePath],
  ] as const) {
    if (CMD_UNSAFE.test(value) || SH_UNSAFE.test(value)) {
      return {
        ok: false,
        reason: `${what} ${value} contains one of " % ! ^ & | < > $ \`, which the brain command files cannot quote safely. No brain command was written.`,
      };
    }
  }
  const forward = (p: string) => p.replaceAll("\\", "/");
  const cmd = [
    "@echo off",
    `rem ${SHIM_MARKER}. ${REMOVE_HINT}`,
    `"${nodePath}" "${bundlePath}" %*`,
    "",
  ].join("\r\n");
  const sh = [
    "#!/bin/sh",
    `# ${SHIM_MARKER}. ${REMOVE_HINT}`,
    `exec "${forward(nodePath)}" "${forward(bundlePath)}" "$@"`,
    "",
  ].join("\n");
  return {
    ok: true,
    files: [
      { path: path.join(dir, "brain.cmd"), text: cmd },
      { path: path.join(dir, "brain"), text: sh },
    ],
  };
}

function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A quoted path as setup writes it: no quote inside, nothing either shell would expand. */
const QUOTED_PATH = '"[^"%!^&|<>$`\\r\\n]+"';

/** The exact layout setup writes for each file, whatever node and bundle paths it baked in. */
const SHAPES: Readonly<Record<string, RegExp>> = {
  "brain.cmd": new RegExp(
    `^@echo off\\r\\nrem ${literal(`${SHIM_MARKER}. ${REMOVE_HINT}`)}\\r\\n${QUOTED_PATH} ${QUOTED_PATH} %\\*\\r\\n$`,
  ),
  brain: new RegExp(
    `^#!/bin/sh\\n# ${literal(`${SHIM_MARKER}. ${REMOVE_HINT}`)}\\nexec ${QUOTED_PATH} ${QUOTED_PATH} "\\$@"\\n$`,
  ),
};

/** True when `text` has exactly the layout setup writes for that file. A marker alone is not enough. */
export function hasShimShape(file: string, text: string): boolean {
  return SHAPES[path.basename(file)]?.test(text) ?? false;
}

/**
 * `current`: every file is there and exactly as it would be written. `missing`: none is there.
 * `ours`: setup's layout, but out of date or partly missing (setup may rewrite them).
 * `foreign`: a file of that name exists without setup's exact layout; it is never overwritten.
 */
export type ShimState = "current" | "missing" | "ours" | "foreign";

export function shimState(files: readonly ShimFile[]): ShimState {
  const texts = files.map((f) => (fs.existsSync(f.path) ? fs.readFileSync(f.path, "utf8") : null));
  if (texts.some((t, i) => t !== null && !hasShimShape(files[i]?.path ?? "", t))) return "foreign";
  if (texts.every((t) => t === null)) return "missing";
  return texts.every((t, i) => t === files[i]?.text) ? "current" : "ours";
}

interface ShimReceipt {
  readonly version: 1;
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
  /** Always false: the shim goes into a folder already on PATH, so PATH is never edited. */
  readonly pathEntryAdded: false;
}

/** Write the shim files, then the receipt that `--remove-shim` checks hashes against. */
export function writeShim(files: readonly ShimFile[], receiptFile: string): void {
  if (shimState(files) === "foreign") {
    throw new Error("A brain command that setup did not write is already there. Left untouched.");
  }
  for (const file of files) writeAtomic(file.path, file.text);
  const receipt: ShimReceipt = {
    version: 1,
    files: files.map((f) => ({ path: f.path, sha256: sha256(f.text) })),
    pathEntryAdded: false,
  };
  writeAtomic(receiptFile, `${JSON.stringify(receipt, null, 2)}\n`);
}

export interface ShimRemoval {
  readonly removed: readonly string[];
  /** Files left in place, with why. */
  readonly kept: readonly string[];
  readonly receipt: boolean;
}

/** The hashes the receipt holds, by path. Only ever compared; its paths are never acted on. */
function receiptHashes(receiptFile: string): Map<string, string> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(receiptFile, "utf8")) as { files?: unknown };
    if (!Array.isArray(parsed.files)) return null;
    const hashes = new Map<string, string>();
    for (const item of parsed.files as unknown[]) {
      const f = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
      const file = f["path"];
      const hash = f["sha256"];
      if (typeof file === "string" && typeof hash === "string") {
        hashes.set(path.resolve(file).toLowerCase(), hash);
      }
    }
    return hashes;
  } catch {
    return null;
  }
}

/** Whether setup's receipt is there at all. */
export function hasShimReceipt(receiptFile: string): boolean {
  return receiptHashes(receiptFile) !== null;
}

/**
 * Remove the shim. Only `files` (the fixed paths setup writes, with the text it would write for
 * the running bundle and node) are considered: a file is deleted only when its bytes equal that
 * text exactly and also hash to what the receipt recorded for that path. Anything else is left
 * and reported. Then the receipt goes. Paths listed in the receipt are never acted on.
 */
export function removeShim(files: readonly ShimFile[], receiptFile: string): ShimRemoval {
  const hashes = receiptHashes(receiptFile);
  if (hashes === null) return { removed: [], kept: [], receipt: false };
  const removed: string[] = [];
  const kept: string[] = [];
  for (const file of files) {
    if (!fs.existsSync(file.path)) continue;
    const text = fs.readFileSync(file.path, "utf8");
    const recorded = hashes.get(path.resolve(file.path).toLowerCase());
    if (text === file.text && recorded === sha256(text)) {
      fs.rmSync(file.path, { force: true });
      removed.push(file.path);
    } else if (text !== file.text) {
      kept.push(`${file.path} (not exactly what setup writes for this bundle)`);
    } else {
      kept.push(`${file.path} (its hash is not the one setup recorded)`);
    }
  }
  fs.rmSync(receiptFile, { force: true });
  return { removed, kept, receipt: true };
}
