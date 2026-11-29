import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ProjectRecord } from "../domain/entry.js";
import {
  MEMORY_ROLES,
  type FileRole,
  type MemoryFileRow,
  type MemoryRole,
  type RefreshResult,
} from "../domain/memory-files.js";

export { MEMORY_ROLES, type FileRole, type MemoryFileRow, type MemoryRole, type RefreshResult };
import { sha256 } from "../safety/hash.js";
import { redact } from "../safety/redact.js";
import { decodeText, looksSecret } from "../safety/secrets.js";
import { plain } from "../safety/text.js";
import { findExecutable } from "../config/executables.js";
import { int, text, textOrNull, type BrainDb } from "../storage/db.js";
import {
  getArtifact,
  isInside,
  normalisePath,
  projectForPath,
  setArtifactStatus,
} from "../storage/store.js";
import {
  MAX_ARTIFACT_BYTES,
  NotTrackableError,
  artifactId as artifactIdFor,
  trackArtifact,
} from "./artifacts.js";

/**
 * A project's memory files (Phase 5, stage 5.3): found and kept current the way git notices
 * changes. Every .md, .markdown, .txt and .json file of the project is a candidate; each is given
 * a role (or skipped) with a reason; an unchanged file (same size and change time) is never
 * re-read. Memory files are tracked documents, so they keep versions and archived copies, and a
 * file with secret-like content is kept as a pointer only. Nothing is ever written into the
 * project's folder, and nothing here becomes trusted knowledge.
 */

/** Files read in every refresh at least, whatever the time budget. */
const MIN_READS = 3;
/** Candidates per project at most; memory-like places are kept first. */
export const MAX_CANDIDATES = 2000;
const EXTENSIONS = new Set([".md", ".markdown", ".txt", ".json"]);
/** Folders never looked into (outside git, where .gitignore does this). */
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".turbo",
  ".cache",
  "vendor",
  "target",
  "__pycache__",
  ".venv",
  "venv",
]);
/** Hidden folders that do hold project memory. Other hidden folders are skipped. */
const HIDDEN_KEPT = new Set([".claude", ".agents", ".github"]);

export interface Classification {
  readonly role: FileRole;
  readonly reason: string;
}

/** A name that suggests a secret: such a file is not even recorded. */
export function secretLikeName(rel: string): boolean {
  const name = path.posix.basename(rel).toLowerCase();
  return (
    /^\.env(\.|$)/.test(name) ||
    /(^|[-_.])env\./.test(name) ||
    /\.(key|pem|p12|pfx|kdbx)$/.test(name) ||
    /(^|[-_.])(secrets?|credentials?|tokens?|passwords?|auth|api[-_]?keys?|keys|keystore|wallet|service[-_]?account|adminsdk)([-_.]|$)/.test(
      name,
    )
  );
}

/** Where a project's candidate files are: git's own list in a checkout, otherwise a walk. */
export function listCandidates(root: string, gitTimeoutMs = 5000): string[] {
  const fromGit = gitList(root, gitTimeoutMs);
  const all = fromGit ?? walk(root);
  return all
    .filter((rel) => EXTENSIONS.has(path.posix.extname(rel).toLowerCase()))
    .filter((rel) => !rel.split("/").some((part) => SKIP_DIRS.has(part.toLowerCase())))
    .sort((a, b) => placeRank(a) - placeRank(b) || a.localeCompare(b))
    .slice(0, MAX_CANDIDATES);
}

/** Where memory usually lives comes first, so the cap never pushes it out. */
function placeRank(rel: string): number {
  const lower = rel.toLowerCase();
  if (!lower.includes("/")) return 0;
  if (/^(\.claude|\.agents|\.github|docs)\//.test(lower)) return 1;
  return 2;
}

function gitList(root: string, timeoutMs: number): string[] | null {
  if (!fs.existsSync(path.join(root, ".git"))) return null;
  // A project's own git config must not run anything here (fsmonitor) or change the listing.
  const args = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.untrackedCache=false",
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
  ];
  // By full path, never from the project: on Windows a bare name is looked for in `cwd` first.
  const git = findExecutable("git", { untrusted: [root] });
  if (git === null) return null;
  const r = spawnSync(git, args, {
    cwd: root,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))),
  });
  if (r.status !== 0 || typeof r.stdout !== "string") return null;
  return r.stdout.split("\0").filter((p) => p !== "");
}

function walk(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string, rel: string, depth: number): void => {
    if (depth > 12 || out.length > MAX_CANDIDATES * 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const childRel = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        const lower = e.name.toLowerCase();
        if (SKIP_DIRS.has(lower)) continue;
        if (lower.startsWith(".") && !HIDDEN_KEPT.has(lower)) continue;
        visit(path.join(dir, e.name), childRel, depth + 1);
      } else if (e.isFile()) {
        out.push(childRel);
      }
    }
  };
  visit(root, "", 0);
  return out;
}

/** True when a JSON value holds objects with a status field: a task list. */
function hasTaskItems(value: unknown, depth = 0): boolean {
  if (depth > 6 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some(
      (v) =>
        (v !== null && typeof v === "object" && !Array.isArray(v) && "status" in v) ||
        hasTaskItems(v, depth + 1),
    );
  }
  return Object.values(value).some((v) => hasTaskItems(v, depth + 1));
}

/** True when one of `words` appears in `stem` as a whole word (between -, _, ., space or the ends). */
function hasWord(stem: string, words: string): boolean {
  return new RegExp(`(^|[-_. ])(${words})([-_. ]|$)`).test(stem);
}

const SOURCE_DIRS = [
  "src",
  "test",
  "tests",
  "__tests__",
  "fixtures",
  "__fixtures__",
  "node_modules",
];

/**
 * Give a candidate a role, or skip it, with the reason. `content` is read only when the name and
 * place do not settle it (JSON, mainly). Names are matched as whole words, so "plan" does not
 * match "explanation" nor "spec" "inspect".
 */
export function classify(rel: string, content: () => string | null): Classification {
  const lower = rel.toLowerCase();
  const parts = lower.split("/");
  const dirs = parts.slice(0, -1);
  const name = parts.at(-1) ?? "";
  const stem = name.replace(/\.(md|markdown|txt|json)$/, "");
  const ext = path.posix.extname(name);
  const inDir = (dir: string) => dirs.includes(dir);
  const journal = inDir("project-journal");

  if (dirs.some((p) => [".vscode", ".idea"].includes(p))) {
    return { role: "skipped", reason: "editor settings" };
  }
  if (dirs.some((d) => SOURCE_DIRS.includes(d))) {
    return { role: "skipped", reason: "inside a source or test folder" };
  }
  if (dirs[0] === "reference" || dirs[0] === "references") {
    return { role: "skipped", reason: "third-party reference material" };
  }
  if (ext === ".json") {
    if (
      /^(package|package-lock|composer|tsconfig.*|jsconfig.*|\.?eslintrc.*|\.?prettierrc.*|manifest|app|settings.*|launch|extensions|components|turbo|vercel|firebase|renovate|lerna|nx|project)$/.test(
        stem,
      ) ||
      name.endsWith(".schema.json")
    ) {
      return { role: "skipped", reason: "package or tool configuration" };
    }
    if (hasWord(stem, "tasks?|todos?|backlog")) {
      return { role: "tasks", reason: "a task list, by its name" };
    }
    const raw = content();
    if (raw === null) return { role: "skipped", reason: "not readable as text" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { role: "skipped", reason: "not valid JSON" };
    }
    if (hasTaskItems(parsed)) return { role: "tasks", reason: "JSON items with a status field" };
    if (journal) return { role: "reference", reason: "a project-journal data file" };
    return { role: "skipped", reason: "data or configuration, no tasks or status" };
  }
  if (ext === ".txt" && /^requirements/.test(stem)) {
    return { role: "skipped", reason: "a dependency list" };
  }

  if (["agents", "claude", "gemini"].includes(stem) || name === "copilot-instructions.md") {
    return { role: "rules", reason: "agent instructions" };
  }
  if (parts[0] === ".agents") {
    if (/^readme/.test(stem)) return { role: "reference", reason: "the handoff folder's readme" };
    return { role: "status", reason: "a handoff note between sessions" };
  }
  if (hasWord(stem, "changelog|change-log")) {
    return { role: "reference", reason: "a release changelog" };
  }
  if (
    hasWord(stem, "execution-log|execution|log|journal|progress|status|history") ||
    (journal && /log/.test(stem))
  ) {
    return { role: "status", reason: "a log or status record, by its name" };
  }
  if (hasWord(stem, "tasks?|todos?|backlog")) {
    return { role: "tasks", reason: "a task list, by its name" };
  }
  if (hasWord(stem, "flags|issues|risks|discoveries|known-issues|blockers")) {
    return { role: "flags", reason: "flags, issues or discoveries, by its name" };
  }
  if (
    inDir("adr") ||
    inDir("decisions") ||
    hasWord(stem, "decisions?|rulings?|adr-?\\d+") ||
    (journal && stem === "plan")
  ) {
    return {
      role: "decisions",
      reason:
        journal && stem === "plan"
          ? "the journal's plan: decisions and owner Q&A"
          : "decision records",
    };
  }
  if (hasWord(stem, "research|notes|spike|results?") || /-result$/.test(stem)) {
    return { role: "reference", reason: "research or results" };
  }
  if (inDir("plans") || hasWord(stem, "plan|plans|roadmap|milestones?|workflow")) {
    return { role: "plan", reason: "a plan, roadmap or workflow" };
  }
  if (
    inDir("specs") ||
    inDir("design") ||
    hasWord(stem, "specs?|design|architecture|prd|requirements")
  ) {
    return { role: "spec", reason: "a specification or design" };
  }
  if (journal) return { role: "reference", reason: "a project-journal document" };
  if (/^readme/.test(stem) || inDir("docs") || parts.length === 1) {
    return { role: "reference", reason: "a project document" };
  }
  if (ext === ".txt") return { role: "skipped", reason: "a text file outside the docs" };
  return { role: "reference", reason: "a document" };
}

function inline(value: string, max = 120): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function headings(content: string, level = 6): string[] {
  const re = new RegExp(`^#{1,${String(level)}}\\s+\\S`);
  return content
    .split(/\r?\n/)
    .filter((l) => re.test(l))
    .map((l) => l.replace(/^#+\s+/, "").trim());
}

function taskCounts(value: unknown): Map<string, string[]> {
  const counts = new Map<string, string[]>();
  const visit = (v: unknown, depth: number): void => {
    if (depth > 8 || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item, depth + 1);
      return;
    }
    const record = v as Record<string, unknown>;
    const status = record["status"];
    if (typeof status === "string") {
      const label =
        [record["id"], record["title"], record["name"]].find((x) => typeof x === "string") ?? "";
      const list = counts.get(status.toLowerCase()) ?? [];
      list.push(label);
      counts.set(status.toLowerCase(), list);
    }
    for (const child of Object.values(record)) visit(child, depth + 1);
  };
  visit(value, 0);
  return counts;
}

const DONE = /^(done|complete|completed|closed|finished|shipped|merged|resolved)$/;
const ACTIVE = /^(in[-_ ]?progress|doing|active|started|wip|current)$/;

/** One line saying what the file holds now. Empty when there is nothing safe to say. */
export function summarize(role: MemoryRole, rel: string, content: string): string {
  const line = plain(summaryLine(role, rel, content))
    .replace(/\s+/g, " ")
    .trim();
  // Only the line shown is judged: a long journal with one suspicious line elsewhere keeps its
  // summary, and a summary that itself looks secret is never shown. Card and ID numbers are
  // redacted as at every other place something is stored.
  if (looksSecret(line)) return "";
  try {
    return redact(line).text;
  } catch {
    return "";
  }
}

function summaryLine(role: MemoryRole, rel: string, content: string): string {
  if (path.posix.extname(rel).toLowerCase() === ".json") {
    try {
      const counts = taskCounts(JSON.parse(content));
      const total = [...counts.values()].reduce((n, l) => n + l.length, 0);
      if (total === 0) return "";
      const done = [...counts].filter(([s]) => DONE.test(s)).reduce((n, [, l]) => n + l.length, 0);
      const active = [...counts].filter(([s]) => ACTIVE.test(s)).flatMap(([, l]) => l);
      const names = active.filter((n) => n !== "").slice(0, 4);
      return inline(
        `${String(total - done)} of ${String(total)} open${active.length > 0 ? `, ${String(active.length)} in progress${names.length > 0 ? ` (${names.join(", ")})` : ""}` : ""}`,
        160,
      );
    } catch {
      return "";
    }
  }
  const all = headings(content);
  const title = all[0] ?? "";
  if (role === "status" || role === "decisions") {
    // Newest by date and time; logs do not always list same-day entries in time order. On a
    // tie, the entry further down the file wins.
    const dated = all
      .map((h, i) => {
        const m = /\b(20\d\d-\d\d-\d\d)(?:[ T](\d\d:\d\d))?/.exec(h);
        return { h, i, d: m === null ? "" : `${m[1] ?? ""} ${m[2] ?? "00:00"}` };
      })
      .filter((x) => x.d !== "")
      .sort((a, b) => b.d.localeCompare(a.d) || b.i - a.i);
    const latest = dated[0]?.h ?? all.at(-1);
    return latest === undefined ? "" : inline(`latest entry: ${latest}`, 160);
  }
  if (role === "tasks" || role === "flags") {
    const open = (content.match(/^\s*[-*] \[ \]/gm) ?? []).length;
    const done = (content.match(/^\s*[-*] \[[xX]\]/gm) ?? []).length;
    if (open + done > 0) return `${String(open)} open, ${String(done)} done`;
    const items = headings(content, 3).length - (title === "" ? 0 : 1);
    return items > 0 ? `${String(items)} entries` : inline(title, 160);
  }
  if (role === "plan" || role === "spec") {
    const current = all.slice(1).find((h) => /(current|in progress|next|now)/i.test(h));
    return inline(current === undefined ? title : `${title}; now: ${current}`, 160);
  }
  return inline(title, 160);
}

function rowOf(r: Record<string, unknown>): MemoryFileRow {
  const override = textOrNull(r, "override");
  return {
    projectId: text(r, "project_id"),
    path: text(r, "path"),
    role: text(r, "role") as FileRole,
    reason: text(r, "reason"),
    override: override === "include" || override === "exclude" ? override : null,
    summary: text(r, "summary"),
    artifactId: textOrNull(r, "artifact_id"),
    changedAt: textOrNull(r, "changed_at"),
    checkedAt: text(r, "checked_at"),
    missing: int(r, "missing") === 1,
  };
}

/**
 * A stored summary that must not be shown (SQL over memory_file as m): its document is kept as a
 * pointer only, because the secret check refused it, or the content summarised is no version the
 * store kept (it was refused, and the document has since been archived or lost). Rows stored by
 * an earlier build can still hold such a summary.
 */
const WITHHELD = `m.summary <> '' AND m.artifact_id IS NOT NULL AND (
  EXISTS (SELECT 1 FROM artifact a WHERE a.id = m.artifact_id AND a.status = 'pointer-only')
  OR NOT EXISTS (SELECT 1 FROM artifact_version v
    WHERE v.artifact_id = m.artifact_id AND v.content_hash = m.hash))`;

const SHOWN_SUMMARY = `CASE WHEN ${WITHHELD} THEN '' ELSE m.summary END AS shown_summary`;

export function listMemoryFiles(db: BrainDb, projectId: string): MemoryFileRow[] {
  return db.sqlite
    .prepare(
      `SELECT m.*, ${SHOWN_SUMMARY} FROM memory_file m WHERE m.project_id = ? ORDER BY m.role, m.path`,
    )
    .all(projectId)
    .map((r) => rowOf({ ...r, summary: r["shown_summary"] }));
}

/** Blank the stored summaries that must not be shown, whether or not their files changed. */
function blankWithheld(db: BrainDb, projectId: string): void {
  const where = `m.project_id = ? AND ${WITHHELD}`;
  // Looked for first, so that the usual refresh takes no write lock for this.
  const found = db.sqlite
    .prepare(`SELECT 1 FROM memory_file m WHERE ${where} LIMIT 1`)
    .get(projectId);
  if (found === undefined) return;
  db.sqlite.prepare(`UPDATE memory_file AS m SET summary = '' WHERE ${where}`).run(projectId);
}

/** Tracked documents whose memory file was excluded by the owner or is now skipped. */
export function excludedArtifactIds(db: BrainDb, projectId: string): Set<string> {
  return new Set(
    db.sqlite
      .prepare(
        `SELECT artifact_id FROM memory_file
         WHERE project_id = ? AND artifact_id IS NOT NULL AND role = 'skipped'`,
      )
      .all(projectId)
      .map((r) => text(r, "artifact_id")),
  );
}

/** The memory role and summary of each tracked document that is a memory file. */
export function memoryRolesByArtifact(
  db: BrainDb,
  projectId: string,
): Map<string, { role: MemoryRole; summary: string; changedAt: string | null }> {
  const out = new Map<string, { role: MemoryRole; summary: string; changedAt: string | null }>();
  for (const r of db.sqlite
    .prepare(
      `SELECT m.artifact_id, m.role, m.changed_at, ${SHOWN_SUMMARY} FROM memory_file m
       WHERE m.project_id = ? AND m.artifact_id IS NOT NULL AND m.role <> 'skipped'
         AND m.missing = 0`,
    )
    .all(projectId)) {
    out.set(text(r, "artifact_id"), {
      role: text(r, "role") as MemoryRole,
      summary: text(r, "shown_summary"),
      changedAt: textOrNull(r, "changed_at"),
    });
  }
  return out;
}

/**
 * Bring a project's memory files up to date, like `git status`: stat every candidate, and read
 * only those that are new or whose size or change time differ from what is stored. `budgetMs`
 * bounds the reading; files left over are picked up next time.
 */
export function refreshMemoryFiles(
  db: BrainDb,
  storeDir: string,
  project: ProjectRecord,
  options: { budgetMs?: number; now?: () => number } = {},
): RefreshResult {
  const clock = options.now ?? (() => Date.now());
  const started = clock();
  const root = project.roots[0];
  const empty = {
    project: project.id,
    candidates: 0,
    memory: {},
    skipped: 0,
    read: 0,
    changed: 0,
    archived: 0,
    complete: true,
  };
  blankWithheld(db, project.id);
  if (root === undefined || !fs.existsSync(root)) return empty;
  const realRoot = fs.realpathSync(root);
  // Listing and checking unchanged files may take a few times the reading budget, no more.
  const hardStop = options.budgetMs === undefined ? undefined : Math.max(options.budgetMs, 0) * 3;
  const candidates = listCandidates(
    root,
    hardStop === undefined ? 5000 : Math.max(500, hardStop),
  ).filter((rel) => !secretLikeName(rel));
  const remove = db.sqlite.prepare("DELETE FROM memory_file WHERE project_id = ? AND path = ?");
  // The reading budget starts after the listing, and a few files are always read, so a slow
  // listing cannot stop the refresh from ever making progress.
  const readingStarted = clock();
  const known = new Map(
    db.sqlite
      .prepare("SELECT * FROM memory_file WHERE project_id = ?")
      .all(project.id)
      .map((r) => [text(r, "path"), r] as const),
  );
  const at = () => db.now().toISOString();
  const upsert = db.sqlite.prepare(
    `INSERT INTO memory_file (project_id, path, role, reason, override, override_role, size,
       mtime_ms, hash, summary, artifact_id, changed_at, checked_at, missing)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT (project_id, path) DO UPDATE SET role = excluded.role, reason = excluded.reason,
       size = excluded.size, mtime_ms = excluded.mtime_ms, hash = excluded.hash,
       summary = excluded.summary, artifact_id = excluded.artifact_id,
       changed_at = excluded.changed_at, checked_at = excluded.checked_at, missing = 0`,
  );
  let read = 0;
  let changed = 0;
  let complete = true;
  const present = new Set<string>();

  for (const rel of candidates) {
    if (hardStop !== undefined && read >= MIN_READS && clock() - started > hardStop) {
      complete = false;
      break;
    }
    present.add(rel);
    const abs = path.join(root, ...rel.split("/"));
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const mtime = Math.floor(stat.mtimeMs);
    const prior = known.get(rel);
    if (
      prior !== undefined &&
      int(prior, "size") === stat.size &&
      int(prior, "mtime_ms") === mtime &&
      int(prior, "missing") === 0
    ) {
      continue;
    }
    if (
      options.budgetMs !== undefined &&
      read >= MIN_READS &&
      clock() - readingStarted > options.budgetMs
    ) {
      complete = false;
      break;
    }
    // Only a file that really is this project's: a link out of the folder, or a file of another
    // project registered inside this one, is neither read nor listed here.
    let realAbs: string;
    try {
      realAbs = fs.realpathSync(abs);
    } catch {
      continue;
    }
    if (!isInside(realAbs, realRoot) || projectForPath(db, realAbs)?.id !== project.id) {
      if (prior !== undefined) remove.run(project.id, rel);
      continue;
    }
    read += 1;
    const override = prior === undefined ? null : textOrNull(prior, "override");
    const overrideRole = prior === undefined ? null : textOrNull(prior, "override_role");
    const tooBig = stat.size > MAX_ARTIFACT_BYTES;
    let contentCache: string | null | undefined;
    const content = (): string | null => {
      if (contentCache === undefined) {
        contentCache = tooBig ? null : decodeText(fs.readFileSync(abs));
      }
      return contentCache;
    };
    let classification: Classification =
      override === "exclude"
        ? { role: "skipped", reason: "excluded by the owner" }
        : override === "include"
          ? {
              role: (MEMORY_ROLES as readonly string[]).includes(overrideRole ?? "")
                ? (overrideRole as MemoryRole)
                : includedRole(classify(rel, content).role),
              reason: "included by the owner",
            }
          : classify(rel, content);
    if (classification.role !== "skipped" && tooBig) {
      classification = { role: "skipped", reason: "larger than 2 MB" };
    }
    let hash: string | null = null;
    let summary = "";
    let artifactId: string | null = prior === undefined ? null : textOrNull(prior, "artifact_id");
    if (classification.role !== "skipped") {
      const body = content();
      if (body === null) {
        classification = { role: "skipped", reason: "not readable as text" };
      } else {
        hash = sha256(body);
        summary = summarize(classification.role, rel, body);
        try {
          // A document tracked earlier (by hand, say) is the same document: same id.
          const existing = getArtifact(
            db,
            artifactId ?? artifactIdFor(project.id, normalisePath(realAbs)),
          );
          const byHand = existing !== null && existing.originHost !== "memory-files";
          const tracked = trackArtifact(
            db,
            storeDir,
            byHand
              ? {
                  file: abs,
                  cwd: root,
                  kind: existing.kind,
                  title: existing.title,
                  phase: existing.phase ?? undefined,
                  host: existing.originHost,
                }
              : { file: abs, cwd: root, kind: kindFor(classification.role), host: "memory-files" },
            { sessionProject: project, hostPlanDirs: [], owner: true, dataFiles: true },
          );
          artifactId = tracked.artifact.id;
          // A document the secret check refused gets no summary of its content.
          if (tracked.artifact.status === "pointer-only") summary = "";
        } catch (err) {
          if (!(err instanceof NotTrackableError)) throw err;
          classification = { role: "skipped", reason: err.message };
        }
      }
    }
    if (classification.role === "skipped") {
      summary = "";
      hash = null;
    }
    const priorHash = prior === undefined ? null : textOrNull(prior, "hash");
    const contentChanged = hash !== null && hash !== priorHash;
    if (contentChanged) changed += 1;
    upsert.run(
      project.id,
      rel,
      classification.role,
      classification.reason,
      override,
      overrideRole,
      stat.size,
      mtime,
      hash,
      summary,
      artifactId,
      contentChanged
        ? new Date(stat.mtimeMs).toISOString()
        : prior === undefined
          ? null
          : textOrNull(prior, "changed_at"),
      at(),
    );
  }

  // Files that are gone: kept as archived copies, as tracked documents are.
  let archived = 0;
  if (complete) {
    for (const [rel, prior] of known) {
      if (present.has(rel) || int(prior, "missing") === 1) continue;
      if (fs.existsSync(path.join(root, ...rel.split("/")))) continue;
      db.sqlite
        .prepare(
          "UPDATE memory_file SET missing = 1, checked_at = ? WHERE project_id = ? AND path = ?",
        )
        .run(at(), project.id, rel);
      const artifactId = textOrNull(prior, "artifact_id");
      const artifact = artifactId === null ? null : getArtifact(db, artifactId);
      if (artifact !== null && artifact.versions > 0 && artifact.status !== "archived") {
        setArtifactStatus(db, artifact.id, "archived");
      }
      archived += 1;
    }
  }

  const memory: Record<string, number> = {};
  let skipped = 0;
  for (const r of db.sqlite
    .prepare(
      "SELECT role, COUNT(*) AS n FROM memory_file WHERE project_id = ? AND missing = 0 GROUP BY role",
    )
    .all(project.id)) {
    if (text(r, "role") === "skipped") skipped = int(r, "n");
    else memory[text(r, "role")] = int(r, "n");
  }
  return {
    project: project.id,
    candidates: candidates.length,
    memory,
    skipped,
    read,
    changed,
    archived,
    complete,
  };
}

function includedRole(role: FileRole): MemoryRole {
  return role === "skipped" ? "reference" : role;
}

function kindFor(role: MemoryRole): "plan" | "workflow" | "spec" | "report" | "other" {
  if (role === "plan") return "plan";
  if (role === "spec") return "spec";
  if (role === "status" || role === "flags" || role === "tasks") return "report";
  return "other";
}

/**
 * The owner's correction: include a file (optionally with a role) or exclude it. Kept across
 * refreshes. The next refresh reads the file again under the new rule.
 */
export function setMemoryOverride(
  db: BrainDb,
  project: ProjectRecord,
  file: string,
  choice: "include" | "exclude",
  role?: MemoryRole,
): string {
  const root = project.roots[0];
  if (root === undefined) throw new Error(`Project ${project.id} has no folder.`);
  let rel = path.relative(path.resolve(root), path.resolve(file)).split(path.sep).join("/");
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`${file} is not inside ${project.id}. Use brain track for files outside it.`);
  }
  if (secretLikeName(rel)) {
    throw new Error(`${rel} has a secret-like name and is never read.`);
  }
  if (!EXTENSIONS.has(path.posix.extname(rel).toLowerCase())) {
    throw new Error(
      `${rel}: only .md, .markdown, .txt and .json files are memory files. Use brain track for a document elsewhere.`,
    );
  }
  if (rel.split("/").some((part) => SKIP_DIRS.has(part.toLowerCase()))) {
    throw new Error(`${rel} is in a folder that is never scanned (dependencies or build output).`);
  }
  // On Windows the same file may be typed in another case: use the row already known.
  const knownPath =
    process.platform === "win32"
      ? db.sqlite
          .prepare("SELECT path FROM memory_file WHERE project_id = ? AND lower(path) = lower(?)")
          .get(project.id, rel)
      : undefined;
  if (knownPath !== undefined) rel = text(knownPath, "path");
  db.sqlite
    .prepare(
      `INSERT INTO memory_file (project_id, path, role, reason, override, override_role, size,
         mtime_ms, checked_at) VALUES (?, ?, 'skipped', 'waiting for the next refresh', ?, ?, -1, -1, ?)
       ON CONFLICT (project_id, path) DO UPDATE SET override = excluded.override,
         override_role = excluded.override_role, size = -1, mtime_ms = -1`,
    )
    .run(project.id, rel, choice, role ?? null, db.now().toISOString());
  return rel;
}
