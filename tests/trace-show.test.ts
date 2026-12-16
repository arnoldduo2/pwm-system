import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { EntryInput } from "../src/domain/entry.js";
import { archiveEntry, createEntry, supersedeEntry } from "../src/storage/store.js";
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

/** A shop trace, and rows of another project's to point it at. */
function crossing() {
  const { w, id } = served();
  const at = w.clock().toISOString();
  w.withDb((db) => {
    createEntry(
      db,
      EntryInput.parse({
        id: "vault-pin",
        scope: "project",
        scopeKey: "vault",
        type: "fact",
        stability: "drift",
        triggers: ["strongroom"],
        text: "The strongroom opens on the hour.",
      }),
    );
  });
  const event = (kind: string, ref: number | bigint) => {
    w.withDb((db) => {
      db.sqlite
        .prepare("INSERT INTO trace_event (trace_id, kind, ref, at) VALUES (?, ?, ?, ?)")
        .run(id, kind, String(ref), at);
    });
  };
  const insert = (sql: string, ...values: (string | number | null)[]) =>
    w.withDb((db) => db.sqlite.prepare(sql).run(...values).lastInsertRowid);
  const retrieval = (project: string, lookup: string | null, selected: string[]) => {
    event(
      "retrieval",
      insert(
        `INSERT INTO retrieval_trace (at, project_id, lookup_project_id, frame_digest, match_class,
           selected, rejected, tokens, overflow) VALUES (?, ?, ?, 'd', 'crafted', ?, '[]', 1, 0)`,
        at,
        project,
        lookup,
        JSON.stringify(selected),
      ),
    );
  };
  const write = (kind: string, subject: string) => {
    event(
      "write",
      insert(
        "INSERT INTO audit_event (at, actor, kind, subject) VALUES (?, 'agent', ?, ?)",
        at,
        kind,
        subject,
      ),
    );
  };
  const show = async (...more: string[]) => brain(w, ["trace", "show", id, ...more]);
  return { w, id, at, insert, retrieval, write, show };
}

describe("what belongs to a private project, on a trace that does not", () => {
  it("leaves out a retrieval made for or about it", async () => {
    const x = crossing();
    x.retrieval("vault", null, ["shop-ledger"]);
    x.retrieval("shop", "vault", ["shop-ledger"]);
    const r = await x.show();
    expect(r.out).not.toContain("crafted");
    expect(r.out).toContain("2 records not shown");
  });

  it("does not name its entry among those served", async () => {
    const x = crossing();
    x.retrieval("shop", null, ["vault-pin", "shop-ledger"]);
    const r = await x.show();
    expect(r.out).toMatch(/crafted\): served shop-ledger;/);
    expect(r.out).not.toContain("vault-pin");
    expect(r.out).toContain("1 record not shown");
  });

  it("does not name its entry as what replaced a served one", async () => {
    const x = crossing();
    x.w.withDb((db) => {
      db.sqlite
        .prepare("UPDATE entry SET state = 'superseded', superseded_by = ? WHERE id = ?")
        .run("vault-pin", "shop-deploy");
    });
    const r = await x.show();
    expect(r.out).toContain("shop-deploy was served and is now superseded");
    expect(r.out).not.toContain("vault-pin");
  });

  it("refuses it as the expected entry", async () => {
    const x = crossing();
    const r = await x.show("--expected", "vault-pin");
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toMatch(/private/);
  });

  it("prints no write about anything of its own", async () => {
    const x = crossing();
    x.write("entry.revised", "vault-pin");
    const proposal = x.insert(
      `INSERT INTO proposal (project_id, kind, payload, scope, scope_key, source_class, origin,
         content_hash, token_hash, status, created_at)
       VALUES ('vault', 'new-entry', '{}', 'project', 'vault', 'stated', 'owner', 'h', 't', 'open', ?)`,
      x.at,
    );
    x.write("proposal.conflict", `p${String(proposal)}`);
    const item = x.insert(
      `INSERT INTO review_item (kind, reason, project_id, proposal_id, state, created_at)
       VALUES ('discovery', 'proposal', 'vault', ?, 'open', ?)`,
      Number(proposal),
      x.at,
    );
    x.write("review.settled", `r${String(item)}`);
    const handoff = x.insert(
      `INSERT INTO handoff (project_id, host, command, reason, state, created_at, updated_at)
       VALUES ('vault', 'h', 'c', 'r', 'open', ?, ?)`,
      x.at,
      x.at,
    );
    x.write("handoff.requested", String(handoff));
    x.insert(
      `INSERT INTO artifact (id, project_id, kind, title, origin_path, status, created_at, updated_at)
       VALUES ('art-vault', 'vault', 'plan', 't', 'p', 'live', ?, ?)`,
      x.at,
      x.at,
    );
    x.write("artifact.saved", "art-vault");
    x.insert(
      `INSERT INTO session (id, host, host_session_id, project_id, cwd, started_at, last_seen_at)
       VALUES ('ses-vault', 'h', 'v', 'vault', 'c', ?, ?)`,
      x.at,
      x.at,
    );
    x.write("session.registered", "ses-vault");
    x.insert(
      `INSERT INTO session_record (id, session_id, seq, project_id, trigger, status, title, body,
         created_at) VALUES ('rec-vault', 'ses-vault', 1, 'vault', 'manual', 'completed', 't', '{}', ?)`,
      x.at,
    );
    x.write("session.record", "rec-vault");
    x.write("project.saved", "vault");
    // A subject that leads to no row is not vouched for.
    x.write("review.escalated", "r999");

    const r = await x.show();
    expect(r.out).not.toMatch(/ by agent$/m);
    expect(r.out).not.toMatch(/vault/);
    expect(r.out).toContain("9 records not shown");
  });

  it("prints a write about this project's own, and only the kind of an unfamiliar one", async () => {
    const x = crossing();
    const handoff = x.insert(
      `INSERT INTO handoff (project_id, host, command, reason, state, created_at, updated_at)
       VALUES ('shop', 'h', 'c', 'r', 'open', ?, ?)`,
      x.at,
      x.at,
    );
    x.write("handoff.requested", String(handoff));
    x.write("grant.created", "vault-helper");
    const r = await x.show();
    expect(r.out).toContain(`write handoff.requested ${String(handoff)} by agent`);
    expect(r.out).toContain("write grant.created by agent");
    expect(r.out).not.toContain("vault-helper");
  });
});

describe("what a host does not record", () => {
  it("is said for the host of the trace, instead of that nothing explains it", async () => {
    const { w, id } = served();
    const claude = await brain(w, ["trace", "show", id]);
    expect(claude.out).toContain("Not recorded for claude-code: file reads");
    expect(claude.out).not.toContain("shell commands");
    expect(claude.out).not.toContain("Nothing served or run");
    expect(claude.out).toMatch(/30 minutes/);

    w.withDb((db) => {
      db.sqlite.prepare("UPDATE task_trace SET host = 'opencode' WHERE id = ?").run(id);
    });
    const open = await brain(w, ["trace", "show", id]);
    expect(open.out).toContain("Not recorded for opencode: shell commands, file reads");
  });
});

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

  it("prints the lane, its reasons and a hand-up", async () => {
    const w = learningWorld();
    const claude = hooks(w);
    claude.prompt();
    claude.fail("pnpm test");
    const [id = ""] = traceIds(w);

    const r = await brain(w, ["trace", "show", id]);
    expect(r.out).toMatch(/ {2}route routine \(strong-match\)$/m);
    expect(r.out).toMatch(/ {2}route full, handed up from routine \(tool-failed\)$/m);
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
