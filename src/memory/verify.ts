/**
 * Checking a fact when it is used. The only check Project Brain makes itself is whether a local
 * path named in an entry's `verify` text exists: `path-exists: <path>`. Nothing is read, run or
 * written on the file system, and any other `verify` text stays a note for whoever reads the
 * entry.
 */
import fs from "node:fs";
import { TUNING } from "../config/tuning.js";
import type { EntryRecord } from "../domain/entry.js";
import { openItem } from "../learning/review.js";
import type { BrainDb } from "../storage/db.js";
import { getProject, watermark } from "../storage/store.js";
import { bestEffort, recordCheck, type CheckOutcome } from "./records.js";

const PREFIX = /^\s*path-exists\s*:/i;
/** Names Windows treats as devices wherever they appear in a path, with or without a suffix. */
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;
const FORBIDDEN = /[<>"|?*\p{Cc}]/u;

/** Network and device paths: never looked at, because looking can hang or reach another machine. */
function remote(p: string): boolean {
  return p.startsWith("//") || p === "/dev" || p.startsWith("/dev/");
}

/**
 * The local path an entry asks to have checked, or null when there is nothing safe to check:
 * another kind of `verify` text, a network or device path, a path that climbs with `..`, or a
 * relative path with no project folder to be relative to.
 */
export function checkablePath(verify: string | null, projectRoot: string | null): string | null {
  if (verify === null || !PREFIX.test(verify)) return null;
  const asked = verify.replace(PREFIX, "").trim().replaceAll("\\", "/");
  if (asked === "" || FORBIDDEN.test(asked) || remote(asked)) return null;
  const drive = /^[A-Za-z]:\//.test(asked);
  const rest = drive ? asked.slice(3) : asked;
  // A colon anywhere else is a drive-relative path, a stream name or a URL.
  if (rest.includes(":")) return null;
  for (const segment of rest.split("/")) {
    // Windows drops trailing dots and spaces, so ".. " climbs as ".." does.
    if (segment.startsWith("..") && /^[. ]*$/.test(segment)) return null;
    if (DEVICE.test((segment.split(".")[0] ?? "").trimEnd())) return null;
  }
  if (drive || asked.startsWith("/")) return asked;
  if (projectRoot === null) return null;
  const root = projectRoot.replaceAll("\\", "/").replace(/\/+$/, "");
  const inside = rest
    .split("/")
    .filter((s) => s !== "" && s !== ".")
    .join("/");
  if (root === "" || remote(root) || inside === "") return null;
  return `${root}/${inside}`;
}

/** True when something is at the path. A link is not followed. */
function present(p: string): boolean {
  fs.lstatSync(p);
  return true;
}

/** The outcome of checking one entry, or null when it could not be told. */
export function runCheck(
  entry: EntryRecord,
  projectRoot: string | null,
  exists: (p: string) => boolean = present,
): CheckOutcome | null {
  const target = checkablePath(entry.verify, projectRoot);
  if (target === null) return null;
  try {
    return exists(target) ? "passed" : "failed";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // Only "not there" is an answer. A refused or broken read says nothing about the fact.
    return code === "ENOENT" || code === "ENOTDIR" ? "failed" : null;
  }
}

/** A project's folders are alternatives: the fact holds if the path is under any of them. */
function checkInProject(db: BrainDb, entry: EntryRecord): CheckOutcome | null {
  const roots = entry.projectId === null ? [] : (getProject(db, entry.projectId)?.roots ?? []);
  if (roots.length === 0) return runCheck(entry, null);
  let found: CheckOutcome | null = null;
  for (const root of roots) {
    const outcome = runCheck(entry, root);
    if (outcome === "passed") return outcome;
    found ??= outcome;
  }
  return found;
}

/** Whether an entry's `verify` text asks for a check Project Brain makes itself. */
export function asksForCheck(verify: string | null): boolean {
  return verify !== null && PREFIX.test(verify);
}

/** Check one entry against its project's folders, writing nothing. */
export function checkEntry(db: BrainDb, entry: EntryRecord): CheckOutcome | null {
  return checkInProject(db, entry);
}

/** One waiting flag per bedrock entry whose check fails: only the owner changes such a fact. */
function flagForOwner(db: BrainDb, entry: EntryRecord): void {
  const waiting = db.sqlite
    .prepare(
      `SELECT 1 AS x FROM review_item WHERE entry_id = ? AND state <> 'closed'
         AND reason = 'needs-owner' AND proposal_id IS NULL AND feedback_id IS NULL`,
    )
    .get(entry.id);
  if (waiting !== undefined) return;
  openItem(db, {
    kind: "flag",
    reason: "needs-owner",
    projectId: entry.projectId,
    entryId: entry.id,
    escalation: "born-flag",
  });
}

/**
 * Check the entries about to be offered, in the order given, up to `maxChecks`. The outcomes are
 * returned whether or not they could be written down. `onWrite` is told the audit watermark just
 * before and just after the records were written.
 */
export function verifyOnUse(
  db: BrainDb,
  entries: readonly EntryRecord[],
  onWrite?: (before: number, after: number) => void,
): ReadonlyMap<string, CheckOutcome> {
  const found = new Map<string, CheckOutcome>();
  const checked: EntryRecord[] = [];
  let looked = 0;
  for (const entry of entries) {
    if (looked >= TUNING.maxChecks) break;
    if (entry.verify === null || !PREFIX.test(entry.verify)) continue;
    looked += 1;
    const outcome = checkInProject(db, entry);
    if (outcome === null) continue;
    found.set(entry.id, outcome);
    checked.push(entry);
  }
  if (checked.length === 0) return found;
  let before = 0;
  let after = 0;
  const written = bestEffort(db, () => {
    before = watermark(db);
    const when = db.now();
    for (const entry of checked) {
      const outcome = found.get(entry.id);
      if (outcome === undefined) continue;
      recordCheck(db, entry.id, entry.revision, outcome, when);
      if (outcome === "failed" && entry.stability === "bedrock") flagForOwner(db, entry);
    }
    after = watermark(db);
  });
  if (written) onWrite?.(before, after);
  return found;
}
