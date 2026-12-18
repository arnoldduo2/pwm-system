import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../../src/cli/main.js";
import { VERSION } from "../../src/config/limits.js";
import {
  antigravityMcpConfig,
  antigravityPluginDir,
  planAntigravityInstall,
  planAntigravityUninstall,
} from "../../src/install/antigravity.js";
import { advertisementOf, findHost, INSTRUCTIONS_SNIPPET } from "../../src/install/hosts.js";
import { inspectPluginFolder } from "../../src/install/plugin.js";
import { sha256 } from "../../src/safety/hash.js";
import { cleanup, repoRoot, tmpDir } from "../helpers.js";
import { fakeAgy } from "./fake-agy.js";

afterEach(cleanup);

const bundlePath = path.join(repoRoot, "plugin", "server", "brain.mjs");
const FILES = [
  "brain.mjs",
  "hooks.json",
  "mcp_config.json",
  "plugin.json",
  "skills/project-brain/SKILL.md",
];
const windows = process.platform === "win32";

function harness(overrides: Partial<CliIo> = {}, agy: Parameters<typeof fakeAgy>[1] = {}) {
  const home = tmpDir("pb-ag-home-");
  const fake = fakeAgy(home, agy);
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    readStdin: () => Promise.resolve(""),
    startMcp: () => Promise.resolve(),
    confirm: () => Promise.resolve(false),
    interactive: false,
    env: {},
    // An unrelated folder: nothing may be taken from it.
    cwd: tmpDir("pb-ag-cwd-"),
    moduleDir: path.dirname(bundlePath),
    bundlePath,
    nodePath: process.execPath,
    home,
    appData: path.join(home, "AppData", "Roaming"),
    run: fake.run,
    ...overrides,
  };
  const dir = path.join(home, ".gemini", "config", "plugins", "project-brain");
  const run = (...args: string[]) => runCli([...args, "--host", "antigravity"], io);
  const text = () => [...out, ...err].join("\n");
  return { io, home, dir, run, text, out, err, fake };
}

const listing = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).replaceAll("\\", "/"))
    .sort();

describe("brain install --host antigravity", () => {
  it("is a level A plugin host that advertises no lifecycle events", () => {
    const host = findHost("antigravity");
    expect(host).toMatchObject({ method: "plugin", today: "A", potential: "B" });
    const events = Object.entries(advertisementOf("antigravity").events);
    expect(events.filter(([, d]) => d === "hook")).toEqual([]);
  });

  it("shows the plan and the snippet, and runs and writes nothing without --yes", async () => {
    const h = harness();
    expect(await h.run("install"), h.text()).toBe(0);
    expect(h.text()).toContain(h.dir);
    expect(h.text()).toMatch(/Nothing was written/);
    expect(h.text()).toContain(INSTRUCTIONS_SNIPPET);
    expect(h.fake.calls).toEqual([]);
    expect(fs.readdirSync(h.home)).toEqual([]);
  });

  it("installs through agy plugin install, with our record and hashes", async () => {
    if (!windows) return;
    const h = harness();
    expect(await h.run("install", "--yes"), h.text()).toBe(0);
    expect(h.fake.commands()).toEqual(["plugin install"]);
    expect(listing(h.dir)).toEqual([...FILES, "install.json"].sort());
    const record = JSON.parse(fs.readFileSync(path.join(h.dir, "install.json"), "utf8")) as {
      product: string;
      host: string;
      version: string;
      node: string;
      files: Record<string, string>;
    };
    expect(record).toMatchObject({
      product: "project-brain",
      host: "antigravity",
      version: VERSION,
      node: process.execPath,
    });
    expect(Object.keys(record.files).sort()).toEqual(FILES);
    for (const file of FILES) {
      expect(record.files[file]).toBe(sha256(fs.readFileSync(path.join(h.dir, file), "utf8")));
    }
    expect(fs.readFileSync(path.join(h.dir, "brain.mjs"))).toEqual(fs.readFileSync(bundlePath));
    const mcp = JSON.parse(fs.readFileSync(path.join(h.dir, "mcp_config.json"), "utf8")) as {
      mcpServers: Record<string, unknown>;
    };
    expect(mcp.mcpServers).toEqual({
      "project-brain": {
        command: process.execPath,
        args: ["${PLUGIN_ROOT}/brain.mjs", "mcp"],
        env: { PROJECT_BRAIN_HOST: "antigravity" },
      },
    });
    // The staged copy is gone, and no Antigravity config file was written.
    expect(fs.readdirSync(path.join(h.home, ".gemini", "config"))).toEqual(["plugins"]);
    const staged = h.fake.calls.find((c) => c[2] === "install")?.[3] ?? "";
    expect(staged).not.toBe("");
    expect(fs.existsSync(path.dirname(staged))).toBe(false);
    expect(h.text()).toContain(INSTRUCTIONS_SNIPPET);
  });

  it("tries again when Windows reports the folder busy", async () => {
    if (!windows) return;
    const h = harness({}, { failFirst: 1 });
    // The default wait is two seconds; one retry keeps the test inside its budget.
    expect(await h.run("install", "--yes"), h.text()).toBe(0);
    expect(h.fake.commands()).toEqual(["plugin install", "plugin install"]);
    expect(inspectPluginFolder(h.dir, "antigravity").state).toBe("installed");
  });

  it("reinstalls over its own unchanged install", async () => {
    if (!windows) return;
    const h = harness();
    await h.run("install", "--yes");
    expect(await h.run("install", "--yes"), h.text()).toBe(0);
    expect(h.text()).toMatch(/Replaces the installed version/);
    expect(listing(h.dir)).toHaveLength(6);
  });

  it("says when agy cannot be found, and writes nothing", async () => {
    if (!windows) return;
    const h = harness({}, { found: false });
    expect(await h.run("install", "--yes")).toBe(1);
    expect(h.text()).toMatch(/agy command was not found/);
    expect(fs.existsSync(h.dir)).toBe(false);
  });

  it("takes nothing from the current folder when the bundle has no plugin beside it", async () => {
    const cwd = tmpDir("pb-ag-fake-checkout-");
    fs.cpSync(path.join(repoRoot, "plugin"), path.join(cwd, "plugin"), { recursive: true });
    const lone = path.join(tmpDir("pb-ag-lone-"), "brain.mjs");
    fs.writeFileSync(lone, "x");
    const h = harness({ cwd, bundlePath: lone });
    expect(await h.run("install", "--yes")).toBe(1);
    expect(h.text()).toMatch(/pnpm build|checkout/);
    expect(h.fake.calls).toEqual([]);
    expect(fs.readdirSync(h.home)).toEqual([]);
  });

  it.each([
    ["an unmarked folder", { "notes.txt": "mine" }],
    ["an empty unmarked folder", {}],
    ["a foreign install record", { "install.json": '{"product":"other"}' }],
    [
      "an OpenCode install record",
      {
        "install.json":
          '{"product":"project-brain","host":"opencode","version":"0.1.0","node":"x","files":{}}',
      },
    ],
  ])("refuses %s and leaves it alone", async (_name, files) => {
    const h = harness();
    fs.mkdirSync(h.dir, { recursive: true });
    for (const [name, body] of Object.entries(files)) {
      fs.writeFileSync(path.join(h.dir, name), body);
    }
    for (const command of ["install", "uninstall"]) {
      expect(await h.run(command, "--yes")).toBe(1);
    }
    expect(h.text()).toMatch(/Refus/);
    expect(h.fake.commands()).toEqual([]);
    expect(listing(h.dir)).toEqual(Object.keys(files).sort());
  });

  it("refuses to replace or remove a folder holding files it did not install", async () => {
    if (!windows) return;
    const h = harness();
    await h.run("install", "--yes");
    fs.writeFileSync(path.join(h.dir, "notes.txt"), "mine");
    for (const command of ["install", "uninstall"]) {
      expect(await h.run(command, "--yes")).toBe(1);
    }
    expect(h.text()).toMatch(/notes\.txt/);
    expect(h.fake.commands()).toEqual(["plugin install"]);
    expect(fs.readFileSync(path.join(h.dir, "notes.txt"), "utf8")).toBe("mine");
  });

  it("refuses to remove a changed file", async () => {
    if (!windows) return;
    const h = harness();
    await h.run("install", "--yes");
    fs.appendFileSync(path.join(h.dir, "plugin.json"), " ");
    expect(await h.run("uninstall", "--yes")).toBe(1);
    expect(h.text()).toMatch(/plugin\.json/);
    expect(fs.existsSync(path.join(h.dir, "plugin.json"))).toBe(true);
  });

  it("uninstalls through agy, removing only what it installed", async () => {
    if (!windows) return;
    const h = harness();
    await h.run("install", "--yes");
    // Another plugin beside ours stays.
    const other = path.join(path.dirname(h.dir), "other-plugin");
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, "plugin.json"), "{}");
    expect(await h.run("uninstall"), h.text()).toBe(0);
    expect(h.text()).toMatch(/Nothing was removed/);
    expect(h.text()).toContain("Files to remove: brain.mjs");
    expect(fs.existsSync(h.dir)).toBe(true);
    expect(await h.run("uninstall", "--yes"), h.text()).toBe(0);
    expect(h.fake.commands()).toEqual(["plugin install", "plugin uninstall project-brain"]);
    expect(fs.existsSync(h.dir)).toBe(false);
    expect(fs.readdirSync(other)).toEqual(["plugin.json"]);
    expect(await h.run("uninstall", "--yes")).toBe(0);
    expect(h.text()).toMatch(/Nothing to remove/);
  });

  it("tells the user about an older mcp_config.json entry, without changing that file", async () => {
    if (!windows) return;
    const h = harness();
    const file = path.join(h.home, ".gemini", "config", "mcp_config.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const body =
      '{\n  "mcpServers": {\n    "project-brain": { "command": "node", "args": ["C:/old/brain.mjs", "mcp"] },\n    "other": { "serverUrl": "https://x", "headers": { "Authorization": "Bearer SECRET-VALUE" } }\n  }\n}\n';
    fs.writeFileSync(file, body);
    expect(await h.run("install", "--yes"), h.text()).toBe(0);
    expect(h.text()).toMatch(/older install/);
    expect(h.text()).not.toContain("SECRET-VALUE");
    expect(await h.run("uninstall", "--yes"), h.text()).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(body);
  });

  it("carries three context-only hooks of its own, and never touches Antigravity's shared hooks file", async () => {
    if (!windows) return;
    const h = harness();
    // Another tool's entry in the shared file, made up.
    const shared = path.join(h.home, ".gemini", "config", "hooks.json");
    fs.mkdirSync(path.dirname(shared), { recursive: true });
    const other = '{"other-tool":{"enabled":true,"Stop":[{"type":"command","command":"x"}]}}';
    fs.writeFileSync(shared, other);
    expect(await h.run("install"), h.text()).toBe(0);
    expect(h.text()).toContain("Its hooks (hooks.json, context only)");
    expect(await h.run("install", "--yes"), h.text()).toBe(0);
    expect(fs.readFileSync(shared, "utf8")).toBe(other);
    const hooks = JSON.parse(fs.readFileSync(path.join(h.dir, "hooks.json"), "utf8")) as Record<
      string,
      Record<string, unknown>
    >;
    const group = hooks["project-brain"] ?? {};
    // No pre-tool hook, no stop hook: nothing here answers a decision.
    expect(Object.keys(group).sort()).toEqual([
      "PostToolUse",
      "PreInvocation",
      "SessionStart",
      "enabled",
    ]);
    const commands = JSON.stringify(group).match(/"command":"((?:[^"\\]|\\.)*)"/g) ?? [];
    expect(commands).toHaveLength(3);
    const brain = path.join(h.dir, "brain.mjs").replaceAll("\\", "/");
    for (const command of commands) {
      // The recorded Node and the plugin's copy of brain.mjs, both absolute, and the host.
      expect(command).toContain(
        `\\"${process.execPath.replaceAll("\\", "/")}\\" \\"${brain}\\" hook `,
      );
      expect(command).toMatch(/ --host antigravity"$/);
    }
    // Uninstall removes only what is recorded, hooks.json included, and the shared file stays.
    expect(await h.run("uninstall", "--yes"), h.text()).toBe(0);
    expect(fs.existsSync(h.dir)).toBe(false);
    expect(fs.readFileSync(shared, "utf8")).toBe(other);
  });

  it("takes no --config or --store", async () => {
    const h = harness();
    expect(await h.run("install", "--store", h.home, "--yes")).toBe(2);
    expect(await h.run("install", "--config", "x.json", "--yes")).toBe(2);
    expect(h.fake.calls).toEqual([]);
  });

  it("plans read-only", () => {
    const home = tmpDir("pb-ag-plan-");
    const plan = planAntigravityInstall({ home, bundlePath, nodePath: process.execPath });
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.dir).toBe(antigravityPluginDir(home));
      expect(plan.files.get("mcp_config.json")).toBe(antigravityMcpConfig(process.execPath));
    }
    expect(planAntigravityUninstall(home).state).toBe("absent");
    expect(fs.readdirSync(home)).toEqual([]);
  });
});
