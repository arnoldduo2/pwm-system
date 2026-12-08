import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { ALLOWLIST_FILE, allowlistDir } from "../src/config/allowlist.js";
import {
  applyProfile,
  ProfileError,
  profileChange,
  profileHasBlock,
  removeProfileBlock,
} from "../src/observer/profile.js";
import { BLOCK_END, BLOCK_START, snippetFor } from "../src/observer/shell-snippets.js";
import { cleanup, tmpDir } from "./helpers.js";

afterEach(cleanup);

const NOW = new Date("2026-12-09T10:00:00.000Z");

function block(shell: "powershell" | "bash" = "bash") {
  return snippetFor(shell, "C:/tmp/pb/observe/spool.tsv", "C:/tmp/pb/observe/roots.txt");
}

function profileDir(): string {
  return tmpDir("pb-profile-");
}

const siblings = (file: string) =>
  fs
    .readdirSync(path.dirname(file))
    .filter((n) => n.startsWith(path.basename(file)) && n !== path.basename(file));

describe("the block text", () => {
  it("is plain ASCII between the two markers, for both shells", () => {
    for (const shell of ["powershell", "bash"] as const) {
      const text = block(shell);
      expect(text.startsWith(BLOCK_START)).toBe(true);
      expect(text.endsWith(BLOCK_END)).toBe(true);
      // eslint-disable-next-line no-control-regex
      expect(/^[\x09\x0a\x20-\x7e]+$/.test(text)).toBe(true);
    }
  });

  it("refuses a path a profile could not hold safely", () => {
    expect(() => snippetFor("bash", "C:/Users/Zoë/spool.tsv", "C:/x/roots.txt")).toThrow(/ASCII/);
  });

  it("quotes a path with an apostrophe", () => {
    const ps = snippetFor("powershell", "C:/it's/spool.tsv", "C:/it's/roots.txt");
    expect(ps).toContain("'C:/it''s/spool.tsv'");
    const sh = snippetFor("bash", "/it's/spool.tsv", "/it's/roots.txt");
    expect(sh).toContain("'/it'\\''s/spool.tsv'");
  });
});

const samples: Array<[string, (text: string) => Buffer]> = [
  ["ASCII", (t) => Buffer.from(t, "latin1")],
  [
    "UTF-8 with a byte order mark",
    (t) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(t, "utf8")]),
  ],
  [
    "UTF-16 little endian",
    (t) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(t, "utf16le")]),
  ],
  [
    "UTF-16 big endian",
    (t) => {
      const body = Buffer.from(t, "utf16le");
      body.swap16();
      return Buffer.concat([Buffer.from([0xfe, 0xff]), body]);
    },
  ],
  [
    "8-bit text that is not UTF-8",
    (t) => Buffer.concat([Buffer.from("# caf\xe9\n", "latin1"), Buffer.from(t, "latin1")]),
  ],
];

describe("a profile and the block", () => {
  it.each(samples)("round-trips %s byte for byte outside the block", (_name, make) => {
    for (const eol of ["\n", "\r\n"]) {
      const dir = profileDir();
      const file = path.join(dir, "profile");
      const original = make(`# mine${eol}alias ll='ls -l'${eol}`);
      fs.writeFileSync(file, original);
      const written = applyProfile("bash", file, block(), { now: NOW });
      expect(written.changed).toBe(true);
      expect(written.backup).not.toBeNull();
      expect(fs.readFileSync(written.backup ?? "")).toEqual(original);
      const after = fs.readFileSync(file);
      expect(after.subarray(0, original.length)).toEqual(original);
      expect(profileHasBlock("bash", file)).toBe(true);
      const removed = removeProfileBlock("bash", file, { now: new Date(NOW.getTime() + 1000) });
      expect(removed.changed).toBe(true);
      expect(fs.readFileSync(file)).toEqual(original);
    }
  });

  it("keeps the file's own line endings in the block", () => {
    const dir = profileDir();
    const file = path.join(dir, "profile");
    fs.writeFileSync(file, "a\r\nb\r\n");
    applyProfile("bash", file, block(), { now: NOW });
    const text = fs.readFileSync(file, "latin1");
    expect(text.replaceAll("\r\n", "")).not.toContain("\n");
    fs.writeFileSync(file, "a\nb\n");
    removeProfileBlock("bash", file);
    applyProfile("bash", file, block(), { now: NOW });
    expect(fs.readFileSync(file, "latin1")).not.toContain("\r");
  });

  it("creates the file only when asked to", () => {
    const dir = profileDir();
    const file = path.join(dir, "sub", "profile");
    expect(() => applyProfile("powershell", file, block("powershell"))).toThrow(ProfileError);
    expect(fs.existsSync(file)).toBe(false);
    const written = applyProfile("powershell", file, block("powershell"), {
      create: true,
      now: NOW,
    });
    expect(written).toEqual({ changed: true, backup: null });
    const text = fs.readFileSync(file, "latin1");
    expect(text.startsWith(BLOCK_START)).toBe(true);
    expect(text).toContain("\r\n");
    removeProfileBlock("powershell", file);
    expect(fs.readFileSync(file, "latin1")).toBe("");
  });

  it("an empty file gets the block and nothing else", () => {
    const dir = profileDir();
    const file = path.join(dir, "profile");
    fs.writeFileSync(file, "");
    applyProfile("bash", file, block(), { now: NOW });
    expect(fs.readFileSync(file, "latin1")).toBe(`${block()}\n`);
  });

  it("a second install changes nothing and makes no second backup", () => {
    const dir = profileDir();
    const file = path.join(dir, "profile");
    fs.writeFileSync(file, "export A=1\n");
    applyProfile("bash", file, block(), { now: NOW });
    const once = fs.readFileSync(file);
    const second = applyProfile("bash", file, block(), { now: new Date(NOW.getTime() + 5000) });
    expect(second).toEqual({ changed: false, backup: null });
    expect(fs.readFileSync(file)).toEqual(once);
    expect(siblings(file)).toHaveLength(1);
    expect(profileChange("bash", file, block()).changed).toBe(false);
  });

  it("shows what would change without changing it", () => {
    const dir = profileDir();
    const file = path.join(dir, "profile");
    fs.writeFileSync(file, "x\n");
    const change = profileChange("bash", file, block());
    expect(change.changed).toBe(true);
    expect(change.before).toBe("x\n");
    expect(change.after).toContain(BLOCK_START);
    expect(fs.readFileSync(file, "utf8")).toBe("x\n");
    expect(siblings(file)).toEqual([]);
  });

  it("uninstall after a hand edit inside the block removes the markers' content and keeps the edit in the backup", () => {
    const dir = profileDir();
    const file = path.join(dir, "profile");
    fs.writeFileSync(file, "before\n");
    applyProfile("bash", file, block(), { now: NOW });
    const edited = fs.readFileSync(file, "utf8").replace('__pb_hist=""', '__pb_hist="" # my edit');
    fs.writeFileSync(file, `${edited}after\n`);
    const removed = removeProfileBlock("bash", file, { now: new Date(NOW.getTime() + 1000) });
    expect(fs.readFileSync(file, "utf8")).toBe("before\nafter\n");
    expect(fs.readFileSync(removed.backup ?? "", "utf8")).toContain("# my edit");
  });

  it("uninstall with no block changes nothing and makes no backup", () => {
    const dir = profileDir();
    const file = path.join(dir, "profile");
    fs.writeFileSync(file, "x\n");
    expect(removeProfileBlock("bash", file)).toEqual({ changed: false, backup: null });
    expect(removeProfileBlock("bash", path.join(dir, "missing"))).toEqual({
      changed: false,
      backup: null,
    });
    expect(siblings(file)).toEqual([]);
  });

  it("refuses a profile whose markers are damaged, changing nothing", () => {
    const dir = profileDir();
    const file = path.join(dir, "profile");
    const damaged = `a\n${BLOCK_START}\nstuff\n`;
    fs.writeFileSync(file, damaged);
    expect(() => applyProfile("bash", file, block())).toThrow(/damaged/);
    expect(() => removeProfileBlock("bash", file)).toThrow(/damaged/);
    expect(fs.readFileSync(file, "utf8")).toBe(damaged);
    fs.writeFileSync(file, `${BLOCK_END}\n${BLOCK_START}\n`);
    expect(() => applyProfile("bash", file, block())).toThrow(/out of order/);
  });

  it("refuses UTF-16 without a mark, changing nothing", () => {
    const dir = profileDir();
    const file = path.join(dir, "profile");
    const bytes = Buffer.from("abc\n", "utf16le");
    fs.writeFileSync(file, bytes);
    expect(() => applyProfile("bash", file, block())).toThrow(/UTF-16/);
    expect(fs.readFileSync(file)).toEqual(bytes);
  });

  it("fails on a read-only profile with a message, and writes nothing, not even a backup", () => {
    const dir = profileDir();
    const file = path.join(dir, "profile");
    fs.writeFileSync(file, "keep me\n");
    fs.chmodSync(file, 0o444);
    try {
      expect(() => applyProfile("bash", file, block(), { now: NOW })).toThrow(
        /cannot be written|read-only/,
      );
      expect(fs.readFileSync(file, "utf8")).toBe("keep me\n");
      expect(siblings(file)).toEqual([]);
    } finally {
      fs.chmodSync(file, 0o666);
    }
  });
});

function harness(home: string, over: Partial<CliIo> = {}) {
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
    confirm: () => Promise.resolve(true),
    interactive: true,
    now: () => NOW,
    ...over,
  };
  return { io, out, err };
}

function allow(home: string, shell: boolean): string {
  const dir = allowlistDir(home);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, ALLOWLIST_FILE),
    JSON.stringify({ version: 1, roots: [tmpDir("pb-root-")], observe: { shell } }),
  );
  return dir;
}

describe("brain observe", () => {
  it("shows the block and the file, and changes nothing without a typed yes", async () => {
    const home = tmpDir("pb-home-");
    allow(home, true);
    const file = path.join(home, ".bashrc");
    fs.writeFileSync(file, "mine\n");
    const no = harness(home, { confirm: () => Promise.resolve(false) });
    expect(await runCli(["observe", "install", "--shell", "bash", "--profile", file], no.io)).toBe(
      1,
    );
    expect(no.out.join("\n")).toContain(file);
    expect(no.out.join("\n")).toContain(BLOCK_START);
    expect(fs.readFileSync(file, "utf8")).toBe("mine\n");
    expect(siblings(file)).toEqual([]);
  });

  it("installs after a yes, makes a backup, writes the roots copy, and a second run says so", async () => {
    const home = tmpDir("pb-home-");
    const dir = allow(home, true);
    const file = path.join(home, ".bashrc");
    fs.writeFileSync(file, "mine\n");
    const yes = harness(home);
    expect(await runCli(["observe", "install", "--shell", "bash", "--profile", file], yes.io)).toBe(
      0,
    );
    expect(fs.readFileSync(file, "utf8")).toContain(BLOCK_START);
    expect(fs.readFileSync(file, "utf8").startsWith("mine\n")).toBe(true);
    expect(siblings(file)).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, "observe", "roots.txt"), "utf8").length).toBeGreaterThan(
      0,
    );
    const again = harness(home);
    expect(
      await runCli(["observe", "install", "--shell", "bash", "--profile", file], again.io),
    ).toBe(0);
    expect(again.out.join("\n")).toMatch(/already/);
    expect(siblings(file)).toHaveLength(1);
    const status = harness(home);
    expect(
      await runCli(["observe", "status", "--shell", "bash", "--profile", file], status.io),
    ).toBe(0);
    expect(status.out.join("\n")).toMatch(/block installed/);
    const gone = harness(home);
    expect(
      await runCli(["observe", "uninstall", "--shell", "bash", "--profile", file], gone.io),
    ).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe("mine\n");
  });

  it("refuses without a terminal, changing nothing", async () => {
    const home = tmpDir("pb-home-");
    allow(home, true);
    const file = path.join(home, ".bashrc");
    fs.writeFileSync(file, "mine\n");
    for (const action of ["install", "uninstall"]) {
      const x = harness(home, { interactive: false });
      expect(await runCli(["observe", action, "--shell", "bash", "--profile", file], x.io)).toBe(1);
      expect(x.err.join("\n")).toMatch(/interactive terminal/);
    }
    expect(fs.readFileSync(file, "utf8")).toBe("mine\n");
    expect(siblings(file)).toEqual([]);
  });

  it("refuses until the allowlist allows shell capture", async () => {
    const home = tmpDir("pb-home-");
    const file = path.join(home, ".bashrc");
    fs.writeFileSync(file, "mine\n");
    const none = harness(home);
    expect(
      await runCli(["observe", "install", "--shell", "bash", "--profile", file], none.io),
    ).toBe(1);
    expect(none.err.join("\n")).toMatch(/allowlist/i);
    allow(home, false);
    const off = harness(home);
    expect(await runCli(["observe", "install", "--shell", "bash", "--profile", file], off.io)).toBe(
      1,
    );
    expect(fs.readFileSync(file, "utf8")).toBe("mine\n");
  });

  it("takes only powershell or bash, and says how", async () => {
    const home = tmpDir("pb-home-");
    const x = harness(home);
    expect(await runCli(["observe", "install", "--shell", "zsh"], x.io)).toBe(2);
    expect(await runCli(["observe", "install"], harness(home).io)).toBe(2);
    expect(await runCli(["observe", "remove", "--shell", "bash"], harness(home).io)).toBe(2);
  });

  it("with no profile named, goes under the home it was given, never the real one", async () => {
    const home = tmpDir("pb-home-");
    allow(home, true);
    const x = harness(home);
    expect(await runCli(["observe", "install", "--shell", "bash"], x.io)).toBe(0);
    expect(fs.existsSync(path.join(home, ".bashrc"))).toBe(true);
    const ps = harness(home);
    expect(await runCli(["observe", "install", "--shell", "powershell"], ps.io)).toBe(0);
    expect(
      fs.existsSync(
        path.join(home, "Documents", "WindowsPowerShell", "Microsoft.PowerShell_profile.ps1"),
      ),
    ).toBe(true);
  });
});
