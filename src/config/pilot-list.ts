import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Which projects are being piloted (Phase 5): only there does the plugin measure what sessions read
 * and edit. Kept in ~/.config/project-brain/pilot.json, beside the user config, written by
 * `brain pilot start` and `brain pilot stop`. plugin/server/read-hook.mjs reads the same file, in
 * plain JavaScript, so a Read outside a piloted project costs no more than Node starting.
 */

export interface PilotProject {
  readonly id: string;
  readonly roots: readonly string[];
}

export function pilotListFile(home: string = os.homedir()): string {
  return path.join(home, ".config", "project-brain", "pilot.json");
}

/** The piloted projects; none when the file is missing or unreadable. */
export function readPilotList(home: string = os.homedir()): PilotProject[] {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(pilotListFile(home), "utf8"));
    const list = (raw as { projects?: unknown }).projects;
    if (!Array.isArray(list)) return [];
    return list.flatMap((p: unknown) => {
      const id = (p as { id?: unknown }).id;
      const roots = (p as { roots?: unknown }).roots;
      return typeof id === "string" && Array.isArray(roots)
        ? [{ id, roots: roots.filter((r): r is string => typeof r === "string") }]
        : [];
    });
  } catch {
    return [];
  }
}

function canon(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** True when `folder` is inside a root of a piloted project. */
export function isPiloted(folder: string, list: readonly PilotProject[]): boolean {
  const here = canon(folder);
  return list.some((p) =>
    p.roots.some((root) => {
      const rel = path.relative(canon(root), here);
      return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    }),
  );
}

/** Add or remove one project, and write the file. Returns the new list. */
export function setPiloted(
  project: PilotProject,
  on: boolean,
  home: string = os.homedir(),
): PilotProject[] {
  const others = readPilotList(home).filter((p) => p.id !== project.id);
  const next = on ? [...others, { id: project.id, roots: [...project.roots] }] : others;
  const file = pilotListFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, projects: next }, null, 2)}\n`);
  return next;
}
