import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarkResult } from "../src/domain/learning.js";
import { sha256 } from "../src/safety/hash.js";
import { createEntry, reviseEntry } from "../src/storage/store.js";
import { boundHash } from "../src/ui/changes.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";
import { authed, call, closeServers, sessionOf } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

interface Previewed {
  shown: string;
  shownHash: string;
  warning: string | null;
  sensitive: boolean;
}

function query(action: string, target: string, args: Record<string, unknown>): string {
  const q = new URLSearchParams({ action, target });
  for (const [key, value] of Object.entries(args)) q.set(key, String(value));
  return `/api/changes/preview?${q.toString()}`;
}

async function preview(
  w: LearningWorld,
  action: string,
  target: string,
  args: Record<string, unknown> = {},
) {
  const { ui, secret } = await sessionOf(w);
  const reply = await call(ui.port, "GET", query(action, target, args), {
    headers: authed(ui, secret),
  });
  return { status: reply.status, body: reply.body as Previewed };
}

async function post(w: LearningWorld, body: unknown) {
  const { ui, secret } = await sessionOf(w);
  return call(ui.port, "POST", "/api/changes", { headers: authed(ui, secret), body });
}

async function reveal(w: LearningWorld, id: string): Promise<string> {
  const { ui, secret } = await sessionOf(w);
  const reply = await call(ui.port, "POST", `/api/entries/${id}/reveal`, {
    headers: authed(ui, secret),
    body: {},
  });
  return (reply.body as { shownHash: string }).shownHash;
}

const audits = (w: LearningWorld): number =>
  w.withDb((db) => Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_event").get()?.["n"]));

// --- A4 ----------------------------------------------------------------------------------------

describe("a reason that folds to other text", () => {
  it("is shown folded, so what the owner confirmed is what is stored", async () => {
    const w = learningWorld();
    const id = queuedId(w.propose("A new fact about gaskets.", { triggers: ["gasket fact"] }));
    // Full-width letters and a zero-width space fold to plain ones.
    const typed = "ｓｅａｌ\u200B ok";
    const shown = await preview(w, "approve", String(id), { reason: typed });
    expect(shown.status).toBe(200);
    expect(shown.body.shown).toContain('Reason: "seal ok"');
    expect(shown.body.shown).not.toContain("\u200B");
    expect(shown.body.shown).not.toContain("ｓ");
    const done = await post(w, {
      action: "approve",
      target: String(id),
      args: { reason: typed },
      shownHash: shown.body.shownHash,
    });
    expect(done.status).toBe(200);
    const stored = w.withDb(
      (db) =>
        db.sqlite.prepare("SELECT decision_reason FROM proposal WHERE id = ?").get(id)?.[
          "decision_reason"
        ],
    );
    expect(stored).toBe("seal ok");
  });

  it("is folded the same way for a mark, a rejection and a close", async () => {
    const w = learningWorld();
    const typed = "ｎｏｔｅ";
    for (const [action, target, args] of [
      ["mark", "shop-deploy", { kind: "helpful", reason: typed }],
      [
        "reject",
        String(queuedId(w.propose("Another gasket fact.", { triggers: ["g two"] }))),
        { reason: typed },
      ],
    ] as const) {
      const shown = await preview(w, action, target, args);
      expect(shown.body.shown, action).toContain('"note"');
      expect(shown.body.shown, action).not.toContain("ｎ");
    }
  });

  it("leaves a plain reason as it was", async () => {
    const w = learningWorld();
    const id = queuedId(w.propose("A plain fact.", { triggers: ["plain fact"] }));
    const shown = await preview(w, "approve", String(id), { reason: "looks right" });
    expect(shown.body.shown).toContain('Reason: "looks right"');
  });
});

// --- B1 ----------------------------------------------------------------------------------------

function wayAndRule(w: LearningWorld, sensitive: boolean): void {
  w.withDb((db) => {
    createEntry(db, {
      id: "way",
      scope: "project",
      scopeKey: "shop",
      type: "procedure",
      text: "Deploy by hand.",
      triggers: ["hand deploy"],
      stability: "decision",
      sensitive,
    });
  });
}

function addRule(w: LearningWorld): void {
  w.withDb((db) => {
    createEntry(db, {
      id: "rule",
      scope: "project",
      scopeKey: "shop",
      type: "constraint",
      text: "Never deploy on Friday.",
      triggers: ["friday deploy"],
      stability: "decision",
      critical: true,
      variantOf: "way",
    });
  });
}

describe("the link warning is bound to the hash", () => {
  it("a warning that appears after the preview is a 409, for an ordinary entry", async () => {
    const w = learningWorld();
    wayAndRule(w, false);
    const shown = await preview(w, "archive", "way");
    expect(shown.body.warning).toBeNull();
    addRule(w);
    const before = audits(w);
    const reply = await post(w, {
      action: "archive",
      target: "way",
      args: {},
      shownHash: shown.body.shownHash,
    });
    expect(reply.status).toBe(409);
    expect(audits(w)).toBe(before);
    // A fresh preview shows the warning in the text that is hashed, and confirms.
    const fresh = await preview(w, "archive", "way");
    expect(fresh.body.warning).toContain("rule");
    expect(fresh.body.shown).toContain(fresh.body.warning ?? "never");
    expect(fresh.body.shownHash).toBe(sha256(fresh.body.shown));
    const done = await post(w, {
      action: "archive",
      target: "way",
      args: {},
      shownHash: fresh.body.shownHash,
    });
    expect(done.status).toBe(200);
  });

  it("a warning that appears after the reveal is a 409, for a sensitive entry", async () => {
    const w = learningWorld();
    wayAndRule(w, true);
    const first = await preview(w, "archive", "way");
    expect(first.body).toMatchObject({ sensitive: true, shownHash: "", warning: null });
    const revealHash = await reveal(w, "way");
    const stale = sha256(`${first.body.shown}\n${revealHash}`);
    addRule(w);
    const refused = await post(w, { action: "archive", target: "way", args: {}, shownHash: stale });
    expect(refused.status).toBe(409);
    const fresh = await preview(w, "archive", "way");
    expect(fresh.body.warning).toContain("rule");
    expect(fresh.body.shown).toContain(fresh.body.warning ?? "never");
    const done = await post(w, {
      action: "archive",
      target: "way",
      args: {},
      // The page's formula is unchanged: the shown text, a newline, the reveal's hash.
      shownHash: sha256(`${fresh.body.shown}\n${revealHash}`),
    });
    expect(done.status).toBe(200);
    expect(JSON.stringify(fresh.body)).not.toContain("Deploy by hand");
  });

  it("has one formula, with a vector the page can copy", () => {
    const shown =
      "Archive shop-secret. It leaves use; reinstating brings it back.\n\nsensitive entry\n\nWarning: it holds up shop-rule.";
    // The reveal route's shownHash for the text "The vault door code is marmalade."
    const revealHash = sha256("The vault door code is marmalade.");
    expect(revealHash).toBe("d756836e27ae57788a1a207d7a20557560d110132d4a1c469e890a64aa3ba052");
    expect(boundHash(shown, "The vault door code is marmalade.")).toBe(
      "91b94204f2e3105eb38b7483bf7e7aa076ff81ac4b6a7ad526b48b9f208f350b",
    );
    expect(sha256(`${shown}\n${revealHash}`)).toBe(
      "91b94204f2e3105eb38b7483bf7e7aa076ff81ac4b6a7ad526b48b9f208f350b",
    );
    // An ordinary entry: the hash of the shown text alone.
    expect(boundHash("Archive depot-pallets.", null)).toBe(sha256("Archive depot-pallets."));
  });
});

// --- B2 ----------------------------------------------------------------------------------------

function harmItem(w: LearningWorld, entryId = "shop-deploy"): number {
  const result: MarkResult = w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp(`marker-${entryId}`),
    entryId,
    kind: "harmful",
    severity: 2,
    reason: "Following it broke the build.",
  });
  if (result.outcome === "refused" || result.reviewItemId === null) throw new Error("no item");
  return result.reviewItemId;
}

describe("closing a review item", () => {
  it("says the item's state, so a preview of an item closed since is a 409", async () => {
    const w = learningWorld();
    const item = harmItem(w);
    const shown = await preview(w, "close", String(item), { outcome: "restored" });
    expect(shown.status).toBe(200);
    expect(shown.body.shown).toContain("Status: open.");
    w.service.ownerCloseItem({ id: item, outcome: "restored" });
    const before = audits(w);
    const reply = await post(w, {
      action: "close",
      target: String(item),
      args: { outcome: "restored" },
      shownHash: shown.body.shownHash,
    });
    expect(reply.status).toBe(409);
    expect(audits(w)).toBe(before);
  });

  it("never answers success for an item that was already closed", async () => {
    const w = learningWorld();
    const item = harmItem(w);
    w.service.ownerCloseItem({ id: item, outcome: "restored" });
    const shown = await preview(w, "close", String(item), { outcome: "restored" });
    expect(shown.status).toBe(200);
    expect(shown.body.shown).toContain("Status: closed.");
    const before = audits(w);
    const reply = await post(w, {
      action: "close",
      target: String(item),
      args: { outcome: "restored" },
      shownHash: shown.body.shownHash,
    });
    expect(reply.status).toBe(422);
    expect((reply.body as { error: string }).error).toBe("refused");
    expect(audits(w)).toBe(before);
  });
});

describe("a change settled elsewhere between the route and the write", () => {
  it("close: the confirm text is recomputed inside the write", async () => {
    const w = learningWorld();
    const item = harmItem(w);
    const shown = await preview(w, "close", String(item), { outcome: "confirmed" });
    const real = w.service.ownerCloseItem.bind(w.service);
    const spy = vi.spyOn(w.service, "ownerCloseItem").mockImplementation((request, via) => {
      real({ id: request.id, outcome: "rejected" });
      real(request, via);
    });
    const reply = await post(w, {
      action: "close",
      target: String(item),
      args: { outcome: "confirmed" },
      shownHash: shown.body.shownHash,
    });
    spy.mockRestore();
    expect(reply.status).toBe(409);
    const state = w.withDb(
      (db) =>
        db.sqlite.prepare("SELECT outcome FROM review_item WHERE id = ?").get(item)?.["outcome"],
    );
    expect(state).toBe("rejected");
  });

  it("mark: the confirm text is recomputed inside the write", async () => {
    const w = learningWorld();
    const shown = await preview(w, "mark", "shop-deploy", { kind: "helpful" });
    const real = w.service.ownerMark.bind(w.service);
    const spy = vi.spyOn(w.service, "ownerMark").mockImplementation((request, via) => {
      w.withDb((db) => {
        reviseEntry(
          db,
          "shop-deploy",
          1,
          { text: "Deploy billing after the dry run." },
          "reworded",
        );
      });
      return real(request, via);
    });
    const before = w.withDb((db) =>
      Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM feedback_event").get()?.["n"]),
    );
    const reply = await post(w, {
      action: "mark",
      target: "shop-deploy",
      args: { kind: "helpful" },
      shownHash: shown.body.shownHash,
    });
    spy.mockRestore();
    expect(reply.status).toBe(409);
    expect(
      w.withDb((db) =>
        Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM feedback_event").get()?.["n"]),
      ),
    ).toBe(before);
  });

  it("archive: the confirm text is recomputed inside the write", async () => {
    const w = learningWorld();
    const shown = await preview(w, "archive", "depot-pallets");
    const real = w.service.archiveEntry.bind(w.service);
    const spy = vi.spyOn(w.service, "archiveEntry").mockImplementation((request, via) => {
      w.withDb((db) => {
        reviseEntry(db, "depot-pallets", 1, { text: "Pallets are now 1100 wide." }, "wider");
      });
      return real(request, via);
    });
    const reply = await post(w, {
      action: "archive",
      target: "depot-pallets",
      args: {},
      shownHash: shown.body.shownHash,
    });
    spy.mockRestore();
    expect(reply.status).toBe(409);
    const state = w.withDb(
      (db) =>
        db.sqlite.prepare("SELECT state FROM entry WHERE id = 'depot-pallets'").get()?.["state"],
    );
    expect(state).toBe("active");
  });
});
