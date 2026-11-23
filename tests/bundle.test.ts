import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build, type BuildOptions } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("committed bundle", () => {
  it("plugin/server/brain.mjs matches a fresh build of src (run `pnpm build`)", async () => {
    // A variable specifier keeps tsc from needing types for the .mjs script.
    const script = pathToFileURL(path.join(root, "scripts", "build.mjs")).href;
    const { buildOptions } = (await import(script)) as { buildOptions: BuildOptions };
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "pb-bundle-"));
    dirs.push(out);
    const outfile = path.join(out, "brain.mjs");
    await build({ ...buildOptions, outfile, logLevel: "silent" });
    const fresh = fs.readFileSync(outfile);
    const committed = fs.readFileSync(path.join(root, "plugin", "server", "brain.mjs"));
    // On a mismatch, say how: a stale bundle differs early or in length, a race shows up otherwise.
    let firstDiff = -1;
    if (!committed.equals(fresh)) {
      const shorter = Math.min(committed.length, fresh.length);
      firstDiff = shorter;
      for (let i = 0; i < shorter; i += 1) {
        if (committed[i] !== fresh[i]) {
          firstDiff = i;
          break;
        }
      }
    }
    expect(
      committed.equals(fresh),
      `committed ${String(committed.length)} bytes, fresh build ${String(fresh.length)} bytes, first difference at byte ${String(firstDiff)}`,
    ).toBe(true);
  }, 60_000);

  it("the atomic build retries a rename Windows reports busy, and only that (C12)", async () => {
    const script = pathToFileURL(path.join(root, "scripts", "build.mjs")).href;
    const { renameWithRetry } = (await import(script)) as {
      renameWithRetry: (from: string, to: string, rename: (a: string, b: string) => void) => void;
    };
    const failing = (codes: string[]) => {
      const calls: string[] = [];
      const rename = () => {
        const code = codes.shift();
        calls.push(code ?? "ok");
        if (code !== undefined) throw Object.assign(new Error(code), { code });
      };
      return { calls, rename };
    };
    const busy = failing(["EBUSY", "EPERM"]);
    renameWithRetry("a.tmp", "a", busy.rename);
    expect(busy.calls).toEqual(["EBUSY", "EPERM", "ok"]);

    const other = failing(["EACCES"]);
    expect(() => {
      renameWithRetry("a.tmp", "a", other.rename);
    }).toThrow("EACCES");
    expect(other.calls).toEqual(["EACCES"]);

    const always = failing(["EBUSY", "EBUSY", "EBUSY", "EBUSY", "EBUSY", "EBUSY"]);
    expect(() => {
      renameWithRetry("a.tmp", "a", always.rename);
    }).toThrow("EBUSY");
    expect(always.calls).toHaveLength(5);
  });
});
