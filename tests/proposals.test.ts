import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { foldProposal, type IntakeResult } from "../src/domain/learning.js";
import { DB_FILENAME, openDb, schemaVersion } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

// Stages 3.1.2 and 3.2 of Phase 3: the source rule, intake, approval, undo, promotion, import.

afterEach(cleanup);

function approve(w: LearningWorld, id: number) {
  const result = w.service.ownerDecide({ id, action: "approve" });
  if (result.outcome !== "approved") throw new Error(JSON.stringify(result));
  return result.entry;
}

function entry(w: LearningWorld, id: string) {
  return w.service.getEntry({ cwd: w.shop, id }).entry;
}

describe("migration v5", () => {
  it("upgrades a v4 store with rows in both old tables, keeps a backup, and leaves no broken links", () => {
    const dir = tmpDir();
    const file = path.join(dir, DB_FILENAME);
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 4) });
    expect(schemaVersion(old)).toBe(4);
    old.sqlite.exec(`
      INSERT INTO project (id, name, visibility, created_at) VALUES ('p1', 'P1', 'private', '2026-01-01');
      INSERT INTO entry (id, type, scope, scope_key, project_id, state, current_revision, created_at)
        VALUES ('e1', 'fact', 'project', 'p1', 'p1', 'active', 1, '2026-01-01');
      INSERT INTO proposal (id, project_id, kind, payload, source_class, status, created_at)
        VALUES (1, 'p1', 'new-entry', '{"entry":{"text":"kept"}}', 'stated', 'open', '2026-01-02'),
               (2, NULL, 'new-entry', '{}', 'observed', 'approved', '2026-01-03'),
               (3, 'p1', 'mystery', '{}', 'stated', 'open', '2026-01-04'),
               (4, 'p1', 'revision', '{}', 'web', 'rejected', '2026-01-05');
      INSERT INTO evidence_reference (proposal_id, entry_id, kind, pointer, created_at)
        VALUES (1, NULL, 'web', 'https://example.com/a', '2026-01-02'),
               (NULL, 'e1', 'file', 'docs/a.md', '2026-01-02'),
               (3, NULL, 'web', 'https://example.com/dropped', '2026-01-04'),
               (1, NULL, 'gossip', 'someone said', '2026-01-02');
    `);
    old.close();

    // This case is about step 5 alone; what step 6 does to these rows is tested on its own.
    const db = openDb(file, { migrations: MIGRATIONS.slice(0, 5) });
    expect(schemaVersion(db)).toBe(5);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    const proposals = db.sqlite.prepare("SELECT * FROM proposal ORDER BY id").all();
    expect(proposals.map((p) => p["id"])).toEqual([1, 2]);
    expect(proposals[0]).toMatchObject({
      scope: "project",
      scope_key: "p1",
      origin: "owner",
      status: "open",
      decided_by: null,
      decided_at: null,
    });
    expect(proposals[1]).toMatchObject({
      scope: "instance",
      scope_key: "",
      status: "approved",
      decided_by: "owner-cli",
      decided_at: "2026-01-03",
    });
    const evidence = db.sqlite.prepare("SELECT pointer FROM evidence_reference ORDER BY id").all();
    expect(evidence.map((e) => e["pointer"])).toEqual(["https://example.com/a", "docs/a.md"]);
    // The child table points at the renamed parent, and the new tables are there.
    const child = db.sqlite
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'evidence_reference'")
      .get();
    expect(String(child?.["sql"])).toMatch(/REFERENCES "?proposal"?\(id\)/);
    const tables = db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((t) => String(t["name"]));
    for (const name of [
      "feedback_event",
      "review_item",
      "review_assessment",
      "blocked_content",
      "approval_ticket",
      "role_grant",
    ]) {
      expect(tables, name).toContain(name);
    }
    expect(tables).not.toContain("proposal_v5");
    // A new proposal can be written against the upgraded tables.
    db.sqlite.exec(`
      INSERT INTO proposal (kind, payload, scope, source_class, origin, content_hash, token_hash, status, created_at)
        VALUES ('new-entry', '{}', 'instance', 'stated', 'agent', 'h', '', 'open', '2026-02-01');
      INSERT INTO evidence_reference (proposal_id, kind, pointer, created_at)
        VALUES ((SELECT MAX(id) FROM proposal), 'web', 'https://example.com/b', '2026-02-01');
    `);
    expect(() => {
      db.sqlite.exec(
        "INSERT INTO evidence_reference (proposal_id, kind, pointer, created_at) VALUES (99, 'web', 'x', 'y')",
      );
    }).toThrow(/FOREIGN KEY/);
    db.close();
    const backups = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith("brain.db.v4-") && f.endsWith(".bak"));
    expect(backups).toHaveLength(1);
  });
});

describe("the source rule", () => {
  it("content that was read can be evidence, never a source", () => {
    const w = learningWorld();
    for (const sourceClass of ["file", "web", "email", "transcript", "tool", "rag", "inferred"]) {
      const result = w.propose(`The ${sourceClass} says the gate code changes weekly.`, {
        sourceClass,
      });
      expect(result, sourceClass).toMatchObject({ outcome: "refused", why: "source" });
    }
    expect(w.service.status().learning.openProposals).toBe(0);
    expect(w.rawStore()).not.toContain("gate code changes weekly");

    const stated = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("proposer"),
      input: {
        kind: "new-entry",
        sourceClass: "stated",
        reason: "the user said so",
        entry: { type: "fact", text: "The gate code changes weekly.", triggers: ["gate code"] },
        evidence: [{ kind: "web", pointer: "https://example.com/gate" }],
      },
    });
    expect(stated.outcome).toBe("queued");
    const proposal = w.service.ownerQueue()[0]?.proposal;
    expect(proposal).toMatchObject({ sourceClass: "stated", origin: "agent", projectId: "shop" });
    expect(proposal?.evidence).toMatchObject([
      { kind: "web", pointer: "https://example.com/gate" },
    ]);
  });

  it("refuses a secret, a pasted conversation and an oversized or malformed proposal", () => {
    const w = learningWorld();
    expect(w.propose("The bridge token is sk-ant-FAKEFAKEFAKEFAKEFAKEFAKE0000")).toMatchObject({
      outcome: "refused",
      why: "secret",
    });
    expect(w.propose("user: do it\nassistant: done")).toMatchObject({ outcome: "refused" });
    expect(w.propose("x".repeat(601))).toMatchObject({ outcome: "refused", why: "invalid" });
    expect(w.propose("No triggers given.", { triggers: [] })).toMatchObject({
      outcome: "refused",
      why: "invalid",
    });
    expect(w.rawStore()).not.toContain("FAKEFAKE");
  });

  it("refuses an import edit over the agent path, and limits proposals per session per day", () => {
    const w = learningWorld();
    const edit = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("p"),
      input: {
        kind: "import-edit",
        entryId: "shop-pnpm",
        expectedRevision: 1,
        patch: { text: "Use anything." },
        sourceClass: "stated",
        reason: "sneaking in",
      },
    });
    expect(edit).toMatchObject({ outcome: "refused", why: "invalid" });
    for (let i = 0; i < 20; i += 1) {
      expect(w.propose(`Shelf ${String(i)} holds the item with code K${String(i)}.`).outcome).toBe(
        "queued",
      );
    }
    expect(w.propose("One proposal too many for one day.")).toMatchObject({
      outcome: "refused",
      why: "cap",
    });
    expect(w.propose("Another session is not held back.", { session: "other" }).outcome).toBe(
      "queued",
    );
  });
});

describe("tool names", () => {
  const flat = {
    sourceClass: "stated",
    reason: "the user decided it",
    type: "procedure",
    stability: "decision",
    text: "Tag a release only from the main branch.",
    triggers: ["tag a release"],
    examples: ["cut version two"],
    scope: "project",
    critical: false,
    sensitive: false,
    verify: "git branch shows main",
    evidence: [{ kind: "file", pointer: "docs/release.md" }],
  };

  function viaAlias(defaults: Record<string, string>): { result: IntakeResult; stored: unknown } {
    const w = learningWorld();
    const result = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("p"),
      input: foldProposal(flat),
      defaults,
    });
    const proposal = w.service.ownerQueue()[0]?.proposal;
    return {
      result,
      stored: {
        ...proposal,
        id: 0,
        sessionId: "",
        createdAt: "",
        evidence: proposal?.evidence.length,
      },
    };
  }

  it("submit_proposal, submit_finding and propose_decision give identical results for one full payload", () => {
    const main = viaAlias({});
    const finding = viaAlias({ type: "fact", sourceClass: "observed" });
    const decision = viaAlias({ type: "decision", stability: "decision", sourceClass: "stated" });
    expect(main.result.outcome).toBe("queued");
    expect(finding.result).toEqual(main.result);
    expect(decision.result).toEqual(main.result);
    expect(finding.stored).toEqual(main.stored);
    expect(decision.stored).toEqual(main.stored);
  });

  it("an alias fills only what was left out", () => {
    const w = learningWorld();
    const bare = {
      reason: "seen",
      text: "The cold room is at four degrees.",
      triggers: ["cold room"],
    };
    const result = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("p"),
      input: foldProposal(bare),
      defaults: { type: "fact", sourceClass: "observed" },
    });
    expect(result.outcome).toBe("queued");
    expect(w.service.ownerQueue()[0]?.proposal).toMatchObject({
      sourceClass: "observed",
      payload: { entry: { type: "fact" } },
    });
    // Without the alias the same bare payload is incomplete.
    expect(
      w.service.submitProposal({ cwd: w.shop, hostSession: w.mcp("p"), input: foldProposal(bare) }),
    ).toMatchObject({ outcome: "refused", why: "invalid" });
  });

  it("get_constraints returns constraints only", () => {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      entries: [
        {
          id: "shop-script-howto",
          scope: "project",
          scopeKey: "shop",
          type: "procedure",
          stability: "decision",
          triggers: ["package script"],
          fact: "Add a package script under the scripts key and document it.",
        },
      ],
    });
    const everything = w.service.getContext({ task: "add a package script", cwd: w.shop });
    expect(everything.subjectKit.map((e) => e.type).sort()).toEqual(["constraint", "procedure"]);
    const only = w.service.getConstraints({ task: "add a package script", cwd: w.shop });
    expect(only.subjectKit.map((e) => e.id)).toEqual(["shop-pnpm"]);
    expect([...only.instanceCard, ...only.subjectKit].every((e) => e.type === "constraint")).toBe(
      true,
    );
  });
});

describe("approval", () => {
  it("text is retrievable only after it is approved", () => {
    const w = learningWorld();
    const text = "Quokka enclosures are cleaned on Tuesdays.";
    const id = queuedId(w.propose(text, { triggers: ["quokka enclosure", "cleaning rota"] }));
    const task = "plan the quokka enclosure work";
    for (const pack of [
      w.service.getContext({ task, cwd: w.shop }),
      w.service.getConstraints({ task, cwd: w.shop }),
    ]) {
      expect(JSON.stringify([pack.instanceCard, pack.subjectKit])).not.toContain("Quokka");
      expect(pack.resolution.matchClass).toBe("novel");
    }
    expect(w.service.searchMemory({ query: "quokka enclosure", cwd: w.shop })).toEqual([]);

    const made = approve(w, id);
    expect(made).toMatchObject({
      type: "fact",
      scope: "project",
      scopeKey: "shop",
      state: "active",
      source: "stated",
      confidence: 4,
      stability: "drift",
      text,
    });
    const pack = w.service.getContext({ task, cwd: w.shop });
    expect(pack.subjectKit.map((e) => e.id)).toEqual([made.id]);
    expect(pack.resolution.matchClass).toBe("known");
    // And still not from another project.
    expect(w.service.getContext({ task, cwd: w.depot }).subjectKit).toEqual([]);
    expect(w.service.ownerQueue()).toEqual([]);
    expect(w.service.ownerDecide({ id, action: "approve" })).toMatchObject({
      outcome: "refused",
      why: "not-open",
    });
  });

  it("an observed proposal is stored at confidence 3 unless the owner says otherwise", () => {
    const w = learningWorld();
    const a = queuedId(
      w.propose("The scale in bay two reads half a kilo high.", { sourceClass: "observed" }),
    );
    expect(approve(w, a)).toMatchObject({ source: "observed", confidence: 3 });
    const b = queuedId(w.propose("The lift takes two pallets at most."));
    const result = w.service.ownerDecide({
      id: b,
      action: "approve",
      confidence: 5,
      entryId: "shop-lift",
    });
    expect(result).toMatchObject({
      outcome: "approved",
      entry: { id: "shop-lift", confidence: 5 },
    });
  });

  it("revision: a new revision; a stale one is refused and stays open; undo restores the text", () => {
    const w = learningWorld();
    const revise = (text: string) =>
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("p"),
        input: {
          kind: "revision",
          entryId: "shop-deploy",
          expectedRevision: 1,
          patch: { text },
          sourceClass: "stated",
          reason: "the order changed",
        },
      });
    const first = queuedId(
      revise("Deploy billing only once the finance lead has signed the checklist."),
    );
    const second = queuedId(
      revise("Deploy billing whenever the build is green and nobody objects."),
    );
    const revised = approve(w, first);
    expect(revised).toMatchObject({ id: "shop-deploy", revision: 2 });
    expect(revised.text).toMatch(/finance lead/);

    // The second was written against revision 1, which is no longer current.
    expect(w.service.ownerDecide({ id: second, action: "approve" })).toMatchObject({
      outcome: "refused",
      why: "stale",
    });
    expect(w.service.ownerQueue().map((i) => i.proposalId)).toEqual([second]);
    expect(entry(w, "shop-deploy").revision).toBe(2);
    // A new proposal against an old revision is turned away at once.
    expect(revise("Something else entirely about the deploy order.")).toMatchObject({
      outcome: "refused",
      why: "invalid",
    });

    expect(w.service.ownerUndo(first).outcome).toBe("undone");
    const restored = entry(w, "shop-deploy");
    expect(restored.revision).toBe(3);
    expect(restored.text).toMatch(/after running the database migration script/);
    const history = w.service.getRevisionHistory({ cwd: w.shop, id: "shop-deploy" });
    expect(history.map((r) => r.revision)).toEqual([1, 2, 3]);
    expect(history[1]?.text).toMatch(/finance lead/);
    expect(w.service.ownerUndo(first)).toMatchObject({ outcome: "refused", why: "not-undoable" });
  });

  it("supersede: the old entry is kept as history and points forward; undo brings it back", () => {
    const w = learningWorld();
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("p"),
        input: {
          kind: "supersede",
          entryId: "shop-deploy",
          replacement: {
            type: "procedure",
            text: "Billing is released by the release bot once staging has passed its smoke run.",
            triggers: ["deploy billing"],
          },
          sourceClass: "stated",
          reason: "the bot took over",
        },
      }),
    );
    const replacement = approve(w, id);
    expect(replacement).toMatchObject({ scope: "project", scopeKey: "shop", state: "active" });
    expect(entry(w, "shop-deploy")).toMatchObject({
      state: "superseded",
      supersededBy: replacement.id,
    });
    expect(
      w.service.getContext({ task: "deploy billing", cwd: w.shop }).subjectKit.map((e) => e.id),
    ).toEqual([replacement.id]);

    expect(w.service.ownerUndo(id).outcome).toBe("undone");
    expect(entry(w, replacement.id).state).toBe("archived");
    expect(entry(w, "shop-deploy")).toMatchObject({ state: "active", supersededBy: null });
    expect(
      w.service.getContext({ task: "deploy billing", cwd: w.shop }).subjectKit.map((e) => e.id),
    ).toEqual(["shop-deploy"]);
  });

  it("pitfall: the entry is replaced by a constraint saying what to avoid and what to do instead", () => {
    const w = learningWorld();
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("p"),
        input: {
          kind: "pitfall",
          entryId: "shop-deploy",
          pitfall: "running the migration script on staging while the nightly import is writing",
          instead: "wait for the import to finish",
          sourceClass: "observed",
          reason: "it locked the tables twice",
        },
      }),
    );
    const made = approve(w, id);
    expect(made).toMatchObject({
      type: "constraint",
      scope: "project",
      scopeKey: "shop",
      triggers: ["deploy billing", "release billing"],
      source: "observed",
    });
    expect(made.text).toBe(
      "Avoid: running the migration script on staging while the nightly import is writing. Instead: wait for the import to finish.",
    );
    expect(entry(w, "shop-deploy")).toMatchObject({ state: "superseded", supersededBy: made.id });
  });

  it("promotion: the same content on the higher rung, the old entry superseded by it", () => {
    const w = learningWorld();
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("p"),
        input: {
          kind: "promotion",
          entryId: "shop-pnpm",
          toScope: "instance",
          sourceClass: "stated",
          reason: "true for every repository here",
        },
      }),
    );
    const promoted = approve(w, id);
    expect(promoted).toMatchObject({ scope: "instance", scopeKey: "", projectId: null });
    expect(promoted.text).toBe(entry(w, "shop-pnpm").text);
    expect(entry(w, "shop-pnpm")).toMatchObject({ state: "superseded", supersededBy: promoted.id });
    // Now the depot sees it too.
    const pack = w.service.getContext({ task: "add a package script", cwd: w.depot });
    expect(pack.instanceCard.map((e) => e.id)).toEqual([promoted.id]);

    const toDomain = w.service.submitProposal({
      cwd: w.shop,
      hostSession: w.mcp("p"),
      input: {
        kind: "promotion",
        entryId: "shop-deploy",
        toScope: "domain",
        toDomain: "logistics",
        sourceClass: "stated",
        reason: "not this project's domain",
      },
    });
    expect(toDomain).toMatchObject({ outcome: "refused", why: "scope" });
  });

  it("variant: a new entry beside the one it is a variant of", () => {
    const w = learningWorld();
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("p"),
        input: {
          kind: "new-entry",
          sourceClass: "stated",
          reason: "the warehouse app differs",
          entry: {
            type: "procedure",
            text: "The warehouse app is released by hand from the tablet build page.",
            triggers: ["release warehouse app"],
            variantOf: "shop-deploy",
            fits: "the warehouse tablet app only",
          },
        },
      }),
    );
    const made = approve(w, id);
    expect(made).toMatchObject({ variantOf: "shop-deploy", fits: "the warehouse tablet app only" });
    expect(entry(w, "shop-deploy").state).toBe("active");
  });

  it("undo of a new entry archives it; reject then undo lifts the block", () => {
    const w = learningWorld();
    const text = "The night shift starts at ten.";
    const id = queuedId(w.propose(text, { triggers: ["night shift"] }));
    const made = approve(w, id);
    expect(w.service.ownerUndo(id).outcome).toBe("undone");
    expect(entry(w, made.id).state).toBe("archived");
    expect(w.service.getContext({ task: "night shift rota", cwd: w.shop }).subjectKit).toEqual([]);

    const rejectedText = "The canteen is open on Sundays.";
    const second = queuedId(w.propose(rejectedText));
    expect(
      w.service.ownerDecide({ id: second, action: "reject", reason: "it is not" }).outcome,
    ).toBe("rejected");
    expect(w.propose(rejectedText).outcome).toBe("blocked");
    expect(w.service.ownerUndo(second)).toMatchObject({ outcome: "undone" });
    // The proposal itself stays rejected; the text may be proposed afresh.
    const again = w.propose(rejectedText);
    expect(again.outcome).toBe("queued");
    expect(queuedId(again)).not.toBe(second);
    expect(w.service.ownerUndo(second)).toMatchObject({ outcome: "refused", why: "not-undoable" });

    const unblocked = queuedId(w.propose("The canteen takes cards only."));
    w.service.ownerDecide({ id: unblocked, action: "reject", block: false });
    expect(w.propose("The canteen takes cards only.").outcome).toBe("queued");
  });

  it("undo is refused once the entry has moved on", () => {
    const w = learningWorld();
    const id = queuedId(
      w.propose("The forklift is charged overnight.", { triggers: ["forklift"] }),
    );
    const made = approve(w, id);
    const later = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("p"),
        input: {
          kind: "revision",
          entryId: made.id,
          expectedRevision: 1,
          patch: { text: "The forklift is charged overnight in bay four." },
          sourceClass: "stated",
          reason: "more exact",
        },
      }),
    );
    approve(w, later);
    expect(w.service.ownerUndo(id)).toMatchObject({ outcome: "refused", why: "not-undoable" });
    expect(entry(w, made.id).state).toBe("active");
  });

  it("the proposer can withdraw its own open proposal, and nobody else's", () => {
    const w = learningWorld();
    const id = queuedId(w.propose("The side door sticks in winter."));
    expect(
      w.service.withdrawProposal({ cwd: w.shop, hostSession: w.mcp("other"), id }),
    ).toMatchObject({ outcome: "refused", why: "not-yours" });
    // An id typed into `session` is not an identity.
    expect(
      w.service.withdrawProposal({
        cwd: w.shop,
        hostSession: w.mcp("other"),
        session: w.service.ownerQueue()[0]?.proposal?.sessionId ?? "",
        id,
      }),
    ).toMatchObject({ outcome: "refused", why: "not-yours" });
    expect(
      w.service.withdrawProposal({ cwd: w.shop, hostSession: w.mcp("proposer"), id }).outcome,
    ).toBe("withdrawn");
    expect(w.service.ownerQueue()).toEqual([]);
    // Withdrawn is not rejected: the text is not blocked.
    expect(w.propose("The side door sticks in winter.").outcome).toBe("queued");
  });

  it("a conflict is settled by superseding the old entry, keeping both, or rejecting", () => {
    const propose = (w: LearningWorld) =>
      queuedId(
        w.propose("Never use pnpm for any package script in this repository.", {
          type: "constraint",
          triggers: ["package script"],
        }),
      );
    const a = learningWorld();
    const first = propose(a);
    expect(a.service.ownerDecide({ id: first, action: "approve" })).toMatchObject({
      outcome: "refused",
      why: "conflict-needs-resolution",
    });
    const superseding = a.service.ownerDecide({
      id: first,
      action: "approve",
      onConflict: "supersede",
    });
    expect(superseding.outcome).toBe("approved");
    expect(entry(a, "shop-pnpm").state).toBe("superseded");
    expect(a.service.ownerQueue()).toEqual([]);

    const b = learningWorld();
    const kept = b.service.ownerDecide({
      id: propose(b),
      action: "approve",
      onConflict: "keep-both",
    });
    if (kept.outcome !== "approved") throw new Error("expected approval");
    expect(kept.entry.variantOf).toBe("shop-pnpm");
    expect(kept.entry.fits).toMatch(/Kept beside shop-pnpm/);
    expect(entry(b, "shop-pnpm").state).toBe("active");

    const c = learningWorld();
    expect(c.service.ownerDecide({ id: propose(c), action: "reject" }).outcome).toBe("rejected");
    expect(entry(c, "shop-pnpm").state).toBe("active");
    expect(c.service.ownerQueue()).toEqual([]);
  });

  it("evidence follows an approved proposal onto its entry, and every step is audited", () => {
    const w = learningWorld();
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("p"),
        input: {
          kind: "new-entry",
          sourceClass: "stated",
          reason: "from the supplier",
          entry: {
            type: "fact",
            text: "Crates arrive shrink-wrapped in sixes.",
            triggers: ["crates"],
          },
          evidence: [{ kind: "email", pointer: "supplier thread of 3 November" }],
        },
      }),
    );
    const made = approve(w, id);
    w.withDb((db) => {
      const onEntry = db.sqlite
        .prepare("SELECT kind, pointer FROM evidence_reference WHERE entry_id = ?")
        .all(made.id);
      expect(onEntry).toEqual([{ kind: "email", pointer: "supplier thread of 3 November" }]);
      const kinds = db.sqlite
        .prepare("SELECT kind FROM audit_event WHERE subject IN (?, ?) ORDER BY id")
        .all(`p${String(id)}`, made.id)
        .map((r) => r["kind"]);
      expect(kinds).toEqual(["proposal.submitted", "entry.created", "proposal.approved"]);
      const row = db.sqlite.prepare("SELECT * FROM proposal WHERE id = ?").get(id);
      expect(row).toMatchObject({
        status: "approved",
        decided_by: "owner-cli",
        result_entry_id: made.id,
        result_revision: 1,
      });
    });
  });
});

describe("promote from a session record", () => {
  function recorded(w: LearningWorld) {
    return w.service.saveSessionRecord({
      cwd: w.shop,
      hostSession: w.mcp("worker"),
      title: "Stock count rules",
      decisions: [
        { decision: "Stock is counted by two people", why: "one count kept drifting" },
        { decision: "Counts are entered the same day" },
      ],
    }).record;
  }

  it("a recorded decision becomes an entry after one approval, with the record as evidence", () => {
    const w = learningWorld();
    const record = recorded(w);
    const result = w.service.promoteRecord({
      recordId: record.id,
      decisionIndex: 0,
      triggers: ["stock count"],
    });
    const id = queuedId(result);
    const proposal = w.service.ownerQueue()[0]?.proposal;
    expect(proposal).toMatchObject({
      kind: "new-entry",
      origin: "session-record",
      projectId: "shop",
    });
    expect(proposal?.evidence).toMatchObject([{ kind: "session-record", pointer: record.id }]);
    // A session record is working memory: nothing is known until the approval.
    expect(w.service.getContext({ task: "do the stock count", cwd: w.shop }).subjectKit).toEqual(
      [],
    );

    const made = approve(w, id);
    expect(made).toMatchObject({ type: "decision", stability: "decision", scope: "project" });
    expect(made.text).toBe("Stock is counted by two people (one count kept drifting)");
    expect(
      w.service.getContext({ task: "do the stock count", cwd: w.shop }).subjectKit.map((e) => e.id),
    ).toEqual([made.id]);
  });

  it("an agent may raise one from its own project's record, and not from another project's", () => {
    const w = learningWorld();
    const record = recorded(w);
    const input = {
      kind: "from-session-record",
      recordId: record.id,
      decisionIndex: 1,
      entry: { triggers: ["enter counts"] },
      sourceClass: "stated",
      reason: "agreed with the user",
    };
    expect(
      w.service.submitProposal({ cwd: w.depot, hostSession: w.mcp("d"), input }),
    ).toMatchObject({
      outcome: "refused",
      why: "scope",
    });
    const mine = w.service.submitProposal({ cwd: w.shop, hostSession: w.mcp("s"), input });
    expect(mine.outcome).toBe("queued");
    expect(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("s"),
        input: { ...input, decisionIndex: 7 },
      }),
    ).toMatchObject({ outcome: "refused", why: "invalid" });
  });
});

describe("Markdown import", () => {
  it("an edit in an exported file changes nothing until its proposal is approved", () => {
    const w = learningWorld();
    const exported = w.service.exportMarkdown();
    const file = exported.files.find((f) => f.endsWith("project-shop.md")) ?? "";
    const original = fs.readFileSync(file, "utf8");
    expect(original).toMatch(/brain import/);

    // Unedited, an import proposes nothing.
    expect(w.service.importMarkdown(file)).toEqual({ proposed: [], unchanged: 4, refused: [] });

    const edited = original
      .replace(
        "Always use pnpm for every package script in this repository.",
        "Use pnpm for every package script, and corepack to pin its version.",
      )
      .concat(
        "\n### made-up-entry\n\n- type: fact; revision: 1\n- triggers: nothing\n\nInvented.\n",
      );
    fs.writeFileSync(file, edited);
    const result = w.service.importMarkdown(file);
    expect(result.proposed).toHaveLength(1);
    expect(result.unchanged).toBe(3);
    expect(result.refused.map((r) => r.id)).toEqual(["made-up-entry"]);
    expect(entry(w, "shop-pnpm")).toMatchObject({ revision: 1 });
    expect(entry(w, "shop-pnpm").text).toBe(
      "Always use pnpm for every package script in this repository.",
    );
    expect(() => w.service.getEntry({ cwd: w.shop, id: "made-up-entry" })).toThrow(/not found/);
    const proposal = w.service.ownerQueue()[0]?.proposal;
    expect(proposal).toMatchObject({
      kind: "import-edit",
      origin: "import",
      targetEntryId: "shop-pnpm",
      targetRevision: 1,
      sessionId: null,
    });

    const made = approve(w, result.proposed[0] ?? 0);
    expect(made).toMatchObject({ id: "shop-pnpm", revision: 2 });
    expect(made.text).toMatch(/corepack/);
    // Importing the same file again applies nothing twice: its text is what the store now holds.
    const again = w.service.importMarkdown(file);
    expect(again.proposed).toEqual([]);
    expect(again.unchanged).toBe(4);
    // A further edit to a file exported before the change is refused: export again first.
    fs.writeFileSync(
      file,
      edited.replace("corepack to pin its version", "volta to pin its version"),
    );
    const stale = w.service.importMarkdown(file);
    expect(stale.proposed).toEqual([]);
    expect(stale.refused.map((r) => r.id)).toContain("shop-pnpm");
    expect(entry(w, "shop-pnpm").revision).toBe(2);
  });

  it("an imported edit is checked like any proposal: secrets and blocked text are turned away", () => {
    const w = learningWorld();
    const file = w.service.exportMarkdown().files.find((f) => f.endsWith("project-shop.md")) ?? "";
    const original = fs.readFileSync(file, "utf8");
    fs.writeFileSync(
      file,
      original.replace(
        "Round VAT per line, never per invoice total.",
        "Round VAT per line; the tax portal password=FAKEhunter2xyz is in the safe.",
      ),
    );
    const result = w.service.importMarkdown(file);
    expect(result.proposed).toEqual([]);
    expect(result.refused.map((r) => r.id)).toEqual(["shop-vat"]);
    expect(w.rawStore()).not.toContain("FAKEhunter2xyz");
  });
});
