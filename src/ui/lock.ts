import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export const UI_LOCK_FILENAME = "ui.lock";

/** Another `brain ui` is already serving this store. */
export class UiRunningError extends Error {
  constructor(
    readonly port: number,
    readonly lockFile?: string,
  ) {
    super(
      `brain ui is already running on port ${String(port)}.` +
        (lockFile === undefined ? "" : ` If it is not, remove ${lockFile}.`),
    );
    this.name = "UiRunningError";
  }
}

/** The port asked for is held by some other program. */
export class PortInUseError extends Error {
  constructor(readonly port: number) {
    super(`Port ${String(port)} is in use. Nothing was changed.`);
    this.name = "PortInUseError";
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

/** Whether something accepts connections on the port: a reused pid alone proves nothing. */
function answers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(500, () => {
      done(false);
    });
    socket.once("connect", () => {
      done(true);
    });
    socket.once("error", () => {
      done(false);
    });
  });
}

/** The server the lock names, when it is really running; null for a stale or missing lock. */
async function liveHolder(file: string): Promise<LockRecord | null> {
  const held = read(file);
  if (held === null || !alive(held.pid)) return null;
  return (await answers(held.port)) ? held : null;
}

/** Throws UiRunningError when a live `brain ui` holds this store. Changes nothing. */
export async function checkUiLock(dir: string): Promise<void> {
  const file = path.join(dir, UI_LOCK_FILENAME);
  const held = await liveHolder(file);
  if (held !== null) throw new UiRunningError(held.port, file);
}

/**
 * Claim the store folder for one UI server. A lock naming a live server refuses; one naming a
 * dead process, a pid that now belongs to something else (nothing answers on its port), or one
 * that cannot be read, is replaced.
 */
export async function acquireUiLock(dir: string, port: number): Promise<{ release(): void }> {
  const file = path.join(dir, UI_LOCK_FILENAME);
  const record: LockRecord = { pid: process.pid, port, startedAt: new Date().toISOString() };
  const text = JSON.stringify(record);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(file, text, { flag: "wx" });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const held = await liveHolder(file);
      if (held !== null) throw new UiRunningError(held.port, file);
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
