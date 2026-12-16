import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { keptFromCommand } from "../src/observer/spool.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { sessionIdFor } from "../src/sessions/ledger.js";
import { DB_FILENAME, openDb, schemaVersion } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

// One trace id per task: what was retrieved, which tools ran, what was written.

afterEach(cleanup);

const PROMPT = "how do we round vat on the invoice";

const sid = (host: string) => sessionIdFor("claude-code", host);

interface Row {
  readonly trace: string;
  readonly session: string | null;
  readonly kind: string;
  readonly ref: string | null;
  readonly detail: string;
}

function events(w: LearningWorld): Row[] {
  return w.withDb(
    (db) =>
      db.sqlite
        .prepare(
          `SELECT t.id AS trace, t.session_id AS session, e.kind, e.ref, e.detail
           FROM trace_event e JOIN task_trace t ON t.id = e.trace_id ORDER BY e.id`,
        )
        .all() as unknown as Row[],
  );
}

const traceIds = (w: LearningWorld): string[] =>
  w.withDb((db) =>
    db.sqlite
      .prepare("SELECT id FROM task_trace ORDER BY rowid")
      .all()
      .map((r) => String(r["id"])),
  );

/** The kinds in order, each run of one kind once. */
const shape = (rows: readonly Row[]): string[] =>
  rows.map((r) => r.kind).filter((k, i, all) => k !== all[i - 1]);

const tools = (rows: readonly Row[]) =>
  rows.filter((r) => r.kind === "tool").map((r) => JSON.parse(r.detail) as unknown);

function hooks(w: LearningWorld, session: string, service = w.service) {
  const adapter = createClaudeCodeAdapter(service, w.shop, { home: w.home });
  const send = (event: string, body: Record<string, unknown>) =>
    adapter.handle(event, JSON.stringify({ session_id: session, cwd: w.shop, ...body }));
  return {
    start: () => send("session-start", { source: "startup" }),
    prompt: (text = PROMPT) => send("user-prompt-submit", { prompt: text }),
    run: (command: string, extra: Record<string, unknown> = {}) =>
      send("tool-result", { tool_name: "Bash", tool_input: { command }, ...extra }),
    fail: (command: string, error = "exit 1", extra: Record<string, unknown> = {}) =>
      send("tool-failure", {
        tool_name: "Bash",
        tool_input: { command },
        error,
        ...extra,
      }),
    wrote: (tool: string, input: Record<string, unknown>) =>
      send("post-tool-use", { tool_name: tool, tool_input: input }),
    send,
  };
}

/** `record_learning` from the server process Claude Code launched. */
function learn(w: LearningWorld, text: string, server = "server-1", service = w.service) {
  return service.recordLearning({
    cwd: w.shop,
    hostSession: w.mcp(server),
    input: {
      items: [
        {
          type: "fact",
          text,
          triggers: ["trace test"],
          source: "observed",
          basis: "own-action",
          evidence: [{ kind: "file", pointer: "notes/session.md" }],
        },
      ],
    },
  });
}

describe("one trace per task", () => {
  it("holds the retrieval, the command and the write of one prompt, in order", () => {
    const w = learningWorld();
    const claude = hooks(w, "s1");
    claude.start();
    claude.prompt();
    claude.run("pnpm test --filter billing");
    learn(w, "The quarry export writes zebra manifests nightly.");

    expect(traceIds(w)).toHaveLength(1);
    const rows = events(w);
    expect(shape(rows)).toEqual(["retrieval", "route", "tool", "write"]);
    expect(rows.every((r) => r.session === sid("s1"))).toBe(true);
    expect(tools(rows)).toEqual([{ tool: "Bash", program: "pnpm", subcommand: "test", ok: true }]);
    w.withDb((db) => {
      const retrieval = db.sqlite
        .prepare("SELECT session_id FROM retrieval_trace WHERE id = ?")
        .get(Number(rows[0]?.ref));
      expect(retrieval?.["session_id"]).toBe(sid("s1"));
      const kinds = rows
        .filter((r) => r.kind === "write")
        .map(
          (r) =>
            db.sqlite.prepare("SELECT kind FROM audit_event WHERE id = ?").get(Number(r.ref))?.[
              "kind"
            ],
        );
      expect(kinds).toContain("learn.pass");
      expect(db.sqlite.prepare("SELECT host, project_id FROM task_trace").get()).toEqual({
        host: "claude-code",
        project_id: "shop",
      });
    });
  });

  it("opens a new trace for each prompt, and get_context joins it", () => {
    const w = learningWorld();
    const claude = hooks(w, "s1");
    claude.start();
    claude.prompt();
    claude.run("git status");
    claude.prompt("what is the ledger format");
    claude.run("git diff");
    w.service.getContext({ task: "ledger format", cwd: w.shop, hostSession: w.mcp("server-1") });

    const ids = traceIds(w);
    expect(ids).toHaveLength(2);
    const rows = events(w);
    expect(rows.filter((r) => r.trace === ids[0]).map((r) => r.kind)).toEqual([
      "retrieval",
      "route",
      "tool",
    ]);
    expect(rows.filter((r) => r.trace === ids[1]).map((r) => r.kind)).toEqual([
      "retrieval",
      "route",
      "tool",
      "retrieval",
    ]);
  });

  it("get_context opens a trace where no prompt did", () => {
    const w = learningWorld();
    const server = { host: "mcp", id: "lone" };
    w.service.getContext({ task: "vat rounding", cwd: w.shop, hostSession: server });
    w.service.getContext({ task: "ledger format", cwd: w.shop, hostSession: server });
    expect(traceIds(w)).toHaveLength(1);
    expect(events(w).map((r) => r.kind)).toEqual(["retrieval", "route", "retrieval"]);
  });

  it("gives no trace to the owner at a terminal or to a caller with no session", () => {
    const w = learningWorld();
    const claude = hooks(w, "s1");
    claude.start();
    const proposal = queuedId(w.propose("The till prints two receipts.", { session: "p" }));
    claude.prompt();
    const before = events(w).length;
    w.service.ownerDecide({ id: proposal, action: "approve" });
    w.service.getContext({ task: "vat rounding", cwd: w.shop });
    expect(events(w)).toHaveLength(before);
    expect(traceIds(w)).toHaveLength(1);
  });
});

describe("what a tool event holds", () => {
  const SECRETS = [
    "hunter2",
    "ghp_FAKE0000FAKE0000FAKE0000FAKE0000FAKE",
    "example.internal",
    "quokka-folder",
    "sk-proj-FAKE0000FAKE0000FAKE0000",
  ];

  it("keeps a program and at most one subcommand word, never arguments, paths or values", () => {
    const w = learningWorld();
    const claude = hooks(w, "s1");
    claude.start();
    claude.prompt();
    claude.run(`git push https://u:${SECRETS[1] ?? ""}@example.internal/repo.git`);
    claude.run("/home/me/quokka-folder/deploy.sh --password hunter2");
    claude.run("PGPASSWORD=hunter2 psql -h example.internal");
    claude.run("export API_KEY=sk-proj-FAKE0000FAKE0000FAKE0000");
    claude.run("sk-proj-FAKE0000FAKE0000FAKE0000 run");
    claude.run("curl -u me:hunter2 https://example.internal/quokka-folder");
    claude.run("node quokka-folder/hunter2.js");
    claude.wrote("Write", { file_path: path.join(w.shop, "quokka-folder", "hunter2.txt") });

    expect(tools(events(w))).toEqual([
      { tool: "Bash", program: "git", subcommand: "push", ok: true },
      { tool: "Bash", program: "deploy", ok: true },
      { tool: "Bash", ok: true },
      { tool: "Bash", ok: true },
      { tool: "Bash", ok: true },
      { tool: "Bash", program: "curl", ok: true },
      { tool: "Bash", program: "node", ok: true },
      { tool: "Write", ok: true },
    ]);
    const stored = JSON.stringify(events(w));
    for (const secret of SECRETS) expect(stored).not.toContain(secret);
  });

  it("reduces a command as shell capture does", () => {
    expect(keptFromCommand("pnpm test")).toEqual({ program: "pnpm", subcommand: "test" });
    expect(keptFromCommand("C:\\tools\\git.exe commit -m hello")).toEqual({
      program: "git",
      subcommand: "commit",
    });
    expect(keptFromCommand("ssh host.example")).toEqual({ program: "ssh", subcommand: null });
    expect(keptFromCommand("git status\nrm secret.txt")).toEqual({
      program: "git",
      subcommand: "status",
    });
    for (const dropped of ["", "$env:TOKEN='x'; git push", "set NAME=value", '"a b" c', "& x"]) {
      expect(keptFromCommand(dropped), dropped).toBeNull();
    }
  });

  it("marks a failed and an interrupted command, and records no file read", () => {
    const w = learningWorld();
    const claude = hooks(w, "s1");
    claude.start();
    claude.prompt();
    claude.fail("pnpm test");
    claude.fail("pnpm build", "stopped", { is_interrupt: true });
    claude.run("pnpm lint", { tool_response: { interrupted: true } });
    claude.wrote("Read", { file_path: path.join(w.shop, "a.ts") });
    claude.wrote("Edit", { file_path: path.join(w.shop, "a.ts") });
    expect(tools(events(w))).toEqual([
      { tool: "Bash", program: "pnpm", subcommand: "test", ok: false },
      { tool: "Bash", program: "pnpm", subcommand: "build", ok: false },
      { tool: "Bash", program: "pnpm", subcommand: "lint", ok: false },
      { tool: "Edit", ok: true },
    ]);
  });

  it("keeps only the name of a hand-off request, whose command has not run", () => {
    const w = learningWorld();
    const claude = hooks(w, "s1");
    claude.start();
    claude.prompt();
    const tool = "mcp__plugin_project-brain_project-brain__request_handoff";
    claude.send("tool-result", { tool_name: tool, tool_input: { command: "sudo reboot" } });
    expect(tools(events(w))).toEqual([{ tool, ok: true }]);
  });
});

describe("the trace never gets in the way", () => {
  it("keeps two sessions of one project apart", () => {
    const w = learningWorld();
    const one = hooks(w, "s1");
    const two = hooks(w, "s2");
    one.start();
    two.start();
    one.prompt();
    two.prompt();
    one.run("git status");
    two.run("git diff");
    const rows = events(w).filter((r) => r.kind === "tool");
    expect(
      rows.map((r) => [r.session, (JSON.parse(r.detail) as { subcommand: string }).subcommand]),
    ).toEqual([
      [sid("s1"), "status"],
      [sid("s2"), "diff"],
    ]);

    // With two live sessions the server cannot tell which is its own: it takes neither trace.
    learn(w, "Marmalade tickets are triaged on Tuesdays.");
    expect(events(w).filter((r) => r.kind === "write")).toEqual([]);
    // Named by the id it was given at session start, it joins that one.
    w.service.getContext({
      task: "vat rounding",
      cwd: w.shop,
      session: sid("s2"),
      hostSession: w.mcp("server-1"),
    });
    const last = events(w).at(-1);
    expect([last?.kind, last?.session]).toEqual(["retrieval", sid("s2")]);
  });

  it("records nothing for a session with no trace", () => {
    const w = learningWorld();
    const claude = hooks(w, "never-prompted");
    expect(claude.run("git status")).toBe("");
    expect(events(w)).toEqual([]);
    expect(traceIds(w)).toEqual([]);
  });

  it("changes no hook output and no write when the trace cannot be written", () => {
    const plain = learningWorld();
    const broken = learningWorld();
    broken.withDb((db) => {
      // Traces still open and bind; only their events cannot be written.
      db.sqlite.exec("DROP TABLE trace_event");
    });
    const out = [plain, broken].map((w) => {
      const claude = hooks(w, "s1");
      claude.start();
      const pack = claude.prompt();
      const ran = claude.run("git status");
      const failed = claude.fail("git push", "Permission denied");
      const report = learn(w, "The lantern build emits cobalt bundles.");
      return { pack, ran, failed, outcomes: report.results.map((r) => r.outcome) };
    });
    expect(out[1]).toEqual(out[0]);
    expect(out[0]?.pack).not.toBe("");
    expect(out[0]?.outcomes).toEqual(["written"]);
  });

  it("keeps a tool's name only when it is plainly a name", () => {
    const w = learningWorld();
    const claude = hooks(w, "s1");
    claude.start();
    claude.prompt();
    for (const name of ["run my tool", "ghp_FAKE0000FAKE0000FAKE0000FAKE0000FAKE"]) {
      claude.send("tool-result", { tool_name: name, tool_input: { command: "ledger" } });
    }
    expect(tools(events(w)).map((t) => (t as { tool: string }).tool)).toEqual(["other", "other"]);
  });

  it("files nothing on the last task's trace when a new one cannot be opened", () => {
    const w = learningWorld();
    const claude = hooks(w, "s1");
    claude.start();
    claude.prompt();
    w.withDb((db) => {
      db.sqlite.exec(
        "CREATE TRIGGER no_trace BEFORE INSERT ON task_trace BEGIN SELECT RAISE(ABORT, 'x'); END",
      );
    });
    const before = events(w);
    expect(claude.prompt("ledger format")).not.toBe("");
    claude.run("git status");
    claude.wrote("Write", { file_path: path.join(w.shop, "a.ts") });
    learn(w, "The pier manifest lists amber crates.");
    expect(events(w)).toEqual(before);

    // The next task that can have a trace gets its own.
    w.withDb((db) => {
      db.sqlite.exec("DROP TRIGGER no_trace");
    });
    claude.prompt();
    claude.run("git diff");
    expect(traceIds(w)).toHaveLength(2);
    expect(events(w).at(-1)?.trace).toBe(traceIds(w)[1]);
  });

  it("files nothing on the last task's trace when the store was locked at the prompt", () => {
    const w = learningWorld();
    const claude = hooks(w, "s1");
    claude.start();
    claude.prompt();
    const before = events(w);
    const holder = openDb(path.join(w.storeDir, DB_FILENAME));
    holder.sqlite.exec("BEGIN IMMEDIATE");
    try {
      claude.prompt("ledger format");
    } finally {
      holder.sqlite.exec("ROLLBACK");
      holder.close();
    }
    claude.run("git status");
    expect(events(w)).toEqual(before);
  });

  it("keeps a session that only runs tools from being taken for gone", () => {
    const w = learningWorld();
    const one = hooks(w, "s1");
    const two = hooks(w, "s2");
    one.start();
    one.prompt();
    w.advance(40 * 60 * 1000);
    two.start();
    two.prompt();
    one.run("git status");
    w.service.getContext({ task: "vat rounding", cwd: w.shop, hostSession: w.mcp("server-1") });
    // Both are live now, so the server takes neither.
    expect(events(w).at(-1)?.session).not.toBe(sid("s2"));
  });

  it("files get_context on the session it names, not on the only fresh one", () => {
    const w = learningWorld();
    const one = hooks(w, "s1");
    const two = hooks(w, "s2");
    one.start();
    one.prompt();
    w.advance(40 * 60 * 1000);
    two.start();
    two.prompt();
    w.service.getContext({
      task: "vat rounding",
      cwd: w.shop,
      session: sid("s1"),
      hostSession: w.mcp("server-1"),
    });
    const last = events(w).at(-1);
    expect([last?.kind, last?.session]).toEqual(["retrieval", sid("s1")]);
  });

  it("lets a session delete remove the traces of a server process with no session row", () => {
    const w = learningWorld();
    w.service.getContext({
      task: "vat rounding",
      cwd: w.shop,
      hostSession: { host: "mcp", id: "lone" },
    });
    const [only] = events(w);
    const id = only?.session ?? "";
    expect(w.service.deleteSession(id)).toEqual({ records: 0 });
    expect(traceIds(w)).toEqual([]);
    expect(events(w)).toEqual([]);
    expect(() => w.service.deleteSession(id)).toThrow(/not found/);
  });

  it("does not migrate an older store from a tool hook", () => {
    const brain = testBrain();
    const root = tmpDir("pb-old-");
    const file = path.join(brain.storeDir, DB_FILENAME);
    openDb(file, { migrations: MIGRATIONS.slice(0, 19) }).close();
    const adapter = createClaudeCodeAdapter(brain.service, root);
    const body = (tool: string, input: Record<string, unknown>) =>
      JSON.stringify({ session_id: "s1", cwd: root, tool_name: tool, tool_input: input });
    expect(adapter.handle("tool-result", body("Bash", { command: "git status" }))).toBe("");
    const probe = new DatabaseSync(file, { readOnly: true });
    expect(probe.prepare("PRAGMA user_version").get()?.["user_version"]).toBe(19);
    probe.close();
  });

  it("gives up quickly and quietly while another writer holds the store", () => {
    const w = learningWorld();
    const claude = hooks(w, "s1");
    claude.start();
    claude.prompt();
    const before = events(w).length;
    const holder = openDb(path.join(w.storeDir, DB_FILENAME));
    holder.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const started = Date.now();
      expect(claude.run("git status")).toBe("");
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      holder.sqlite.exec("ROLLBACK");
      holder.close();
    }
    expect(events(w)).toHaveLength(before);
    w.withDb((db) => {
      expect(schemaVersion(db)).toBe(20);
    });
  });

  it("is silent with the kill switch, and takes no tool event with capture off", () => {
    const w = learningWorld();
    hooks(w, "s1").start();
    hooks(w, "s1").prompt();
    const before = events(w);

    const off = hooks(w, "s1", w.with({ env: { PROJECT_BRAIN_DISABLED: "1" } }));
    expect(off.prompt()).toBe("");
    off.run("git status");
    off.wrote("Write", { file_path: path.join(w.shop, "a.ts") });
    expect(events(w)).toEqual(before);

    const quiet = hooks(w, "s1", w.with({ env: { PROJECT_BRAIN_CAPTURE: "off" } }));
    quiet.run("git status");
    quiet.wrote("Write", { file_path: path.join(w.shop, "a.ts") });
    expect(events(w)).toEqual(before);
  });
});
