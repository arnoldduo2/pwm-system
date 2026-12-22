import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../cli/main.js";
import { NOT_SET_UP } from "../render/pack-text.js";
import { VERSION } from "../config/limits.js";
import { STORE_SCHEMA, createBrainService } from "../service/brain-service.js";
import { sha256 } from "../safety/hash.js";
import { runDoctor, type DoctorReport } from "./doctor.js";
import { shimFiles, writeShim } from "./shim.js";

// `brain doctor` (slice 4.2.1): read-only, one screen, each problem with the command that fixes
// it. Every case runs in a temp home; nothing here touches the real store, config or hosts.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

interface World {
  readonly home: string;
  readonly appData: string;
  readonly configFile: string;
  readonly bundle: string;
  readonly store: string;
  io(env?: Record<string, string>): { io: CliIo; out: string[] };
}

function world(): World {
  const home = tmp("pb-doctor-");
  const appData = path.join(home, "AppData", "Roaming");
  const bundle = path.join(home, "repo", "plugin", "server", "brain.mjs");
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  fs.writeFileSync(bundle, "// the bundle\n");
  return {
    home,
    appData,
    configFile: path.join(home, ".config", "project-brain", "config.json"),
    bundle,
    store: path.join(home, "pb-store"),
    io(env = {}) {
      const out: string[] = [];
      const io: CliIo = {
        out: (t) => out.push(t),
        err: (t) => out.push(t),
        readStdin: () => Promise.resolve(""),
        startMcp: () => Promise.resolve(),
        confirm: () => Promise.resolve(false),
        interactive: false,
        env,
        cwd: home,
        // Outside any source checkout.
        moduleDir: home,
        bundlePath: bundle,
        home,
        appData,
      };
      return { io, out };
    },
  };
}

/** A world after `brain setup --store <dir> --yes`, as the owner would have it. */
async function setUp(): Promise<World> {
  const w = world();
  const { io } = w.io();
  expect(await runCli(["setup", "--store", w.store, "--yes"], io)).toBe(0);
  return w;
}

async function doctor(w: World, env?: Record<string, string>) {
  const { io, out } = w.io(env);
  const code = await runCli(["doctor"], io);
  return { code, text: out.join("\n") };
}

function report(w: World, env: Record<string, string> = {}): DoctorReport {
  return runDoctor({
    storeFlag: undefined,
    env,
    home: w.home,
    appData: w.appData,
    configFile: w.configFile,
    bundlePath: w.bundle,
    nodePath: process.execPath,
  });
}

const problems = (r: DoctorReport) =>
  r.sections.flatMap((s) => s.findings).filter((f) => f.level === "problem");

/** Every file under `dir` with its hash, so a read-only claim can be checked. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (!/brain\.db-(wal|shm)$/.test(name)) out[p] = sha256(fs.readFileSync(p, "latin1"));
    }
  };
  walk(dir);
  return out;
}

describe("brain doctor", () => {
  it("a healthy store: no problems, every check named, and nothing written", async () => {
    const w = await setUp();
    const before = snapshot(w.home);
    const { code, text } = await doctor(w);
    expect(code).toBe(0);
    expect(text).toContain(`Store at ${w.store} (from the config file): 0 entries, 0 projects.`);
    expect(text).toMatch(/Schema v\d+, current\./);
    expect(text).toContain("integrity_check: ok.");
    expect(text).toContain("Full-text indexes: artifact_fts, entry_fts, session_record_fts ok.");
    expect(text).toContain("No backups beside the store yet.");
    expect(text).toContain("fix: brain backup");
    expect(text).toContain("The kill switch is off.");
    expect(text).toContain(`${w.configFile} names the store ${w.store}.`);
    expect(text).toContain(`Version 0.1.0-alpha.3, bundle ${w.bundle}`);
    expect(text).toContain("claude-code (level B): not installed by brain install.");
    expect(text).toContain("cursor (level A): not registered");
    expect(text).toContain("codex (level A): no Project Brain hooks of its own");
    expect(text).toMatch(/The brain command\n {2}note +Not written/);
    expect(text.endsWith("No problems found.")).toBe(true);
    // Read-only: no file under the home changed, and none was added.
    expect(snapshot(w.home)).toEqual(before);
  });

  it("not set up: says so, names brain setup, and writes nothing", async () => {
    const w = world();
    const before = snapshot(w.home);
    const { code, text } = await doctor(w);
    expect(code).toBe(1);
    expect(text).toContain(`PROBLEM  ${NOT_SET_UP}`);
    expect(text).toContain("fix: brain setup");
    expect(text).toContain(`${w.configFile} is not written yet.`);
    expect(text).toMatch(/1 problem found\. Each shows the command that fixes it\.$/);
    expect(snapshot(w.home)).toEqual(before);
    expect(fs.existsSync(path.join(w.home, ".config"))).toBe(false);
  });

  it("a configured store that is missing: a problem, and the store is not recreated", async () => {
    const w = await setUp();
    fs.rmSync(w.store, { recursive: true });
    const { code, text } = await doctor(w);
    expect(code).toBe(1);
    expect(text).toContain(`The store at ${w.store} (from the config file) is missing.`);
    expect(text).toContain("fix: brain setup (it offers to create it again");
    expect(fs.existsSync(w.store)).toBe(false);
  });

  it("a store from PROJECT_BRAIN_HOME that does not exist yet is a note, not a problem", async () => {
    const w = world();
    const store = path.join(w.home, "later");
    const { code, text } = await doctor(w, { PROJECT_BRAIN_HOME: store });
    expect(code).toBe(0);
    expect(text).toContain(`does not exist yet; the first write creates it.`);
    expect(text).toContain("is not written; the store comes from elsewhere.");
    expect(fs.existsSync(store)).toBe(false);
  });

  it("a corrupt store file: a problem that says how to restore the newest backup", async () => {
    const w = await setUp();
    const { io } = w.io();
    expect(await runCli(["backup"], io)).toBe(0);
    const db = path.join(w.store, "brain.db");
    fs.writeFileSync(db, "this is not a database at all, just text that fills the file up\n");
    const r = report(w);
    expect(problems(r).map((p) => p.text)).toEqual([
      `${w.store} (from the config file) cannot be used: its brain.db is not a Project Brain store. It may be damaged.`,
    ]);
    const backup = fs.readdirSync(w.store).find((f) => f.endsWith(".manual.bak")) ?? "";
    expect(problems(r)[0]?.fix).toBe(
      `Move ${db} aside, then restore the newest backup: copy "${path.join(w.store, backup)}" "${db}"`,
    );
    expect((await doctor(w)).code).toBe(1);
  });

  it("a damaged full-text index: integrity_check and the index check both report it", async () => {
    const w = await setUp();
    const service = createBrainService({ env: {}, home: w.home });
    service.seed({
      version: 1,
      entries: [
        {
          id: "doc-fact",
          scope: "instance",
          type: "fact",
          stability: "bedrock",
          triggers: ["doctor check"],
          fact: "The doctor reads the store without writing to it.",
        },
      ],
    });
    // Damage the index the way a crash or a bad copy could: its shadow table loses rows.
    const raw = new DatabaseSync(path.join(w.store, "brain.db"), { defensive: false });
    raw.exec("DELETE FROM entry_fts_docsize");
    raw.close();
    const dbBefore = sha256(fs.readFileSync(path.join(w.store, "brain.db"), "latin1"));

    const r = report(w);
    const found = problems(r).map((p) => p.text);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/^integrity_check found \d+ problems?: .*entry_fts/);
    expect(found[1]).toMatch(/^Full-text index damaged: entry_fts \(/);
    expect(problems(r)[0]?.fix).toContain("There is no backup beside it.");
    expect(sha256(fs.readFileSync(path.join(w.store, "brain.db"), "latin1"))).toBe(dbBefore);
  });

  it("a store with a newer schema: a problem, and the store is left exactly as it was", async () => {
    const w = await setUp();
    const file = path.join(w.store, "brain.db");
    const raw = new DatabaseSync(file);
    raw.exec("PRAGMA user_version = 99");
    raw.close();
    const before = snapshot(w.store);
    const { code, text } = await doctor(w);
    expect(code).toBe(1);
    expect(text).toMatch(/has schema v99; this build knows v\d+\. It was not touched\./);
    expect(text).toContain("fix: Update Project Brain");
    expect(snapshot(w.store)).toEqual(before);
    const check = new DatabaseSync(file, { readOnly: true });
    expect(check.prepare("PRAGMA user_version").get()?.["user_version"]).toBe(99);
    check.close();
  });

  it("an old schema is a note: it is upgraded on next use, never by the doctor", async () => {
    const w = await setUp();
    const file = path.join(w.store, "brain.db");
    const raw = new DatabaseSync(file);
    raw.exec("PRAGMA user_version = 1");
    raw.close();
    const r = report(w);
    const store = r.sections.find((s) => s.title === "Store");
    expect(store?.findings.map((f) => f.text)).toContainEqual(
      expect.stringMatching(/^Schema v1; this build upgrades it to v\d+ the next time it is used/),
    );
    const check = new DatabaseSync(file, { readOnly: true });
    expect(check.prepare("PRAGMA user_version").get()?.["user_version"]).toBe(1);
    check.close();
    expect(fs.readdirSync(w.store).filter((f) => f.endsWith(".bak"))).toEqual([]);
  });

  it("with the kill switch on, the store is not opened at all", async () => {
    const w = await setUp();
    const r = report(w, { PROJECT_BRAIN_DISABLED: "1" });
    const texts = r.sections.flatMap((s) => s.findings.map((f) => f.text));
    expect(texts).toContainEqual(expect.stringMatching(/^The kill switch is on/));
    expect(texts).toContainEqual(
      expect.stringMatching(/not opened, because the kill switch is on/),
    );
    expect(texts.some((t) => t.startsWith("integrity_check"))).toBe(false);
    expect(problems(r)).toEqual([]);
  });

  it("a bad config file is a problem with the fix", () => {
    const w = world();
    fs.mkdirSync(path.dirname(w.configFile), { recursive: true });
    fs.writeFileSync(w.configFile, "{ broken");
    const r = report(w);
    expect(problems(r).length).toBeGreaterThan(0);
    for (const p of problems(r)) {
      expect(p.fix).toBe(`Fix or remove ${w.configFile}, then run: brain setup`);
    }
  });

  it("reports each host's registration: the claude-code receipt and json-merge entries", async () => {
    const w = await setUp();
    const { io } = w.io();
    expect(await runCli(["install", "--host", "cursor", "--yes"], io)).toBe(0);
    // An entry left by an older checkout, whose bundle has gone.
    const desktop = path.join(w.appData, "Claude", "claude_desktop_config.json");
    fs.mkdirSync(path.dirname(desktop), { recursive: true });
    fs.writeFileSync(
      desktop,
      JSON.stringify({
        mcpServers: { "project-brain": { command: "node", args: ["C:/gone/brain.mjs", "mcp"] } },
      }),
    );
    const receipt = path.join(path.dirname(w.configFile), "claude-code.json");
    const receiptBody = {
      version: 1,
      installedAt: "2026-11-21T10:00:00.000Z",
      claudeVersion: "2.1.330",
      complete: true,
      marketplace: {
        name: "project-brain",
        source: "file:///D:/repo",
        mode: "git",
        addedByUs: true,
      },
      plugin: {
        id: "project-brain@project-brain",
        scope: "user",
        installedByUs: true,
        // C6: doctor checks this folder exists, so it must be a real one here.
        installPath: tmp("pb-doctor-cache-"),
        version: "0.1.0",
      },
    };
    fs.writeFileSync(receipt, JSON.stringify(receiptBody));
    let text = (await doctor(w)).text;
    expect(text).toContain(
      `claude-code (level B): plugin project-brain@project-brain 0.1.0 installed (user scope) from file:///D:/repo; Claude Code reported it at ${receiptBody.plugin.installPath}.`,
    );
    expect(text).toContain(
      `cursor (level A): registered in ${path.join(w.home, ".cursor", "mcp.json")}.`,
    );
    expect(text).toContain(
      `claude-desktop (level A): registered in ${desktop}, but it starts C:/gone/brain.mjs, which is missing.`,
    );
    expect(text).toContain("fix: brain install --host claude-desktop --yes");

    fs.writeFileSync(receipt, JSON.stringify({ ...receiptBody, complete: false }));
    text = (await doctor(w)).text;
    expect(text).toContain("claude-code (level B): the last install stopped part way");
    expect(text).toContain("fix: brain install --host claude-code");
    fs.writeFileSync(receipt, "not json");
    expect((await doctor(w)).text).toContain(`the install receipt ${receipt} cannot be read.`);
  });

  it("checks the installed plugin folder, notes in-place mode and reports version skew (C6, C13)", async () => {
    const w = await setUp();
    const receipt = path.join(path.dirname(w.configFile), "claude-code.json");
    const cache = tmp("pb-doctor-cache-");
    const body = (over: {
      mode?: string;
      installPath?: string;
      version?: string;
      schema?: number;
      readFromFolder?: string;
    }) => ({
      version: 1,
      installedAt: "2026-11-21T10:00:00.000Z",
      claudeVersion: "2.1.330",
      complete: true,
      marketplace: {
        name: "project-brain",
        source: "file:///D:/repo",
        mode: over.mode ?? "git",
        addedByUs: true,
      },
      plugin: {
        id: "project-brain@project-brain",
        scope: "user",
        installedByUs: true,
        installPath: over.installPath ?? cache,
        version: over.version ?? VERSION,
        ...(over.readFromFolder === undefined ? {} : { readFromFolder: over.readFromFolder }),
      },
      build: { version: VERSION, schema: over.schema ?? STORE_SCHEMA },
    });
    const claudeProblems = () =>
      problems(report(w)).filter((p) => p.text.startsWith("claude-code"));

    fs.writeFileSync(receipt, JSON.stringify(body({})));
    expect(claudeProblems()).toEqual([]);

    const gone = path.join(cache, "gone");
    fs.writeFileSync(receipt, JSON.stringify(body({ installPath: gone })));
    expect(claudeProblems().map((p) => p.text)).toEqual([
      `claude-code (level B): the installed plugin folder ${gone} is missing, so Claude Code cannot load it.`,
    ]);

    fs.writeFileSync(receipt, JSON.stringify(body({ version: "0.0.1", schema: STORE_SCHEMA - 1 })));
    const skew = claudeProblems();
    expect(skew.map((p) => p.text)).toEqual([
      `claude-code (level B): version skew. The brain command runs bundle version ${VERSION}; Claude Code runs the installed copy, version 0.0.1.`,
      `claude-code (level B): schema skew. The brain command's build uses store schema v${String(STORE_SCHEMA)}; the installed copy was installed with v${String(STORE_SCHEMA - 1)} and would refuse a store this build has upgraded.`,
    ]);
    for (const p of skew) {
      expect(p.fix).toBe("commit your changes, then: brain install --host claude-code (to update)");
    }

    // D4: registered in place and read from a folder Claude Code reported: the same files run,
    // so there is no skew, and the text says what Claude Code reported, nothing more.
    const folder = tmp("pb-doctor-plugin-");
    fs.writeFileSync(
      receipt,
      JSON.stringify(body({ mode: "directory", version: "0.0.1", readFromFolder: folder })),
    );
    expect(claudeProblems()).toEqual([]);
    const text = (await doctor(w)).text;
    expect(text).toContain(
      `(registered in place); Claude Code reported reading it from ${folder} (copy at ${cache}).`,
    );
    expect(text).not.toContain("working-tree changes reach every new session");

    // The folder it reads from has gone.
    const goneFolder = path.join(folder, "gone");
    fs.writeFileSync(
      receipt,
      JSON.stringify(body({ mode: "directory", readFromFolder: goneFolder })),
    );
    expect(claudeProblems().map((p) => p.text)).toEqual([
      `claude-code (level B): Claude Code reads the plugin from ${goneFolder}, which is missing.`,
    ]);

    // In place, but Claude Code reported no folder: it runs its copy, so skew counts.
    fs.writeFileSync(receipt, JSON.stringify(body({ mode: "directory", version: "0.0.1" })));
    const inPlaceSkew = claudeProblems();
    expect(inPlaceSkew.map((p) => p.text)).toEqual([
      `claude-code (level B): version skew. The brain command runs bundle version ${VERSION}; Claude Code runs the installed copy, version 0.0.1.`,
    ]);
    expect(inPlaceSkew[0]?.fix).toBe(
      "raise the version in plugin/.claude-plugin/plugin.json, then: brain install --host claude-code (to update)",
    );
  });

  it("reports the brain command: current, and one whose bundle has gone", async () => {
    const w = await setUp();
    const npm = path.join(w.appData, "npm");
    fs.mkdirSync(npm, { recursive: true });
    const shimReceipt = path.join(path.dirname(w.configFile), "shim.json");
    const current = shimFiles(npm, process.execPath, w.bundle);
    if (!current.ok) throw new Error(current.reason);
    writeShim(current.files, shimReceipt);
    expect((await doctor(w)).text).toContain(`brain.cmd and brain in ${npm} start this bundle.`);

    const gone = path.join(w.home, "old", "brain.mjs");
    const stale = shimFiles(npm, process.execPath, gone);
    if (!stale.ok) throw new Error(stale.reason);
    writeShim(stale.files, shimReceipt);
    const { code, text } = await doctor(w);
    expect(code).toBe(1);
    expect(text).toContain(`The brain command in ${npm} starts ${gone}, which is missing.`);
    expect(text).toContain("fix: brain setup (it rewrites the brain command)");
  });
});
