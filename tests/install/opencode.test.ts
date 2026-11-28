import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../../src/cli/main.js";
import { VERSION } from "../../src/config/limits.js";
import {
  applyOpencodeInstall,
  applyOpencodeUninstall,
  inspectOpencodePlugin,
  opencodePluginDir,
  planOpencodeInstall,
  planOpencodeUninstall,
} from "../../src/install/plugin.js";
import { sha256 } from "../../src/safety/hash.js";
import { cleanup, repoRoot, tmpDir } from "../helpers.js";

afterEach(cleanup);

const bundlePath = path.join(repoRoot, "plugin", "server", "brain.mjs");
const FILES = ["brain.mjs", "index.js", "package.json", "skills/project-brain/SKILL.md"];

function harness(overrides: Partial<CliIo> = {}) {
  const home = tmpDir("pb-oc-home-");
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
    cwd: tmpDir("pb-oc-cwd-"),
    moduleDir: path.dirname(bundlePath),
    bundlePath,
    home,
    appData: path.join(home, "AppData", "Roaming"),
    ...overrides,
  };
  const dir = path.join(home, ".config", "opencode", "plugins", "project-brain");
  const run = (...args: string[]) => runCli([...args, "--host", "opencode"], io);
  const text = () => [...out, ...err].join("\n");
  return { io, home, dir, run, text, out, err };
}

const listing = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).replaceAll("\\", "/"))
    .sort();

describe("brain install --host opencode", () => {
  it("shows the plan and writes nothing without --yes", async () => {
    const h = harness();
    expect(await h.run("install")).toBe(0);
    expect(h.text()).toContain(h.dir);
    expect(h.text()).toMatch(/Nothing was written/);
    expect(fs.readdirSync(h.home)).toEqual([]);
  });

  it("copies the built plugin and brain.mjs from the running bundle, with hashes", async () => {
    const h = harness({ nodePath: process.execPath });
    expect(await h.run("install", "--yes"), h.text()).toBe(0);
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
      host: "opencode",
      version: VERSION,
      node: process.execPath,
    });
    expect(Object.keys(record.files).sort()).toEqual(FILES);
    for (const file of FILES) {
      expect(record.files[file]).toBe(sha256(fs.readFileSync(path.join(h.dir, file), "utf8")));
    }
    expect(fs.readFileSync(path.join(h.dir, "brain.mjs"))).toEqual(fs.readFileSync(bundlePath));
    // Nothing else appears in OpenCode's folder, and no config file is written.
    expect(fs.readdirSync(path.join(h.home, ".config", "opencode"))).toEqual(["plugins"]);
  });

  it("honours XDG_CONFIG_HOME", async () => {
    const xdg = tmpDir("pb-oc-xdg-");
    const h = harness({ env: { XDG_CONFIG_HOME: xdg } });
    expect(await h.run("install", "--yes"), h.text()).toBe(0);
    expect(opencodePluginDir(h.home, h.io.env)).toBe(
      path.join(xdg, "opencode", "plugins", "project-brain"),
    );
    expect(fs.existsSync(path.join(xdg, "opencode", "plugins", "project-brain", "index.js"))).toBe(
      true,
    );
    expect(fs.readdirSync(h.home)).toEqual([]);
  });

  it("takes nothing from the current folder when the bundle has no plugin beside it", async () => {
    const cwd = tmpDir("pb-oc-fake-checkout-");
    // A checkout-shaped current folder must not be used.
    fs.cpSync(path.join(repoRoot, "plugin"), path.join(cwd, "plugin"), { recursive: true });
    const lone = path.join(tmpDir("pb-oc-lone-"), "brain.mjs");
    fs.writeFileSync(lone, "x");
    const h = harness({ cwd, bundlePath: lone });
    expect(await h.run("install", "--yes")).toBe(1);
    expect(h.text()).toMatch(/pnpm build|checkout/);
    expect(fs.readdirSync(h.home)).toEqual([]);
  });

  it("reinstalls over its own unchanged install", async () => {
    const h = harness();
    await h.run("install", "--yes");
    expect(await h.run("install", "--yes"), h.text()).toBe(0);
    expect(listing(h.dir)).toHaveLength(5);
  });

  it.each([
    ["an unmarked folder", { "notes.txt": "mine" }],
    ["an empty unmarked folder", {}],
    ["the old broken install", { "brain.json": '{"bundle":"x","version":"0.1.0"}' }],
    ["a foreign install record", { "install.json": '{"product":"other"}' }],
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
    expect(listing(h.dir)).toEqual(Object.keys(files).sort());
  });

  it("refuses a link or junction in place of the plugin folder", async () => {
    const h = harness();
    await h.run("install", "--yes");
    const moved = path.join(tmpDir("pb-oc-elsewhere-"), "project-brain");
    fs.cpSync(h.dir, moved, { recursive: true });
    fs.rmSync(h.dir, { recursive: true });
    fs.symlinkSync(moved, h.dir, "junction");
    for (const command of ["install", "uninstall"]) {
      expect(await h.run(command, "--yes")).toBe(1);
    }
    expect(h.text()).toMatch(/link/);
    expect(listing(moved)).toHaveLength(5);
  });

  it.each([
    ["a changed file", "index.js"],
    ["an unknown file", "extra.ts"],
  ])("stops a reinstall over %s and names it", async (_name, file) => {
    const h = harness();
    await h.run("install", "--yes");
    fs.writeFileSync(path.join(h.dir, file), "// mine");
    expect(await h.run("install", "--yes")).toBe(1);
    expect(h.text()).toContain(file);
    expect(fs.readFileSync(path.join(h.dir, file), "utf8")).toBe("// mine");
  });

  it("restores the old install when the swap fails midway", () => {
    const home = tmpDir("pb-oc-home-");
    const request = { home, env: {}, bundlePath, nodePath: process.execPath };
    const first = planOpencodeInstall(request);
    if (!first.ok) throw new Error(first.reason);
    applyOpencodeInstall(first);
    const second = planOpencodeInstall(request);
    if (!second.ok) throw new Error(second.reason);
    let renames = 0;
    expect(() => {
      applyOpencodeInstall(second, {
        rename: (from, to) => {
          renames += 1;
          // 1: old folder aside. 2: staged folder into place, which fails.
          if (renames === 2) throw Object.assign(new Error("EACCES"), { code: "EXDEV" });
          fs.renameSync(from, to);
        },
      });
    }).toThrow(/EACCES/);
    expect(inspectOpencodePlugin(home, {}).state).toBe("installed");
    expect(fs.readdirSync(path.join(home, ".config", "opencode"))).toEqual(["plugins"]);
    expect(fs.readdirSync(path.join(home, ".config", "opencode", "plugins"))).toEqual([
      "project-brain",
    ]);
  });
});

describe("a half-finished install or uninstall names what is left", () => {
  const request = (home: string) => ({ home, env: {}, bundlePath, nodePath: process.execPath });

  it("names the folder the old install is in when it cannot be put back", () => {
    const home = tmpDir("pb-oc-home-");
    const first = planOpencodeInstall(request(home));
    if (!first.ok) throw new Error(first.reason);
    applyOpencodeInstall(first);
    let renames = 0;
    let aside = "";
    expect(() => {
      applyOpencodeInstall(first, {
        rename: (from, to) => {
          renames += 1;
          // 1 moves the old folder aside; the new one cannot go in, nor the old one back.
          if (renames === 1) {
            aside = to;
            fs.renameSync(from, to);
          } else throw Object.assign(new Error("no space"), { code: "ENOSPC" });
        },
      });
    }).toThrow(/old install.*-old/s);
    expect(listing(aside)).toHaveLength(5);
    try {
      applyOpencodeInstall(first, { rename: () => undefined });
    } catch {
      // Only the message above matters.
    }
  });

  it("names the plugin folder when files cannot be removed", () => {
    const home = tmpDir("pb-oc-home-");
    const first = planOpencodeInstall(request(home));
    if (!first.ok) throw new Error(first.reason);
    applyOpencodeInstall(first);
    const plan = planOpencodeUninstall(home, {});
    if (plan.state !== "ready") throw new Error(plan.state);
    expect(() => {
      applyOpencodeUninstall(plan, {
        remove: () => {
          throw new Error("EBUSY");
        },
      });
    }).toThrow(plan.dir);
  });
});

describe("brain uninstall --host opencode", () => {
  it("needs --yes, then removes what it installed", async () => {
    const h = harness();
    await h.run("install", "--yes");
    expect(await h.run("uninstall")).toBe(0);
    expect(h.text()).toMatch(/Nothing was removed/);
    expect(listing(h.dir)).toHaveLength(5);
    expect(await h.run("uninstall", "--yes"), h.text()).toBe(0);
    expect(fs.existsSync(h.dir)).toBe(false);
  });

  it("keeps files it did not install, and says so", async () => {
    const h = harness();
    await h.run("install", "--yes");
    fs.writeFileSync(path.join(h.dir, "notes.txt"), "mine");
    expect(await h.run("uninstall", "--yes"), h.text()).toBe(0);
    expect(listing(h.dir)).toEqual(["notes.txt"]);
    expect(h.text()).toContain("notes.txt");
  });

  it("refuses when an installed file was changed", async () => {
    const h = harness();
    await h.run("install", "--yes");
    fs.writeFileSync(path.join(h.dir, "index.js"), "// mine");
    expect(await h.run("uninstall", "--yes")).toBe(1);
    expect(listing(h.dir)).toHaveLength(5);
  });

  it("never follows a path in the record that leaves the folder", async () => {
    const h = harness();
    await h.run("install", "--yes");
    const outside = path.join(h.home, "keep.txt");
    fs.writeFileSync(outside, "keep");
    const file = path.join(h.dir, "install.json");
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as { files: Record<string, string> };
    record.files["../../../../keep.txt"] = sha256("keep");
    fs.writeFileSync(file, JSON.stringify(record));
    expect(await h.run("uninstall", "--yes")).toBe(1);
    expect(fs.existsSync(outside)).toBe(true);
  });

  it("says there is nothing to remove when nothing is installed", async () => {
    const h = harness();
    expect(await h.run("uninstall", "--yes")).toBe(0);
    expect(h.text()).toMatch(/Nothing to remove/);
  });
});

describe("brain doctor on an OpenCode install", () => {
  it("reports a changed file as a problem", async () => {
    const h = harness();
    await h.run("install", "--yes");
    await runCli(["doctor"], h.io);
    expect(h.text()).toMatch(/opencode \(level [AB]\): plugin [^\n]*installed at/);
    expect(h.text()).toMatch(/live check/);
    fs.writeFileSync(path.join(h.dir, "index.js"), "// changed");
    h.out.length = 0;
    await runCli(["doctor"], h.io);
    expect(h.out.join("\n")).toMatch(/index\.js/);
  });
});

describe("brain doctor on a stale OpenCode copy", () => {
  /** Install, then rewrite one installed file and its record, as an older build would have. */
  async function older(edit: (record: { schema?: number }, dir: string) => void) {
    const h = harness();
    await h.run("install", "--yes");
    const file = path.join(h.dir, "install.json");
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as {
      schema?: number;
      files: Record<string, string>;
    };
    edit(record, h.dir);
    record.files["brain.mjs"] = sha256(fs.readFileSync(path.join(h.dir, "brain.mjs"), "utf8"));
    fs.writeFileSync(file, JSON.stringify(record));
    h.out.length = 0;
    const io = { ...h.io, env: { PROJECT_BRAIN_HOME: path.join(h.home, "store") } };
    // A store at this build's schema.
    await runCli(["seed", path.join(repoRoot, "tests/fixtures/opencode/empty-seed.json")], io);
    h.out.length = 0;
    const code = await runCli(["doctor"], io);
    return { code, text: h.out.join("\n") };
  }

  it("is quiet about a copy that matches the running bundle", async () => {
    const { text } = await older(() => undefined);
    expect(text).not.toMatch(/Install it again/);
  });

  it("says to install again when the installed brain.mjs is not the running one", async () => {
    const { code, text } = await older((_record, dir) => {
      fs.appendFileSync(path.join(dir, "brain.mjs"), "// older\n");
    });
    expect(code).toBe(1);
    expect(text).toMatch(/not the brain\.mjs you are running[^\n]*Install it again/);
    expect(text).toContain("brain install --host opencode --yes");
  });

  it("says the installed copy cannot read a newer store", async () => {
    const { code, text } = await older((record) => {
      record.schema = (record.schema ?? 0) - 1;
    });
    expect(code).toBe(1);
    expect(text).toMatch(/cannot read the store[^\n]*Install it again/);
  });
});
