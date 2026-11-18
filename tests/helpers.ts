import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_LIMITS, type PackLimits } from "../src/config/limits.js";
import { createBrainService, type BrainService } from "../src/service/brain-service.js";

export const repoRoot = path.resolve(import.meta.dirname, "..");
export const fixturesDir = path.join(repoRoot, "tests", "fixtures", "benchmark");

const created: string[] = [];

/** A fresh temporary folder, removed by `cleanup()`. */
export function tmpDir(prefix = "pb-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}

export function cleanup(): void {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
}

export interface TestBrain {
  readonly storeDir: string;
  /** A stand-in for the user's home folder, where hosts keep plans. */
  readonly home: string;
  readonly service: BrainService;
  /** A service on the same store with different settings. */
  with(options: {
    limits?: Partial<PackLimits>;
    env?: Record<string, string>;
    now?: () => Date;
  }): BrainService;
}

/** A service on its own empty store, never the developer's real one. */
export function testBrain(now?: () => Date): TestBrain {
  const storeDir = path.join(tmpDir("pb-store-"), "store");
  const home = tmpDir("pb-home-");
  const make = (
    options: { limits?: Partial<PackLimits>; env?: Record<string, string>; now?: () => Date } = {},
  ) =>
    createBrainService({
      env: options.env ?? {},
      moduleDir: tmpDir("pb-module-"),
      storeFlag: storeDir,
      home,
      limits: { ...DEFAULT_LIMITS, ...options.limits },
      now: options.now ?? now,
    });
  return { storeDir, home, service: make(), with: make };
}

export function loadFixture(name: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(fixturesDir, name), "utf8"));
}
