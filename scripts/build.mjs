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

/** The esbuild options for the OpenCode plugin: only the host's package and Node stay outside. */
export const opencodeBuildOptions = {
  absWorkingDir: root,
  entryPoints: ["src/plugins/opencode/index.ts"],
  outfile: "plugin/opencode/index.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["@opencode/plugin"],
  legalComments: "none",
  sourcemap: false,
  logLevel: "info",
};

/** The files of plugin/opencode/ that are not bundled, by path inside it. */
export function opencodeStaticFiles() {
  const skill = fs.readFileSync(path.join(root, "src", "plugins", "opencode", "SKILL.md"), "utf8");
  return new Map([
    // No name or exports: OpenCode then loads index.js. The type makes Node read it as ESM.
    ["package.json", '{ "type": "module" }\n'],
    ["skills/project-brain/SKILL.md", skill.replaceAll("\r\n", "\n")],
  ]);
}

/**
 * The files of plugin/antigravity/, by path inside it. Nothing is bundled: the installed plugin
 * runs a copy of brain.mjs, and its mcp_config.json is written at install time (it names the
 * Node to run).
 */
export function antigravityStaticFiles() {
  const skill = fs.readFileSync(
    path.join(root, "src", "plugins", "antigravity", "SKILL.md"),
    "utf8",
  );
  const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const manifest = {
    name: "project-brain",
    displayName: "Project Brain",
    version,
    description:
      "Local memory layer: bounded, task-relevant project context, plans and decisions through the project-brain MCP server.",
  };
  return new Map([
    ["plugin.json", `${JSON.stringify(manifest, null, 2)}\n`],
    ["skills/project-brain/SKILL.md", skill.replaceAll("\r\n", "\n")],
  ]);
}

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

function writeInOneRename(target, contents) {
  const tmp = `${target}.${String(process.pid)}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, contents);
    renameWithRetry(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

async function buildAtomic() {
  for (const options of [buildOptions, opencodeBuildOptions]) {
    const result = await build({ ...options, write: false });
    for (const file of result.outputFiles) writeInOneRename(file.path, file.contents);
  }
  for (const [file, body] of opencodeStaticFiles()) {
    writeInOneRename(path.join(root, "plugin", "opencode", file), body);
  }
  for (const [file, body] of antigravityStaticFiles()) {
    writeInOneRename(path.join(root, "plugin", "antigravity", file), body);
  }
}

if (isEntryPoint()) await buildAtomic();
