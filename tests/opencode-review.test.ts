import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setPiloted } from "../src/config/pilot-list.js";
import { handleLifecycle } from "../src/plugins/lifecycle.js";
import { createOpenCodeAdapter } from "../src/plugins/opencode/adapter.js";
import { sliceAfterMark } from "../src/sessions/lines.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

/** Findings of the independent review of the OpenCode rebuild. */

afterEach(cleanup);

const line = (value: unknown) => JSON.stringify(value);

const from = (host: string, adopted = host) => ({
  hostSession: { host: "mcp", id: `${host}-server`, adoptFrom: adopted },
  channel: { host, via: "tool" as const },
});

function open(w: LearningWorld, host: string, hostSessionId: string) {
  const session = w.service.openSession({ host, hostSessionId, cwd: w.shop });
  if (session === null) throw new Error("no session");
  w.service.touchSession({ host, hostSessionId, cwd: w.shop, countPrompt: true });
  return session.id;
}

describe("where a span starts without a stored mark", () => {
  const lines = [
    line({ type: "user", id: "old", stamped: false }),
    line({ type: "user", id: "first", stamped: true }),
    line({ type: "assistant", id: "a" }),
    line({ type: "user", id: "second", stamped: true }),
  ];

  it("takes the earliest stamped message, and the latest one for a fork", () => {
    expect(sliceAfterMark(lines, null).lines).toEqual(lines.slice(1));
    expect(sliceAfterMark(lines, null, { fork: true }).lines).toEqual(lines.slice(3));
  });

  it("asks about an earlier turn that failed, but never about a fork's copied turns", () => {
    const w = learningWorld();
    const edit = line({
      type: "assistant",
      id: "a",
      message: {
        content: [
          {
            type: "tool_use",
            id: "t",
            name: "Edit",
            input: { file_path: path.join(w.shop, "a.ts") },
          },
        ],
      },
    });
    const turns = [lines[1] ?? "", edit, lines[3] ?? ""];
    const adapter = createOpenCodeAdapter(w.service, w.shop, { home: w.home });
    const end = (id: string, source?: string) => {
      open(w, "opencode", id);
      return adapter.handle(
        "task-end",
        JSON.stringify({ session: { id }, cwd: w.shop, lines: turns, mark: "second", source }),
      );
    };
    expect(end("ses_plain")).toContain("submit_proposal");
    expect(end("ses_fork", "fork")).toBe("");
    const titles = w.withDb((db) => db.sqlite.prepare("SELECT title FROM session_record").all());
    expect(titles).toHaveLength(1);
  });
});

describe("a session record from a host that cannot show who typed", () => {
  const record = {
    trigger: "manual" as const,
    status: "completed" as const,
    title: "Chose the ledger",
    decisions: [{ decision: "Keep the ledger append-only for audits.", why: "audits" }],
  };
  const promote = (w: LearningWorld, recordId: string, host: string) =>
    w.service.submitProposal({
      cwd: w.shop,
      ...from(host),
      input: {
        kind: "from-session-record",
        recordId,
        decisionIndex: 0,
        entry: { triggers: ["audit ledger rows"] },
        sourceClass: "stated",
        reason: "worth keeping",
      },
    });
  const sources = (w: LearningWorld) =>
    w.withDb((db) =>
      db.sqlite
        .prepare("SELECT source_class AS s FROM proposal ORDER BY id")
        .all()
        .map((r) => r["s"]),
    );

  it("is not promoted to stated by another host's agent", () => {
    const w = learningWorld();
    open(w, "opencode", "ses_oc");
    const saved = w.service.saveSessionRecord({ cwd: w.shop, ...from("opencode"), ...record });
    open(w, "claude-code", "cc");
    queuedId(promote(w, saved.record.id, "claude-code"));
    expect(sources(w)).toEqual(["observed"]);
  });

  it("is not either when the server could not tell which session it served", () => {
    const w = learningWorld();
    // No live OpenCode session: the record is filed under the server's own "mcp" session.
    const saved = w.service.saveSessionRecord({ cwd: w.shop, ...from("opencode"), ...record });
    open(w, "claude-code", "cc");
    queuedId(promote(w, saved.record.id, "claude-code"));
    expect(sources(w)).toEqual(["observed"]);
  });

  it("leaves a Claude Code record and the owner's own promote as stated", () => {
    const w = learningWorld();
    open(w, "claude-code", "cc");
    const mine = w.service.saveSessionRecord({ cwd: w.shop, ...from("claude-code"), ...record });
    queuedId(promote(w, mine.record.id, "claude-code"));
    expect(sources(w)).toEqual(["stated"]);

    const other = learningWorld();
    open(other, "opencode", "ses_oc");
    const saved = other.service.saveSessionRecord({
      cwd: other.shop,
      ...from("opencode"),
      ...record,
    });
    other.service.promoteRecord({
      recordId: saved.record.id,
      decisionIndex: 0,
      triggers: ["audit ledger rows"],
    });
    expect(sources(other)).toEqual(["stated"]);
  });
});

describe("the pilot question on a host that cannot show who typed", () => {
  const outcome = { task: "Ledger work", outcome: "done-from-pack" as const };

  it("is not asked for in the user's words", () => {
    const w = learningWorld();
    setPiloted({ id: "shop", roots: [w.shop] }, true, w.home);
    const prompt = (host: string) =>
      handleLifecycle(
        w.service,
        {
          host,
          event: "task-start",
          session: { host, id: `${host}-s` },
          cwd: w.shop,
          prompt: "release billing",
        },
        { home: w.home },
      );
    expect(JSON.stringify(prompt("claude-code"))).toContain("in their words");
    expect(JSON.stringify(prompt("opencode"))).not.toMatch(/Pilot|their words|report_task_outcome/);
  });

  it("is refused as an outcome, from the host or about its session", () => {
    const w = learningWorld();
    const id = open(w, "opencode", "ses_oc");
    expect(() =>
      w.service.reportTaskOutcome({ cwd: w.shop, ...from("opencode"), ...outcome }),
    ).toThrow(/cannot show/);
    expect(() =>
      w.service.reportTaskOutcome({
        cwd: w.shop,
        ...from("claude-code"),
        session: id,
        ...outcome,
      }),
    ).toThrow(/cannot show/);
    const stored = w.withDb((db) => db.sqlite.prepare("SELECT * FROM task_outcome").all());
    expect(stored).toEqual([]);
  });
});

describe("a document written by an OpenCode session", () => {
  it("is recorded as OpenCode's, and Claude Code's plan folder is not OpenCode's", () => {
    const w = learningWorld();
    const adapter = createOpenCodeAdapter(w.service, w.shop, { home: w.home });
    const wrote = (file: string) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "# Plan\n\nShip it.\n");
      adapter.handle(
        "artifact-written",
        JSON.stringify({
          session: { id: "ses_oc" },
          cwd: w.shop,
          tool: "Write",
          toolInput: { file_path: file },
        }),
      );
    };
    wrote(path.join(w.shop, "plans", "release-plan.md"));
    wrote(path.join(w.home, ".claude", "plans", "borrowed.md"));
    const rows = w.withDb((db) =>
      db.sqlite.prepare("SELECT origin_host AS host FROM artifact").all(),
    );
    expect(rows).toEqual([{ host: "opencode" }]);
  });
});
