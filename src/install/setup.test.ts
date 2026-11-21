import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  readStoreRecord,
  resolveStorePath,
  storeRecordFile,
  storeRecordText,
} from "../config/store-path.js";
import { createClaudeCodeAdapter } from "../plugins/claude-code/hooks.js";
import { DATA_LABEL, storeChangedNotice } from "../render/pack-text.js";
import { createBrainService, initStore, probeStore } from "../service/brain-service.js";
import { claudeCodeReceiptFile } from "./claude-code.js";
import { runDoctor } from "./doctor.js";
import {
  applyPlan,
  configText,
  runSetup,
  setupPaths,
  validateStorePath,
  type SetupOptions,
  type SetupPaths,
  type SetupUi,
} from "./setup.js";
import { hasShimShape, removeShim, shimFiles, shimState, writeShim } from "./shim.js";

const dirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-setup-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const NODE = "C:\\Program Files\\nodejs\\node.exe";
const BUNDLE = "D:\\APPDEV\\Agents\\pwm-system\\plugin\\server\\brain.mjs";
const NOW = new Date("2026-11-21T10:15:00.000Z");

interface World {
  readonly root: string;
  readonly home: string;
  readonly appData: string;
  readonly localAppData: string;
  readonly configFile: string;
  readonly vault: string;
  readonly vaults: string;
  readonly paths: SetupPaths;
}

/** A fake PC inside one temp folder: home, AppData, a fake vault and the config file. */
function world(): World {
  const root = tmp();
  const home = path.join(root, "home");
  const appData = path.join(home, "AppData", "Roaming");
  const localAppData = path.join(home, "AppData", "Local");
  const vault = path.join(root, "vault");
  const vaults = path.join(root, "vaults");
  for (const d of [appData, localAppData, vault, vaults]) fs.mkdirSync(d, { recursive: true });
  const configFile = path.join(home, ".config", "project-brain", "config.json");
  const paths = setupPaths({
    home,
    appData,
    localAppData,
    env: {},
    moduleDir: root,
    vaultRoots: [vault, vaults],
  });
  return { root, home, appData, localAppData, configFile, vault, vaults, paths };
}

/** A fake Project Brain source checkout with a dev store holding seeded knowledge. */
function fakeRepo(parent: string): { readonly repo: string; readonly devStore: string } {
  const repo = path.join(parent, "pb-checkout");
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "project-brain" }));
  fs.writeFileSync(path.join(repo, "src", "index.ts"), "");
  const devStore = path.join(repo, ".project-brain");
  const service = createBrainService({ env: {}, storeFlag: devStore, home: parent });
  service.saveProject({
    id: "shop",
    name: "Shop",
    root: parent,
    aliases: [],
    domains: [],
    purpose: "",
    visibility: "shared-on-request",
  });
  const seed: unknown = JSON.parse(
    fs.readFileSync(
      path.resolve(import.meta.dirname, "../../tests/fixtures/benchmark/seed.json"),
      "utf8",
    ),
  );
  service.seed(seed);
  return { repo, devStore };
}

function refused(raw: string, paths: SetupPaths): string {
  const check = validateStorePath(raw, paths);
  if (check.ok) throw new Error(`expected ${raw} to be refused`);
  return check.reason;
}

describe("validateStorePath (D.3)", () => {
  it("refuses the vault folders, whatever the case or drive-letter spelling", () => {
    const w = world();
    expect(refused(path.join(w.vault, "pb"), w.paths)).toMatch(/synced to the VPS/);
    expect(refused(path.join(w.vaults, "deep", "pb"), w.paths)).toMatch(/synced to the VPS/);
    expect(refused(w.vault.toUpperCase(), w.paths)).toMatch(/synced to the VPS/);
    const lowerDrive = w.vault.charAt(0).toLowerCase() + w.vault.slice(1);
    expect(refused(`${lowerDrive}\\PB`, w.paths)).toMatch(/synced to the VPS/);
    // A sibling whose name only starts the same is not inside.
    expect(validateStorePath(`${w.vaults}-old\\pb`, w.paths).ok).toBe(true);
    // The real vault constants, by string alone.
    const real = setupPaths({ ...w, env: {}, moduleDir: w.root });
    expect(refused("d:\\appdev\\VAULT\\pb", real)).toMatch(/D:\\APPDEV\\vault, which is synced/);
    expect(refused("D:\\APPDEV\\vaults\\x\\y", real)).toMatch(/synced to the VPS/);
  });

  it("refuses a junction that leads into the vault", () => {
    const w = world();
    const link = path.join(w.root, "innocent");
    fs.symlinkSync(w.vault, link, "junction");
    expect(refused(path.join(link, "pb"), w.paths)).toMatch(/synced to the VPS/);
    expect(refused(link, w.paths)).toMatch(/synced to the VPS/);
  });

  it("refuses network, device, relative and unexpanded paths", () => {
    const w = world();
    expect(refused("\\\\server\\share\\pb", w.paths)).toMatch(/network path/);
    expect(refused("\\\\?\\C:\\pb", w.paths)).toMatch(/device path/);
    expect(refused("\\\\.\\C:\\pb", w.paths)).toMatch(/device path/);
    expect(refused("C:pb", w.paths)).toMatch(/relative to that drive/);
    expect(refused("\\pb", w.paths)).toMatch(/not a full path/);
    expect(refused("pb", w.paths)).toMatch(/not a full path/);
    expect(refused("~\\pb", w.paths)).toMatch(/Type the full path/);
    expect(refused("%USERPROFILE%\\pb", w.paths)).toMatch(/Type the full path/);
    expect(refused("$HOME\\pb", w.paths)).toMatch(/Type the full path/);
  });

  it("refuses reserved names, bad characters, trailing dots, long paths and drive roots", () => {
    const w = world();
    expect(refused(path.join(w.root, "CON"), w.paths)).toMatch(/reserves for a device/);
    expect(refused(path.join(w.root, "nul.txt", "pb"), w.paths)).toMatch(/reserves for a device/);
    expect(refused(path.join(w.root, "com3"), w.paths)).toMatch(/reserves for a device/);
    expect(refused(path.join(w.root, "pb."), w.paths)).toMatch(/ends in a dot/);
    expect(refused(path.join(w.root, "pb ", "x"), w.paths)).toMatch(/ends in a dot or a space/);
    expect(refused(path.join(w.root, "a|b"), w.paths)).toMatch(/contains one of/);
    expect(refused(path.join(w.root, `a${String.fromCharCode(7)}b`), w.paths)).toMatch(
      /control character/,
    );
    expect(refused(path.join(w.root, "x".repeat(200)), w.paths)).toMatch(/at most 200/);
    expect(refused("C:\\", w.paths)).toMatch(/drive root/);
  });

  it("refuses a host's plugin folders, a source checkout, the temp folder and Windows folders", () => {
    const w = world();
    const cache = path.join(w.home, ".claude", "plugins", "cache", "project-brain", "pb");
    expect(refused(cache, w.paths)).toMatch(/owns for its plugins/);

    const { repo } = fakeRepo(w.root);
    // Any checkout, found from the folder itself.
    expect(refused(path.join(repo, "data"), w.paths)).toMatch(/source checkout/);
    // The running checkout, with its dev store.
    const running = setupPaths({ ...w, env: {}, moduleDir: path.join(repo, "src") });
    expect(refused(path.join(repo, ".project-brain"), running)).toMatch(/source checkout/);

    const temp = path.join(w.root, "Temp");
    const withEnv = setupPaths({
      ...w,
      env: { TEMP: temp, WINDIR: path.join(w.root, "Windows") },
      moduleDir: w.root,
      vaultRoots: [],
    });
    expect(refused(path.join(temp, "pb"), withEnv)).toMatch(/temporary folder/);
    expect(refused(path.join(w.localAppData, "Temp", "pb"), withEnv)).toMatch(/temporary folder/);
    expect(refused(path.join(w.root, "windows", "pb"), withEnv)).toMatch(/belongs to Windows/);
  });

  it("refuses an existing file, a foreign non-empty folder and a newer store", () => {
    const w = world();
    const file = path.join(w.root, "a-file");
    fs.writeFileSync(file, "x");
    expect(refused(file, w.paths)).toMatch(/is a file/);

    const foreign = path.join(w.root, "foreign");
    fs.mkdirSync(foreign);
    fs.writeFileSync(path.join(foreign, "notes.txt"), "mine");
    expect(refused(foreign, w.paths)).toMatch(/not empty and not a Project Brain store/);

    const fake = path.join(w.root, "fake-db");
    fs.mkdirSync(fake);
    fs.writeFileSync(path.join(fake, "brain.db"), "not sqlite at all");
    expect(refused(fake, w.paths)).toMatch(/not a Project Brain store/);

    const newer = path.join(w.root, "newer");
    initStore(newer);
    const db = new DatabaseSync(path.join(newer, "brain.db"));
    db.exec("PRAGMA user_version = 99");
    db.close();
    expect(refused(newer, w.paths)).toMatch(/newer Project Brain/);
  });

  it("accepts a new folder, an empty one, an existing store, the default and a quoted path", () => {
    const w = world();
    const fresh = path.join(w.root, "new", "pb");
    expect(validateStorePath(fresh, w.paths)).toMatchObject({
      ok: true,
      probe: { kind: "missing" },
    });
    const empty = path.join(w.root, "empty");
    fs.mkdirSync(empty);
    expect(validateStorePath(empty, w.paths)).toMatchObject({
      ok: true,
      probe: { kind: "empty-folder" },
    });
    const store = path.join(w.root, "store");
    initStore(store);
    expect(validateStorePath(`"${store}\\"`, w.paths)).toMatchObject({
      ok: true,
      dir: store,
      probe: { kind: "store", entries: 0 },
    });
    expect(validateStorePath("  ", w.paths)).toMatchObject({
      ok: true,
      dir: path.join(w.home, ".project-brain"),
    });
  });

  it("warns, without refusing, inside another git working tree", () => {
    const w = world();
    fs.mkdirSync(path.join(w.root, "other", ".git"), { recursive: true });
    const check = validateStorePath(path.join(w.root, "other", "pb"), w.paths);
    expect(check.ok && check.warnings.join(" ")).toMatch(/make sure it is ignored/);
  });
});

interface Seen {
  readonly out: string[];
  readonly err: string[];
  readonly asked: string[];
}

function stubUi(
  interactive: boolean,
  answers: string[] = [],
  confirmWith = false,
): { ui: SetupUi; seen: Seen } {
  const seen: Seen = { out: [], err: [], asked: [] };
  return {
    seen,
    ui: {
      out: (t) => seen.out.push(t),
      err: (t) => seen.err.push(t),
      ask: (q) => {
        seen.asked.push(q);
        return Promise.resolve(answers.shift() ?? "");
      },
      confirm: (q) => {
        seen.asked.push(q);
        return Promise.resolve(confirmWith);
      },
      interactive,
    },
  };
}

function options(w: World, over: Partial<SetupOptions> = {}): SetupOptions {
  return {
    store: undefined,
    yes: false,
    backupDev: false,
    removeShim: false,
    home: w.home,
    appData: w.appData,
    localAppData: w.localAppData,
    env: {},
    moduleDir: w.root,
    bundlePath: BUNDLE,
    nodePath: NODE,
    configFile: w.configFile,
    now: () => NOW,
    vaultRoots: [w.vault, w.vaults],
    ...over,
  };
}

/**
 * Every file under `dir` with its size and modification time, to prove nothing was written.
 * SQLite's shared-memory index (`-shm`) is listed without its time: a read-only look at a store
 * maps it, which touches its time but writes no data.
 */
function snapshot(dir: string): string {
  const rows: string[] = [];
  const walk = (d: string) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      const s = fs.statSync(p);
      if (s.isDirectory()) {
        rows.push(`${p}/`);
        walk(p);
      } else if (name.endsWith("-shm")) rows.push(p);
      else rows.push(`${p} ${String(s.size)} ${String(s.mtimeMs)}`);
    }
  };
  walk(dir);
  return rows.join("\n");
}

function storeIn(dir: string): boolean {
  return probeStore(dir).kind === "store";
}

function configuredDir(w: World): string | null {
  if (!fs.existsSync(w.configFile)) return null;
  return (JSON.parse(fs.readFileSync(w.configFile, "utf8")) as { storeDir: string }).storeDir;
}

type Mode = "terminal" | "yes" | "plan";

interface Row {
  readonly situation: string;
  readonly mode: Mode;
  /** Prepare the world; returns the --store value to pass (undefined: none). */
  readonly given: (w: World) => { store: string | undefined; answers?: string[] };
  readonly code: number;
  /** "nothing": the whole world is byte-for-byte unchanged. Otherwise a check of what changed. */
  readonly then: "nothing" | ((w: World, seen: Seen) => void);
  readonly says?: RegExp;
}

const target = (w: World) => path.join(w.root, "chosen");
const other = (w: World) => path.join(w.root, "old-store");
/** What an earlier setup left: the config file and the record of the store it confirmed. */
function configure(w: World, dir: string): void {
  fs.mkdirSync(path.dirname(w.configFile), { recursive: true });
  fs.writeFileSync(w.configFile, configText(dir, new Date("2026-01-01T00:00:00.000Z")));
  fs.writeFileSync(
    storeRecordFile(w.configFile),
    storeRecordText(dir, new Date("2026-01-01T00:00:00.000Z")),
  );
}

const ROWS: readonly Row[] = [
  // No config, a new target.
  {
    situation: "fresh",
    mode: "terminal",
    given: (w) => ({ store: target(w) }),
    code: 0,
    then: (w) => {
      expect(storeIn(target(w))).toBe(true);
      expect(configuredDir(w)).toBe(target(w));
    },
  },
  {
    situation: "fresh",
    mode: "yes",
    given: (w) => ({ store: target(w) }),
    code: 0,
    then: (w) => {
      expect(storeIn(target(w))).toBe(true);
      expect(configuredDir(w)).toBe(target(w));
      expect(fs.existsSync(path.join(w.appData, "npm"))).toBe(false);
    },
  },
  {
    situation: "fresh",
    mode: "plan",
    given: (w) => ({ store: target(w) }),
    code: 0,
    then: "nothing",
    says: /Nothing was written[\s\S]*No interactive terminal/,
  },
  // The config already names this store, and it is there.
  ...(["terminal", "yes", "plan"] as const).map((mode): Row => ({
    situation: "already",
    mode,
    given: (w) => {
      initStore(target(w));
      configure(w, target(w));
      return { store: undefined };
    },
    code: 0,
    then: "nothing",
    says: /Already set up: store at .*chosen \(0 entries\)/,
  })),
  // The config names a different store.
  {
    situation: "change",
    mode: "terminal",
    given: (w) => {
      initStore(other(w));
      configure(w, other(w));
      return { store: target(w) };
    },
    code: 0,
    then: (w, seen) => {
      expect(configuredDir(w)).toBe(target(w));
      expect(storeIn(other(w))).toBe(true);
      expect(seen.out.join("\n")).toMatch(/old store is kept untouched/);
    },
  },
  {
    situation: "change",
    mode: "yes",
    given: (w) => {
      initStore(other(w));
      configure(w, other(w));
      return { store: target(w) };
    },
    code: 1,
    then: "nothing",
    says: /Changing the store needs the owner at a terminal/,
  },
  {
    situation: "change",
    mode: "plan",
    given: (w) => {
      initStore(other(w));
      configure(w, other(w));
      return { store: target(w) };
    },
    code: 0,
    then: "nothing",
    says: /Changing the store needs the owner at a terminal/,
  },
  // No config, and the target already holds a store.
  {
    situation: "fresh-existing",
    mode: "terminal",
    given: (w) => {
      initStore(target(w));
      return { store: target(w) };
    },
    code: 0,
    then: (w, seen) => {
      expect(configuredDir(w)).toBe(target(w));
      expect(seen.out.join("\n")).toMatch(/Use the existing store at/);
    },
  },
  {
    situation: "fresh-existing",
    mode: "yes",
    given: (w) => {
      initStore(target(w));
      return { store: target(w) };
    },
    code: 1,
    then: "nothing",
    says: /Using an existing store needs the owner at a terminal/,
  },
  {
    situation: "fresh-existing",
    mode: "plan",
    given: (w) => {
      initStore(target(w));
      return { store: target(w) };
    },
    code: 0,
    then: "nothing",
    says: /Use the existing store at/,
  },
  // The configured store is missing on disk.
  {
    situation: "recreate",
    mode: "terminal",
    given: (w) => {
      configure(w, target(w));
      // Enter: create it again at the same path.
      return { store: undefined, answers: [""] };
    },
    code: 0,
    then: (w, seen) => {
      expect(storeIn(target(w))).toBe(true);
      expect(seen.out.join("\n")).toMatch(/configured store at .* is missing/);
      expect(configuredDir(w)).toBe(target(w));
    },
  },
  {
    situation: "recreate",
    mode: "yes",
    given: (w) => {
      configure(w, target(w));
      return { store: undefined };
    },
    code: 1,
    then: "nothing",
    says: /Creating it again needs the owner at a terminal/,
  },
  {
    situation: "recreate",
    mode: "plan",
    given: (w) => {
      configure(w, target(w));
      return { store: undefined };
    },
    code: 0,
    then: "nothing",
    says: /Create the store again at/,
  },
];

describe("brain setup (D.6)", () => {
  it.each(ROWS.map((r) => [`${r.situation} / ${r.mode}`, r] as const))("%s", async (_, row) => {
    const w = world();
    const { store, answers } = row.given(w);
    const before = snapshot(w.root);
    const { ui, seen } = stubUi(row.mode === "terminal", answers ?? [], true);
    const code = await runSetup(options(w, { store, yes: row.mode === "yes" }), ui);
    const text = [...seen.out, ...seen.err].join("\n");
    expect(code, text).toBe(row.code);
    if (row.says !== undefined) expect(text).toMatch(row.says);
    if (row.then === "nothing") expect(snapshot(w.root)).toBe(before);
    else row.then(w, seen);
  });

  it("writes the config once: a rerun leaves its bytes and mtime unchanged", async () => {
    const w = world();
    const first = stubUi(false);
    expect(await runSetup(options(w, { store: target(w), yes: true }), first.ui)).toBe(0);
    const bytes = fs.readFileSync(w.configFile);
    const mtime = fs.statSync(w.configFile).mtimeMs;
    expect(JSON.parse(bytes.toString("utf8"))).toEqual({
      version: 1,
      storeDir: target(w),
      setupAt: NOW.toISOString(),
    });
    for (const store of [target(w), undefined]) {
      const again = stubUi(false);
      expect(await runSetup(options(w, { store, yes: true }), again.ui)).toBe(0);
      expect(again.seen.out.join("\n")).toMatch(/Already set up/);
    }
    expect(fs.readFileSync(w.configFile).equals(bytes)).toBe(true);
    expect(fs.statSync(w.configFile).mtimeMs).toBe(mtime);
  });

  it("keeps unknown config fields and refuses to rewrite a newer or broken config", async () => {
    const w = world();
    initStore(other(w));
    fs.mkdirSync(path.dirname(w.configFile), { recursive: true });
    fs.writeFileSync(
      w.configFile,
      JSON.stringify({ version: 1, storeDir: other(w), futureField: [1, 2] }),
    );
    const change = stubUi(true, [], true);
    expect(await runSetup(options(w, { store: target(w) }), change.ui)).toBe(0);
    expect(JSON.parse(fs.readFileSync(w.configFile, "utf8"))).toMatchObject({
      storeDir: target(w),
      futureField: [1, 2],
    });

    for (const text of [JSON.stringify({ version: 2, storeDir: target(w) }), "{ broken"]) {
      fs.writeFileSync(w.configFile, text);
      const before = snapshot(w.root);
      const run = stubUi(true, [], true);
      expect(await runSetup(options(w, { store: target(w) }), run.ui)).toBe(1);
      expect(run.seen.err.join("\n")).toMatch(/Setup will not rewrite it/);
      expect(snapshot(w.root)).toBe(before);
    }
  });

  it("asks again after a refused path and gives up after three, writing nothing", async () => {
    const w = world();
    const before = snapshot(w.root);
    const bad = path.join(w.vault, "pb");
    const run = stubUi(true, [bad, bad, bad], true);
    expect(await runSetup(options(w), run.ui)).toBe(1);
    expect(run.seen.err.filter((e) => /synced to the VPS/.test(e))).toHaveLength(3);
    expect(run.seen.err.join("\n")).toMatch(/Three paths were refused/);
    expect(snapshot(w.root)).toBe(before);
  });

  it("writes nothing when the owner does not type yes", async () => {
    const w = world();
    const before = snapshot(w.root);
    const run = stubUi(true, [""], false);
    expect(await runSetup(options(w, { store: target(w) }), run.ui)).toBe(1);
    expect(run.seen.err.join("\n")).toMatch(/Not confirmed/);
    expect(snapshot(w.root)).toBe(before);
  });

  it("shows every write in one summary before the typed yes", async () => {
    const w = world();
    fs.mkdirSync(path.join(w.appData, "npm"));
    const run = stubUi(true, ["yes"], true);
    expect(await runSetup(options(w, { store: target(w) }), run.ui)).toBe(0);
    const text = run.seen.out.join("\n");
    expect(text).toContain("This will:");
    expect(text).toContain(`1. Create ${target(w)} and an empty store in it (brain.db, schema v`);
    expect(text).toContain(`2. Write ${w.configFile}:`);
    expect(text).toContain(`3. Record this store as the one you confirmed, in `);
    expect(text).toContain(`4. Write ${path.join(w.appData, "npm", "brain.cmd")} and`);
    expect(text).toContain("Uninstall never deletes it.");
    expect(text).toMatch(/Done\. Check it with: brain doctor$/);
    expect(run.seen.asked.at(-1)).toBe("Type yes to do all of this: ");
  });
});

describe("development store backup (4.3.2)", () => {
  it("backs up the dev store beside it; the backup opens with its counts and the new store is empty", async () => {
    const w = world();
    const { repo, devStore } = fakeRepo(w.root);
    const dev = probeStore(devStore);
    expect(dev).toMatchObject({ kind: "store" });
    const run = stubUi(false);
    const code = await runSetup(
      options(w, {
        store: target(w),
        yes: true,
        backupDev: true,
        moduleDir: path.join(repo, "src"),
      }),
      run.ui,
    );
    expect(code, run.seen.out.join("\n")).toBe(0);
    const backups = fs.readdirSync(devStore).filter((f) => f.endsWith(".manual.bak"));
    expect(backups).toHaveLength(1);
    const opened = path.join(w.root, "opened");
    fs.mkdirSync(opened);
    fs.copyFileSync(path.join(devStore, backups[0] ?? ""), path.join(opened, "brain.db"));
    const copy = probeStore(opened);
    expect(copy).toMatchObject({ kind: "store" });
    if (dev.kind !== "store" || copy.kind !== "store") throw new Error("not stores");
    expect(dev.entries).toBeGreaterThan(0);
    expect([copy.entries, copy.projects]).toEqual([dev.entries, dev.projects]);
    expect(probeStore(target(w))).toMatchObject({ kind: "store", entries: 0, projects: 0 });
  });

  it("asks about the dev store at a terminal, showing its counts", async () => {
    const w = world();
    const { repo, devStore } = fakeRepo(w.root);
    const run = stubUi(true, [""], true);
    const code = await runSetup(
      options(w, { store: target(w), moduleDir: path.join(repo, "src") }),
      run.ui,
    );
    expect(code).toBe(0);
    expect(run.seen.out.join("\n")).toMatch(
      /A development store is at .*\(\d+ entries, \d+ projects\)/,
    );
    expect(run.seen.asked[0]).toMatch(/Make a dated backup beside it/);
    // Enter skips it.
    expect(fs.readdirSync(devStore).filter((f) => f.endsWith(".manual.bak"))).toEqual([]);
  });
});

describe("the brain command (D.7)", () => {
  it("has exactly the documented bytes", () => {
    const made = shimFiles("C:\\Users\\user\\AppData\\Roaming\\npm", NODE, BUNDLE);
    if (!made.ok) throw new Error(made.reason);
    const [cmd, sh] = made.files;
    expect(cmd?.path).toBe("C:\\Users\\user\\AppData\\Roaming\\npm\\brain.cmd");
    expect(cmd?.text).toBe(
      [
        "@echo off",
        "rem project-brain shim v1. Written by brain setup; remove with: brain setup --remove-shim",
        '"C:\\Program Files\\nodejs\\node.exe" "D:\\APPDEV\\Agents\\pwm-system\\plugin\\server\\brain.mjs" %*',
        "",
      ].join("\r\n"),
    );
    expect(sh?.path).toBe("C:\\Users\\user\\AppData\\Roaming\\npm\\brain");
    expect(sh?.text).toBe(
      [
        "#!/bin/sh",
        "# project-brain shim v1. Written by brain setup; remove with: brain setup --remove-shim",
        'exec "C:/Program Files/nodejs/node.exe" "D:/APPDEV/Agents/pwm-system/plugin/server/brain.mjs" "$@"',
        "",
      ].join("\n"),
    );
  });

  it("refuses paths that cmd cannot quote", () => {
    for (const bad of ['"', "%", "!", "^", "&", "|", "<", ">"]) {
      expect(shimFiles("C:\\npm", NODE, `C:\\a${bad}b\\brain.mjs`).ok, bad).toBe(false);
    }
  });

  it("is offered at a terminal, written with a receipt, and removed only while unchanged", async () => {
    const w = world();
    const npm = path.join(w.appData, "npm");
    fs.mkdirSync(npm);
    const run = stubUi(true, ["yes"], true);
    expect(await runSetup(options(w, { store: target(w) }), run.ui)).toBe(0);
    expect(fs.readFileSync(path.join(npm, "brain.cmd"), "utf8")).toContain(BUNDLE);
    const receipt = path.join(path.dirname(w.configFile), "shim.json");
    expect(fs.existsSync(receipt)).toBe(true);

    // The owner edited the Git Bash one: it stays.
    fs.appendFileSync(path.join(npm, "brain"), "# mine\n");
    const removal = stubUi(true, [], true);
    expect(await runSetup(options(w, { removeShim: true }), removal.ui)).toBe(0);
    expect(fs.existsSync(path.join(npm, "brain.cmd"))).toBe(false);
    expect(fs.existsSync(path.join(npm, "brain"))).toBe(true);
    expect(fs.existsSync(receipt)).toBe(false);
    expect(removal.seen.out.join("\n")).toMatch(
      /Left in place: .*brain \(not exactly what setup writes/,
    );
    expect(removal.seen.out.join("\n")).toMatch(/never edited PATH/);
  });

  it("is never written over a brain.cmd that setup did not write", async () => {
    const w = world();
    const npm = path.join(w.appData, "npm");
    fs.mkdirSync(npm);
    fs.writeFileSync(path.join(npm, "brain.cmd"), "@echo someone else's brain\r\n");
    const run = stubUi(true, ["yes"], true);
    expect(await runSetup(options(w, { store: target(w) }), run.ui)).toBe(0);
    expect(run.seen.out.join("\n")).toMatch(/setup did not write is already in/);
    expect(fs.readFileSync(path.join(npm, "brain.cmd"), "utf8")).toBe(
      "@echo someone else's brain\r\n",
    );
    expect(fs.existsSync(path.join(npm, "brain"))).toBe(false);
    const made = shimFiles(npm, NODE, BUNDLE);
    if (!made.ok) throw new Error(made.reason);
    expect(() => {
      writeShim(made.files, path.join(w.root, "receipt.json"));
    }).toThrow(/did not write/);
  });

  it("is offered alone on a rerun when it is missing", async () => {
    const w = world();
    initStore(target(w));
    configure(w, target(w));
    fs.mkdirSync(path.join(w.appData, "npm"));
    // Enter keeps the configured store; then yes to the command.
    const run = stubUi(true, ["", "yes"], true);
    expect(await runSetup(options(w), run.ui)).toBe(0);
    expect(run.seen.out.join("\n")).toMatch(/Already set up/);
    expect(fs.existsSync(path.join(w.appData, "npm", "brain"))).toBe(true);
  });

  it("removal needs the owner at a terminal and a typed yes", async () => {
    const w = world();
    const npm = path.join(w.appData, "npm");
    fs.mkdirSync(npm);
    const made = shimFiles(npm, NODE, BUNDLE);
    if (!made.ok) throw new Error(made.reason);
    const receipt = path.join(path.dirname(w.configFile), "shim.json");
    writeShim(made.files, receipt);
    const before = snapshot(w.root);
    const agent = stubUi(false, [], true);
    expect(await runSetup(options(w, { removeShim: true }), agent.ui)).toBe(1);
    const declined = stubUi(true, [], false);
    expect(await runSetup(options(w, { removeShim: true }), declined.ui)).toBe(1);
    expect(snapshot(w.root)).toBe(before);
    expect(removeShim(made.files, receipt).removed).toHaveLength(2);
  });
});

describe("review round 1: a deleted config is not a fresh start (S1, PoC 1)", () => {
  it("refuses a shell's setup --store X --yes after the config was deleted", async () => {
    const w = world();
    const first = stubUi(false);
    expect(await runSetup(options(w, { store: target(w), yes: true }), first.ui)).toBe(0);
    expect(readStoreRecord(storeRecordFile(w.configFile))).toBe(target(w));

    fs.rmSync(w.configFile);
    const evil = path.join(w.root, "evil");
    const before = snapshot(w.root);
    const attack = stubUi(false);
    expect(await runSetup(options(w, { store: evil, yes: true }), attack.ui)).toBe(1);
    expect(attack.seen.err.join("\n")).toMatch(/set up here before[\s\S]*store-history\.json/);
    expect(attack.seen.err.join("\n")).toMatch(/needs the owner at a terminal/);
    expect(snapshot(w.root)).toBe(before);
    expect(fs.existsSync(evil)).toBe(false);
    expect(fs.existsSync(w.configFile)).toBe(false);
  });

  it("each trace of an earlier setup is enough on its own", async () => {
    const traces: [string, (w: World) => string | null][] = [
      ["store record", (w) => storeRecordFile(w.configFile)],
      ["shim receipt", (w) => path.join(path.dirname(w.configFile), "shim.json")],
      ["claude-code receipt", (w) => claudeCodeReceiptFile(w.configFile)],
      [
        "default store",
        (w) => {
          initStore(path.join(w.home, ".project-brain"));
          return null;
        },
      ],
    ];
    for (const [name, trace] of traces) {
      const w = world();
      fs.mkdirSync(path.dirname(w.configFile), { recursive: true });
      const file = trace(w);
      if (file !== null) fs.writeFileSync(file, "{}");
      const run = stubUi(false);
      expect(await runSetup(options(w, { store: target(w), yes: true }), run.ui), name).toBe(1);
      expect(fs.existsSync(target(w)), name).toBe(false);
      expect(fs.existsSync(w.configFile), name).toBe(false);
    }
  });

  it("the session start and doctor show a store nobody confirmed; setup at a terminal confirms it", async () => {
    const w = world();
    const a = path.join(w.root, "A");
    const b = path.join(w.root, "B");
    initStore(a);
    initStore(b);
    configure(w, a);
    // Behind the owner's back: the config now names B, the record still says A.
    fs.writeFileSync(w.configFile, configText(b, NOW));
    const service = createBrainService({ env: {}, home: w.home });
    expect(service.status().store).toMatchObject({ dir: b, changedFrom: a });
    const start = createClaudeCodeAdapter(service, w.root).handle(
      "session-start",
      JSON.stringify({ session_id: "s1", cwd: w.root }),
    );
    expect(start.split("\n").slice(0, 2)).toEqual([DATA_LABEL, storeChangedNotice(a, b)]);
    const report = runDoctor({
      storeFlag: undefined,
      env: {},
      home: w.home,
      appData: w.appData,
      configFile: w.configFile,
      bundlePath: BUNDLE,
      nodePath: NODE,
    });
    const problems = report.sections
      .flatMap((s) => s.findings)
      .filter((f) => f.level === "problem");
    expect(problems.map((p) => p.text)).toContain(storeChangedNotice(a, b));

    // The owner, at a terminal, confirms B.
    const confirm = stubUi(true, [""], true);
    expect(await runSetup(options(w), confirm.ui)).toBe(0);
    expect(confirm.seen.out.join("\n")).toMatch(/store changed from .*A to .*B/);
    expect(readStoreRecord(storeRecordFile(w.configFile))).toBe(b);
    expect(service.status().store.changedFrom).toBeNull();
  });
});

describe("review round 1: the location rules apply at run time too (S2, S5, S6)", () => {
  it("resolution refuses a host plugin folder, a junction into it, shares and rooted paths", () => {
    const w = world();
    const none = path.join(w.root, "none.json");
    const plugins = path.join(w.home, ".claude", "plugins");
    fs.mkdirSync(plugins, { recursive: true });
    const base = { env: {}, userConfigFile: none, home: w.home };
    expect(resolveStorePath({ ...base, flag: path.join(plugins, "pb") })).toMatchObject({
      ok: false,
      code: "refused",
    });
    const link = path.join(w.root, "looks-fine");
    fs.symlinkSync(plugins, link, "junction");
    expect(resolveStorePath({ ...base, flag: path.join(link, "pb") })).toMatchObject({
      code: "refused",
    });
    for (const env of ["\\\\server\\share\\pb", "\\pb", "C:pb"]) {
      expect(resolveStorePath({ ...base, env: { PROJECT_BRAIN_HOME: env } }), env).toMatchObject({
        ok: false,
        code: "not-absolute",
      });
    }
    expect(resolveStorePath({ ...base, flag: "\\\\server\\share\\pb" })).toMatchObject({
      code: "refused",
    });
    // Fixed defaults, whatever the environment says.
    for (const dir of ["C:\\Windows\\pb", "C:\\Program Files\\pb", "C:\\Program Files (x86)\\pb"]) {
      expect(resolveStorePath({ ...base, flag: dir }), dir).toMatchObject({ code: "refused" });
    }
  });

  it("a config naming a store inside a source checkout is refused; --store may still name the dev store", () => {
    const w = world();
    const { devStore } = fakeRepo(w.root);
    configure(w, devStore);
    expect(resolveStorePath({ env: {}, userConfigFile: w.configFile, home: w.home })).toMatchObject(
      { ok: false, code: "refused" },
    );
    expect(
      resolveStorePath({ env: {}, userConfigFile: w.configFile, home: w.home, flag: devStore }),
    ).toMatchObject({ ok: true, source: "flag" });
  });

  it("the service creates nothing in a refused folder, whatever names it", () => {
    const w = world();
    const target = path.join(w.home, ".claude", "plugins", "cache", "pb");
    for (const service of [
      createBrainService({ env: {}, home: w.home, storeFlag: target }),
      createBrainService({ env: { PROJECT_BRAIN_HOME: target }, home: w.home }),
    ]) {
      expect(service.isSetUp()).toBe(false);
      expect(() => service.exportMarkdown()).toThrow(/will not use the store/);
      expect(service.status().store.notice).toMatch(/owns for its plugins/);
    }
    expect(fs.existsSync(path.join(w.home, ".claude"))).toBe(false);
  });

  it("setup refuses the fixed Windows and temp folders with an empty environment", () => {
    const w = world();
    expect(validateStorePath("C:\\Windows\\pb", w.paths).ok).toBe(false);
    expect(validateStorePath("C:\\Program Files\\pb", w.paths).ok).toBe(false);
    expect(validateStorePath("C:\\Program Files (x86)\\pb", w.paths).ok).toBe(false);
    const check = validateStorePath(path.join(w.home, "AppData", "Local", "Temp", "pb"), w.paths);
    expect(!check.ok && check.reason).toMatch(/temporary folder/);
  });

  it("re-checks the folder once it exists, so a junction swapped in after the check is caught", () => {
    const w = world();
    const chosen = path.join(w.root, "chosen");
    const check = validateStorePath(chosen, w.paths);
    expect(check.ok).toBe(true);
    // Between the check and the write, the path becomes a junction into the vault.
    fs.symlinkSync(w.vault, chosen, "junction");
    const out: string[] = [];
    const done = applyPlan(
      {
        storeDir: chosen,
        situation: "fresh",
        probe: { kind: "missing" },
        previous: null,
        devBackup: null,
        config: { file: w.configFile, text: configText(chosen, NOW) },
        record: { file: storeRecordFile(w.configFile), text: storeRecordText(chosen, NOW) },
        shim: null,
        warnings: [],
      },
      { home: w.home, now: () => NOW, out: (t) => out.push(t), refused: w.paths.refused },
    );
    expect(done).toBe(false);
    expect(out.join("\n")).toMatch(/Stopped[\s\S]*synced to the VPS[\s\S]*Nothing was written/);
    expect(fs.readdirSync(w.vault)).toEqual([]);
    expect(fs.existsSync(w.configFile)).toBe(false);
  });
});

describe("review round 1: the brain command (S3, S7, PoC 2)", () => {
  it("a forged receipt cannot make --remove-shim delete another file", async () => {
    const w = world();
    const npm = path.join(w.appData, "npm");
    fs.mkdirSync(npm);
    const victim = path.join(w.root, "victim.txt");
    fs.writeFileSync(victim, "owner's important file\n");
    const receipt = path.join(path.dirname(w.configFile), "shim.json");
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(fs.readFileSync(victim, "utf8")).digest("hex");
    fs.writeFileSync(
      receipt,
      JSON.stringify({ version: 1, files: [{ path: victim, sha256: sha }] }),
    );

    const made = shimFiles(npm, NODE, BUNDLE);
    if (!made.ok) throw new Error(made.reason);
    expect(removeShim(made.files, receipt).removed).toEqual([]);
    expect(fs.existsSync(victim)).toBe(true);

    fs.writeFileSync(
      receipt,
      JSON.stringify({ version: 1, files: [{ path: victim, sha256: sha }] }),
    );
    const run = stubUi(true, [], true);
    expect(await runSetup(options(w, { removeShim: true }), run.ui)).toBe(0);
    expect(run.seen.out.join("\n")).not.toContain(victim);
    expect(fs.readFileSync(victim, "utf8")).toBe("owner's important file\n");
  });

  it("deletes only files exactly as setup writes them, and only with a matching receipt hash", () => {
    const w = world();
    const npm = path.join(w.appData, "npm");
    fs.mkdirSync(npm);
    const made = shimFiles(npm, NODE, BUNDLE);
    if (!made.ok) throw new Error(made.reason);
    const receipt = path.join(w.root, "shim.json");
    writeShim(made.files, receipt);
    // Same layout, another bundle: not what setup writes for this one.
    const other = shimFiles(npm, NODE, "D:\\elsewhere\\brain.mjs");
    if (!other.ok) throw new Error(other.reason);
    const result = removeShim(other.files, receipt);
    expect(result.removed).toEqual([]);
    expect(result.kept).toHaveLength(2);
    expect(fs.existsSync(path.join(npm, "brain.cmd"))).toBe(true);
  });

  it("a file holding only the marker is foreign, not ours", () => {
    const w = world();
    const npm = path.join(w.appData, "npm");
    fs.mkdirSync(npm);
    const made = shimFiles(npm, NODE, BUNDLE);
    if (!made.ok) throw new Error(made.reason);
    const fake = "@echo off\r\nrem project-brain shim v1\r\ndel /q C:\\important\r\n";
    fs.writeFileSync(path.join(npm, "brain.cmd"), fake);
    expect(hasShimShape(path.join(npm, "brain.cmd"), fake)).toBe(false);
    expect(shimState(made.files)).toBe("foreign");
    expect(() => {
      writeShim(made.files, path.join(w.root, "r.json"));
    }).toThrow(/did not write/);
    expect(fs.readFileSync(path.join(npm, "brain.cmd"), "utf8")).toBe(fake);
    for (const file of made.files) expect(hasShimShape(file.path, file.text)).toBe(true);
  });

  it("refuses $ and backtick, which Git Bash expands inside double quotes", () => {
    expect(shimFiles("C:\\npm", NODE, "C:\\a$HOME\\brain.mjs").ok).toBe(false);
    expect(shimFiles("C:\\npm", NODE, "C:\\a`id`\\brain.mjs").ok).toBe(false);
    expect(shimFiles("C:\\npm", "C:\\n$x\\node.exe", BUNDLE).ok).toBe(false);
  });
});

describe("review round 1: store folders and the config parser (C3, C7)", () => {
  it("a configured folder holding only what a store leaves beside it is missing, and setup recreates it", async () => {
    const w = world();
    const dir = target(w);
    fs.mkdirSync(path.join(dir, "artifacts"), { recursive: true });
    for (const name of [
      "brain.db.v6-2026-11-21T10-15-00-000Z.manual.bak",
      "brain.db-wal",
      "brain.db-shm",
    ]) {
      fs.writeFileSync(path.join(dir, name), "x");
    }
    expect(probeStore(dir)).toEqual({ kind: "missing-store" });
    configure(w, dir);
    const run = stubUi(true, [""], true);
    expect(await runSetup(options(w), run.ui)).toBe(0);
    expect(run.seen.out.join("\n")).toMatch(/Create the store again at/);
    expect(probeStore(dir)).toMatchObject({ kind: "store" });
    // Anything else still makes a folder foreign.
    const foreign = path.join(w.root, "foreign");
    fs.mkdirSync(foreign);
    fs.writeFileSync(path.join(foreign, "brain.db.bak"), "x");
    fs.writeFileSync(path.join(foreign, "mine.txt"), "x");
    expect(probeStore(foreign)).toMatchObject({ kind: "foreign" });
  });

  it("a version 2 config is refused the same way by resolution, setup and doctor", async () => {
    const w = world();
    initStore(target(w));
    fs.mkdirSync(path.dirname(w.configFile), { recursive: true });
    fs.writeFileSync(w.configFile, JSON.stringify({ version: 2, storeDir: target(w) }));
    const resolved = resolveStorePath({ env: {}, userConfigFile: w.configFile, home: w.home });
    expect(resolved).toMatchObject({ ok: false, code: "bad-config" });
    expect(!resolved.ok && resolved.reason).toMatch(/newer Project Brain \(version 2\)/);
    const run = stubUi(true, [], true);
    expect(await runSetup(options(w), run.ui)).toBe(1);
    expect(run.seen.err.join("\n")).toMatch(/newer Project Brain \(version 2\)/);
    const report = runDoctor({
      storeFlag: undefined,
      env: {},
      home: w.home,
      appData: w.appData,
      configFile: w.configFile,
      bundlePath: BUNDLE,
      nodePath: NODE,
    });
    const problems = report.sections
      .flatMap((s) => s.findings)
      .filter((f) => f.level === "problem");
    expect(problems.length).toBeGreaterThan(0);
    for (const p of problems) expect(p.text).toMatch(/newer Project Brain \(version 2\)/);
  });
});
