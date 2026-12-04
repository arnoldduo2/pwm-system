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
 *
 * Foreign keys are switched off for the steps and every reference is checked before the commit
 * (SQLite's documented way to rebuild a table that others point at; the switch cannot change
 * inside a transaction). A step that leaves a dangling reference rolls everything back.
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
  sqlite.exec("PRAGMA foreign_keys = OFF");
  try {
    migrateSteps(sqlite, migrations, file, now);
  } finally {
    sqlite.exec("PRAGMA foreign_keys = ON");
  }
}

function migrateSteps(
  sqlite: DatabaseSync,
  migrations: readonly string[],
  file: string,
  now: () => Date,
): void {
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
      const dangling = sqlite.prepare("PRAGMA foreign_key_check").all();
      if (dangling.length > 0) {
        throw new Error(
          `The schema upgrade would leave ${String(dangling.length)} broken reference(s). Nothing was changed.`,
        );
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

const depth = new WeakMap<DatabaseSync, number>();

/** Undo what failed, without letting a failure to undo hide the error that caused it. */
function quietly(db: BrainDb, sql: string): void {
  try {
    db.sqlite.exec(sql);
  } catch {
    // The original error is the one worth reporting; SQLite has already rolled back if it can.
  }
}

/**
 * Run `work` in one write transaction: everything in it lands together or not at all.
 * A call made while a transaction is already open runs inside a savepoint of it, so an
 * operation built from several store functions is still one transaction. When the inner call
 * fails, only its own writes are undone; if the caller catches that error and carries on, the
 * rest still lands together.
 */
export function withTransaction<T>(db: BrainDb, work: () => T): T {
  const level = depth.get(db.sqlite) ?? 0;
  if (level > 0) {
    const name = `pb_${String(level)}`;
    db.sqlite.exec(`SAVEPOINT ${name}`);
    depth.set(db.sqlite, level + 1);
    try {
      const result = work();
      db.sqlite.exec(`RELEASE ${name}`);
      return result;
    } catch (err) {
      quietly(db, `ROLLBACK TO ${name}`);
      quietly(db, `RELEASE ${name}`);
      throw err;
    } finally {
      depth.set(db.sqlite, level);
    }
  }
  db.sqlite.exec("BEGIN IMMEDIATE");
  depth.set(db.sqlite, 1);
  try {
    const result = work();
    db.sqlite.exec("COMMIT");
    return result;
  } catch (err) {
    quietly(db, "ROLLBACK");
    throw err;
  } finally {
    depth.set(db.sqlite, 0);
  }
}

const present = new WeakMap<DatabaseSync, Set<string>>();

/** Whether a table exists: a store opened for reading may be older than the code reading it. */
export function hasTable(db: BrainDb, name: string): boolean {
  const known = present.get(db.sqlite) ?? new Set<string>();
  if (known.has(name)) return true;
  const found =
    db.sqlite
      .prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name) !== undefined;
  if (found) present.set(db.sqlite, known.add(name));
  return found;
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
