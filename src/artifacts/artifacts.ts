import fs from "node:fs";
import path from "node:path";
import type { ArtifactKind, ArtifactRecord, ProjectRecord } from "../domain/entry.js";
import { sha256 } from "../safety/hash.js";
import { decodeText, looksSecret } from "../safety/secrets.js";
import type { BrainDb } from "../storage/db.js";
import {
  NotFoundError,
  addArtifactVersion,
  artifactVersions,
  getArtifact,
  isInside,
  listArtifacts,
  listProjects,
  normalisePath,
  projectForPath,
  saveArtifact,
  setArtifactStatus,
} from "../storage/store.js";

export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;
/** Only plain documents are tracked. Config, key and data files never are. */
const DOCUMENT_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);

/** A file the caller may not track, with the reason. Nothing was read or stored. */
export class NotTrackableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "NotTrackableError";
  }
}

export interface TrackRequest {
  readonly file: string;
  /** Folder of the session doing the tracking. */
  readonly cwd: string;
  readonly kind?: ArtifactKind | undefined;
  readonly phase?: string | undefined;
  readonly title?: string | undefined;
  readonly host?: string | undefined;
  readonly sessionId?: string | undefined;
}

export interface TrackPolicy {
  /** The project of the session asking; null when the session is in no registered project. */
  readonly sessionProject: ProjectRecord | null;
  /**
   * Folders outside any project where a host keeps plans (for example ~/.claude/plans).
   * A file there is filed under the session's project.
   */
  readonly hostPlanDirs: readonly string[];
  /**
   * True for the owner at the CLI and for re-scans: a file inside any registered project may be
   * tracked. False for agents: only files of the session's own project or a host plan folder.
   */
  readonly owner: boolean;
  /**
   * True only for a project's memory files found automatically (stage 5.3): `.json` task lists
   * and journals are accepted too. Never for `brain track` or an agent.
   */
  readonly dataFiles?: boolean;
}

export interface TrackResult {
  readonly artifact: ArtifactRecord;
  /** "copied": a new archived version was stored. "unchanged": same content as the last version. */
  readonly outcome: "copied" | "unchanged" | "pointer-only";
  readonly note: string | null;
}

/** The id a tracked document of `projectId` at `originPath` has, or will have. */
export function artifactId(projectId: string, originPath: string): string {
  return `art-${sha256(`${projectId}\n${originPath}`).slice(0, 12)}`;
}

function headingsOf(content: string): string[] {
  return content
    .split(/\r?\n/)
    .filter((line) => /^#{1,6}\s+\S/.test(line))
    .map((line) => line.replace(/^#+\s+/, "").trim());
}

function guessKind(file: string, title: string): ArtifactKind {
  const name = `${path.basename(file)} ${title}`.toLowerCase();
  if (/\b(plan|roadmap)\b|implementation[_ -]plan/.test(name)) return "plan";
  if (/workflow|runbook|procedure/.test(name)) return "workflow";
  if (/spec|design|contract|adr/.test(name)) return "spec";
  if (/report|review|walkthrough|evidence/.test(name)) return "report";
  return "other";
}

/** "Phase 1", "phase-2", "P3" in a title or file name. */
function guessPhase(text: string): string | null {
  const match =
    /\bphase[\s_-]*(\d+)\b/i.exec(text) ??
    /\bphase[\s_-]+([a-z])\b/i.exec(text) ??
    /\bP(\d+)\b/.exec(text);
  return match?.[1] === undefined ? null : `Phase ${match[1].toUpperCase()}`;
}

/** The only place file content is copied into the store. The path is built from hashes only. */
function snapshotPath(
  storeDir: string,
  projectId: string,
  id: string,
  hash: string,
  ext: string,
): string {
  const safeExt = DOCUMENT_EXTENSIONS.has(ext) ? ext : ".txt";
  const target = path.join(storeDir, "artifacts", projectId, id, `${hash.slice(0, 16)}${safeExt}`);
  if (!isInside(target, path.join(storeDir, "artifacts"))) {
    throw new Error("Refusing to write an artifact copy outside the store.");
  }
  return target;
}

/** Write a copy completely before it becomes visible, so a failed write never leaves half a file. */
function writeSnapshot(target: string, content: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${String(process.pid)}`;
  try {
    fs.writeFileSync(tmp, content, "utf8");
    fs.renameSync(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function real(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * Decide which project a file belongs to, or refuse it. The file's real location is used, so a
 * link or junction cannot make another project's file look like the session's own.
 */
function owningProject(db: BrainDb, realFile: string, policy: TrackPolicy): ProjectRecord {
  const fileProject = projectForPath(db, realFile);
  if (fileProject !== null) {
    if (!policy.owner && fileProject.id !== policy.sessionProject?.id) {
      throw new NotTrackableError(
        `That file belongs to the project "${fileProject.name}". It can only be tracked from a session in that project.`,
      );
    }
    return fileProject;
  }
  const inHostPlans = policy.hostPlanDirs.some((dir) => isInside(realFile, real(dir)));
  if (!inHostPlans) {
    throw new NotTrackableError(
      "Only documents inside a registered project, or in an agent host's plans folder, can be tracked.",
    );
  }
  if (policy.sessionProject === null) {
    throw new NotTrackableError(
      "This session is not in a registered project, so there is no project to file the plan under.",
    );
  }
  return policy.sessionProject;
}

/**
 * Track a plan or other document: record a pointer to it, index its title and headings, and
 * keep a copy in the store so it survives the original being overwritten or deleted.
 *
 * Only plain documents (.md, .markdown, .txt) in the places `policy` allows are accepted. A
 * document with secret-like content is recorded as a pointer only; nothing from it is copied.
 */
export function trackArtifact(
  db: BrainDb,
  storeDir: string,
  request: TrackRequest,
  policy: TrackPolicy,
): TrackResult {
  const asked = path.resolve(request.cwd, request.file);
  const stat = fs.statSync(asked, { throwIfNoEntry: false });
  if (stat === undefined || !stat.isFile()) throw new NotFoundError(`The file ${asked}`);
  const file = real(asked);
  const ext = path.extname(file).toLowerCase();
  if (!DOCUMENT_EXTENSIONS.has(ext) && !(policy.dataFiles === true && ext === ".json")) {
    throw new NotTrackableError(
      `Only ${[...DOCUMENT_EXTENSIONS].join(", ")} documents can be tracked, not "${ext || "no extension"}" files.`,
    );
  }
  if (isInside(file, real(storeDir))) {
    throw new NotTrackableError("Files inside the Project Brain store cannot be tracked.");
  }
  const project = owningProject(db, file, policy);
  if (stat.size > MAX_ARTIFACT_BYTES) {
    throw new NotTrackableError(
      `The file is larger than ${String(MAX_ARTIFACT_BYTES)} bytes and was not tracked.`,
    );
  }
  const content = decodeText(fs.readFileSync(file));
  if (content === null) {
    throw new NotTrackableError("The file is not plain text and was not tracked.");
  }

  const origin = normalisePath(file);
  const id = artifactId(project.id, origin);
  const secret = looksSecret(content) || looksSecret(path.basename(file));
  const headings = secret ? [] : headingsOf(content);
  const givenTitle = request.title?.trim() ?? "";
  const title =
    givenTitle !== "" && !looksSecret(givenTitle)
      ? givenTitle
      : secret || headings[0] === undefined
        ? path.basename(file)
        : headings[0];
  const givenPhase = request.phase?.trim() ?? "";
  const base = {
    id,
    projectId: project.id,
    kind: request.kind ?? guessKind(file, title),
    title: looksSecret(title) ? "(untitled document)" : title,
    phase:
      givenPhase !== "" && !looksSecret(givenPhase)
        ? givenPhase
        : guessPhase(`${title} ${path.basename(file)}`),
    originHost: request.host ?? "",
    originPath: origin,
    sessionId: request.sessionId ?? null,
  };

  if (secret) {
    const artifact = saveArtifact(db, {
      ...base,
      status: "pointer-only",
      headings: "",
      extract: "",
    });
    return {
      artifact,
      outcome: "pointer-only",
      note: "The file contains secret-like text, so only a pointer was recorded and nothing was copied.",
    };
  }

  const hash = sha256(content);
  const target = snapshotPath(storeDir, project.id, id, hash, ext);
  // The copy is written before the version is recorded: a version row always has its file.
  if (!fs.existsSync(target)) writeSnapshot(target, content);
  const saved = saveArtifact(db, {
    ...base,
    status: "live",
    headings: headings.join(" | ").slice(0, 4000),
    extract: content.replace(/\s+/g, " ").slice(0, 600),
  });
  const isNew = addArtifactVersion(db, saved.id, hash, normalisePath(target), stat.size);
  return {
    artifact: getArtifact(db, saved.id) ?? saved,
    outcome: isNew ? "copied" : "unchanged",
    note: null,
  };
}

export interface ScanResult {
  readonly checked: number;
  readonly newVersions: readonly string[];
  readonly nowArchived: readonly string[];
  readonly nowMissing: readonly string[];
}

/**
 * Re-check every tracked artifact: copy any that changed, and mark the ones whose original has
 * gone as "archived" (we still hold a copy) or "source-missing" (we never had one).
 */
export function scanArtifacts(
  db: BrainDb,
  storeDir: string,
  hostPlanDirs: readonly string[],
): ScanResult {
  const newVersions: string[] = [];
  const nowArchived: string[] = [];
  const nowMissing: string[] = [];
  let checked = 0;
  for (const project of listProjects(db)) {
    for (const artifact of listArtifacts(db, project.id)) {
      checked += 1;
      if (fs.existsSync(artifact.originPath)) {
        try {
          const result = trackArtifact(
            db,
            storeDir,
            {
              file: artifact.originPath,
              cwd: path.dirname(artifact.originPath),
              kind: artifact.kind,
              phase: artifact.phase ?? undefined,
              title: artifact.title,
              host: artifact.originHost,
            },
            { sessionProject: project, hostPlanDirs, owner: true },
          );
          if (result.outcome === "copied") newVersions.push(artifact.id);
        } catch {
          // A file that can no longer be read or accepted is left as it was recorded.
        }
      } else if (artifact.versions > 0) {
        if (artifact.status !== "archived") {
          setArtifactStatus(db, artifact.id, "archived");
          nowArchived.push(artifact.id);
        }
      } else if (artifact.status !== "source-missing") {
        setArtifactStatus(db, artifact.id, "source-missing");
        nowMissing.push(artifact.id);
      }
    }
  }
  return { checked, newVersions, nowArchived, nowMissing };
}

export interface ArtifactContent {
  readonly artifact: ArtifactRecord;
  /** Which copy the text came from. */
  readonly from: "live" | "archived-copy" | "none";
  readonly version: number | null;
  readonly sections: readonly string[];
  readonly text: string;
  readonly truncated: boolean;
}

function sectionOf(content: string, wanted: string): string | null {
  const lines = content.split(/\r?\n/);
  const needle = wanted.trim().toLowerCase();
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && l.toLowerCase().includes(needle));
  if (start < 0) return null;
  const level = /^#+/.exec(lines[start] ?? "")?.[0].length ?? 1;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const depth = /^(#{1,6})\s/.exec(lines[i] ?? "")?.[1]?.length;
    if (depth !== undefined && depth <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

/** The live file's text, or null when it is gone, too big, not text, or now holds a secret. */
function readLive(originPath: string): string | null {
  const stat = fs.statSync(originPath, { throwIfNoEntry: false });
  if (stat === undefined || !stat.isFile() || stat.size > MAX_ARTIFACT_BYTES) return null;
  const content = decodeText(fs.readFileSync(originPath));
  return content === null || looksSecret(content) ? null : content;
}

/**
 * Read a tracked artifact, bounded. Prefers the live file while it still exists and falls back
 * to the newest archived copy. With `section`, only that heading's part is returned.
 */
export function readArtifact(
  db: BrainDb,
  id: string,
  options: {
    section?: string | undefined;
    maxChars?: number | undefined;
    version?: number | undefined;
  } = {},
): ArtifactContent {
  const artifact = getArtifact(db, id);
  if (artifact === null) throw new NotFoundError(`Artifact ${id}`);
  const versions = artifactVersions(db, id);
  const chosen =
    options.version === undefined
      ? versions.at(-1)
      : versions.find((v) => v.version === options.version);
  let content: string | null = null;
  let from: ArtifactContent["from"] = "none";
  if (artifact.status !== "pointer-only") {
    if (options.version === undefined) {
      content = readLive(artifact.originPath);
      if (content !== null) from = "live";
    }
    if (content === null && chosen !== undefined && fs.existsSync(chosen.snapshotPath)) {
      content = fs.readFileSync(chosen.snapshotPath, "utf8");
      from = "archived-copy";
    }
  }
  if (content === null) {
    return { artifact, from: "none", version: null, sections: [], text: "", truncated: false };
  }
  const max = options.maxChars ?? 6000;
  const wanted = options.section?.trim() ?? "";
  const picked = wanted === "" ? content : (sectionOf(content, wanted) ?? "");
  return {
    artifact,
    from,
    version: from === "archived-copy" ? (chosen?.version ?? null) : null,
    sections: headingsOf(content),
    text: picked.slice(0, max),
    truncated: picked.length > max,
  };
}
