import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DATA_LABEL } from "../render/pack-text.js";
import { runCli, type CliIo } from "./main.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

interface Captured {
  out: string[];
  err: string[];
  mcpStarted: number;
}

function harness(overrides: Partial<CliIo> = {}): { io: CliIo; seen: Captured } {
  const seen: Captured = { out: [], err: [], mcpStarted: 0 };
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pb-cli-"));
  dirs.push(home);
  const io: CliIo = {
    out: (t) => seen.out.push(t),
    err: (t) => seen.err.push(t),
    readStdin: () => Promise.resolve("{}"),
    startMcp: () => {
      seen.mcpStarted += 1;
      return Promise.resolve();
    },
    env: { PROJECT_BRAIN_HOME: path.join(home, "store") },
    cwd: import.meta.dirname,
    moduleDir: import.meta.dirname,
    bundlePath: "C:\\repo\\plugin\\server\\brain.mjs",
    home,
    appData: path.join(home, "AppData", "Roaming"),
    // A test run has no terminal, as when an agent runs the command through a shell tool.
    confirm: () => Promise.resolve(false),
    interactive: false,
    ...overrides,
  };
  return { io, seen };
}

describe("brain CLI", () => {
  it("status prints the service status as JSON", async () => {
    const { io, seen } = harness();
    expect(await runCli(["status"], io)).toBe(0);
    const status = JSON.parse(seen.out.join("")) as { stage: string; store: { source: string } };
    expect(status.stage).toBe("learning");
    expect(status.store.source).toBe("env");
  });

  it("--store overrides the store location", async () => {
    const { io, seen } = harness();
    await runCli(["status", "--store", path.join(io.home, "elsewhere")], io);
    const status = JSON.parse(seen.out.join("")) as { store: { source: string; dir: string } };
    expect(status.store).toMatchObject({ source: "flag", dir: path.join(io.home, "elsewhere") });
  });

  it("context prints a pack and needs a task", async () => {
    const { io, seen } = harness();
    expect(await runCli(["context", "add", "a", "migration", "--role", "architect"], io)).toBe(0);
    const pack = JSON.parse(seen.out.join("")) as {
      kind: string;
      resolution: { taskFrame: { text: string; role: string } };
    };
    expect(pack.kind).toBe("context-pack");
    expect(pack.resolution.taskFrame).toMatchObject({ text: "add a migration", role: "architect" });
    expect(await runCli(["context"], io)).toBe(2);
  });

  it("hook always exits 0, printing the labelled block only when there is something to say", async () => {
    const { io, seen } = harness();
    expect(await runCli(["hook", "session-start"], io)).toBe(0);
    expect(seen.out.join("\n")).toContain(DATA_LABEL);

    const quiet = harness({ readStdin: () => Promise.reject(new Error("no stdin")) });
    expect(await runCli(["hook", "user-prompt-submit"], quiet.io)).toBe(0);
    expect(quiet.seen.out).toEqual([]);
    expect(quiet.seen.err).toEqual([]);

    const off = harness({ env: { PROJECT_BRAIN_DISABLED: "1" } });
    expect(await runCli(["hook", "session-start"], off.io)).toBe(0);
    expect(off.seen.out).toEqual([]);
  });

  it("mcp starts the server and reports that the process must stay alive", async () => {
    const { io, seen } = harness();
    expect(await runCli(["mcp"], io)).toBeNull();
    expect(seen.mcpStarted).toBe(1);
  });

  it("install shows the change and writes nothing without --yes", async () => {
    const { io, seen } = harness();
    const file = path.join(io.home, ".cursor", "mcp.json");
    expect(await runCli(["install", "--host", "cursor"], io)).toBe(0);
    const text = seen.out.join("\n");
    expect(text).toContain(file);
    expect(text).toContain('"C:/repo/plugin/server/brain.mjs"');
    expect(text).toContain("Nothing was written");
    expect(text).toContain("project-brain:start");
    expect(fs.existsSync(file)).toBe(false);
  });

  it("install --yes then uninstall --yes round-trips a host config", async () => {
    const { io } = harness();
    const file = path.join(io.home, "claude_desktop_config.json");
    const original = '{\n  "globalShortcut": "Ctrl+Space"\n}\n';
    fs.writeFileSync(file, original);
    expect(
      await runCli(["install", "--host", "claude-desktop", "--config", file, "--yes"], io),
    ).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toContain("project-brain");
    expect(
      await runCli(["uninstall", "--host", "claude-desktop", "--config", file, "--yes"], io),
    ).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(original);
  });

  it("prints the host's own command for hosts that manage their config, and never edits them", async () => {
    const { io, seen } = harness();
    expect(await runCli(["install", "--host", "codex", "--yes"], io)).toBe(0);
    expect(seen.out.join("\n")).toContain(
      "codex mcp add project-brain -- node C:/repo/plugin/server/brain.mjs mcp",
    );
    expect(fs.readdirSync(io.home)).toEqual([]);
  });

  it("says plainly that ChatGPT web cannot use a local install", async () => {
    const { io, seen } = harness();
    await runCli(["install", "--host", "chatgpt-web"], io);
    expect(seen.out.join("\n")).toMatch(/only connects to remote HTTPS/);
  });

  it("rejects an unknown host or command", async () => {
    const { io, seen } = harness();
    expect(await runCli(["install", "--host", "nope"], io)).toBe(2);
    expect(seen.err.join("\n")).toContain("claude-code");
    expect(await runCli(["frobnicate"], io)).toBe(2);
    expect(await runCli([], io)).toBe(0);
  });
});
