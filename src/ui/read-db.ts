import { DatabaseSync } from "node:sqlite";
import { STORE_SCHEMA } from "../service/brain-service.js";

/** The store's schema is no longer the one this build reads. */
export class StoreChangedError extends Error {
  constructor(found: number) {
    super(`The store is at schema ${String(found)}; this build expects ${String(STORE_SCHEMA)}.`);
    this.name = "StoreChangedError";
  }
}

/** How long a read waits for a writer before the request answers store-busy. */
const BUSY_WAIT_MS = 500;

export interface ReadDb {
  readonly sqlite: DatabaseSync;
  close(): void;
  /** Throws StoreChangedError when the store's schema is not the one this build reads. */
  assertCurrent(): void;
}

/** A read-only connection. Never migrates and never writes: it does not go through openDb. */
export function openReadOnly(file: string): ReadDb {
  const sqlite = new DatabaseSync(file, { readOnly: true });
  try {
    sqlite.exec(`PRAGMA busy_timeout = ${String(BUSY_WAIT_MS)}`);
  } catch (err) {
    sqlite.close();
    throw err;
  }
  return {
    sqlite,
    close: () => {
      sqlite.close();
    },
    assertCurrent: () => {
      const found = Number(sqlite.prepare("PRAGMA user_version").get()?.["user_version"]);
      if (found !== STORE_SCHEMA) throw new StoreChangedError(found);
    },
  };
}

/** SQLITE_BUSY or SQLITE_LOCKED: another connection holds the store. */
export function isBusy(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { errcode?: unknown }).errcode;
  if (typeof code === "number") return (code & 0xff) === 5 || (code & 0xff) === 6;
  return /database is locked|database table is locked/i.test(err.message);
}
