import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../../src/cli/main.js";
import { createBrainService } from "../../src/service/brain-service.js";
import { DB_FILENAME, openDb } from "../../src/storage/db.js";
import { cleanup, repoRoot, tmpDir } from "../helpers.js";

/**
 * The installed plugin, end to end: `brain install --host opencode` into a temp home, then the
 * INSTALLED index.js loaded by plain Node with a stub of the host's package, driven against the
 * installed brain.mjs and a temp store. Neither OpenCode nor any real folder is touched.
 */

afterEach(cleanup);

const bundlePath = path.join(repoRoot, "plugin", "server", "brain.mjs");
const fixture = path.join(repoRoot, "tests", "fixtures", "opencode");

interface Report {
  readonly mcp: { command: string[]; environment: Record<string, string> };
  readonly skill: { path: string; content: string };
  readonly steps: Record<string, Record<string, string>>;
  readonly stamped: unknown;
  readonly took: Record<string, number>;
  readonly logs: string[];
  readonly tools: string[];
  readonly proposal: string;
}

describe("the installed OpenCode plugin", () => {
  it("delivers context, captures work, reminds once and closes on delete", async () => {
    const home = tmpDir("pb-oc-e2e-home-");
    const project = tmpDir("pb-oc-e2e-proj-");
    const storeDir = path.join(tmpDir("pb-oc-e2e-store-"), "store");
    createBrainService({ env: {}, home, storeFlag: storeDir }).seed({
      version: 1,
      projects: [{ id: "proj", name: "Proj", root: project }],
      entries: [
        {
          id: "proj-billing",
          scope: "project",
          scopeKey: "proj",
          type: "procedure",
          stability: "decision",
          triggers: ["deploy billing"],
          fact: "Deploy billing only after the migration has run on staging.",
        },
      ],
    });
    const out: string[] = [];
    const io: CliIo = {
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      readStdin: () => Promise.resolve(""),
      startMcp: () => Promise.resolve(),
      confirm: () => Promise.resolve(false),
      interactive: false,
      env: {},
      cwd: tmpDir("pb-oc-e2e-cwd-"),
      moduleDir: path.dirname(bundlePath),
      bundlePath,
      nodePath: process.execPath,
      home,
      appData: path.join(home, "AppData", "Roaming"),
    };
    expect(await runCli(["install", "--host", "opencode", "--yes"], io), out.join("\n")).toBe(0);

    // The host provides its package; here a stub stands above the plugin folder.
    fs.cpSync(
      path.join(fixture, "host-stub"),
      path.join(home, ".config", "node_modules", "@opencode", "plugin"),
      { recursive: true },
    );
    const installed = path.join(home, ".config", "opencode", "plugins", "project-brain");

    const env: Record<string, string | undefined> = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.startsWith("PROJECT_BRAIN") && !key.startsWith("XDG_"),
      ),
    );
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.join(home, "AppData", "Roaming"),
      LOCALAPPDATA: path.join(home, "AppData", "Local"),
      PROJECT_BRAIN_HOME: storeDir,
    });
    const driven = spawnSync(
      process.execPath,
      [
        path.join(fixture, "drive-plugin.mjs"),
        pathToFileURL(path.join(installed, "index.js")).href,
        project,
      ],
      { env, cwd: home, encoding: "utf8", timeout: 60_000 },
    );
    expect(driven.status, driven.stderr).toBe(0);
    const report = JSON.parse(driven.stdout) as Report;

    expect(report.logs).toEqual([]);
    expect(report.mcp.command).toEqual([
      process.execPath,
      path.join(installed, "brain.mjs"),
      "mcp",
    ]);
    expect(report.skill.path.startsWith(installed)).toBe(true);
    expect(report.skill.content).toContain("get_context");

    const { first, ended, second, secondEnd } = report.steps;
    expect(first?.["project-brain-session"]).toContain("ses-");
    expect(first?.["project-brain-context"]).toContain("proj-billing");
    expect(report.stamped).toEqual({ projectBrain: true });
    expect(ended?.["project-brain-capture"]).toContain("submit_proposal");
    expect(ended?.["project-brain-capture"]).not.toMatch(/OWNER-WORDS|stated/);
    // The reminder is there when the next prompt runs, and gone after that turn.
    expect(second?.["project-brain-capture"]).toBeDefined();
    expect(secondEnd?.["project-brain-capture"]).toBeUndefined();

    // The registered MCP server runs, offers no approval tool, and stores nothing as stated.
    expect(report.tools).toContain("submit_proposal");
    expect(report.tools.filter((t) => /approve|reject_proposal|resolve_conflict/.test(t))).toEqual(
      [],
    );
    expect(report.proposal).toMatch(/queued/);

    const db = openDb(path.join(storeDir, DB_FILENAME));
    try {
      const all = (sql: string) => db.sqlite.prepare(sql).all();
      const sessions = all("SELECT ended_at, capture_mark FROM session WHERE host = 'opencode'");
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.["ended_at"]).not.toBeNull();
      expect(sessions[0]?.["capture_mark"]).toBe("msg_5");
      expect(all("SELECT outcome FROM task_capture")).toEqual([{ outcome: "asked" }]);
      expect(all("SELECT title FROM artifact")).toHaveLength(1);
      expect(all("SELECT source_class AS s FROM proposal")).toEqual([{ s: "observed" }]);
      const records = JSON.stringify(all("SELECT title, body FROM session_record"));
      expect(records).toContain("Observed");
      const everything = JSON.stringify(
        [
          "session_record",
          "proposal",
          "task_capture",
          "checkpoint",
          "activity_note",
          "retrieval_trace",
          "audit_event",
        ].map((table) => all(`SELECT * FROM ${table}`)),
      );
      expect(everything).not.toMatch(/OWNER-WORDS|SYNTHETIC-WORDS/);
    } finally {
      db.close();
    }
    // Nothing was written into the real or temp host config beyond the plugin folder.
    expect(fs.readdirSync(path.join(home, ".config", "opencode"))).toEqual(["plugins"]);
  }, 90_000);
});
