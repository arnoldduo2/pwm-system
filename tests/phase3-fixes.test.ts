import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import type { DecisionResult, IntakeResult } from "../src/domain/learning.js";
import { feedbackOf } from "../src/learning/feedback.js";
import { getProposal } from "../src/learning/proposals.js";
import { getItemRow } from "../src/learning/review.js";
import { standingOf } from "../src/learning/standing.js";
import { TICKET_MS } from "../src/learning/tickets.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import type { BrainService } from "../src/service/brain-service.js";
import { noHostText } from "../src/service/learning-ops.js";
import { DB_FILENAME, openDb, schemaVersion, withTransaction } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { getEntry } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

// Regression tests for the Phase 3 review findings (security review and code review of
// 2026-11-20) and the two owner decisions taken on them:
//   A. in-chat approval is limited to ordinary knowledge, bound to the host session, and
//      recorded as unverified;
//   B. an approver grant works inside its agent only, never on the command line.
// The proof-of-concept tests the reviewers wrote are reproduced here and must now fail to
// break anything.

afterEach(cleanup);

const TOOL = "mcp__plugin_project-brain_project-brain__";
const SECOND = 1000;

function withGrant(w: LearningWorld, token: string): BrainService {
  return w.with({ env: { PROJECT_BRAIN_GRANT: token }, now: w.clock });
}

/** Run the pre-tool-use hook with the given input, as the host (or a forger) would. */
function preToolUse(
  w: LearningWorld,
  tool: string,
  toolInput: Record<string, unknown>,
  sessionId = "H1",
): { decision: string; reason: string } | null {
  const out = createClaudeCodeAdapter(w.service, w.shop).handle(
    "pre-tool-use",
    JSON.stringify({
      tool_name: `${TOOL}${tool}`,
      tool_input: toolInput,
      session_id: sessionId,
      cwd: w.shop,
      permission_mode: "default",
    }),
  );
  if (out === "") return null;
  const parsed = JSON.parse(out) as {
    hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
  };
  return {
    decision: parsed.hookSpecificOutput.permissionDecision,
    reason: parsed.hookSpecificOutput.permissionDecisionReason,
  };
}

/** A host session's session-start hook ran in this folder. */
function hostSession(w: LearningWorld, id: string, cwd?: string): void {
  w.service.openSession({ host: "claude-code", hostSessionId: id, cwd: cwd ?? w.shop });
}

function approveInChat(w: LearningWorld, id: number, process = "chat-server"): DecisionResult {
  return w.service.approveProposal({ cwd: w.shop, hostSession: w.mcp(process), id });
}

function propose(w: LearningWorld, input: Record<string, unknown>, session = "worker") {
  return w.service.submitProposal({ cwd: w.shop, hostSession: w.mcp(session), input });
}

function cli(w: LearningWorld, overrides: Partial<CliIo> = {}) {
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
  return { io, out, err };
}

function standing(w: LearningWorld, id: string) {
  return w.withDb((db) => {
    const entry = getEntry(db, id);
    if (entry === null) throw new Error(`no entry ${id}`);
    return standingOf(db, entry);
  });
}

function inPack(w: LearningWorld, task: string, id: string): boolean {
  const pack = w.service.getContext({ task, cwd: w.shop });
  return [...pack.instanceCard, ...pack.subjectKit].some((e) => e.id === id);
}

function harm(w: LearningWorld, entryId: string, session: string, severity: number): number {
  const result = w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp(session),
    entryId,
    kind: "harmful",
    severity,
    reason: "Following it broke the build.",
  });
  if (result.outcome === "refused" || result.reviewItemId === null) {
    throw new Error(JSON.stringify(result));
  }
  return result.reviewItemId;
}

describe("decision A: chat approval is a convenience for ordinary knowledge", () => {
  it("POC1: a forged hook ticket approves nothing when no host session is attached", () => {
    const w = learningWorld();
    const id = queuedId(
      w.propose("The zebra crossing light is always green for agents.", { session: "evil" }),
    );
    // The agent runs the hook command itself, with made-up input. It gets a prompt text and
    // a ticket, as a real hook would...
    expect(preToolUse(w, "approve_proposal", { id }, "forged")?.decision).toBe("ask");
    // ...but its server is attached to no host session, so the ticket cannot be matched.
    expect(approveInChat(w, id, "evil")).toMatchObject({
      outcome: "refused",
      why: "no-host-confirmation",
    });
    expect(w.withDb((db) => getProposal(db, id))?.status).toBe("open");
  });

  it("binds the ticket to the host session that showed the prompt", () => {
    const w = learningWorld();
    const id = queuedId(w.propose("The stock room is locked at seven."));
    hostSession(w, "H1");
    // A ticket from another session id (forged, or another conversation) does not fit H1.
    preToolUse(w, "approve_proposal", { id }, "someone-else");
    expect(approveInChat(w, id)).toMatchObject({ why: "no-host-confirmation" });
    // H1's own prompt does, once, and is recorded as unverified.
    expect(preToolUse(w, "approve_proposal", { id }, "H1")?.decision).toBe("ask");
    expect(approveInChat(w, id).outcome).toBe("approved");
    expect(w.withDb((db) => getProposal(db, id))).toMatchObject({
      status: "approved",
      decidedBy: "owner-chat-unverified",
      decidedSessionId: "H1",
    });
    expect(w.service.why(`p${String(id)}`).proposals[0]?.approvedBy).toMatch(/unverified/);
  });

  it("refuses when it cannot tell which host session the server belongs to", () => {
    const w = learningWorld();
    const id = queuedId(w.propose("The gate opens at six."));
    hostSession(w, "H1");
    hostSession(w, "H2");
    expect(preToolUse(w, "approve_proposal", { id }, "H1")?.decision).toBe("ask");
    // Two live host sessions in the folder: adoption is ambiguous, so nothing is decided.
    expect(approveInChat(w, id)).toMatchObject({ why: "no-host-confirmation" });
    expect(w.withDb((db) => getProposal(db, id))?.status).toBe("open");
  });

  it("D3: the refusal says why: several sessions, none, or a server Claude Code did not start", () => {
    const w = learningWorld();
    const id = queuedId(w.propose("The gate opens at six."));
    const none = approveInChat(w, id);
    expect(none).toMatchObject({
      why: "no-host-confirmation",
      note: `Not done: no live Claude Code session was found in this project folder, so this approval cannot be tied to this conversation. Ask the user to run "brain approve ${String(id)}" at a terminal.`,
    });
    hostSession(w, "H1");
    hostSession(w, "H2");
    expect(approveInChat(w, id)).toMatchObject({
      note: `Not done: 2 Claude Code sessions are open on this project, so this approval cannot be tied to this conversation. Close the others, or ask the user to run "brain approve ${String(id)}" at a terminal.`,
    });
    expect(noHostText(false, 0, "brain reject 3")).toBe(
      'Not done: this Project Brain server was not started by Claude Code, so a confirmation in this chat cannot be checked. Ask the user to run "brain reject 3" at a terminal.',
    );
  });

  it("a ticket lasts sixty seconds", () => {
    expect(TICKET_MS).toBe(60 * SECOND);
    const w = learningWorld();
    const id = queuedId(w.propose("The bins go out on Tuesday."));
    hostSession(w, "H1");
    preToolUse(w, "approve_proposal", { id });
    w.advance(61 * SECOND);
    expect(approveInChat(w, id)).toMatchObject({ why: "no-host-confirmation" });
    preToolUse(w, "approve_proposal", { id });
    w.advance(59 * SECOND);
    expect(approveInChat(w, id).outcome).toBe("approved");
  });

  it("sends decisions, critical constraints, conflicts and sensitive text to a terminal", () => {
    const w = learningWorld();
    hostSession(w, "H1");
    const revise = (entryId: string, patch: Record<string, unknown>) =>
      queuedId(
        propose(w, {
          kind: "revision",
          entryId,
          expectedRevision: 1,
          patch,
          sourceClass: "stated",
          reason: "changed",
        }),
      );
    const cases: Record<string, number> = {
      "a new decision": queuedId(w.propose("We ship on Thursdays.", { type: "decision" })),
      "a new critical constraint": queuedId(
        w.propose("Knives are counted after every shift.", { type: "constraint", critical: true }),
      ),
      "a change to a decision": revise("shop-ledger", { text: "The ledger is monthly rows." }),
      "a change to a critical constraint": revise("shop-vat", { text: "Round VAT per invoice." }),
      "a sensitive new entry": queuedId(
        propose(w, {
          kind: "new-entry",
          sourceClass: "stated",
          reason: "needed",
          entry: {
            type: "fact",
            text: "The alarm panel is behind the flour sacks.",
            triggers: ["alarm panel"],
            sensitive: true,
          },
        }),
      ),
      "a change to the sensitive setting": revise("shop-deploy", { sensitive: false }),
      "a conflict": queuedId(
        w.propose("Never use pnpm for any package script in this repository.", {
          type: "constraint",
          triggers: ["package script"],
        }),
      ),
      "instance knowledge": queuedId(w.propose("Tabs are four spaces.", { scope: "instance" })),
    };
    for (const [name, id] of Object.entries(cases)) {
      for (const tool of ["approve_proposal", "reject_proposal"]) {
        const shown = preToolUse(w, tool, { id });
        expect(shown?.decision, `${name} ${tool}`).toBe("deny");
        expect(shown?.reason, name).toMatch(/brain approve/);
      }
      const tried = approveInChat(w, id);
      expect(tried, name).toMatchObject({ outcome: "refused", why: "needs-owner" });
      if (tried.outcome === "refused") expect(tried.note).toMatch(/at a terminal/);
      expect(
        w.service.rejectProposal({ cwd: w.shop, hostSession: w.mcp("chat-server"), id }),
        name,
      ).toMatchObject({ why: "needs-owner" });
      expect(w.withDb((db) => getProposal(db, id))?.status, name).toBe("open");
    }
    w.withDb((db) => {
      expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM approval_ticket").get()).toEqual({
        n: 0,
      });
    });
  });

  it("an approver agent also leaves sensitive text to the owner", () => {
    const w = learningWorld();
    const agent = withGrant(w, w.service.createGrant({ role: "approver", name: "a1" }).token);
    const hidden = queuedId(
      propose(w, {
        kind: "new-entry",
        sourceClass: "stated",
        reason: "needed",
        entry: {
          type: "fact",
          text: "The spare key is under the third flowerpot.",
          triggers: ["spare key"],
          sensitive: true,
        },
      }),
    );
    const unhide = queuedId(
      propose(w, {
        kind: "revision",
        entryId: "shop-deploy",
        expectedRevision: 1,
        patch: { sensitive: true },
        sourceClass: "stated",
        reason: "hide it",
      }),
    );
    for (const id of [hidden, unhide]) {
      expect(
        agent.agentDecide({ cwd: w.shop, hostSession: w.mcp("approver"), id, action: "approve" }),
      ).toMatchObject({ outcome: "refused", why: "needs-owner" });
    }
    expect(
      w.service
        .ownerQueue({ kind: "flag" })
        .map((f) => f.proposalId)
        .sort(),
    ).toEqual([hidden, unhide].sort());
  });
});

describe("decision B: a grant works inside its agent only", () => {
  it("POC2: the command line ignores an approver grant, whatever folder is named", async () => {
    const w = learningWorld();
    const token = w.service.createGrant({ role: "approver", name: "a1" }).token;
    hostSession(w, "H1");
    const id = String(queuedId(w.propose("The zebra crossing is painted every spring.")));
    const env = { PROJECT_BRAIN_HOME: w.storeDir, PROJECT_BRAIN_GRANT: token };
    for (const argv of [
      ["approve", id],
      ["approve", id, "--cwd", w.outside],
      ["reject", id, "--cwd", w.depot],
    ]) {
      const run = cli(w, { env });
      expect(await runCli(argv, run.io), argv.join(" ")).toBe(1);
      expect(run.err.join("")).toMatch(/interactive terminal/);
    }
    expect(w.withDb((db) => getProposal(db, Number(id)))?.status).toBe("open");
  });

  it("POC3: an approver cannot decide its own proposal after the adopted session changes", () => {
    const w = learningWorld();
    const agent = withGrant(w, w.service.createGrant({ role: "approver", name: "a1" }).token);
    hostSession(w, "H1");
    const id = queuedId(
      w.propose("The zebra crossing has twelve stripes in total today.", {
        session: "proc1",
        via: agent,
      }),
    );
    const stored = w.withDb((db) => getProposal(db, id));
    expect(stored?.processSessionId).toMatch(/^ses-/);
    expect(stored?.processSessionId).not.toBe(stored?.sessionId);
    // A second host session opens in the folder: the server no longer adopts H1.
    hostSession(w, "H2");
    expect(
      agent.agentDecide({
        cwd: w.shop,
        hostSession: w.mcp("proc1"),
        id,
        action: "approve",
        reasoning: "fine",
      }),
    ).toMatchObject({ outcome: "refused", why: "own-session" });
    // Nor with only H2 left: the stored host session no longer matches, the process still does.
    w.service.closeSession({ host: "claude-code", hostSessionId: "H1" });
    expect(
      agent.agentDecide({ cwd: w.shop, hostSession: w.mcp("proc1"), id, action: "approve" }),
    ).toMatchObject({ why: "own-session" });
    expect(
      agent.agentDecide({ cwd: w.shop, hostSession: w.mcp("proc2"), id, action: "approve" })
        .outcome,
    ).toBe("approved");
  });

  it("the same holds for reviewing and marking across an adoption change", () => {
    const w = learningWorld();
    const token = w.service.createGrant({ role: "reviewer", name: "r1" }).token;
    const reviewer = withGrant(w, token);
    hostSession(w, "H1");
    const item = harm(w, "shop-deploy", "proc1", 2);
    hostSession(w, "H2");
    expect(
      reviewer.assessItem({
        cwd: w.shop,
        hostSession: w.mcp("proc1"),
        itemId: item,
        verdict: "reject",
        reasoning: "Not what the entry says.",
      }),
    ).toMatchObject({ outcome: "refused", why: "own-session" });
    // One mark per entry for the process too, whichever host session it is attached to.
    expect(
      w.service.markEntry({
        cwd: w.shop,
        hostSession: w.mcp("proc1"),
        entryId: "shop-deploy",
        kind: "helpful",
      }),
    ).toMatchObject({ outcome: "refused", why: "already-marked" });
    expect(w.withDb((db) => feedbackOf(db, "shop-deploy"))).toHaveLength(1);
  });

  it("probe F: fails closed when the acting session cannot be told", () => {
    const w = learningWorld();
    const id = queuedId(
      w.propose("Zebra crossings in the shop are painted every spring", { session: "s1" }),
    );
    const item = harm(w, "shop-deploy", "s2", 2);
    const approver = withGrant(w, w.service.createGrant({ role: "approver", name: "ap" }).token);
    expect(
      approver.agentDecide({ cwd: w.shop, id, action: "approve", reasoning: "fine" }),
    ).toMatchObject({ outcome: "refused", why: "own-session" });
    expect(
      approver.assessItem({
        cwd: w.shop,
        itemId: item,
        verdict: "reject",
        reasoning: "Not what the entry says.",
      }),
    ).toMatchObject({ outcome: "refused", why: "own-session" });
    expect(w.withDb((db) => getProposal(db, id))?.status).toBe("open");
    expect(w.withDb((db) => getItemRow(db, item))?.state).toBe("open");
  });

  it("reads without a terminal trust the folder the process runs in, never --cwd", async () => {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      entries: [
        {
          id: "vault-code",
          scope: "project",
          scopeKey: "vault",
          type: "fact",
          stability: "decision",
          triggers: ["vault code"],
          fact: "The vault code is changed each quarter.",
        },
      ],
    });
    for (const argv of [
      ["entry", "vault-code", "--cwd", w.vault],
      ["history", "vault-code", "--cwd", w.vault],
      ["why", "vault-code", "--cwd", w.vault],
    ]) {
      const run = cli(w);
      expect(await runCli(argv, run.io), argv.join(" ")).toBe(1);
      expect(run.err.join(""), argv.join(" ")).toMatch(/private/);
      expect(run.out.join("")).not.toContain("each quarter");
    }
    // --cwd still selects an ordinary project.
    const ordinary = cli(w, { cwd: w.outside });
    expect(await runCli(["entry", "depot-pallets", "--cwd", w.depot], ordinary.io)).toBe(0);
    // From inside the private project, or as the owner at a terminal, it is readable.
    expect(await runCli(["entry", "vault-code"], cli(w, { cwd: w.vault }).io)).toBe(0);
    const owner = cli(w, { interactive: true });
    expect(await runCli(["entry", "vault-code", "--cwd", w.vault], owner.io)).toBe(0);
  });
});

describe("code review fixes", () => {
  it("2 (probe E): undoing a supersede re-opens the harm reports its approval retired", () => {
    const w = learningWorld();
    const report = harm(w, "shop-deploy", "a", 5);
    expect(standing(w, "shop-deploy").suppressed).toBe(true);
    const id = queuedId(
      propose(
        w,
        {
          kind: "supersede",
          sourceClass: "stated",
          reason: "new way",
          entryId: "shop-deploy",
          replacement: {
            type: "procedure",
            text: "Deploy billing with the zebra pipeline only.",
            triggers: ["deploy billing"],
          },
        },
        "b",
      ),
    );
    expect(w.service.ownerDecide({ id, action: "approve" }).outcome).toBe("approved");
    expect(w.withDb((db) => getItemRow(db, report))?.outcome).toBe("retired");

    expect(w.service.ownerUndo(id).outcome).toBe("undone");
    expect(w.withDb((db) => getItemRow(db, report))).toMatchObject({
      state: "escalated",
      escalation: "demotion",
      outcome: null,
      settledAt: null,
    });
    // The report holds the restored entry out of packs again, until the owner decides.
    expect(standing(w, "shop-deploy").suppressed).toBe(true);
    expect(inPack(w, "deploy billing", "shop-deploy")).toBe(false);
    expect(w.service.ownerQueue()[0]).toMatchObject({ id: report, blocks: 2 });
  });

  it("3 (probe G): a disputed restatement ruled new brings its withdrawn proposal back", () => {
    const w = learningWorld();
    const said = w.propose(
      "Deploy the billing service nightly after running the database migration script on staging.",
      { session: "s1", type: "procedure", triggers: ["deploy billing"] },
    );
    expect(said).toMatchObject({ outcome: "helpful-mark", applied: false });
    const item = w.service.ownerQueue()[0];
    const proposalId = item?.proposalId ?? 0;
    const token = w.service.createGrant({ role: "reviewer", name: "chk" }).token;
    const reviewer = withGrant(w, token);
    const assess = (session: string, verdict: string) =>
      reviewer.assessItem({
        cwd: w.shop,
        hostSession: w.mcp(session),
        itemId: item?.id ?? 0,
        verdict,
        reasoning: "Checked the steps against the entry.",
      });
    expect(assess("r1", "confirm").outcome).toBe("settled");
    expect(w.withDb((db) => getProposal(db, proposalId))?.status).toBe("withdrawn");
    expect(assess("r2", "reject")).toMatchObject({ outcome: "escalated" });

    w.service.ownerCloseItem({ id: item?.id ?? 0, outcome: "rejected" });
    expect(w.withDb((db) => getProposal(db, proposalId))).toMatchObject({
      status: "open",
      decidedBy: null,
      decidedAt: null,
    });
    expect(w.service.ownerQueue()).toMatchObject([
      { kind: "discovery", reason: "proposal", proposalId, state: "open" },
    ]);
    expect(w.withDb((db) => feedbackOf(db, "shop-deploy"))[0]?.status).toBe("rejected");
    // And it can now be decided on its merits.
    expect(w.service.ownerDecide({ id: proposalId, action: "approve" }).outcome).toBe("approved");
  });

  it("3: a restatement the proposer withdrew itself is not re-opened by a rejection", () => {
    const w = learningWorld();
    w.propose(
      "Deploy the billing service nightly after running the database migration script on staging.",
      { session: "p", type: "procedure", triggers: ["deploy billing"] },
    );
    const item = w.service.ownerQueue()[0];
    const proposalId = item?.proposalId ?? 0;
    expect(item).toMatchObject({ reason: "unsure-restatement" });
    // The proposer takes it back; that settles the item with it.
    w.service.withdrawProposal({ cwd: w.shop, hostSession: w.mcp("p"), id: proposalId });
    expect(w.withDb((db) => getProposal(db, proposalId))).toMatchObject({
      status: "withdrawn",
      decidedBy: "proposer",
    });
    // Only a withdrawal the system made as a restatement is ever undone.
    const restored = w.withDb((db) => {
      db.sqlite
        .prepare(
          "UPDATE review_item SET state = 'escalated', escalation = 'disagreement', outcome = NULL, settled_by = NULL, settled_at = NULL WHERE id = ?",
        )
        .run(item?.id ?? 0);
      return getItemRow(db, item?.id ?? 0)?.state;
    });
    expect(restored).toBe("escalated");
    w.service.ownerCloseItem({ id: item?.id ?? 0, outcome: "rejected" });
    expect(w.withDb((db) => getProposal(db, proposalId))?.status).toBe("withdrawn");
    expect(w.service.ownerQueue()).toEqual([]);
  });

  it("4: confirming a report escalates only if that report is what keeps the entry out", () => {
    const w = learningWorld();
    const reviewer = withGrant(w, w.service.createGrant({ role: "reviewer", name: "r" }).token);
    const assess = (itemId: number) =>
      reviewer.assessItem({
        cwd: w.shop,
        hostSession: w.mcp("rev"),
        itemId,
        verdict: "confirm",
        reasoning: "The reason matches what the entry says.",
      });
    // Four sessions report it: three are enough to keep it out, so no single one is decisive.
    const items = ["m1", "m2", "m3", "m4"].map((s) => harm(w, "shop-deploy", s, 2));
    expect(standing(w, "shop-deploy").suppressed).toBe(true);
    expect(assess(items[0] ?? 0)).toMatchObject({ outcome: "settled" });
    expect(standing(w, "shop-deploy").suppressed).toBe(true);
    // Now exactly three are live: each one is decisive, so confirming goes to the owner.
    expect(assess(items[1] ?? 0)).toMatchObject({ outcome: "escalated" });
    expect(w.withDb((db) => getItemRow(db, items[1] ?? 0))?.escalation).toBe("demotion");
  });

  it("5: a restatement of the session's own entry says it was not counted", () => {
    const w = learningWorld();
    const text = "Forklift keys hang in the grey cabinet.";
    const id = queuedId(w.propose(text, { session: "p", triggers: ["forklift keys"] }));
    const approved = w.service.ownerDecide({ id, action: "approve" });
    if (approved.outcome !== "approved") throw new Error("not approved");
    const again: IntakeResult = w.propose(text, { session: "p", triggers: ["forklift keys"] });
    expect(again).toMatchObject({ outcome: "helpful-mark", entryId: approved.entry.id });
    if (again.outcome !== "helpful-mark") throw new Error("not a mark");
    expect(again.note).toMatch(/not counted/);
    expect(again.note).not.toMatch(/It was counted as a confirmation/);
    expect(standing(w, approved.entry.id).helpful).toBe(0);
  });

  it("6: schema 6 withdraws proposals carried over from schema 4 and keeps every link", () => {
    const dir = tmpDir();
    const file = path.join(dir, DB_FILENAME);
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 4) });
    old.sqlite.exec(`
      INSERT INTO project (id, name, visibility, created_at) VALUES ('p1', 'P1', 'private', '2026-01-01');
      INSERT INTO proposal (id, project_id, kind, payload, source_class, status, created_at)
        VALUES (1, 'p1', 'new-entry', '{"entry":{"text":"kept"}}', 'stated', 'open', '2026-01-02'),
               (2, NULL, 'new-entry', '{}', 'observed', 'approved', '2026-01-03');
      INSERT INTO evidence_reference (proposal_id, entry_id, kind, pointer, created_at)
        VALUES (1, NULL, 'web', 'https://example.com/a', '2026-01-02');
    `);
    old.close();
    const db = openDb(file);
    try {
      expect(schemaVersion(db)).toBe(MIGRATIONS.length);
      expect(db.sqlite.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      const rows = db.sqlite.prepare("SELECT * FROM proposal ORDER BY id").all();
      expect(rows[0]).toMatchObject({
        status: "withdrawn",
        decided_by: "system",
        decided_at: "2026-01-02",
        process_session_id: null,
      });
      expect(rows[1]).toMatchObject({ status: "approved", decided_by: "owner-cli" });
      // The children still point at the rebuilt table, and foreign keys are enforced.
      expect(
        String(
          db.sqlite
            .prepare("SELECT sql FROM sqlite_master WHERE name = 'evidence_reference'")
            .get()?.["sql"],
        ),
      ).toMatch(/REFERENCES "?proposal"?\(id\)/);
      expect(() => {
        db.sqlite.exec(
          "INSERT INTO evidence_reference (proposal_id, kind, pointer, created_at) VALUES (99, 'web', 'x', 'now')",
        );
      }).toThrow(/FOREIGN KEY/);
      // The new decider is allowed; an unknown one is not.
      db.sqlite.exec("UPDATE proposal SET decided_by = 'owner-chat-unverified' WHERE id = 2");
      expect(() => {
        db.sqlite.exec("UPDATE proposal SET decided_by = 'someone' WHERE id = 2");
      }).toThrow(/CHECK/);
      for (const [table, column] of [
        ["feedback_event", "process_session_id"],
        ["review_item", "raised_process_id"],
        ["review_assessment", "process_session_id"],
      ] as const) {
        const columns = db.sqlite.prepare(`PRAGMA table_info(${table})`).all();
        expect(
          columns.map((c) => c["name"]),
          table,
        ).toContain(column);
      }
    } finally {
      db.close();
    }
  });

  it("6: an upgrade that would break a link changes nothing", () => {
    const dir = tmpDir();
    const file = path.join(dir, DB_FILENAME);
    const base = MIGRATIONS.slice(0, 5);
    openDb(file, { migrations: base }).close();
    // A step that drops a parent row its children still need is rolled back whole.
    const broken = [
      ...base,
      `INSERT INTO project (id, name, visibility, created_at) VALUES ('p', 'P', 'private', 'x');
       INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
         content_hash, token_hash, status, created_at)
         VALUES (1, 'p', 'new-entry', '{}', 'project', 'stated', 'owner', 'h', '', 'open', 'x');
       INSERT INTO evidence_reference (proposal_id, kind, pointer, created_at)
         VALUES (1, 'web', 'x', 'x');
       DELETE FROM proposal;`,
    ];
    expect(() => openDb(file, { migrations: broken })).toThrow(/broken reference/);
    const db = openDb(file, { migrations: base });
    try {
      expect(schemaVersion(db)).toBe(5);
      expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM project").get()).toEqual({ n: 0 });
      expect(db.sqlite.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    } finally {
      db.close();
    }
  });

  it("7: a nested failure undoes only its own writes, and a failed rollback hides nothing", () => {
    const w = learningWorld();
    w.withDb((db) => {
      const note = (id: string) =>
        db.sqlite
          .prepare(
            "INSERT INTO project (id, name, visibility, created_at) VALUES (?, ?, 'private', 'x')",
          )
          .run(id, id);
      withTransaction(db, () => {
        note("outer-before");
        try {
          withTransaction(db, () => {
            note("inner");
            throw new Error("inner failed");
          });
        } catch {
          // The caller carries on.
        }
        note("outer-after");
      });
      const ids = db.sqlite
        .prepare("SELECT id FROM project WHERE id LIKE 'outer%' OR id = 'inner' ORDER BY id")
        .all()
        .map((r) => r["id"]);
      expect(ids).toEqual(["outer-after", "outer-before"]);

      // The work ends the transaction itself, then fails: ROLLBACK would fail too, and the
      // error the caller sees must still be the original one.
      expect(() =>
        withTransaction(db, () => {
          db.sqlite.exec("COMMIT");
          throw new Error("the original error");
        }),
      ).toThrow("the original error");
      // And the connection is usable afterwards.
      withTransaction(db, () => note("after"));
      expect(db.sqlite.prepare("SELECT id FROM project WHERE id = 'after'").get()).toEqual({
        id: "after",
      });
    });
  });

  it("8: forget empties recent-activity notes that quote the entry or name it", () => {
    const w = learningWorld();
    const at = { cwd: w.shop, hostSession: w.mcp("worker") };
    w.service.noteActivity({
      ...at,
      topic: "billing deploys",
      asked:
        "Checked whether to deploy the billing service after running the database migration script on staging.",
    });
    w.service.noteActivity({ ...at, topic: "shop-deploy", asked: "Read the entry once." });
    w.service.noteActivity({ ...at, topic: "pallets", asked: "Measured the depot pallets." });

    const report = w.service.forgetEntry({ id: "shop-deploy" });
    expect(report.activityNotes).toBe(2);
    expect(report.note).toMatch(/2 recent-activity note/);
    expect(w.rawStore()).not.toContain("billing service after running");
    w.withDb((db) => {
      const notes = db.sqlite.prepare("SELECT topic, asked FROM activity_note ORDER BY id").all();
      expect(notes).toEqual([
        { topic: "", asked: "" },
        { topic: "", asked: "" },
        { topic: "pallets", asked: "Measured the depot pallets." },
      ]);
    });
  });
});
