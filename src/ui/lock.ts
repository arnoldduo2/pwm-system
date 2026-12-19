import fs from "node:fs";
import path from "node:path";

export const UI_LOCK_FILENAME = "ui.lock";

/** Another `brain ui` is already serving this store. */
export class UiRunningError extends Error {
  constructor(readonly port: number) {
    super(`brain ui is already running on port ${String(port)}.`);
    this.name = "UiRunningError";
  }
}

interface LockRecord {
  readonly pid: number;
  readonly port: number;
  readonly startedAt: string;
}

function read(file: string): LockRecord | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const { pid, port, startedAt } = raw as Record<string, unknown>;
    if (typeof pid !== "number" || typeof port !== "number") return null;
    return { pid, port, startedAt: typeof startedAt === "string" ? startedAt : "" };
  } catch {
    return null;
  }
}

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // No permission to signal it still means a process with that id exists.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Claim the store folder for one UI server. A lock naming a live process refuses; one naming a
 * dead process, or one that cannot be read, is replaced.
 */
export function acquireUiLock(dir: string, port: number): { release(): void } {
  const file = path.join(dir, UI_LOCK_FILENAME);
  const record: LockRecord = { pid: process.pid, port, startedAt: new Date().toISOString() };
  const text = JSON.stringify(record);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(file, text, { flag: "wx" });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const held = read(file);
      if (held !== null && alive(held.pid)) throw new UiRunningError(held.port);
      fs.rmSync(file, { force: true });
      if (attempt === 1) throw err;
    }
  }
  return {
    release: () => {
      const held = read(file);
      // Only a lock that is still ours: a later server may have replaced a stale one.
      if (held?.pid === record.pid && held.port === record.port) fs.rmSync(file, { force: true });
    },
  };
}
