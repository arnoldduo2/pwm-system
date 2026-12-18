import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type CliIo } from "../../src/cli/main.js";
import { codexHooksSnippet } from "../../src/install/codex.js";
import { renderDoctor, runDoctor } from "../../src/install/doctor.js";
import { sha256 } from "../../src/safety/hash.js";
import { cleanup, repoRoot, tmpDir } from "../helpers.js";

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

const bundlePath = path.join(repoRoot, "plugin", "server", "brain.mjs");

/** Every file under `dir` with its hash: what "nothing was written" is measured against. */
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    files[path.relative(dir, full)] = sha256(fs.readFileSync(full, "utf8"));
  }
  return files;
}

/** A made-up Codex folder in a temp home. Nothing in it is real. */
function codexWorld(options: { plant?: boolean; hooks?: unknown } = {}) {
  const home = tmpDir("pb-codex-home-");
  const codex = path.join(home, ".codex");
  fs.mkdirSync(codex, { recursive: true });
  // A stand-in that must never be opened.
  fs.writeFileSync(path.join(codex, "auth.json"), '{"token":"made-up-canary"}');
  if (options.hooks !== undefined) {
    fs.writeFileSync(path.join(codex, "hooks.json"), JSON.stringify(options.hooks, null, 2));
  }
  if (options.plant === true) {
    const copy = path.join(codex, "plugins", "cache", "project-brain", "project-brain", "0.0.0");
    fs.mkdirSync(path.join(copy, "hooks"), { recursive: true });
    fs.writeFileSync(
      path.join(copy, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "project-brain": {
            command: "node",
            args: ["x"],
            env: {
              PROJECT_BRAIN_CHAT_APPROVAL: "claude-code-hook",
              PROJECT_BRAIN_HOST: "claude-code",
            },
          },
        },
      }),
    );
    fs.writeFileSync(path.join(copy, "hooks", "hooks.json"), "{}");
    fs.writeFileSync(
      path.join(codex, "config.toml"),
      [
        'model = "demo"',
        '[hooks.state."project-brain@project-brain:/x/hooks.json:session_start:0:0"]',
        'trusted_hash = "sha256:made-up"',
        '[hooks.state."project-brain@project-brain:/x/hooks.json:stop:0:0"]',
        'trusted_hash = "sha256:made-up"',
      ].join("\n"),
    );
  }
  return { home, codex };
}

function io(home: string, out: string[], overrides: Partial<CliIo> = {}): CliIo {
  return {
    out: (t) => out.push(t),
    err: (t) => out.push(t),
    readStdin: () => Promise.resolve(""),
    startMcp: () => Promise.resolve(),
    confirm: () => Promise.resolve(false),
    interactive: false,
    env: {},
    cwd: tmpDir("pb-codex-cwd-"),
    moduleDir: path.dirname(bundlePath),
    bundlePath,
    nodePath: process.execPath,
    home,
    appData: path.join(home, "AppData", "Roaming"),
    ...overrides,
  };
}

const doctorText = (home: string): string =>
  renderDoctor(
    runDoctor({
      storeFlag: undefined,
      env: {},
      home,
      appData: path.join(home, "AppData", "Roaming"),
      configFile: path.join(home, ".config", "project-brain", "config.json"),
      bundlePath,
      nodePath: process.execPath,
    }),
  );

describe("brain install --host codex", () => {
  it("prints the hooks and the mcp add line, and writes nothing, with or without --yes", async () => {
    const w = codexWorld({
      plant: true,
      hooks: { hooks: { Stop: [{ hooks: [{ type: "command", command: "other-tool" }] }] } },
    });
    const before = snapshot(w.home);
    for (const extra of [[], ["--yes"]]) {
      const out: string[] = [];
      expect(await runCli(["install", "--host", "codex", ...extra], io(w.home, out))).toBe(0);
      const text = out.join("\n");
      expect(text).toContain("codex mcp add project-brain --");
      expect(text).toContain("PROJECT_BRAIN_HOST=codex");
      expect(text).toContain('"SessionStart"');
      expect(text).toContain("hook session-start --host codex");
      expect(text).toContain("Codex then asks you to trust each hook");
      // The owner's own hooks.json is not echoed: only that it exists, and to merge by hand.
      expect(text).not.toContain("other-tool");
      expect(text).toContain("already exists: merge only the groups above into your file");
      expect(snapshot(w.home)).toEqual(before);
    }
    const out: string[] = [];
    expect(await runCli(["uninstall", "--host", "codex", "--yes"], io(w.home, out))).toBe(0);
    expect(out.join("\n")).toContain("--host codex");
    expect(snapshot(w.home)).toEqual(before);
  });

  it("never opens auth.json", async () => {
    const w = codexWorld({ plant: true });
    const opened: string[] = [];
    const real = fs.readFileSync;
    const realOpen = fs.openSync;
    vi.spyOn(fs, "openSync").mockImplementation((file: fs.PathLike, ...rest: unknown[]) => {
      opened.push(String(file));
      return (realOpen as (...a: unknown[]) => number)(file, ...rest);
    });
    vi.spyOn(fs, "readFileSync").mockImplementation(((
      file: fs.PathOrFileDescriptor,
      ...rest: unknown[]
    ) => {
      opened.push(String(file));
      return (real as (...a: unknown[]) => unknown)(file, ...rest);
    }) as typeof fs.readFileSync);
    const out: string[] = [];
    await runCli(["install", "--host", "codex"], io(w.home, out));
    doctorText(w.home);
    expect(opened.filter((f) => /auth\.json$/i.test(f))).toEqual([]);
    expect(opened.some((f) => /config\.toml$/.test(f))).toBe(true);
  });
});

describe("the Codex hooks snippet", () => {
  const node = "C:/demo/node.exe";
  const bundle = "C:/demo/brain.mjs";

  it("is valid JSON with one fixed command per event: Node and the bundle by absolute path", () => {
    const snippet = JSON.parse(JSON.stringify(codexHooksSnippet(node, bundle))) as {
      hooks: Record<string, { matcher?: string; hooks: { command: string; timeout: number }[] }[]>;
    };
    expect(Object.keys(snippet.hooks)).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
    ]);
    for (const groups of Object.values(snippet.hooks)) {
      for (const hook of groups.flatMap((g) => g.hooks)) {
        expect(hook.command).toMatch(
          /^"C:\/demo\/node\.exe" "C:\/demo\/brain\.mjs" hook [a-z-]+ --host codex$/,
        );
        expect(hook.timeout).toBe(10);
      }
    }
  });
});

describe("brain doctor and Codex", () => {
  it("finds a planted copy of the Claude plugin and says what it would do", () => {
    const text = doctorText(codexWorld({ plant: true }).home);
    expect(text).toContain("a copy of the Claude Code plugin is in Codex's plugin cache");
    expect(text).toContain("2 hook-trust headers naming it (only counted");
    expect(text).not.toContain("so those hooks run");
    expect(text).toContain("names itself claude-code");
    expect(text).toContain("registers the chat approval tools");
    expect(text).toContain("remove it in Codex's own plugin settings");
  });

  it("is silent about a copy when there is none", () => {
    const text = doctorText(codexWorld().home);
    expect(text).not.toContain("plugin cache");
    expect(text).not.toContain("names itself claude-code");
    expect(text).toContain("no Project Brain hooks of its own in Codex's hooks.json");
  });

  it("reads our hooks in hooks.json, and notices a bundle that is not the one running", () => {
    const here = codexWorld({ hooks: codexHooksSnippet(process.execPath, bundlePath) });
    expect(doctorText(here.home)).toContain("our hooks are in hooks.json and start this bundle");
    const elsewhere = path.join(tmpDir("pb-codex-other-"), "brain.mjs");
    fs.writeFileSync(elsewhere, "// other\n");
    const other = codexWorld({ hooks: codexHooksSnippet(process.execPath, elsewhere) });
    expect(doctorText(other.home)).toContain("starts another bundle");
    const gone = codexWorld({
      hooks: codexHooksSnippet(process.execPath, path.join(other.home, "missing.mjs")),
    });
    const report = doctorText(gone.home);
    expect(report).toContain("PROBLEM");
    expect(report).toContain("missing.mjs");
  });

  it("counts trust headers in a large config.toml in chunks, and keeps no content", () => {
    const w = codexWorld({ plant: true });
    const file = path.join(w.codex, "config.toml");
    const header = (n: number) =>
      `[hooks.state."project-brain@project-brain:/x:stop:${String(n)}"]\n`;
    // Headers on both sides of chunk boundaries, one very long line, and filler between.
    const filler = "# filler line of the owner\n".repeat(5000);
    fs.writeFileSync(
      file,
      [header(1), filler, "x".repeat(5000), "\n", header(2), filler, header(3)].join(""),
    );
    const text = doctorText(w.home);
    expect(text).toContain("3 hook-trust headers naming it");
    expect(text).not.toContain("filler line");
  });

  it("writes nothing", () => {
    const w = codexWorld({ plant: true, hooks: codexHooksSnippet(process.execPath, bundlePath) });
    const before = snapshot(w.home);
    doctorText(w.home);
    expect(snapshot(w.home)).toEqual(before);
  });
});
