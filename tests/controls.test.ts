import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import type { ForgetReport } from "../src/domain/learning.js";
import { feedbackOf } from "../src/learning/feedback.js";
import { getProposal } from "../src/learning/proposals.js";
import { getItemRow } from "../src/learning/review.js";
import { createBrainService, type BrainService } from "../src/service/brain-service.js";
import { openDb, schemaVersion } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { countEntries } from "../src/storage/store.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

// Owner controls: archive, forget (privacy deletion with the block list), backup, and the
// export with session records (design note of 2026-11-20, sections D, G and J.11; stage 3.5).

afterEach(cleanup);

const DAY = 86_400_000;

function withGrant(w: LearningWorld, token: string): BrainService {
  return w.with({ env: { PROJECT_BRAIN_GRANT: token }, now: w.clock });
}

function harm(w: LearningWorld, entryId: string, session: string, reason: string): number {
  const result = w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp(session),
    entryId,
    kind: "harmful",
    severity: 2,
    reason,
  });
  if (result.outcome === "refused" || result.reviewItemId === null) {
    throw new Error(`no review item: ${JSON.stringify(result)}`);
  }
  return result.reviewItemId;
}

function cli(w: LearningWorld, overrides: Partial<CliIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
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
    confirm: (question) => {
      asked.push(question);
      return Promise.resolve(false);
    },
    interactive: false,
    now: w.clock,
    ...overrides,
  };
  return { io, out, err, asked };
}
const yes = { interactive: true, confirm: () => Promise.resolve(true) };

const FIRST = "The zanzibar ledger closes on the ninth weekday of each month.";
const SECOND = "The zanzibar ledger closes on the tenth weekday of each month.";

/**
 * An entry with a full history: proposed with evidence, approved with a reason, revised, marked
 * harmful, assessed by a reviewer, named in a session record, with one change still waiting and
 * the same text waiting in another project. Every text of it carries the word "zanzibar"; its
 * id deliberately does not.
 */
function entryWithHistory(w: LearningWorld) {
  const created = w.service.submitProposal({
    cwd: w.shop,
    hostSession: w.mcp("worker"),
    input: {
      kind: "new-entry",
      sourceClass: "stated",
      reason: "Read out from the zanzibar handbook by the owner.",
      entry: { type: "fact", text: FIRST, triggers: ["month end close"] },
      evidence: [{ kind: "web", pointer: "https://example.com/zanzibar-ledger-memo" }],
    },
  });
  const approved = w.service.ownerDecide({
    id: queuedId(created),
    action: "approve",
    entryId: "shop-month-end",
    reason: "Confirmed with the zanzibar bookkeeper.",
  });
  if (approved.outcome !== "approved") throw new Error(JSON.stringify(approved));
  const id = approved.entry.id;
  const revised = w.service.submitProposal({
    cwd: w.shop,
    hostSession: w.mcp("worker"),
    input: {
      kind: "revision",
      entryId: id,
      expectedRevision: 1,
      patch: { text: SECOND },
      sourceClass: "stated",
      reason: "The zanzibar close moved by a day.",
    },
  });
  expect(w.service.ownerDecide({ id: queuedId(revised), action: "approve" }).outcome).toBe(
    "approved",
  );
  const reported = harm(w, id, "m1", "The zanzibar close date was wrong in March.");
  const reviewer = withGrant(w, w.service.createGrant({ role: "reviewer", name: "checker" }).token);
  expect(
    reviewer.assessItem({
      cwd: w.shop,
      hostSession: w.mcp("rev"),
      itemId: reported,
      verdict: "escalate",
      reasoning: "The zanzibar calendar and the mark disagree; the owner should look.",
    }).outcome,
  ).toBe("escalated");
  const waiting = queuedId(
    w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("worker-2"),
      input: {
        kind: "revision",
        entryId: id,
        expectedRevision: 2,
        patch: { text: "The zanzibar ledger closes on the eleventh weekday of each month." },
        sourceClass: "stated",
        reason: "Moved again.",
      },
    }),
  );
  // The depot cannot see the shop's entry, so the same words queue there as a proposal.
  const elsewhere = queuedId(w.propose(FIRST, { cwd: w.depot, session: "depot-worker" }));
  const record = w.service.saveSessionRecord({
    cwd: w.shop,
    hostSession: w.mcp("worker"),
    title: "Month end",
    achieved: ["Checked the close date"],
    entries: [id],
  }).record;
  return { id, reported, waiting, elsewhere, recordId: record.id };
}

describe("brain forget", () => {
  it("removes the text from every byte of the store, with everything that quoted it", () => {
    const w = learningWorld();
    const made = entryWithHistory(w);
    expect(w.rawStore().toLowerCase()).toContain("zanzibar");

    const report: ForgetReport = w.service.forgetEntry({ id: made.id, category: "privacy" });

    // Entry revisions, proposal payloads and reasons, evidence pointers, mark reasons,
    // assessment reasoning, the search index and the audit detail: none of it is left.
    expect(w.rawStore().toLowerCase()).not.toContain("zanzibar");
    expect(report.entryId).toBe(made.id);
    expect(report.sessionRecords).toEqual([made.recordId]);
    expect(report.backups).toEqual([]);
    expect(report.note).toMatch(/Not reached/);

    const view = w.service.getEntry({ cwd: w.shop, id: made.id });
    expect(view.entry).toMatchObject({ state: "deleted", text: "", triggers: [] });
    // The rows that say who did what are still there, emptied.
    const why = w.service.why(made.id);
    expect(why.revisions.map((r) => r.text)).toEqual(["", ""]);
    expect(why.marks).toMatchObject([{ kind: "harmful", reason: "" }]);
    expect(why.assessments).toMatchObject([{ verdict: "escalate", reasoning: "" }]);
    expect(why.evidence).toEqual([]);
    expect(why.blockedIn).toEqual(["everywhere"]);
    expect(why.proposals.map((p) => p.status)).toEqual(["approved", "approved", "rejected"]);
    expect(why.proposals.every((p) => p.decisionReason === null)).toBe(true);
    // Nothing is left waiting on it, here or in the other project.
    expect(w.service.ownerQueue()).toEqual([]);
    expect(w.withDb((db) => getItemRow(db, made.reported))).toMatchObject({
      state: "closed",
      outcome: "retired",
    });
    for (const id of [made.waiting, made.elsewhere]) {
      const proposal = w.withDb((db) => getProposal(db, id));
      expect(proposal).toMatchObject({ status: "rejected", decidedBy: "owner-cli" });
      expect(proposal?.payload).toEqual({ reason: "" });
    }
    expect(
      JSON.stringify(w.service.getContext({ task: "month end close", cwd: w.shop })),
    ).not.toContain(made.id);
  });

  it("blocks the forgotten text everywhere, in every wording it had", () => {
    const w = learningWorld();
    const made = entryWithHistory(w);
    w.service.forgetEntry({ id: made.id });
    const before = w.service.status().learning.openProposals;
    const attempts = [
      w.propose(FIRST, { session: "again" }),
      w.propose(SECOND, { session: "again" }),
      w.propose(FIRST, { cwd: w.depot, session: "depot-again" }),
      w.propose(SECOND, { cwd: w.outside, scope: "instance", session: "nowhere" }),
      // Other punctuation and modal words, same words in the same order: still caught.
      w.propose("The zanzibar ledger must close on the ninth weekday of each month!", {
        cwd: w.depot,
        session: "depot-again",
      }),
    ];
    for (const attempt of attempts) expect(attempt.outcome).toBe("blocked");
    expect(w.service.status().learning.openProposals).toBe(before);
    expect(w.rawStore().toLowerCase()).not.toContain("zanzibar");
    // The same words in another order are not caught by hash (a known limit): they are queued
    // for review, and the block list never held the text to compare them against.
    expect(
      w.propose("Each month the zanzibar ledger closes on the ninth weekday.", {
        cwd: w.depot,
        session: "depot-again",
      }).outcome,
    ).toBe("queued");
    // Something else about the same subject is still welcome.
    expect(w.propose("Stock counts happen on the last Friday.", { session: "again" }).outcome).toBe(
      "queued",
    );
    // The id stays taken by the tombstone: a new entry cannot be approved under it.
    const reuse = w.propose("Stock counts happen on the first Monday.", { session: "again" });
    expect(() =>
      w.service.ownerDecide({ id: queuedId(reuse), action: "approve", entryId: made.id }),
    ).toThrow(/already exists|deleted entry/);
    expect(w.service.getEntry({ cwd: w.shop, id: made.id }).entry).toMatchObject({
      state: "deleted",
      text: "",
    });
  });

  it("tells the owner what it could not reach: backups, session records, the same text elsewhere", () => {
    const w = learningWorld();
    const first = queuedId(w.propose("Gate seven needs the yellow fob.", { triggers: ["gate"] }));
    const approved = w.service.ownerDecide({ id: first, action: "approve", entryId: "shop-gate" });
    if (approved.outcome !== "approved") throw new Error("not approved");
    // The same fact, promoted: a second entry with the same words.
    const promotion = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("worker"),
      input: {
        kind: "promotion",
        entryId: "shop-gate",
        toScope: "instance",
        sourceClass: "stated",
        reason: "True at every site.",
      },
    });
    const promoted = w.service.ownerDecide({
      id: queuedId(promotion),
      action: "approve",
      entryId: "inst-gate",
    });
    expect(promoted.outcome).toBe("approved");
    w.service.saveSessionRecord({
      cwd: w.shop,
      hostSession: w.mcp("worker"),
      title: "Gates",
      decisions: [{ decision: "Kept shop-gate as it is", why: "still right" }],
    });
    w.service.saveSessionRecord({
      cwd: w.shop,
      hostSession: w.mcp("worker"),
      title: "Unrelated",
      achieved: ["Looked at shop-gates-old, a different thing"],
    });
    const backup = w.service.backup().file;

    const report = w.service.forgetEntry({ id: "shop-gate", category: "mistake" });
    expect(report.sessionRecords).toHaveLength(1);
    expect(report.backups).toEqual([backup]);
    expect(report.sameText).toEqual(["inst-gate"]);
    expect(w.service.getEntry({ cwd: w.shop, id: "inst-gate" }).entry.state).toBe("active");
    expect(() => w.service.forgetEntry({ id: "shop-gate" })).toThrow(/already deleted/);
    expect(() => w.service.forgetEntry({ id: "no-such" })).toThrow(/not found/);
    expect(() => w.service.forgetEntry({ id: "inst-gate", category: "whim" })).toThrow(/category/);
  });

  it("needs the owner at a terminal, typing yes", async () => {
    const w = learningWorld();
    const agent = cli(w);
    expect(await runCli(["forget", "shop-deploy"], agent.io)).toBe(1);
    expect(agent.err.join("")).toMatch(/interactive terminal/);
    const declined = cli(w, { interactive: true });
    expect(await runCli(["forget", "shop-deploy"], declined.io)).toBe(1);
    expect(declined.asked[0]).toMatch(/cannot be undone/);
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).entry.state).toBe("active");
    expect(await runCli(["forget"], cli(w, yes).io)).toBe(2);
    expect(await runCli(["forget", "shop-deploy", "--category", "whim"], cli(w, yes).io)).toBe(2);

    const done = cli(w, yes);
    expect(await runCli(["forget", "shop-deploy", "--category", "mistake"], done.io)).toBe(0);
    expect((JSON.parse(done.out.join("")) as ForgetReport).entryId).toBe("shop-deploy");
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).entry.state).toBe("deleted");
    expect(w.rawStore()).not.toContain("billing service after running");
  });
});

describe("brain archive", () => {
  it("takes an entry out of use and closes its open review items as retired", () => {
    const w = learningWorld();
    const reported = harm(w, "shop-deploy", "m1", "It skipped a step.");
    const praised = w.service.markEntry({
      cwd: w.shop,
      hostSession: w.mcp("m2"),
      entryId: "shop-deploy",
      kind: "helpful",
    });
    if (praised.outcome !== "pending-review") throw new Error("not held");

    expect(w.service.archiveEntry({ id: "shop-deploy" })).toEqual({
      entryId: "shop-deploy",
      closedItems: 2,
      blocked: false,
    });
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).entry.state).toBe("archived");
    expect(w.service.ownerQueue()).toEqual([]);
    for (const id of [reported, praised.reviewItemId ?? 0]) {
      expect(w.withDb((db) => getItemRow(db, id))).toMatchObject({
        state: "closed",
        outcome: "retired",
        settledBy: "owner-cli",
      });
    }
    // The report stays as history; the praise that was never counted is dropped.
    expect(w.withDb((db) => feedbackOf(db, "shop-deploy")).map((f) => f.status)).toEqual([
      "applied",
      "rejected",
    ]);
    const pack = w.service.getContext({ task: "deploy billing", cwd: w.shop });
    expect([...pack.instanceCard, ...pack.subjectKit].map((e) => e.id)).not.toContain(
      "shop-deploy",
    );
    expect(() => w.service.archiveEntry({ id: "shop-deploy" })).toThrow(/archived/);
    expect(() => w.service.archiveEntry({ id: "nope" })).toThrow(/not found/);
  });

  it("with --block, the same text is not learned again in that scope; without it, it can be", () => {
    const w = learningWorld();
    const text = "Pallets in the depot are the 1200 by 1000 millimetre kind.";
    w.service.archiveEntry({ id: "shop-pnpm" });
    expect(
      w.propose("Always use pnpm for every package script in this repository.", {
        type: "constraint",
        triggers: ["package script"],
      }).outcome,
    ).toBe("queued");

    expect(w.service.archiveEntry({ id: "depot-pallets", block: true })).toMatchObject({
      blocked: true,
    });
    expect(w.propose(text, { cwd: w.depot, session: "d1" }).outcome).toBe("blocked");
    expect(
      w.propose("Pallets in the depot are always the 1200 by 1000 millimetre kind!", {
        cwd: w.depot,
        session: "d1",
      }).outcome,
    ).toBe("blocked");
    // The block is for the entry's own scope: another project may still say it.
    expect(w.propose(text, { session: "s1" }).outcome).toBe("queued");
    expect(w.service.why("depot-pallets").blockedIn).toEqual(["project"]);
  });

  it("puts a conflicting proposal back in the queue as an ordinary one", () => {
    const w = learningWorld();
    const conflict = w.propose("Never use pnpm for any package script in this repository.", {
      type: "constraint",
      triggers: ["package script"],
    });
    if (conflict.outcome !== "conflict") throw new Error("not a conflict");
    w.service.archiveEntry({ id: "shop-pnpm" });
    expect(w.withDb((db) => getItemRow(db, conflict.reviewItemId))?.outcome).toBe("retired");
    expect(w.service.ownerQueue()).toMatchObject([
      { kind: "discovery", reason: "proposal", proposalId: conflict.proposalId },
    ]);
    expect(w.service.ownerDecide({ id: conflict.proposalId, action: "approve" }).outcome).toBe(
      "approved",
    );
  });

  it("needs the owner at a terminal; an agent with any grant cannot archive", async () => {
    const w = learningWorld();
    const token = w.service.createGrant({ role: "approver", name: "a1" }).token;
    const agent = cli(w, { env: { PROJECT_BRAIN_HOME: w.storeDir, PROJECT_BRAIN_GRANT: token } });
    expect(await runCli(["archive", "shop-deploy", "--block"], agent.io)).toBe(1);
    expect(agent.err.join("")).toMatch(/interactive terminal/);
    const declined = cli(w, { interactive: true });
    expect(await runCli(["archive", "shop-deploy"], declined.io)).toBe(1);
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-deploy" }).entry.state).toBe("active");
    expect(await runCli(["archive"], cli(w, yes).io)).toBe(2);

    const done = cli(w, yes);
    expect(await runCli(["archive", "shop-deploy", "--block"], done.io)).toBe(0);
    expect(JSON.parse(done.out.join(""))).toEqual({
      entryId: "shop-deploy",
      closedItems: 0,
      blocked: true,
    });
    expect(
      w.propose(
        "Deploy the billing service after running the database migration script on staging.",
      ).outcome,
    ).toBe("blocked");
  });
});

describe("brain backup", () => {
  it("writes a dated copy that opens at the current schema and holds the store as it was", () => {
    const w = learningWorld();
    w.propose("Pens live in the top drawer.");
    const { file } = w.service.backup();
    expect(path.dirname(file)).toBe(w.storeDir);
    expect(path.basename(file)).toBe(
      `brain.db.v${String(MIGRATIONS.length)}-2026-11-20T08-00-00-000Z.manual.bak`,
    );
    expect(fs.statSync(file).size).toBeGreaterThan(0);

    // Changes after the backup are not in it.
    w.service.archiveEntry({ id: "shop-deploy" });
    const copy = openDb(file, { now: w.clock });
    try {
      expect(schemaVersion(copy)).toBe(MIGRATIONS.length);
      expect(countEntries(copy)).toBe(6);
      expect(
        copy.sqlite.prepare("SELECT COUNT(*) AS n FROM proposal WHERE status = 'open'").get(),
      ).toEqual({ n: 1 });
      expect(copy.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      copy.close();
    }
    expect(w.withDb((db) => countEntries(db))).toBe(5);
  });

  it("never overwrites an earlier copy", async () => {
    const w = learningWorld();
    const first = w.service.backup().file;
    const bytes = fs.readFileSync(first);
    w.service.archiveEntry({ id: "shop-deploy" });
    // The same instant gives the same name, which is refused rather than replaced.
    expect(() => w.service.backup()).toThrow(/already exists/);
    expect(fs.readFileSync(first).equals(bytes)).toBe(true);

    w.advance(DAY);
    const viaCli = cli(w);
    expect(await runCli(["backup"], viaCli.io)).toBe(0);
    const second = (JSON.parse(viaCli.out.join("")) as { file: string }).file;
    expect(second).not.toBe(first);
    expect(fs.readFileSync(first).equals(bytes)).toBe(true);
    expect(fs.readdirSync(w.storeDir).filter((f) => f.endsWith(".manual.bak"))).toHaveLength(2);
  });

  it("has nothing to copy before there is a store, and creates none", () => {
    const w = learningWorld();
    const elsewhere = path.join(tmpDir("pb-empty-"), "store");
    const empty = cli(w, { env: { PROJECT_BRAIN_HOME: elsewhere } });
    return runCli(["backup"], empty.io).then((code) => {
      expect(code).toBe(1);
      expect(empty.err.join("")).toMatch(/no store/);
      expect(fs.existsSync(elsewhere)).toBe(false);
    });
  });

  it("D2: never migrates or writes to the store it copies, even an older-schema one", async () => {
    const dir = path.join(tmpDir("pb-old-store-"), "store");
    const source = path.join(dir, "brain.db");
    const older = MIGRATIONS.length - 1;
    openDb(source, { migrations: MIGRATIONS.slice(0, older) }).close();
    const before = fs.readFileSync(source);
    const names = fs.readdirSync(dir).sort();

    const service = createBrainService({ env: {}, storeFlag: dir, home: tmpDir("pb-home-") });
    const { file } = service.backup();
    expect(path.basename(file)).toMatch(
      new RegExp(`^brain\\.db\\.v${String(older)}-.*\\.manual\\.bak$`),
    );

    // The source: same bytes, same schema, and no upgrade copy beside it.
    expect(fs.readFileSync(source).equals(before)).toBe(true);
    const check = new DatabaseSync(source, { readOnly: true });
    try {
      expect(check.prepare("PRAGMA user_version").get()).toEqual({ user_version: older });
    } finally {
      check.close();
    }
    const added = fs
      .readdirSync(dir)
      .filter((f) => !names.includes(f) && !/brain\.db-(wal|shm)$/.test(f));
    expect(added).toEqual([path.basename(file)]);

    // The copy has the schema the store really had.
    const copy = new DatabaseSync(file, { readOnly: true });
    try {
      expect(copy.prepare("PRAGMA user_version").get()).toEqual({ user_version: older });
    } finally {
      copy.close();
    }

    // The same through `brain backup` (doctor's fix) on the command line.
    const viaCli = cli(learningWorld(), { env: { PROJECT_BRAIN_HOME: dir } });
    expect(await runCli(["backup"], viaCli.io)).toBe(0);
    expect(fs.readFileSync(source).equals(before)).toBe(true);
  });
});

describe("export", () => {
  it("includes session records and maturity, and still leaves sensitive text out", () => {
    const w = learningWorld();
    const hidden = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("worker"),
      input: {
        kind: "new-entry",
        sourceClass: "stated",
        reason: "Needed at the till.",
        entry: {
          type: "fact",
          text: "The safe hint is the founding year of the firm.",
          triggers: ["safe hint"],
          sensitive: true,
        },
      },
    });
    const approved = w.service.ownerDecide({
      id: queuedId(hidden),
      action: "approve",
      entryId: "shop-safe",
    });
    expect(approved.outcome).toBe("approved");
    for (const session of ["m1", "m2"]) {
      w.service.markEntry({
        cwd: w.shop,
        hostSession: w.mcp(session),
        entryId: "shop-deploy",
        kind: "helpful",
      });
    }
    const record = w.service.saveSessionRecord({
      cwd: w.shop,
      hostSession: w.mcp("worker"),
      title: "Till audit",
      span: "week 47",
      status: "completed",
      achieved: ["Counted both tills"],
      decisions: [{ decision: "Count the tills on Mondays", why: "quietest day" }],
      questions: [{ question: "Who holds the key?", answer: "The duty manager" }],
      openItems: ["Order a second cash tray"],
      entries: ["shop-safe", "shop-deploy"],
    }).record;
    w.service.saveSessionRecord({
      cwd: w.outside,
      hostSession: w.mcp("wanderer"),
      title: "Looked at fonts",
    });

    const result = w.service.exportMarkdown();
    const names = result.files.map((f) => path.basename(f)).sort();
    // One sessions file per project that has records, and one for sessions outside any.
    expect(names).toEqual([
      "constraints.md",
      "environment.md",
      "index-depot.md",
      "index-shop.md",
      "index-vault.md",
      "index.md",
      "instance.md",
      "log.jsonl",
      "preferences.md",
      "procedures.md",
      "project-depot.md",
      "project-shop.md",
      "project-vault.md",
      "sessions-no-project.md",
      "sessions-shop.md",
    ]);
    const read = (name: string): string => fs.readFileSync(path.join(result.dir, name), "utf8");

    const sessions = read("sessions-shop.md");
    expect(sessions).toContain(`## ${record.id}: Till audit`);
    expect(sessions).toContain("- Count the tills on Mondays (quietest day)");
    expect(sessions).toContain("- Who holds the key? -> The duty manager");
    expect(sessions).toContain("- Order a second cash tray");
    expect(sessions).toContain("- shop-safe");
    expect(sessions).toMatch(/not verified/i);
    expect(read("sessions-no-project.md")).toContain("Looked at fonts");

    const project = read("project-shop.md");
    expect(project).toMatch(/### shop-deploy[\s\S]*?- maturity: established \(helpful 2\.0/);
    expect(project).toContain("- maturity: candidate (no marks)");
    expect(project).toContain("_Sensitive: not exported._");
    for (const name of names) expect(read(name), name).not.toContain("founding year");

    // A sessions file is for reading only: importing it proposes nothing.
    expect(w.service.importMarkdown(path.join(result.dir, "sessions-shop.md"))).toEqual({
      proposed: [],
      unchanged: 0,
      refused: [],
    });
    expect(w.service.status().learning.openProposals).toBe(0);
  });
});
