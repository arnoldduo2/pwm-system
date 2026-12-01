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
import { getProject, isInside, listProjects, watermark } from "../storage/store.js";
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

/** Whether something is at a path, or null when it could not be told. */
function look(p: string, exists: (p: string) => boolean): CheckOutcome | null {
  try {
    return exists(p) ? "passed" : "failed";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // Only "not there" is an answer. A refused or broken read says nothing about the fact.
    return code === "ENOENT" || code === "ENOTDIR" ? "failed" : null;
  }
}

/** A project folder as a path to look at: forward slashes, no trailing one but a drive's. */
function folder(root: string): string {
  const slashed = root.replaceAll("\\", "/").replace(/\/+$/, "");
  return slashed === "" || slashed.endsWith(":") ? `${slashed}/` : slashed;
}

/**
 * What a checkable path stands on: the project folder for a path written relative to it. An
 * absolute path stands on the project folder it lies under, if it lies under one of
 * `registered`, and else on the drive or volume root.
 */
function standsOn(
  verify: string,
  target: string,
  projectRoot: string | null,
  registered: () => readonly string[],
): string {
  const written = verify.replace(PREFIX, "").trim().replaceAll("\\", "/");
  const drive = /^[A-Za-z]:\//;
  if (projectRoot !== null && !written.startsWith("/") && !drive.test(written)) {
    return folder(projectRoot);
  }
  // The innermost one: when an outer folder is gone, so is this.
  const [holder] = registered()
    .map(folder)
    .filter((root) => !remote(root) && isInside(target, root))
    .sort((a, b) => b.length - a.length);
  return holder ?? (drive.test(target) ? target.slice(0, 3) : "/");
}

/**
 * The outcome of checking one entry, or null when it could not be told. When the drive or the
 * project folder is itself not there, nothing is said about the fact: `onMissing` is told what
 * could not be found.
 */
export function runCheck(
  entry: Pick<EntryRecord, "verify">,
  projectRoot: string | null,
  exists: (p: string) => boolean = present,
  onMissing?: (base: string) => void,
  /** Project folders an absolute path may lie under. Asked only when nothing is at the path. */
  registered: () => readonly string[] = () => (projectRoot === null ? [] : [projectRoot]),
): CheckOutcome | null {
  const target = checkablePath(entry.verify, projectRoot);
  if (target === null) return null;
  const outcome = look(target, exists);
  if (outcome !== "failed") return outcome;
  const base = standsOn(entry.verify ?? "", target, projectRoot, registered);
  const there = look(base, exists);
  if (there === "passed") return outcome;
  if (there === "failed") onMissing?.(base);
  return null;
}

/** What a check found, and the drive or folder that was not there to look in, if so. */
export interface Looked {
  readonly outcome: CheckOutcome | null;
  readonly missing: string | null;
}

/** How checks see the file system and the passing of time. Replaced only by tests. */
export interface Probe {
  readonly exists?: (p: string) => boolean;
  readonly clock?: () => number;
}

/** Tells whether the time for one run of checks is spent. */
export function budget(clock: () => number = Date.now): () => boolean {
  const started = clock();
  return () => clock() - started > TUNING.checkBudgetMs;
}

/**
 * A project's folders are alternatives: the fact holds if the path is under any of them. It is
 * only said not to hold when every one of them was there to look in.
 */
function checkInProject(
  db: BrainDb,
  entry: EntryRecord,
  exists: (p: string) => boolean = present,
  spent: () => boolean = () => false,
): Looked {
  const roots = entry.projectId === null ? [] : (getProject(db, entry.projectId)?.roots ?? []);
  let found: CheckOutcome | null = null;
  const missing: string[] = [];
  for (const [index, root] of (roots.length === 0 ? [null] : roots).entries()) {
    // A folder not looked in may be the one that holds it.
    if (index > 0 && spent()) return { outcome: null, missing: null };
    const outcome = runCheck(
      entry,
      root,
      exists,
      (base) => {
        missing.push(base);
      },
      () => listProjects(db).flatMap((p) => p.roots),
    );
    if (outcome === "passed") return { outcome, missing: null };
    found ??= outcome;
  }
  const [first] = missing;
  return first === undefined
    ? { outcome: found, missing: null }
    : { outcome: null, missing: first };
}

/** Whether an entry's `verify` text asks for a check Project Brain makes itself. */
export function asksForCheck(verify: string | null): boolean {
  return verify !== null && PREFIX.test(verify);
}

/** Check one entry against its project's folders, writing nothing. */
export function checkEntry(db: BrainDb, entry: EntryRecord): Looked {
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
 * Whether a reader in this project, or in none, may be told this folder is not there. The folder
 * of another private project, or one inside it, is never named.
 */
export function mayNameFolder(db: BrainDb, base: string, readerProjectId: string | null): boolean {
  const projects = listProjects(db);
  const own = projects.find((p) => p.id === readerProjectId)?.roots ?? [];
  if (own.some((root) => folder(root).toLowerCase() === base.toLowerCase())) return true;
  return !projects.some(
    (p) =>
      p.visibility === "private" &&
      p.id !== readerProjectId &&
      p.roots.some((root) => isInside(base, folder(root))),
  );
}

/** The drives and folders the checks of these entries could not find. Writes nothing. */
export function missingBases(
  db: BrainDb,
  entries: readonly EntryRecord[],
  probe: Probe = {},
): string[] {
  const missing = new Set<string>();
  const asking = entries.filter((e) => asksForCheck(e.verify));
  const spent = budget(probe.clock);
  for (const entry of asking.slice(0, TUNING.maxChecks)) {
    if (spent()) break;
    const found = checkInProject(db, entry, probe.exists, spent).missing;
    if (found !== null) missing.add(found);
  }
  return [...missing];
}

/**
 * Check the entries about to be offered, in the order given, up to `maxChecks` and until the time
 * budget is spent: an entry not reached gets no result. The outcomes are
 * returned whether or not they could be written down. `onWrite` is told the audit watermark just
 * before and just after the records were written, and `onMissing` each drive or folder that was
 * not there to look in.
 */
export function verifyOnUse(
  db: BrainDb,
  entries: readonly EntryRecord[],
  onWrite?: (before: number, after: number) => void,
  onMissing?: (base: string) => void,
  probe: Probe = {},
): ReadonlyMap<string, CheckOutcome> {
  const found = new Map<string, CheckOutcome>();
  const checked: EntryRecord[] = [];
  let looked = 0;
  const spent = budget(probe.clock);
  for (const entry of entries) {
    if (looked >= TUNING.maxChecks || spent()) break;
    if (entry.verify === null || !PREFIX.test(entry.verify)) continue;
    looked += 1;
    const { outcome, missing } = checkInProject(db, entry, probe.exists, spent);
    if (missing !== null) onMissing?.(missing);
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
