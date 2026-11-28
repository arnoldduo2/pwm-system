import path from "node:path";
import type { ArtifactKind } from "../../domain/entry.js";
import { isInside, normalisePath } from "../../storage/store.js";

export interface LocatorContext {
  readonly home: string;
  /** Root of the registered project the session is in. */
  readonly projectRoot: string;
}

export interface Located {
  readonly kind: ArtifactKind;
}

const DOC_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);

/**
 * Whether a file a Claude Code session just wrote is a plan or similar working document worth
 * tracking. The answer is yes only for the places Claude Code and this owner's projects keep
 * such documents; ordinary source files, and anything outside these places, are ignored.
 */
export function locateClaudeCodeArtifact(file: string, context: LocatorContext): Located | null {
  const target = normalisePath(file);
  if (!DOC_EXTENSIONS.has(path.extname(target).toLowerCase())) return null;

  // Plan-mode plans, saved by Claude Code under the user's profile with generated names.
  if (isInside(target, path.join(context.home, ".claude", "plans"))) return { kind: "plan" };

  return locateProjectArtifact(target, context);
}

/** The same question for any host: a working document in the places this project keeps them. */
export function locateProjectArtifact(file: string, context: LocatorContext): Located | null {
  const target = normalisePath(file);
  if (!DOC_EXTENSIONS.has(path.extname(target).toLowerCase())) return null;
  const name = path.basename(target).toLowerCase();
  if (!isInside(target, context.projectRoot)) return null;
  const relative = target.slice(normalisePath(context.projectRoot).length + 1);
  const parts = relative.split("/").map((p) => p.toLowerCase());
  if (parts.includes("node_modules") || parts.includes(".git")) return null;

  if (parts.includes("plans")) return { kind: "plan" };
  if (parts.includes("specs") || parts.includes("adr")) return { kind: "spec" };
  if (parts[0] === ".claude" && (parts.includes("project-journal") || name.includes("plan"))) {
    return { kind: name.includes("workflow") ? "workflow" : "plan" };
  }
  if (/(^|[-_ .])(plan|roadmap)([-_ .]|$)/.test(name)) return { kind: "plan" };
  if (/workflow/.test(name)) return { kind: "workflow" };
  return null;
}
