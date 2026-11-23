import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { captureReport } from "../src/service/capture-report.js";
import type { BrainDb } from "../src/storage/db.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// The capture report: how often the end-of-task ask led to proposals, and how many were kept.
// Counts and ratios only.

afterEach(cleanup);

const HOUR = 3_600_000;
const T0 = Date.parse("2026-11-23T08:00:00.000Z");
const at = (hours: number) => new Date(T0 + hours * HOUR).toISOString();

function addSession(db: BrainDb, id: string, projectId: string | null = "shop"): void {
  db.sqlite
    .prepare(
      `INSERT INTO session (id, host, host_session_id, project_id, cwd, started_at, last_seen_at)
       VALUES (?, 'claude-code', ?, ?, '/x', ?, ?)`,
    )
    .run(id, id, projectId, at(0), at(0));
}

function addAsk(db: BrainDb, sessionId: string, when: string, projectId: string | null = "shop") {
  db.sqlite
    .prepare(
      `INSERT INTO task_capture (session_id, project_id, asked_at, span_from, span_to, hints)
       VALUES (?, ?, ?, 0, 100, 1)`,
    )
    .run(sessionId, projectId, when);
}

/** A task the agent saved for on its own, so it was not asked. */
function addSaved(db: BrainDb, sessionId: string, when: string, projectId: string | null = "shop") {
  db.sqlite
    .prepare(
      `INSERT INTO task_capture (session_id, project_id, asked_at, span_from, span_to, hints, outcome)
       VALUES (?, ?, ?, 0, 100, 0, 'saved')`,
    )
    .run(sessionId, projectId, when);
}

function addProposal(
  db: BrainDb,
  sessionId: string | null,
  when: string,
  status: "open" | "approved" | "rejected" | "withdrawn" = "open",
): void {
  const decided = status === "open" ? [null, null] : ["owner-cli", when];
  db.sqlite
    .prepare(
      `INSERT INTO proposal (kind, payload, scope, source_class, origin, session_id,
         content_hash, token_hash, status, decided_by, decided_at, created_at)
       VALUES ('new-entry', '{"secret":"proposal words"}', 'project', 'stated', 'agent', ?,
         'h', 't', ?, ?, ?, ?)`,
    )
    .run(sessionId, status, decided[0] ?? null, decided[1] ?? null, when);
}

describe("captureReport", () => {
  it("counts asks and the proposals that followed each", () => {
    const w = learningWorld();
    w.withDb((db) => {
      addSession(db, "s1");
      addAsk(db, "s1", at(1));
      addAsk(db, "s1", at(3));
      addAsk(db, "s1", at(5));
      // Ask 1 yields two (one approved, one rejected); ask 2 none; ask 3 one still open.
      addProposal(db, "s1", at(1.5), "approved");
      addProposal(db, "s1", at(2), "rejected");
      addProposal(db, "s1", at(5.5), "open");

      expect(captureReport(db)).toEqual({
        eligible: 3,
        asks: 3,
        savedWithoutAsk: 0,
        withProposal: 2,
        proposalsPerAsk: 1,
        proposals: { open: 1, approved: 1, rejected: 1 },
        verdict: { enough: false, proposalsPerAskOk: true, approvalOk: true },
      });
    });
  });

  it("a proposal before an ask or from another session is not counted", () => {
    const w = learningWorld();
    w.withDb((db) => {
      addSession(db, "s1");
      addSession(db, "s2");
      addAsk(db, "s1", at(2));
      addAsk(db, "s1", at(4));
      addProposal(db, "s1", at(1), "approved"); // before the first ask
      addProposal(db, "s2", at(2.5), "approved"); // another session
      addProposal(db, null, at(2.5), "approved"); // no session
      addProposal(db, "s1", at(4 + 24.5), "approved"); // more than 24 h after the last ask
      addProposal(db, "s1", at(3), "withdrawn"); // retracted: not a yield
      addProposal(db, "s1", at(2), "approved"); // at the ask's own moment counts, in ask 1
      // A proposal after the next ask belongs to that ask, not the earlier one.
      addProposal(db, "s1", at(4.5), "rejected");

      const r = captureReport(db);
      expect(r.asks).toBe(2);
      expect(r.withProposal).toBe(2);
      expect(r.proposals).toEqual({ open: 0, approved: 1, rejected: 1 });
      expect(r.proposalsPerAsk).toBe(1);
    });
  });

  it("scopes to one project, and an ask with no project is left out of it", () => {
    const w = learningWorld();
    w.withDb((db) => {
      addSession(db, "s1", "shop");
      addSession(db, "s2", "depot");
      addAsk(db, "s1", at(1), "shop");
      addAsk(db, "s2", at(1), "depot");
      addProposal(db, "s2", at(2), "approved");

      expect(captureReport(db, "shop")).toMatchObject({ asks: 1, withProposal: 0 });
      expect(captureReport(db, "depot")).toMatchObject({
        asks: 1,
        withProposal: 1,
        proposals: { approved: 1 },
      });
      expect(captureReport(db).asks).toBe(2);
    });
  });

  it("a task saved without an ask is eligible but not an ask, and ends no window", () => {
    const w = learningWorld();
    w.withDb((db) => {
      addSession(db, "s1");
      addAsk(db, "s1", at(1));
      addSaved(db, "s1", at(2));
      addAsk(db, "s1", at(3));
      // After the saved task, still inside the first ask's window: that ask ends at the next ask.
      addProposal(db, "s1", at(2.5), "approved");
      // Before any ask: a saved row opens no window of its own.
      addSaved(db, "s1", at(0.5));
      addProposal(db, "s1", at(0.6), "approved");

      const r = captureReport(db);
      expect(r).toMatchObject({ eligible: 4, asks: 2, savedWithoutAsk: 2, withProposal: 1 });
      expect(r.proposals).toEqual({ open: 0, approved: 1, rejected: 0 });
      expect(r.proposalsPerAsk).toBe(0.5);

      // Saved tasks do not count towards the asks a verdict needs.
      for (let i = 0; i < 13; i += 1) addSaved(db, "s1", at(10 + i));
      expect(captureReport(db).verdict.enough).toBe(false);
    });
  });

  it("an approval the owner later undid counts as rejected", () => {
    const w = learningWorld();
    w.withDb((db) => {
      addSession(db, "s1");
      addAsk(db, "s1", at(1));
      addProposal(db, "s1", at(1.5), "approved");
      addProposal(db, "s1", at(2), "approved");
      db.sqlite.prepare("UPDATE proposal SET undone_at = ? WHERE id = 2").run(at(3));

      const r = captureReport(db);
      expect(r.proposals).toEqual({ open: 0, approved: 1, rejected: 1 });
      expect(r.verdict.approvalOk).toBe(true);
      db.sqlite.prepare("UPDATE proposal SET undone_at = ? WHERE id = 1").run(at(3));
      expect(captureReport(db).proposals).toEqual({ open: 0, approved: 0, rejected: 2 });
      expect(captureReport(db).verdict.approvalOk).toBe(false);
    });
  });

  it("is all zeros with nothing recorded", () => {
    const w = learningWorld();
    w.withDb((db) => {
      expect(captureReport(db)).toEqual({
        eligible: 0,
        asks: 0,
        savedWithoutAsk: 0,
        withProposal: 0,
        proposalsPerAsk: 0,
        proposals: { open: 0, approved: 0, rejected: 0 },
        verdict: { enough: false, proposalsPerAskOk: false, approvalOk: false },
      });
    });
  });

  it("verdict needs 15 asks", () => {
    const w = learningWorld();
    w.withDb((db) => {
      addSession(db, "s1");
      for (let i = 0; i < 14; i += 1) addAsk(db, "s1", at(i));
      expect(captureReport(db).verdict.enough).toBe(false);
      addAsk(db, "s1", at(14));
      expect(captureReport(db).verdict.enough).toBe(true);
    });
  });

  it("the pass marks: a third of asks with a proposal, half of the decided approved", () => {
    const w = learningWorld();
    w.withDb((db) => {
      addSession(db, "s1");
      for (let i = 0; i < 15; i += 1) addAsk(db, "s1", at(i));
      // Five proposals in fifteen asks is exactly a third. Two approved, two rejected, one open:
      // half of the four decided, the open one not counted.
      addProposal(db, "s1", at(0.5), "approved");
      addProposal(db, "s1", at(1.5), "approved");
      addProposal(db, "s1", at(2.5), "rejected");
      addProposal(db, "s1", at(3.5), "rejected");
      addProposal(db, "s1", at(4.5), "open");
      expect(captureReport(db).verdict).toEqual({
        enough: true,
        proposalsPerAskOk: true,
        approvalOk: true,
      });

      addProposal(db, "s1", at(5.5), "rejected");
      expect(captureReport(db).verdict.approvalOk).toBe(false);
    });
    const none = learningWorld();
    none.withDb((db) => {
      addSession(db, "s1");
      for (let i = 0; i < 15; i += 1) addAsk(db, "s1", at(i));
      addProposal(db, "s1", at(0.5), "open");
      addProposal(db, "s1", at(1.5), "open");
      // Nothing decided is not "all approved" and not "all rejected".
      expect(captureReport(db).verdict).toEqual({
        enough: true,
        proposalsPerAskOk: false,
        approvalOk: false,
      });
    });
  });
});

describe("brain capture report", () => {
  function cli(w: LearningWorld) {
    const out: string[] = [];
    const err: string[] = [];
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
      confirm: () => Promise.resolve(false),
      interactive: false,
      now: w.clock,
    };
    return { io, out, err };
  }

  it("the CLI prints the table and the verdict, and exits 0 with no data", async () => {
    const w = learningWorld();
    const empty = cli(w);
    expect(await runCli(["capture", "report"], empty.io), empty.err.join(" ")).toBe(0);
    expect(empty.out.join("\n")).toMatch(/no asks recorded yet/);

    w.withDb((db) => {
      addSession(db, "s1");
      for (let i = 0; i < 4; i += 1) addAsk(db, "s1", at(i));
      addProposal(db, "s1", at(0.5), "approved");
      addProposal(db, "s1", at(1.5), "rejected");
      addProposal(db, "s1", at(2.5), "open");
      addSaved(db, "s1", at(3.5));
    });
    const small = cli(w);
    expect(await runCli(["capture", "report", "--project", "shop"], small.io)).toBe(0);
    const printed = small.out.join("\n");
    expect(printed).toMatch(/Capture report: shop/);
    expect(printed).toMatch(/eligible tasks 5/);
    expect(printed).toMatch(/asks 4/);
    expect(printed).toMatch(/saved without an ask: 1/);
    expect(printed).toMatch(/stand-in session .*not attributed/);
    expect(printed).toMatch(/with a proposal 3 of 4/);
    expect(printed).toMatch(/open 1, approved 1, rejected 1/);
    expect(printed).toMatch(/too few asks to judge \(4 of 15\)/);
    // A small sample claims neither a pass nor a fail.
    expect(printed).not.toMatch(/\bmet\b|NOT met/);
    // Counts only: no proposal words or session ids.
    expect(printed).not.toMatch(/proposal words|secret|\bs1\b/);

    w.withDb((db) => {
      for (let i = 4; i < 15; i += 1) addAsk(db, "s1", at(i));
    });
    const enough = cli(w);
    expect(await runCli(["capture", "report"], enough.io)).toBe(0);
    const judged = enough.out.join("\n");
    expect(judged).not.toMatch(/too few asks/);
    expect(judged).toMatch(/proposals per ask 0\.20 .*NOT met/);
    expect(judged).toMatch(/approved 1 of 2 decided .*: met/);
  });

  it("says nothing is decided yet when no proposal has been settled", async () => {
    const w = learningWorld();
    w.withDb((db) => {
      addSession(db, "s1");
      for (let i = 0; i < 15; i += 1) addAsk(db, "s1", at(i));
      addProposal(db, "s1", at(0.5), "open");
    });
    const c = cli(w);
    expect(await runCli(["capture", "report"], c.io)).toBe(0);
    expect(c.out.join("\n")).toMatch(/nothing decided yet/);
    // Enough asks but no decision, and too few proposals: that mark is missed whatever the owner decides.
    expect(c.out.join("\n")).toMatch(
      /verdict: the proposals-per-ask mark is NOT met, and decisions are still open/,
    );
    expect(c.out.join("\n")).not.toMatch(/waiting for the owner's decisions/);

    // With enough proposals per ask and none decided, only the owner's decisions are missing.
    const rich = learningWorld();
    rich.withDb((db) => {
      addSession(db, "s1");
      for (let i = 0; i < 15; i += 1) addAsk(db, "s1", at(i));
      for (let i = 0; i < 5; i += 1) addProposal(db, "s1", at(i + 0.5), "open");
    });
    const r = cli(rich);
    expect(await runCli(["capture", "report"], r.io)).toBe(0);
    expect(r.out.join("\n")).toMatch(/proposals per ask 0\.33 .*: met/);
    expect(r.out.join("\n")).toMatch(/verdict: waiting for the owner's decisions/);
    expect(r.out.join("\n")).not.toMatch(/a pass mark is NOT met/);

    // With no proposal at all there is nothing to wait for: the proposals mark is not met.
    const bare = learningWorld();
    bare.withDb((db) => {
      addSession(db, "s1");
      for (let i = 0; i < 15; i += 1) addAsk(db, "s1", at(i));
    });
    const b = cli(bare);
    expect(await runCli(["capture", "report"], b.io)).toBe(0);
    expect(b.out.join("\n")).toMatch(/verdict: a pass mark is NOT met/);
  });

  it("with only saved tasks, says so and that no ask was made", async () => {
    const w = learningWorld();
    w.withDb((db) => {
      addSession(db, "s1");
      addSaved(db, "s1", at(1));
    });
    const c = cli(w);
    expect(await runCli(["capture", "report"], c.io)).toBe(0);
    const printed = c.out.join("\n");
    expect(printed).toMatch(/eligible tasks 1/);
    expect(printed).toMatch(/saved without an ask: 1/);
    expect(printed).toMatch(/no asks recorded yet/);
  });

  it("needs the report word, and a known project", async () => {
    const w = learningWorld();
    const bare = cli(w);
    expect(await runCli(["capture"], bare.io)).toBe(2);
    expect(bare.err.join("\n")).toMatch(/Usage: brain capture report/);
    const unknown = cli(w);
    expect(await runCli(["capture", "report", "--project", "nowhere"], unknown.io)).not.toBe(0);
  });
});
