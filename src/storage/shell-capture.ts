import { TUNING } from "../config/tuning.js";
import type { BrainDb } from "./db.js";

/**
 * Shell commands kept by the observer (wave 4): a program, at most one subcommand word, the exit
 * code, the folder and the root it was allowed by. Never arguments, paths or values.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ShellCaptureRow {
  readonly projectId: string | null;
  readonly root: string;
  readonly folder: string;
  readonly program: string;
  readonly subcommand: string | null;
  readonly exitCode: number;
  readonly shell: "powershell" | "bash";
  readonly at: string;
}

export function addShellCapture(db: BrainDb, row: ShellCaptureRow): void {
  db.sqlite
    .prepare(
      `INSERT INTO shell_capture (project_id, root, folder, program, subcommand, exit_code, shell, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.projectId,
      row.root,
      row.folder,
      row.program,
      row.subcommand,
      row.exitCode,
      row.shell,
      row.at,
    );
}

/** One prepared insert for many rows, for a reader that adds thousands in a step. */
export function shellCaptureWriter(db: BrainDb): (row: ShellCaptureRow) => void {
  const statement = db.sqlite.prepare(
    `INSERT INTO shell_capture (project_id, root, folder, program, subcommand, exit_code, shell, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  return (row) => {
    statement.run(
      row.projectId,
      row.root,
      row.folder,
      row.program,
      row.subcommand,
      row.exitCode,
      row.shell,
      row.at,
    );
  };
}

/** Remove rows older than the retention; returns how many went. */
export function pruneShellCapture(db: BrainDb, now: Date): number {
  const cutoff = new Date(now.getTime() - TUNING.shellRetentionDays * DAY_MS).toISOString();
  const result = db.sqlite.prepare("DELETE FROM shell_capture WHERE at < ?").run(cutoff);
  return Number(result.changes);
}

export function countShellCapture(db: BrainDb, projectId?: string): number {
  const row =
    projectId === undefined
      ? db.sqlite.prepare("SELECT COUNT(*) AS n FROM shell_capture").get()
      : db.sqlite
          .prepare("SELECT COUNT(*) AS n FROM shell_capture WHERE project_id = ?")
          .get(projectId);
  return Number(row?.["n"] ?? 0);
}

/**
 * What was run in the project since `sessionStart`, as short lines such as
 * `pnpm test ran 14 times, 3 failed (exit 1)`. At most `shellDigestLines`; only this project's
 * rows in the window. A line holds a program and a subcommand, never a folder.
 */
export function shellDigest(db: BrainDb, projectId: string, sessionStart: string): string[] {
  const found = db.sqlite
    .prepare(
      `SELECT program, subcommand, exit_code AS code, COUNT(*) AS n FROM shell_capture
       WHERE project_id = ? AND at >= ?
       GROUP BY program, subcommand, exit_code`,
    )
    .all(projectId, sessionStart);
  interface Group {
    runs: number;
    failed: number;
    codes: Map<number, number>;
  }
  const groups = new Map<string, Group>();
  for (const r of found) {
    const program = String(r["program"]);
    const sub = r["subcommand"] === null ? "" : String(r["subcommand"]);
    const name = sub === "" ? program : `${program} ${sub}`;
    const group: Group = groups.get(name) ?? {
      runs: 0,
      failed: 0,
      codes: new Map<number, number>(),
    };
    const n = Number(r["n"]);
    const code = Number(r["code"]);
    group.runs += n;
    if (code !== 0) {
      group.failed += n;
      group.codes.set(code, (group.codes.get(code) ?? 0) + n);
    }
    groups.set(name, group);
  }
  return [...groups.entries()]
    .sort(([an, a], [bn, b]) => b.runs - a.runs || b.failed - a.failed || an.localeCompare(bn))
    .slice(0, TUNING.shellDigestLines)
    .map(([name, g]) => {
      const worst = [...g.codes.entries()].sort(([, a], [, b]) => b - a)[0];
      const ran = `${name} ran ${String(g.runs)} ${g.runs === 1 ? "time" : "times"}`;
      return g.failed === 0 || worst === undefined
        ? ran
        : `${ran}, ${String(g.failed)} failed (exit ${String(worst[0])})`;
    });
}
