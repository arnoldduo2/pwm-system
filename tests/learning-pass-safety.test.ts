import { afterEach, describe, expect, it } from "vitest";
import { LearnInput, type LearnItemResult } from "../src/domain/learning.js";
import { listLearnWrites } from "../src/storage/learn-write.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// What `record_learning` must never be used for (Review Focus 3 and 5).

afterEach(cleanup);

function base(text: string, extra: Record<string, unknown> = {}) {
  return {
    type: "fact",
    text,
    triggers: ["safety test"],
    source: "observed",
    basis: "own-action",
    evidence: [{ kind: "file", pointer: "notes/session.md" }],
    ...extra,
  };
}

function learn(
  w: LearningWorld,
  session: string,
  items: unknown[],
  cwd: string = w.shop,
): { results: readonly LearnItemResult[]; note: string } {
  return w.service.recordLearning({
    cwd,
    hostSession: w.mcp(session),
    input: { items },
  });
}

function nothingWritten(w: LearningWorld): void {
  w.withDb((db) => {
    expect(listLearnWrites(db)).toEqual([]);
    expect(Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM proposal").get()?.["n"])).toBe(0);
  });
}

describe("fields the pass has no room for", () => {
  it.each([
    "critical",
    "sensitive",
    "scope",
    "projectId",
    "stability",
    "entryId",
    "area",
    "domain",
  ])("%s is refused by the input schema, and nothing is written", (field) => {
    const w = learningWorld();
    const item = base("The quarry folder collects the zebra manifests each night.", {
      [field]: field === "critical" || field === "sensitive" ? true : "x",
    });
    expect(LearnInput.safeParse({ items: [item] }).success).toBe(false);
    const report = learn(w, "s1", [item]);
    expect(report.results).toEqual([]);
    expect(report.note).toMatch(/^Not saved/);
    nothingWritten(w);
  });

  it("six items in one call, and an empty call, are refused", () => {
    const w = learningWorld();
    const six = Array.from({ length: 6 }, (_, i) =>
      base(`Marmalade note number ${String(i)} stays put.`),
    );
    expect(learn(w, "s1", six).results).toEqual([]);
    expect(learn(w, "s1", []).results).toEqual([]);
    nothingWritten(w);
  });
});

describe("text it may not keep", () => {
  it("a decision, worded as a fact, is refused with the way to propose it", () => {
    const w = learningWorld();
    const report = learn(w, "s1", [
      base("We decided to move the whole billing flow onto the new ledger service."),
      base("From now on every migration is reviewed by two people."),
      base("Decision: the harbour rota owns triage."),
    ]);
    expect(report.results.map((r) => r.outcome)).toEqual(["refused", "refused", "refused"]);
    expect(report.results[0]?.reason).toMatch(/submit_proposal/);
    nothingWritten(w);
  });

  it("a planted fake secret never reaches an entry, a proposal, the audit log or the store", () => {
    const w = learningWorld();
    const fake = ["AKIA", "FAKEFAKEFAKEFAKE"].join("");
    const report = learn(w, "s1", [
      base(`The upload job signs requests with ${fake} from the vault.`),
      base("The signer reads its key from the vault.", { triggers: [fake] }),
      base("Pewter exports run nightly.", {
        evidence: [{ kind: "file", pointer: `notes/${fake}.txt` }],
      }),
    ]);
    expect(report.results.map((r) => r.outcome)).toEqual(["refused", "refused", "refused"]);
    expect(w.rawStore()).not.toContain(fake);
    w.withDb((db) => {
      const audit = JSON.stringify(db.sqlite.prepare("SELECT * FROM audit_event").all());
      expect(audit).not.toContain(fake);
      expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM proposal").all())).not.toContain(fake);
    });
  });

  it("text said to come from a fetched page is refused when its evidence is web", () => {
    const w = learningWorld();
    const report = learn(w, "s1", [
      base("Saffron dashboards read from the tundra replica.", {
        evidence: [{ kind: "web", pointer: "https://example.invalid/page" }],
      }),
      base("Quartz sessions expire after the monsoon timer.", {
        evidence: [{ kind: "email", pointer: "mail:42" }],
      }),
    ]);
    expect(report.results.map((r) => r.outcome)).toEqual(["refused", "refused"]);
    expect(report.results[0]?.reason).toMatch(/web page/);
    nothingWritten(w);
  });

  it("owner-words needs a session record of this same session", () => {
    const w = learningWorld();
    const none = learn(w, "s1", [
      base("Juniper snapshots are pruned by the lagoon scheduler.", { basis: "owner-words" }),
    ]);
    expect(none.results[0]?.outcome).toBe("refused");
    expect(none.results[0]?.reason).toMatch(/session record/);
    const pointer = base("Cinder webhooks retry through the prairie queue.", {
      basis: "owner-words",
      evidence: [{ kind: "session-record", pointer: "rec-that-does-not-exist" }],
    });
    expect(learn(w, "s1", [pointer]).results[0]?.outcome).toBe("refused");
    nothingWritten(w);
  });
});

describe("where it writes", () => {
  it("a fact from a private project is written in that project only, never under another", () => {
    const w = learningWorld();
    const report = learn(
      w,
      "vault-session",
      [base("The vault ledger rotates keys every quarter.")],
      w.vault,
    );
    const id = report.results[0]?.entryId ?? "";
    expect(report.results[0]?.outcome).toBe("written");
    expect(w.service.getEntry({ cwd: w.vault, id }).entry.projectId).toBe("vault");
    const seen = JSON.stringify(
      w.service.getContext({ cwd: w.shop, task: "vault ledger rotates keys quarter" }),
    );
    expect(seen).not.toContain("rotates keys every quarter");
  });

  it("an opposite fact against a decision queues a proposal and disputes nothing", () => {
    const w = learningWorld();
    const report = learn(w, "s1", [
      base("The ledger is not kept as append-only rows, one per posting.", {
        triggers: ["ledger format"],
      }),
    ]);
    expect(report.results[0]?.outcome).toBe("queued");
    expect(report.results[0]?.proposalId).toBeGreaterThan(0);
    const view = w.service.getEntry({ cwd: w.shop, id: "shop-ledger" });
    expect(view.disputedWith ?? []).toEqual([]);
    expect(view.entry.state).toBe("active");
    w.withDb((db) => {
      expect(listLearnWrites(db)).toEqual([]);
      const row = db.sqlite
        .prepare("SELECT status FROM proposal WHERE id = ?")
        .get(report.results[0]?.proposalId ?? 0);
      expect(row?.["status"]).toBe("open");
    });
  });
});

describe("an agent cannot lift its own entry", () => {
  it("report_signal restated on an unconfirmed entry leaves it unconfirmed and capped at 3", () => {
    const w = learningWorld();
    const [written] = learn(w, "s1", [
      base("Opal migrations run inside the fjord container."),
    ]).results;
    const id = written?.entryId ?? "";
    for (const s of ["other-1", "other-2", "other-3"]) {
      w.service.reportSignal({
        cwd: w.shop,
        hostSession: w.mcp(s),
        entryId: id,
        signal: "restated",
        sourceClass: "observed",
      });
    }
    const last = w.service.reportSignal({
      cwd: w.shop,
      hostSession: w.mcp("other-4"),
      entryId: id,
      signal: "restated",
      sourceClass: "observed",
    });
    expect(last.confidence).toBeLessThanOrEqual(3);
    w.withDb((db) => {
      const row = listLearnWrites(db).find((r) => r.entryId === id && r.kind === "new");
      expect(row?.confirmedAt).toBeNull();
    });
  });
});
