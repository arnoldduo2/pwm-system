import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import {
  ALLOWLIST_FILE,
  allowlistDir,
  insideAllowlist,
  loadAllowlist,
  rootProblem,
} from "../src/config/allowlist.js";
import { defaultUserConfigFile } from "../src/config/store-path.js";
import { renderDoctor, runDoctor } from "../src/install/doctor.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

afterEach(cleanup);

const win = process.platform === "win32";
const NL = String.fromCharCode(10);

function writeList(dir: string, body: unknown): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, ALLOWLIST_FILE),
    typeof body === "string" ? body : JSON.stringify(body),
  );
}

describe("the allowlist file", () => {
  it("is absent when there is no file", () => {
    expect(loadAllowlist(tmpDir())).toEqual({ state: "absent" });
  });

  it("reads roots and switches", () => {
    const dir = tmpDir();
    const root = tmpDir("pb-root-");
    writeList(dir, { version: 1, roots: [root], observe: { shell: true, transcripts: false } });
    expect(loadAllowlist(dir)).toEqual({
      state: "ok",
      roots: [path.resolve(root)],
      shell: true,
      transcripts: false,
    });
  });

  it("without an observe block, shell capture is off and transcripts stay on", () => {
    const dir = tmpDir();
    writeList(dir, { version: 1, roots: [tmpDir("pb-root-")] });
    expect(loadAllowlist(dir)).toMatchObject({ state: "ok", shell: false, transcripts: true });
  });

  it.each([
    ["JSON that is not JSON", "{ nope"],
    ["an array", "[]"],
    ["a wrong version", JSON.stringify({ version: 2, roots: [] })],
    ["roots that are not a list", JSON.stringify({ version: 1, roots: "D:\\x" })],
    ["a relative root", JSON.stringify({ version: 1, roots: ["src/app"] })],
    [
      "a root with dot-dot",
      JSON.stringify({
        version: 1,
        roots: [`${os.tmpdir()}${path.sep}a${path.sep}..${path.sep}b`],
      }),
    ],
    ["a root that is not text", JSON.stringify({ version: 1, roots: [5] })],
    [
      "a switch that is not a boolean",
      JSON.stringify({ version: 1, roots: [], observe: { shell: "yes" } }),
    ],
  ])("is invalid with %s", (_name, body) => {
    const dir = tmpDir();
    writeList(dir, body);
    const loaded = loadAllowlist(dir);
    expect(loaded.state).toBe("invalid");
    expect(loaded).toHaveProperty("problem");
  });

  it.runIf(win)("refuses a root that is a drive letter only", () => {
    for (const root of ["D:", "D:\\", "d:/"]) {
      expect(rootProblem(root), root).toMatch(/too wide/);
    }
    const dir = tmpDir();
    writeList(dir, { version: 1, roots: ["D:\\"] });
    expect(loadAllowlist(dir).state).toBe("invalid");
  });

  it("refuses the top of the file system", () => {
    expect(rootProblem(path.parse(os.tmpdir()).root)).not.toBeNull();
  });

  it("refuses 5,000 roots with a reason, without reading them", () => {
    const dir = tmpDir();
    const base = tmpDir("pb-root-");
    writeList(dir, {
      version: 1,
      roots: Array.from({ length: 5000 }, (_, i) => path.join(base, `r${String(i)}`)),
    });
    const loaded = loadAllowlist(dir);
    expect(loaded).toMatchObject({ state: "invalid" });
    expect((loaded as { problem: string }).problem).toMatch(/5000 roots/);
  });

  it("refuses a file far larger than a list needs", () => {
    const dir = tmpDir();
    writeList(dir, `{"version":1,"roots":[],"pad":"${"x".repeat(1_200_000)}"}`);
    expect(loadAllowlist(dir)).toMatchObject({ state: "invalid" });
  });

  it("is invalid when the file is a folder", () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, ALLOWLIST_FILE));
    expect(loadAllowlist(dir).state).toBe("invalid");
  });

  it("lives beside pilot.json", () => {
    const home = tmpDir();
    expect(allowlistDir(home)).toBe(path.join(home, ".config", "project-brain"));
  });
});

describe("which folders are inside", () => {
  let base = "";
  let root = "";
  let roots: string[] = [];
  beforeEach(() => {
    base = tmpDir("pb-allow-");
    root = path.join(base, "AppDev");
    fs.mkdirSync(path.join(root, "proj", "src"), { recursive: true });
    fs.mkdirSync(path.join(base, "AppDev2", "proj"), { recursive: true });
    fs.mkdirSync(path.join(base, "elsewhere"), { recursive: true });
    roots = [root];
  });

  it("accepts the root, a folder below it and a folder that does not exist yet", () => {
    expect(insideAllowlist(roots, root)).toBe(root);
    expect(insideAllowlist(roots, path.join(root, "proj", "src"))).toBe(root);
    expect(insideAllowlist(roots, path.join(root, "not", "yet"))).toBe(root);
  });

  it("resolves . and .. before it decides", () => {
    expect(insideAllowlist(roots, path.join(root, "proj", "..", "..", "elsewhere"))).toBeNull();
    expect(insideAllowlist(roots, path.join(root, ".", "proj", "src", ".."))).toBe(root);
    expect(insideAllowlist(roots, `${root}${path.sep}..`)).toBeNull();
  });

  it("is not fooled by a sibling with the same prefix", () => {
    expect(insideAllowlist(roots, path.join(base, "AppDev2"))).toBeNull();
    expect(insideAllowlist(roots, path.join(base, "AppDev2", "proj"))).toBeNull();
    expect(insideAllowlist(roots, `${root}2`)).toBeNull();
  });

  it("takes a trailing separator on either side", () => {
    expect(insideAllowlist(roots, `${path.join(root, "proj")}${path.sep}`)).toBe(root);
    expect(insideAllowlist([`${root}${path.sep}`], path.join(root, "proj"))).not.toBeNull();
    expect(insideAllowlist([`${root}${path.sep}`], `${root}2${path.sep}`)).toBeNull();
  });

  it.runIf(win)("ignores case on Windows, including the drive letter", () => {
    const flipped = path.join(root, "PROJ").replace(/^./, (c) => c.toLowerCase());
    expect(insideAllowlist(roots, flipped.toUpperCase())).toBe(root);
    expect(insideAllowlist([root.toUpperCase()], path.join(root, "proj"))).not.toBeNull();
  });

  it.runIf(!win)("keeps case apart off Windows", () => {
    expect(insideAllowlist(roots, path.join(root.toUpperCase(), "proj"))).toBeNull();
  });

  it("does not follow a junction that leads out of the root", () => {
    const link = path.join(root, "out");
    fs.symlinkSync(path.join(base, "elsewhere"), link, "junction");
    expect(insideAllowlist(roots, link)).toBeNull();
    expect(insideAllowlist(roots, path.join(link, "deeper"))).toBeNull();
  });

  it("accepts a root that is itself a junction, for folders below it", () => {
    const real = path.join(base, "realroot");
    fs.mkdirSync(path.join(real, "p"), { recursive: true });
    const alias = path.join(base, "aliasroot");
    fs.symlinkSync(real, alias, "junction");
    expect(insideAllowlist([alias], path.join(alias, "p"))).toBe(alias);
  });

  it.runIf(win)("never counts a UNC or device path as inside a drive root", () => {
    expect(insideAllowlist(roots, `\\\\?\\${root}`)).toBeNull();
    expect(insideAllowlist(roots, `\\\\.\\${root}`)).toBeNull();
    const unc = `\\\\localhost\\${root.replace(":", "$")}`;
    expect(insideAllowlist(roots, unc)).toBeNull();
    expect(rootProblem(`\\\\?\\${root}`)).toMatch(/device paths/);
  });

  it("never counts a relative or empty folder as inside", () => {
    expect(insideAllowlist(roots, "")).toBeNull();
    expect(insideAllowlist(roots, "proj")).toBeNull();
    expect(insideAllowlist([], root)).toBeNull();
  });
});

function harness(home: string, interactive = false) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    readStdin: () => Promise.resolve("{}"),
    startMcp: () => Promise.resolve(),
    env: { PROJECT_BRAIN_HOME: path.join(home, "store") },
    cwd: home,
    moduleDir: home,
    bundlePath: path.join(home, "brain.mjs"),
    home,
    appData: path.join(home, "AppData", "Roaming"),
    confirm: () => Promise.resolve(false),
    interactive,
  };
  return { io, out, err };
}

describe("brain allowlist", () => {
  it("show says there is none, and what a file holds", async () => {
    const home = tmpDir("pb-home-");
    const a = harness(home);
    expect(await runCli(["allowlist", "show"], a.io)).toBe(0);
    expect(a.out.join(NL)).toMatch(/no allowlist file/i);
    const root = tmpDir("pb-root-");
    writeList(allowlistDir(home), { version: 1, roots: [root], observe: { shell: true } });
    const b = harness(home);
    expect(await runCli(["allowlist", "show"], b.io)).toBe(0);
    expect(b.out.join(NL)).toContain(path.resolve(root));
    expect(b.out.join(NL)).toMatch(/shell capture: on/);
  });

  it("show reports an invalid file with its reason and a failing exit", async () => {
    const home = tmpDir("pb-home-");
    writeList(allowlistDir(home), "{ nope");
    const a = harness(home);
    expect(await runCli(["allowlist", "show"], a.io)).toBe(1);
    expect(a.err.join(NL)).toMatch(/not valid JSON/);
  });

  it("check prints the root that matches, and says plainly when none does", async () => {
    const home = tmpDir("pb-home-");
    const root = tmpDir("pb-root-");
    const other = tmpDir("pb-other-");
    writeList(allowlistDir(home), { version: 1, roots: [root] });
    const inside = harness(home);
    expect(await runCli(["allowlist", "check", path.join(root, "sub")], inside.io)).toBe(0);
    expect(inside.out.join(NL)).toContain(path.resolve(root));
    const outside = harness(home);
    expect(await runCli(["allowlist", "check", other], outside.io)).toBe(1);
    expect(outside.out.join(NL)).toMatch(/not inside/i);
  });

  it("check with no file says nothing is observed", async () => {
    const home = tmpDir("pb-home-");
    const a = harness(home);
    expect(await runCli(["allowlist", "check", home], a.io)).toBe(1);
    expect(a.out.join(NL)).toMatch(/no allowlist file/i);
  });

  it("has no command that writes the file", async () => {
    const home = tmpDir("pb-home-");
    const a = harness(home, true);
    expect(await runCli(["allowlist", "add", home], a.io)).toBe(2);
    expect(fs.existsSync(path.join(allowlistDir(home), ALLOWLIST_FILE))).toBe(false);
  });
});

describe("doctor", () => {
  const ctx = (home: string) => ({
    storeFlag: undefined,
    env: {},
    home,
    appData: path.join(home, "AppData", "Roaming"),
    configFile: defaultUserConfigFile(home),
    bundlePath: path.join(home, "brain.mjs"),
    nodePath: process.execPath,
  });

  it("reports absent, invalid and ok with the root count", () => {
    const home = tmpDir("pb-home-");
    expect(renderDoctor(runDoctor(ctx(home)))).toMatch(/allowlist[\s\S]*no allowlist file/i);
    writeList(allowlistDir(home), "{ nope");
    const bad = runDoctor(ctx(home));
    expect(renderDoctor(bad)).toMatch(/allowlist[\s\S]*not valid JSON/i);
    expect(bad.problems).toBeGreaterThan(0);
    writeList(allowlistDir(home), { version: 1, roots: [tmpDir("pb-a-"), tmpDir("pb-b-")] });
    expect(renderDoctor(runDoctor(ctx(home)))).toMatch(/allowlist[\s\S]*2 roots/i);
  });
});

describe("the transcript observer and the allowlist", () => {
  const jsonl = (events: unknown[]) => events.map((e) => JSON.stringify(e)).join(NL) + NL;
  const prompt = (text: string) => ({ type: "user", message: { role: "user", content: text } });

  function live(w: LearningWorld, hostId = "al-1") {
    const file = path.join(w.home, ".claude", "projects", "shop", `${hostId}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, jsonl([prompt("Please fix the scanner")]));
    w.service.openSession({
      host: "claude-code",
      hostSessionId: hostId,
      cwd: w.shop,
      transcriptPointer: file,
    });
    return () =>
      w.service.observeSession({ host: "claude-code", hostSessionId: hostId, transcript: file });
  }
  const dir = (w: LearningWorld) => allowlistDir(w.home);

  it("with no allowlist file, nothing changes: the session is read", () => {
    const w = learningWorld();
    expect(live(w)()).not.toBeNull();
  });

  it("with a file that names the project's folder, the session is read", () => {
    const w = learningWorld();
    writeList(dir(w), { version: 1, roots: [w.shop] });
    expect(live(w)()).not.toBeNull();
  });

  it("skips a session whose folder is outside every root", () => {
    const w = learningWorld();
    writeList(dir(w), { version: 1, roots: [w.depot] });
    expect(live(w)()).toBeNull();
    expect(
      w.withDb((db) => db.sqlite.prepare("SELECT COUNT(*) AS n FROM session_record").get()?.["n"]),
    ).toBe(0);
  });

  it("skips every session when transcripts is switched off", () => {
    const w = learningWorld();
    writeList(dir(w), { version: 1, roots: [w.shop], observe: { transcripts: false } });
    expect(live(w)()).toBeNull();
  });

  it("reads nothing while the file is invalid", () => {
    const w = learningWorld();
    writeList(dir(w), "{ nope");
    expect(live(w)()).toBeNull();
  });

  it("starts again when the owner puts the folder back", () => {
    const w = learningWorld();
    writeList(dir(w), { version: 1, roots: [w.depot] });
    const observe = live(w);
    expect(observe()).toBeNull();
    writeList(dir(w), { version: 1, roots: [w.shop] });
    expect(observe()).not.toBeNull();
  });
});
