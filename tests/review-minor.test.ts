import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { folderRefusal } from "../src/install/bootstrap.js";
import { applyProfile } from "../src/observer/profile.js";
import { snippetFor } from "../src/observer/shell-snippets.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// Review fixes, minor items: the weekly list without a terminal, profile file modes and folder
// refusals at bootstrap.

afterEach(cleanup);
afterEach(() => vi.restoreAllMocks());

function piped(w: LearningWorld, cwd: string) {
  const out: string[] = [];
  const io: CliIo = {
    out: (t) => out.push(t),
    err: () => undefined,
    readStdin: () => Promise.resolve("{}"),
    startMcp: () => Promise.resolve(),
    env: { PROJECT_BRAIN_HOME: w.storeDir },
    cwd,
    moduleDir: tmpDir("pb-module-"),
    bundlePath: path.join(w.storeDir, "brain.mjs"),
    home: w.home,
    appData: w.home,
    confirm: () => Promise.resolve(false),
    interactive: false,
    now: w.clock,
  };
  return { io, out };
}

describe("brain review --weekly without a terminal", () => {
  it("lists this folder's project only, never another project's text", async () => {
    const w = learningWorld();
    w.service.recordLearning({
      cwd: w.vault,
      hostSession: w.mcp("vault-session"),
      input: {
        items: [
          {
            type: "fact",
            text: "The vault signer rotates its ledger keys quarterly.",
            triggers: ["vault signer"],
            source: "observed",
            basis: "own-action",
            evidence: [{ kind: "file", pointer: "notes/vault.md" }],
          },
        ],
      },
    });
    w.service.archiveEntry({ id: "depot-pallets" });

    const shop = piped(w, w.shop);
    expect(await runCli(["review", "--weekly"], shop.io)).toBe(0);
    const seen = shop.out.join("");
    expect(seen).not.toContain("vault signer");
    expect(seen).not.toContain("depot-pallets");

    const vault = piped(w, w.vault);
    await runCli(["review", "--weekly"], vault.io);
    expect(vault.out.join("")).toContain("vault signer");

    const nowhere = piped(w, w.outside);
    await runCli(["review", "--weekly"], nowhere.io);
    expect(nowhere.out.join("")).not.toContain("vault signer");
  });
});

describe("the profile writer keeps the file mode", () => {
  it("gives the rewritten profile and its backup the old mode", () => {
    const file = path.join(tmpDir("pb-profile-"), ".bashrc");
    fs.writeFileSync(file, "export A=1\n");
    const mode = fs.statSync(file).mode & 0o777;
    const chmod = vi.spyOn(fs, "chmodSync");
    const written = applyProfile(
      "bash",
      file,
      snippetFor("bash", "C:/tmp/pb/observe/spool.tsv", "C:/tmp/pb/observe/roots.txt"),
      { now: new Date("2026-12-09T10:00:00.000Z") },
    );
    const calls = chmod.mock.calls.map((c) => [String(c[0]), c[1]]);
    expect(calls).toContainEqual([written.backup, mode]);
    expect(calls.some(([name, m]) => String(name).includes(".tmp-") && m === mode)).toBe(true);
  });
});

describe("folders bootstrap refuses", () => {
  it("a parent of the user profile", () => {
    const base = tmpDir("pb-users-");
    const home = path.join(base, "someone");
    fs.mkdirSync(home);
    expect(folderRefusal(base, home)).toMatch(/profile/);
    expect(folderRefusal(home, home)).toMatch(/profile/);
    const project = path.join(home, "work");
    fs.mkdirSync(project);
    expect(folderRefusal(project, home)).toBeNull();
  });

  it("a link that leads into a system folder or to the profile's parent", () => {
    const base = tmpDir("pb-links-");
    const home = path.join(base, "home", "someone");
    fs.mkdirSync(home, { recursive: true });
    const system =
      process.platform === "win32" ? (process.env["SystemRoot"] ?? "C:\\Windows") : "/usr";
    const toSystem = path.join(base, "system-link");
    fs.symlinkSync(system, toSystem, "junction");
    expect(folderRefusal(toSystem, home)).toMatch(/system folder/);
    const toParent = path.join(base, "parent-link");
    fs.symlinkSync(path.join(base, "home"), toParent, "junction");
    expect(folderRefusal(toParent, home)).toMatch(/profile/);
  });
});
