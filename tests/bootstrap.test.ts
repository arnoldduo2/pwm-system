import fs from "node:fs";
import path from "node:path";
import * as z from "zod/v4";
import { afterEach, describe, expect, it } from "vitest";
import { allowlistDir, allowlistFile, loadAllowlist } from "../src/config/allowlist.js";
import { runCli, type CliIo } from "../src/cli/main.js";
import { BootstrapAnswers } from "../src/install/bootstrap.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// The bootstrap prompt and `brain bootstrap apply` (wave 4, Task 8).

afterEach(cleanup);

function cli(w: LearningWorld, answers: string[] | null) {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const io: CliIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    readStdin: () => Promise.resolve("{}"),
    startMcp: () => Promise.resolve(),
    env: { PROJECT_BRAIN_HOME: w.storeDir },
    cwd: w.outside,
    moduleDir: tmpDir("pb-module-"),
    bundlePath: path.join(w.storeDir, "brain.mjs"),
    home: w.home,
    appData: w.home,
    confirm: () => Promise.resolve(true),
    ...(answers === null
      ? {}
      : {
          ask: (question: string) => {
            asked.push(question);
            return Promise.resolve(answers.shift() ?? "n");
          },
        }),
    interactive: answers !== null,
    now: w.clock,
  };
  return { io, out, err, asked };
}

function answersFile(body: unknown): string {
  const file = path.join(tmpDir("pb-answers-"), "answers.json");
  fs.writeFileSync(file, JSON.stringify(body));
  return file;
}

function world() {
  const w = learningWorld();
  const a = tmpDir("pb-root-a-");
  const b = tmpDir("pb-root-b-");
  return { w, a, b };
}

const FACT = {
  text: "The shop's nightly export writes into the quarry folder.",
  triggers: ["nightly export"],
  project: "shop",
};

describe("brain bootstrap apply", () => {
  it("writes nothing when every answer is n", async () => {
    const { w, a, b } = world();
    const file = answersFile({
      version: 1,
      projectRoots: [a, b],
      allowlist: { roots: [a, b], shell: true, transcripts: true },
      facts: [FACT],
    });
    const before = w.service.listProjects().length;
    const owner = cli(w, ["n", "n", "n", "n", "n", "n"]);
    expect(await runCli(["bootstrap", "apply", file], owner.io)).toBe(0);
    expect(w.service.listProjects()).toHaveLength(before);
    expect(loadAllowlist(allowlistDir(w.home)).state).toBe("absent");
    expect(owner.asked.length).toBe(6);
  });

  it("registers the roots and allowlists them on y, and a second run adds nothing", async () => {
    const { w, a, b } = world();
    const file = answersFile({
      version: 1,
      projectRoots: [a, b],
      allowlist: { roots: [a, b], shell: true, transcripts: true },
      facts: [FACT],
    });
    const before = w.service.listProjects().length;
    const first = cli(w, ["y", "y", "y", "y", "y", "y"]);
    expect(await runCli(["bootstrap", "apply", file], first.io)).toBe(0);
    expect(w.service.listProjects()).toHaveLength(before + 2);
    const list = loadAllowlist(allowlistDir(w.home));
    expect(list.state === "ok" && list.roots.length).toBe(2);
    expect(list.state === "ok" && list.shell).toBe(true);
    const text = (id: string) => w.service.getEntry({ cwd: w.shop, id }).entry;
    const idMatch = /"(boot-[0-9a-f]+)"/.exec(first.out.join("\n"));
    const fact = text(idMatch?.[1] ?? "");
    expect(fact.source).toBe("stated");
    expect(fact.confidence).toBe(5);
    expect(fact.scope).toBe("project");
    // The entry's history says where it came from.
    const history = w.service.getRevisionHistory({ cwd: w.shop, id: idMatch?.[1] ?? "" });
    expect(history[0]?.reason).toMatch(/bootstrap/i);
    const second = cli(w, ["y", "y", "y", "y", "y", "y"]);
    expect(await runCli(["bootstrap", "apply", file], second.io)).toBe(0);
    expect(w.service.listProjects()).toHaveLength(before + 2);
    const again = loadAllowlist(allowlistDir(w.home));
    expect(again.state === "ok" && again.roots.length).toBe(2);
  });

  it("keeps a root already in the allowlist", async () => {
    const { w, a, b } = world();
    const dir = allowlistDir(w.home);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      allowlistFile(dir),
      JSON.stringify({ version: 1, roots: [b], observe: { shell: false, transcripts: true } }),
    );
    const file = answersFile({
      version: 1,
      projectRoots: [],
      allowlist: { roots: [a], shell: false, transcripts: true },
      facts: [],
    });
    const owner = cli(w, ["y"]);
    expect(await runCli(["bootstrap", "apply", file], owner.io)).toBe(0);
    const list = loadAllowlist(dir);
    expect(list.state === "ok" && list.roots.map((r) => path.resolve(r)).sort()).toEqual(
      [path.resolve(a), path.resolve(b)].sort(),
    );
  });

  it("refuses a drive root, a system folder, the profile, a missing path, a secret and a decision", async () => {
    const { w, a } = world();
    const key = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
    const system =
      process.platform === "win32" ? (process.env["SystemRoot"] ?? "C:\\Windows") : "/etc";
    const drive = process.platform === "win32" ? "C:\\" : "/";
    const file = answersFile({
      version: 1,
      projectRoots: [drive, w.home, path.join(a, "does-not-exist")],
      allowlist: { roots: [system], shell: false, transcripts: true },
      facts: [
        {
          text: `The deploy key is ${key} for the bucket.`,
          triggers: ["deploy key"],
          project: "shop",
        },
        {
          text: "We decided to use Flutter for the mobile app from now on.",
          triggers: ["mobile"],
          project: "shop",
        },
      ],
    });
    const before = w.service.listProjects().length;
    const owner = cli(w, []);
    expect(await runCli(["bootstrap", "apply", file], owner.io)).toBe(1);
    expect(owner.asked).toEqual([]);
    const printed = owner.out.join("\n") + owner.err.join("\n");
    expect(printed.match(/refused/gi)?.length).toBeGreaterThanOrEqual(6);
    expect(printed).toMatch(/decision/i);
    expect(w.service.listProjects()).toHaveLength(before);
    expect(loadAllowlist(allowlistDir(w.home)).state).toBe("absent");
    expect(w.rawStore()).not.toContain(key);
  });

  it("is refused without a terminal, and reads a file that does not fit the schema as an error", async () => {
    const { w, a } = world();
    const good = answersFile({
      version: 1,
      projectRoots: [a],
      allowlist: { roots: [a], shell: false, transcripts: true },
      facts: [],
    });
    const agent = cli(w, null);
    expect(await runCli(["bootstrap", "apply", good], agent.io)).toBe(1);
    expect(loadAllowlist(allowlistDir(w.home)).state).toBe("absent");
    const bad = answersFile({ version: 2, projectRoots: "x" });
    const owner = cli(w, []);
    expect(await runCli(["bootstrap", "apply", bad], owner.io)).toBe(2);
  });
});

describe("the bootstrap prompt", () => {
  const prompt = fs.readFileSync(
    path.resolve(import.meta.dirname, "..", "docs", "bootstrap-prompt.md"),
    "utf8",
  );

  it("says it never asks for or stores a credential", () => {
    expect(prompt).toContain(
      "This prompt never asks for a credential and nothing here stores one.",
    );
  });

  it("holds the answers schema, the same as the one apply checks", () => {
    const block = /<!-- schema:start -->\s*```json\s*([\s\S]*?)```\s*<!-- schema:end -->/.exec(
      prompt,
    );
    expect(block).not.toBeNull();
    const embedded: unknown = JSON.parse(block?.[1] ?? "null");
    expect(embedded).toEqual(z.toJSONSchema(BootstrapAnswers));
  });
});
