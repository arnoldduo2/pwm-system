// Bundles the core, MCP server, CLI and hook entry into ONE file that runs with plain `node`
// and no node_modules. `node:sqlite` and other built-ins stay external automatically.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The esbuild options for plugin/server/brain.mjs. The bundle freshness test reuses them. */
export const buildOptions = {
  absWorkingDir: root,
  entryPoints: ["src/index.ts"],
  outfile: "plugin/server/brain.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  legalComments: "none",
  sourcemap: false,
  // Some bundled dependencies are CommonJS and call require().
  banner: {
    js: "import { createRequire as __pbCreateRequire } from 'node:module';\nconst require = __pbCreateRequire(import.meta.url);",
  },
  logLevel: "info",
};

// Build only when run as a script, not when a test imports the options.
function isEntryPoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const canon = (p) => {
      const real = path.normalize(fs.realpathSync(p));
      return process.platform === "win32" ? real.toLowerCase() : real;
    };
    return canon(entry) === canon(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

/**
 * Build in memory, then replace the bundle in one rename. A plugin read in place (the fallback
 * install, owner decision Q1) loads brain.mjs at every session start, so a session must never
 * see a half-written file.
 */
const RENAME_RETRIES = 5;
const RENAME_WAIT_MS = 100;

/**
 * Rename, retrying a few times over half a second when Windows reports the target busy (a
 * session loading brain.mjs, an antivirus scan or the indexer), as writeAtomic does.
 */
export function renameWithRetry(from, to, rename = fs.renameSync) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? err.code : undefined;
      if (attempt >= RENAME_RETRIES - 1 || (code !== "EPERM" && code !== "EBUSY")) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_WAIT_MS);
    }
  }
}

async function buildAtomic() {
  const result = await build({ ...buildOptions, write: false });
  for (const file of result.outputFiles) {
    const tmp = `${file.path}.${String(process.pid)}.tmp`;
    try {
      fs.writeFileSync(tmp, file.contents);
      renameWithRetry(tmp, file.path);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw err;
    }
  }
}

if (isEntryPoint()) await buildAtomic();
