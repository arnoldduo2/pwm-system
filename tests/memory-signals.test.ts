import { afterEach, describe, expect, it } from "vitest";
import { createEntry, getEntry } from "../src/storage/store.js";
import type { EntryInput } from "../src/domain/entry.js";
import { cleanup } from "./helpers.js";
import { learningWorld } from "./learning-world.js";

afterEach(cleanup);

function world() {
  const w = learningWorld();
  const add = (id: string, over: Partial<EntryInput> = {}): void => {
    w.withDb((db) =>
      createEntry(db, {
        id,
        scope: "project",
        scopeKey: "shop",
        type: "decision",
        text: `Preference ${id}.`,
        triggers: [`preference ${id}`],
        stability: "decision",
        confidence: 3,
        ...over,
      }),
    );
  };
  return {
    ...w,
    add,
    signal(
      entryId: string,
      signal: string,
      session = "s1",
      extra: { sourceClass?: string; cwd?: string; claimedCwd?: string } = {},
    ) {
      return w.service.reportSignal({
        cwd: extra.cwd ?? w.shop,
        claimedCwd: extra.claimedCwd,
        hostSession: w.mcp(session),
        entryId,
        signal,
        sourceClass: extra.sourceClass,
      });
    },
    refusals: (): string[] =>
      w.withDb((db) =>
        db.sqlite
          .prepare("SELECT detail FROM audit_event WHERE kind = 'signal.refused' ORDER BY id")
          .all()
          .map((r) => (JSON.parse(String(r["detail"])) as { why: string }).why),
      ),
  };
}

describe("signals", () => {
  it("are recorded once per entry per session and move only the trust", () => {
    const w = world();
    w.add("tabs");
    expect(w.signal("tabs", "accepted-unedited")).toMatchObject({
      outcome: "recorded",
      confidence: 4,
    });
    expect(w.signal("tabs", "restated")).toMatchObject({ outcome: "refused", confidence: 4 });
    expect(w.withDb((db) => getEntry(db, "tabs"))).toMatchObject({ confidence: 3, revision: 1 });
    expect(w.refusals()).toEqual(["already"]);
  });

  it("refuse read content, another project, bedrock, inactive entries and the owner's signal", () => {
    const w = world();
    w.add("tabs");
    w.add("rock", { stability: "bedrock" });
    w.add("far", { scopeKey: "depot" });
    expect(w.signal("tabs", "restated", "s1", { sourceClass: "web" }).outcome).toBe("refused");
    expect(w.signal("far", "restated")).toMatchObject({ outcome: "refused", confidence: 0 });
    expect(w.signal("tabs", "restated", "s1", { claimedCwd: w.depot }).outcome).toBe("refused");
    expect(w.signal("rock", "restated").outcome).toBe("refused");
    expect(w.signal("tabs", "approved-at-review").outcome).toBe("refused");
    w.service.archiveEntry({ id: "tabs" });
    expect(w.signal("tabs", "restated").outcome).toBe("refused");
    expect(w.refusals()).toEqual(["source", "scope", "scope", "bedrock", "invalid", "invalid"]);
  });

  it("refuse the session that proposed the entry", () => {
    const w = world();
    const queued = w.propose("Pens live in the top drawer.", { session: "worker" });
    if (queued.outcome !== "queued") throw new Error("not queued");
    const approved = w.service.ownerDecide({ id: queued.proposalId, action: "approve" });
    if (approved.outcome !== "approved") throw new Error("not approved");
    expect(w.signal(approved.entry.id, "restated", "worker").outcome).toBe("refused");
    expect(w.refusals()).toEqual(["own-entry"]);
    expect(w.signal(approved.entry.id, "restated", "other").outcome).toBe("recorded");
  });

  it("stop at thirty a day for one session", () => {
    const w = world();
    for (let n = 0; n < 31; n += 1) w.add(`p-${String(n)}`);
    for (let n = 0; n < 30; n += 1) {
      expect(w.signal(`p-${String(n)}`, "unhelpful").outcome).toBe("recorded");
    }
    expect(w.signal("p-30", "unhelpful").outcome).toBe("refused");
    expect(w.refusals()).toEqual(["cap"]);
  });

  it("from agents stop at 2; the owner's contradiction reaches 1", () => {
    const w = world();
    w.add("tabs");
    expect(w.signal("tabs", "overridden", "a").confidence).toBe(2);
    expect(w.signal("tabs", "edited-back", "b").confidence).toBe(2);
    expect(w.service.ownerSignal({ entryId: "tabs", signal: "overridden" }).confidence).toBe(1);
    expect(w.service.ownerSignal({ entryId: "tabs", signal: "approved-at-review" })).toMatchObject({
      outcome: "recorded",
      confidence: 2,
    });
  });
});
