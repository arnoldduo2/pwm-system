import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { EntryInput } from "../src/domain/entry.js";
import { archiveEntry, supersedeEntry } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// `brain trace`: the timeline of a task and a hint at the likely cause. It only reads.

afterEach(cleanup);

const DEPLOY = "deploy billing";

function hooks(w: LearningWorld, session = "s1", cwd = w.shop) {
  const adapter = createClaudeCodeAdapter(w.service, cwd, { home: w.home });
  const send = (event: string, body: Record<string, unknown>) =>
    adapter.handle(event, JSON.stringify({ session_id: session, cwd, ...body }));
  send("session-start", { source: "startup" });
  return {
    prompt: (text = DEPLOY) => send("user-prompt-submit", { prompt: text }),
    run: (command: string) => send("tool-result", { tool_name: "Bash", tool_input: { command } }),
    fail: (command: string) =>
      send("tool-failure", { tool_name: "Bash", tool_input: { command }, error: "exit 1" }),
  };
}

async function brain(w: LearningWorld, argv: string[], overrides: Partial<CliIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    readStdin: () => Promise.resolve("{}"),
    startMcp: () => Promise.resolve(),
    env: { PROJECT_BRAIN_HOME: w.storeDir },
    cwd: w.shop,
    moduleDir: tmpDir("pb-module-"),
    bundlePath: path.join(w.storeDir, "brain.mjs"),
    home: w.home,
    appData: w.home,
    confirm: () => Promise.resolve(false),
    interactive: false,
    now: w.clock,
    ...overrides,
  };
  const code = await runCli(argv, io);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const traceIds = (w: LearningWorld): string[] =>
  w.withDb((db) =>
    db.sqlite
      .prepare("SELECT id FROM task_trace ORDER BY rowid")
      .all()
      .map((r) => String(r["id"])),
  );

/** One prompt in the shop; `then` happens to the store afterwards. */
function served(then: (w: LearningWorld) => void = () => undefined) {
  const w = learningWorld();
  hooks(w).prompt();
  const [id = ""] = traceIds(w);
  then(w);
  return { w, id };
}

const cause = (out: string): string => /^Likely cause: (.+)$/m.exec(out)?.[1] ?? "";

describe("brain trace list", () => {
  it("lists traces newest first, with counts, and narrows by session and limit", async () => {
    const w = learningWorld();
    const one = hooks(w, "s1");
    one.prompt();
    one.run("pnpm test");
    one.fail("pnpm build");
    w.advance(60_000);
    hooks(w, "s2").prompt("ledger format");
    const [first = "", second = ""] = traceIds(w);

    const all = await brain(w, ["trace", "list"]);
    expect(all.code).toBe(0);
    expect(all.out.indexOf(second)).toBeLessThan(all.out.indexOf(first));
    expect(all.out).toMatch(new RegExp(`${first}.*1 retrieval.*2 tools \\(1 failed\\)`));

    const limited = await brain(w, ["trace", "list", "--limit", "1"]);
    expect(limited.out).toContain(second);
    expect(limited.out).not.toContain(first);

    const session = w.withDb((db) =>
      String(
        db.sqlite.prepare("SELECT session_id FROM task_trace WHERE id = ?").get(first)?.[
          "session_id"
        ],
      ),
    );
    const only = await brain(w, ["trace", "list", "--session", session]);
    expect(only.out).toContain(first);
    expect(only.out).not.toContain(second);

    expect((await brain(w, ["trace", "list", "--limit", "none"])).code).toBe(2);
  });

  it("says when there are none", async () => {
    const w = learningWorld();
    const r = await brain(w, ["trace", "list"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe("No traces.");
  });
});

describe("brain trace show", () => {
  it("prints the timeline and, with nothing wrong, points at the prompt or the model", async () => {
    const w = learningWorld();
    const claude = hooks(w);
    claude.prompt();
    claude.run("pnpm test --filter billing");
    const [id = ""] = traceIds(w);

    const r = await brain(w, ["trace", "show", id]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(id);
    expect(r.out).toMatch(/retrieval.*shop-deploy/);
    expect(r.out).toMatch(/tool.*Bash pnpm test, ok/);
    expect(cause(r.out)).toBe("prompt or model");
    expect(r.out).toContain("claude-code, host session s1");
    expect(r.out).toContain("hints, not proof");
    expect(r.out).toMatch(/[Ss]ub-agents/);
  });

  it("points at a tool when a command failed", async () => {
    const w = learningWorld();
    const claude = hooks(w);
    claude.prompt();
    claude.fail("pnpm test");
    const [id = ""] = traceIds(w);

    const r = await brain(w, ["trace", "show", id]);
    expect(cause(r.out)).toBe("tool");
    expect(r.out).toContain("Bash pnpm test failed");
  });

  it("points at memory when a served entry was archived since", async () => {
    const { w, id } = served((w) => {
      w.withDb((db) => {
        archiveEntry(db, "shop-deploy");
      });
    });
    const r = await brain(w, ["trace", "show", id]);
    expect(cause(r.out)).toBe("memory");
    expect(r.out).toContain("shop-deploy was served and is now archived");
  });

  it("points at memory when a served entry was replaced since", async () => {
    const { w, id } = served((w) => {
      w.withDb((db) => {
        supersedeEntry(
          db,
          "shop-deploy",
          EntryInput.parse({
            id: "shop-deploy-2",
            scope: "project",
            scopeKey: "shop",
            type: "procedure",
            stability: "decision",
            triggers: ["deploy billing"],
            text: "Deploy the billing service from the release pipeline.",
          }),
          "moved",
        );
      });
    });
    const r = await brain(w, ["trace", "show", id]);
    expect(cause(r.out)).toBe("memory");
    expect(r.out).toContain("shop-deploy was served and is now superseded by shop-deploy-2");
  });

  it("points at memory when a served entry is disputed", async () => {
    const { w, id } = served((w) => {
      w.withDb((db) => {
        db.sqlite
          .prepare("INSERT INTO dispute (a_id, b_id, opened_at) VALUES (?, ?, ?)")
          .run("shop-deploy", "shop-ledger", db.now().toISOString());
      });
    });
    const r = await brain(w, ["trace", "show", id]);
    expect(cause(r.out)).toBe("memory");
    expect(r.out).toContain("shop-deploy was served and is disputed");
  });

  it("points at memory when a served entry was marked harmful since", async () => {
    const { w, id } = served((w) => {
      w.service.ownerMark({
        entryId: "shop-deploy",
        kind: "harmful",
        severity: 5,
        reason: "broke a release",
        sourceClass: "stated",
      });
    });
    const r = await brain(w, ["trace", "show", id]);
    expect(cause(r.out)).toBe("memory");
    expect(r.out).toContain("shop-deploy was served and is marked harmful");
  });

  it("says an expected entry was rejected, and where", async () => {
    const w = learningWorld();
    // A session reports it as badly harmful: it is taken out of packs until reviewed.
    w.service.markEntry({
      cwd: w.shop,
      hostSession: w.mcp("marker"),
      entryId: "shop-deploy",
      kind: "harmful",
      severity: 5,
      reason: "broke a release",
      sourceClass: "observed",
    });
    hooks(w).prompt();
    const [id = ""] = traceIds(w);

    const r = await brain(w, ["trace", "show", id, "--expected", "shop-deploy"]);
    expect(cause(r.out)).toBe("memory");
    expect(r.out).toMatch(/shop-deploy was considered and left out by retrieval \d+/);
  });

  it("says an expected entry was never matched, or is not stored", async () => {
    const { w, id } = served();
    const never = await brain(w, ["trace", "show", id, "--expected", "shop-ledger"]);
    expect(cause(never.out)).toBe("memory");
    expect(never.out).toContain("shop-ledger was never matched");

    const missing = await brain(w, ["trace", "show", id, "--expected", "nope-entry"]);
    expect(cause(missing.out)).toBe("memory");
    expect(missing.out).toContain("nope-entry is not stored");

    const served_ = await brain(w, ["trace", "show", id, "--expected", "shop-deploy"]);
    expect(cause(served_.out)).toBe("prompt or model");
    expect(served_.out).toContain("shop-deploy was served");
  });

  it("refuses an unknown id and a missing one", async () => {
    const w = learningWorld();
    const unknown = await brain(w, ["trace", "show", "tr-000000000000"]);
    expect(unknown.code).toBe(1);
    expect(unknown.err).toMatch(/tr-000000000000 was not found/);
    expect((await brain(w, ["trace", "show"])).code).toBe(2);
    expect((await brain(w, ["trace", "nonsense"])).code).toBe(2);
  });

  it("keeps a private project's trace to its own folder", async () => {
    const w = learningWorld();
    hooks(w, "v1", w.vault).prompt("write documentation");
    const [id = ""] = traceIds(w);
    expect(id).not.toBe("");

    for (const interactive of [false, true]) {
      const shown = await brain(w, ["trace", "show", id], { interactive });
      expect(shown.code).toBe(1);
      expect(shown.out).toBe("");
      expect(shown.err).toMatch(/private/);
      const listed = await brain(w, ["trace", "list"], { interactive });
      expect(listed.out).not.toContain(id);
    }
    // A claimed folder from a shell that is elsewhere opens nothing.
    const claimed = await brain(w, ["trace", "show", id, "--cwd", w.vault]);
    expect(claimed.code).toBe(1);

    const inside = await brain(w, ["trace", "show", id], { cwd: w.vault });
    expect(inside.code).toBe(0);
    expect(inside.out).toContain(id);
  });

  it("prints data with --json and changes nothing", async () => {
    const { w, id } = served();
    const count = () =>
      w.withDb((db) =>
        ["task_trace", "trace_event", "audit_event", "retrieval_trace"].map(
          (t) => db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()?.["n"],
        ),
      );
    const before = count();
    const r = await brain(w, ["trace", "show", id, "--json"]);
    expect(JSON.parse(r.out)).toMatchObject({
      id,
      host: "claude-code",
      cause: { kind: "prompt-or-model" },
    });
    await brain(w, ["trace", "list"]);
    expect(count()).toEqual(before);
  });
});
