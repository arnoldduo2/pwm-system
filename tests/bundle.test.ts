import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build, type BuildOptions, type BuildResult } from "esbuild";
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

  it("plugin/opencode is a fresh, self-contained build (run `pnpm build`)", async () => {
    const script = pathToFileURL(path.join(root, "scripts", "build.mjs")).href;
    const { opencodeBuildOptions, opencodeStaticFiles } = (await import(script)) as {
      opencodeBuildOptions: BuildOptions;
      opencodeStaticFiles: () => Map<string, string>;
    };
    const result = (await build({
      ...opencodeBuildOptions,
      write: false,
      metafile: true,
      logLevel: "silent",
    })) as BuildResult<{ write: false; metafile: true }>;
    const built = path.join(root, "plugin", "opencode");
    expect(fs.readFileSync(path.join(built, "index.js"), "utf8")).toBe(result.outputFiles[0]?.text);
    for (const [file, body] of opencodeStaticFiles()) {
      expect(fs.readFileSync(path.join(built, file), "utf8"), file).toBe(body);
    }
    // Nothing of the brain is bundled, and only the host's package and Node stay imported.
    for (const input of Object.keys(result.metafile.inputs)) {
      expect(input).toMatch(/^src\/plugins\/opencode\//);
    }
    const imports = Object.values(result.metafile.outputs).flatMap((o) => o.imports);
    for (const found of imports) {
      expect(found.path).toMatch(/^(node:.+|@opencode\/plugin)$/);
    }
    const listed = fs
      .readdirSync(built, { recursive: true, withFileTypes: true })
      .filter((e) => !e.isDirectory())
      .map((e) => e.name)
      .sort();
    expect(listed).toEqual(["SKILL.md", "index.js", "package.json"]);
  }, 60_000);

  it("plugin/antigravity holds exactly its static files (run `pnpm build`)", async () => {
    const script = pathToFileURL(path.join(root, "scripts", "build.mjs")).href;
    const { antigravityStaticFiles } = (await import(script)) as {
      antigravityStaticFiles: () => Map<string, string>;
    };
    const built = path.join(root, "plugin", "antigravity");
    const files = antigravityStaticFiles();
    for (const [file, body] of files) {
      expect(fs.readFileSync(path.join(built, file), "utf8"), file).toBe(body);
    }
    const listed = fs
      .readdirSync(built, { recursive: true, withFileTypes: true })
      .filter((e) => !e.isDirectory())
      .map((e) => path.relative(built, path.join(e.parentPath, e.name)).replaceAll("\\", "/"))
      .sort();
    expect(listed).toEqual([...files.keys()].sort());
    // The manifest's name is the folder agy installs to and the name uninstall takes.
    const manifest = JSON.parse(files.get("plugin.json") ?? "{}") as Record<string, unknown>;
    expect(manifest).toMatchObject({ name: "project-brain", displayName: "Project Brain" });
  });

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
