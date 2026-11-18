import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "./migrations.js";

export const DB_FILENAME = "brain.db";
const BUSY_TIMEOUT_MS = 5000;

export interface BrainDb {
  readonly sqlite: DatabaseSync;
  readonly file: string;
  /** The single source of every stored timestamp, so tests can control time. */
  now(): Date;
  close(): void;
}

export interface OpenOptions {
  readonly now?: (() => Date) | undefined;
  readonly migrations?: readonly string[] | undefined;
  /** How long to wait for another writer. Hooks use a short wait so a session is never held up. */
  readonly busyTimeoutMs?: number | undefined;
}

export class SchemaTooNewError extends Error {
  constructor(found: number, known: number) {
    super(
      `The store was written by a newer Project Brain (schema ${String(found)}, this build knows ${String(known)}). Update Project Brain; the store was not touched.`,
    );
    this.name = "SchemaTooNewError";
  }
}

function userVersion(sqlite: DatabaseSync): number {
  const row = sqlite.prepare("PRAGMA user_version").get();
  const value = row?.["user_version"];
  return typeof value === "number" ? value : 0;
}

function walIsEmpty(file: string): boolean {
  const stat = fs.statSync(`${file}-wal`, { throwIfNoEntry: false });
  return stat === undefined || stat.size === 0;
}

/**
 * Bring the schema up to date.
 *
 * All pending steps run in one BEGIN IMMEDIATE, and the version is re-read inside it, so two
 * processes opening the store at once cannot run a step twice. Before an existing store is
 * changed, a copy is saved beside it while the write lock is held and the log is empty, so the
 * copy is exactly the store as it was. The copy's name carries the version and the time and is
 * never overwritten.
 */
function migrate(
  sqlite: DatabaseSync,
  migrations: readonly string[],
  file: string,
  now: () => Date,
): void {
  const seen = userVersion(sqlite);
  if (seen > migrations.length) throw new SchemaTooNewError(seen, migrations.length);
  if (seen === migrations.length) return;

  for (let attempt = 0; ; attempt += 1) {
    if (file !== ":memory:") sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      const version = userVersion(sqlite);
      if (version > migrations.length) throw new SchemaTooNewError(version, migrations.length);
      if (version === migrations.length) {
        sqlite.exec("COMMIT");
        return;
      }
      if (version > 0 && file !== ":memory:") {
        if (!walIsEmpty(file) && attempt < 5) {
          // Someone wrote between the checkpoint and our lock. Let go and try again.
          sqlite.exec("ROLLBACK");
          continue;
        }
        const stamp = now().toISOString().replace(/[:.]/g, "-");
        const backup = `${file}.v${String(version)}-${stamp}.bak`;
        fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
      }
      for (let v = version; v < migrations.length; v += 1) {
        sqlite.exec(migrations[v] ?? "");
        sqlite.exec(`PRAGMA user_version = ${String(v + 1)}`);
      }
      sqlite.exec("COMMIT");
      return;
    } catch (err) {
      try {
        sqlite.exec("ROLLBACK");
      } catch {
        // Already rolled back.
      }
      throw err;
    }
  }
}

/** Open (and if needed create and migrate) the store at `file`, or ":memory:" for tests. */
export function openDb(file: string, options: OpenOptions = {}): BrainDb {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const now = options.now ?? (() => new Date());
  const sqlite = new DatabaseSync(file);
  try {
    sqlite.exec(`PRAGMA busy_timeout = ${String(options.busyTimeoutMs ?? BUSY_TIMEOUT_MS)}`);
    sqlite.exec("PRAGMA journal_mode = WAL");
    sqlite.exec("PRAGMA foreign_keys = ON");
    // Deleted content is overwritten with zeros rather than left in free pages.
    sqlite.exec("PRAGMA secure_delete = ON");
    migrate(sqlite, options.migrations ?? MIGRATIONS, file, now);
  } catch (err) {
    sqlite.close();
    throw err;
  }
  return {
    sqlite,
    file,
    now,
    close: () => {
      sqlite.close();
    },
  };
}

export function schemaVersion(db: BrainDb): number {
  return userVersion(db.sqlite);
}

/** Fold the write-ahead log into the main file and empty it, so removed content is gone from it. */
export function checkpoint(db: BrainDb): void {
  if (db.file === ":memory:") return;
  try {
    db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    // Another connection is reading; the log is folded in at the next checkpoint.
  }
}

/** Run `work` in one write transaction: everything in it lands together or not at all. */
export function withTransaction<T>(db: BrainDb, work: () => T): T {
  db.sqlite.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.sqlite.exec("COMMIT");
    return result;
  } catch (err) {
    db.sqlite.exec("ROLLBACK");
    throw err;
  }
}

export type Row = Record<string, unknown>;

export function text(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

export function textOrNull(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

export function int(row: Row, key: string): number {
  const value = row[key];
  return typeof value === "number" ? value : typeof value === "bigint" ? Number(value) : 0;
}
