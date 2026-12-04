import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HOSTS, SERVER_NAME, findHost, type McpEntry } from "./hosts.js";
import {
  applyInstall,
  applyUninstall,
  backupPath,
  describeChange,
  planInstall,
  planUninstall,
  readIfExists,
  receiptPath,
} from "./write-config.js";

const dirs: string[] = [];
function tmpFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-install-"));
  dirs.push(dir);
  return path.join(dir, name);
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const entry: McpEntry = { command: "node", args: ["C:/x/brain.mjs", "mcp"] };
const KEY = "mcpServers";
const ORIGINAL = `{
    "theme": "dark",
    "mcpServers": {
        "other": { "command": "python", "args": ["srv.py"], "env": { "KEEP": "me" } }
    }
}
`;

function parse(text: string): Record<string, Record<string, unknown>> {
  return JSON.parse(text) as Record<string, Record<string, unknown>>;
}

function install(file: string, e: McpEntry = entry): void {
  applyInstall(file, planInstall(readIfExists(file), KEY, SERVER_NAME, e));
}

function uninstall(file: string): string {
  return applyUninstall(file, planUninstall(readIfExists(file), KEY, SERVER_NAME));
}

describe("planning a JSON config change", () => {
  it("adds only our server and preserves every other setting", () => {
    const plan = planInstall(ORIGINAL, KEY, SERVER_NAME, entry);
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.changed).toBe(true);
    expect(plan.hadEntry).toBe(false);
    const after = parse(plan.after);
    expect(after["theme"]).toBe("dark");
    expect(after[KEY]?.["other"]).toEqual(parse(ORIGINAL)[KEY]?.["other"]);
    expect(after[KEY]?.[SERVER_NAME]).toEqual({ command: "node", args: ["C:/x/brain.mjs", "mcp"] });
  });

  it("is idempotent: a second install changes nothing", () => {
    const first = planInstall(ORIGINAL, KEY, SERVER_NAME, entry);
    if (!first.ok) throw new Error(first.reason);
    expect(planInstall(first.after, KEY, SERVER_NAME, entry)).toMatchObject({ changed: false });
  });

  it("shows only our entry as the change and keeps the file's indentation", () => {
    const plan = planInstall(ORIGINAL, KEY, SERVER_NAME, entry);
    const text = describeChange(plan);
    expect(text).toContain(`+ "${SERVER_NAME}": {`);
    expect(text).not.toContain("KEEP");
    if (!plan.ok) throw new Error(plan.reason);
    expect(plan.after).toContain(`\n    "theme": "dark"`);
  });

  it("shows the old entry being replaced when ours is already there with other values", () => {
    const first = planInstall(ORIGINAL, KEY, SERVER_NAME, entry);
    if (!first.ok) throw new Error(first.reason);
    const moved = planInstall(first.after, KEY, SERVER_NAME, {
      ...entry,
      args: ["D:/y.mjs", "mcp"],
    });
    if (!moved.ok) throw new Error(moved.reason);
    expect(moved.hadEntry).toBe(true);
    expect(describeChange(moved)).toContain('-     "C:/x/brain.mjs"');
    expect(describeChange(moved)).toContain('+     "D:/y.mjs"');
  });

  it("creates the file when it does not exist, with host extras and a store location", () => {
    const plan = planInstall(
      null,
      KEY,
      SERVER_NAME,
      { ...entry, env: { PROJECT_BRAIN_HOME: "D:/somewhere" } },
      { type: "stdio" },
    );
    if (!plan.ok) throw new Error(plan.reason);
    expect(parse(plan.after)[KEY]?.[SERVER_NAME]).toEqual({
      type: "stdio",
      command: "node",
      args: ["C:/x/brain.mjs", "mcp"],
      env: { PROJECT_BRAIN_HOME: "D:/somewhere" },
    });
  });

  it("reads a file that starts with a byte-order mark", () => {
    expect(planInstall(`\uFEFF{"a": 1}`, KEY, SERVER_NAME, entry).ok).toBe(true);
  });

  it("refuses a file with comments, a non-object, or a non-object server map", () => {
    expect(planInstall('{ // note\n "a": 1 }', KEY, SERVER_NAME, entry).ok).toBe(false);
    expect(planInstall("[1,2]", KEY, SERVER_NAME, entry).ok).toBe(false);
    expect(planInstall('{"mcpServers": 5}', KEY, SERVER_NAME, entry).ok).toBe(false);
  });

  it("uninstall is a no-op when we are not registered or the file is missing", () => {
    expect(planUninstall(ORIGINAL, KEY, SERVER_NAME)).toMatchObject({ changed: false });
    expect(planUninstall(null, KEY, SERVER_NAME)).toMatchObject({ changed: false });
  });
});

describe("writing and undoing a config change", () => {
  it("uninstall puts the original back byte for byte and cleans up", () => {
    const file = tmpFile("config.json");
    fs.writeFileSync(file, ORIGINAL);
    install(file);
    expect(fs.readFileSync(file, "utf8")).toContain(SERVER_NAME);
    expect(fs.readFileSync(backupPath(file), "utf8")).toBe(ORIGINAL);

    expect(uninstall(file)).toBe("restored-original");
    expect(fs.readFileSync(file, "utf8")).toBe(ORIGINAL);
    expect(fs.existsSync(backupPath(file))).toBe(false);
    expect(fs.existsSync(receiptPath(file))).toBe(false);
    expect(fs.readdirSync(path.dirname(file))).toEqual(["config.json"]);
  });

  it("restores the original even when installed with a different entry than uninstall would compute", () => {
    const file = tmpFile("config.json");
    fs.writeFileSync(file, ORIGINAL);
    install(file, { ...entry, env: { PROJECT_BRAIN_HOME: "D:/brain" } });
    expect(uninstall(file)).toBe("restored-original");
    expect(fs.readFileSync(file, "utf8")).toBe(ORIGINAL);
  });

  it("after the user edited the file, removes only our entry and keeps both their edit and the backup", () => {
    const file = tmpFile("config.json");
    fs.writeFileSync(file, ORIGINAL);
    install(file);
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"dark"', '"light"'));

    expect(uninstall(file)).toBe("removed-entry");
    const after = parse(fs.readFileSync(file, "utf8"));
    expect(after["theme"]).toBe("light");
    expect(after[KEY]?.[SERVER_NAME]).toBeUndefined();
    expect(after[KEY]?.["other"]).toBeDefined();
    expect(fs.readFileSync(backupPath(file), "utf8")).toBe(ORIGINAL);
  });

  it("deletes a file the install created, instead of leaving an empty shell behind", () => {
    const file = tmpFile("mcp.json");
    install(file);
    expect(fs.existsSync(backupPath(file))).toBe(false);
    expect(uninstall(file)).toBe("deleted-file");
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readdirSync(path.dirname(file))).toEqual([]);
  });

  it("refreshes the backup when the user removed our entry by hand and installs again", () => {
    const file = tmpFile("config.json");
    fs.writeFileSync(file, ORIGINAL);
    install(file);
    const later =
      '{\n  "theme": "dark",\n  "mcpServers": { "added-later": { "command": "x" } }\n}\n';
    fs.writeFileSync(file, later);
    install(file);
    expect(fs.readFileSync(backupPath(file), "utf8")).toBe(later);
    expect(uninstall(file)).toBe("restored-original");
    expect(fs.readFileSync(file, "utf8")).toBe(later);
  });

  it("updating our own entry keeps the pre-install backup", () => {
    const file = tmpFile("config.json");
    fs.writeFileSync(file, ORIGINAL);
    install(file);
    install(file, { ...entry, args: ["D:/moved.mjs", "mcp"] });
    expect(fs.readFileSync(backupPath(file), "utf8")).toBe(ORIGINAL);
    expect(uninstall(file)).toBe("restored-original");
    expect(fs.readFileSync(file, "utf8")).toBe(ORIGINAL);
  });

  it("leaves no temporary file behind", () => {
    const file = tmpFile("config.json");
    fs.writeFileSync(file, ORIGINAL);
    install(file);
    expect(fs.readdirSync(path.dirname(file)).some((f) => f.endsWith(".tmp"))).toBe(false);
  });
});

describe("host registry", () => {
  it("covers every host the owner listed, each with a way to register the server", () => {
    const ids = HOSTS.map((h) => h.id);
    for (const id of [
      "claude-code",
      "claude-desktop",
      "codex",
      "chatgpt-desktop",
      "chatgpt-web",
      "antigravity",
      "gemini-cli",
      "hermes",
      "opencode",
    ]) {
      expect(ids).toContain(id);
    }
    expect(new Set(ids).size).toBe(ids.length);
    for (const host of HOSTS) {
      if (host.method === "json-merge") {
        expect(host.configFile, host.id).toBeDefined();
        expect(host.serversKey, host.id).toBeDefined();
      } else if (host.method === "host-cli") {
        expect(host.cliCommand?.(entry), host.id).toContain(SERVER_NAME);
      } else if (host.method === "plugin") {
        expect(host.pluginDirs, host.id).toBeDefined();
      } else {
        expect(host.manualSteps?.(entry).length, host.id).toBeGreaterThan(0);
      }
    }
  });

  it("claims automatic injection today for Claude Code and OpenCode", () => {
    expect(HOSTS.filter((h) => h.today === "B").map((h) => h.id)).toEqual([
      "claude-code",
      "opencode",
    ]);
    expect(findHost("codex")?.potential).toBe("B");
    expect(findHost("nope")).toBeUndefined();
  });

  it("never edits the hosts that manage their own config or keep secrets in it", () => {
    for (const id of [
      "codex",
      "gemini-cli",
      "opencode",
      "antigravity",
      "hermes",
      "chatgpt-desktop",
      "chatgpt-web",
    ]) {
      expect(findHost(id)?.method, id).not.toBe("json-merge");
    }
  });
});
