import { afterEach, describe, expect, it } from "vitest";
import type { MarkResult } from "../src/domain/learning.js";
import { createEntry, getEntry, reviseEntry } from "../src/storage/store.js";
import {
  PLACEHOLDER_BLANKED,
  PLACEHOLDER_KEPT,
  maskRule,
  maskedEntryRule,
  placeholder,
} from "../src/ui/visible.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";
import { authed, call, closeServers, get, sessionOf } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

const WORDS = ["quince-text", "quince-trigger", "quince-cmd", "quince-instead"];
const MORE = ["quince-example", "quince-verify", "quince-fits", "quince-reason"];
const ALL = [...WORDS, ...MORE];

function secretEntry(w: LearningWorld): void {
  w.withDb((db) => {
    createEntry(db, {
      id: "shop-quince",
      type: "constraint",
      scope: "project",
      scopeKey: "shop",
      text: "Never run quince-text unasked.",
      triggers: ["quince-trigger"],
      examples: ["quince-example"],
      stability: "decision",
      sensitive: true,
      action: { action: "ask-first", commands: ["quince-cmd"], instead: "quince-instead" },
    });
    reviseEntry(
      db,
      "shop-quince",
      1,
      { verify: "quince-verify", fits: "quince-fits" },
      "quince-reason",
    );
  });
}

function absent(label: string, body: unknown): void {
  const text = JSON.stringify(body);
  for (const word of ALL) expect(text, `${label} leaks ${word}`).not.toContain(word);
}

describe("a sensitive entry, wherever a placeholder is returned", () => {
  it("leaks none of its free-text fields", async () => {
    const w = learningWorld();
    secretEntry(w);
    const marked: MarkResult = w.service.markEntry({
      cwd: w.shop,
      hostSession: w.mcp("marker"),
      entryId: "shop-quince",
      kind: "harmful",
      severity: 2,
      reason: "It broke things.",
    });
    if (marked.outcome === "refused" || marked.reviewItemId === null) throw new Error("no item");

    for (const url of [
      "/api/entries/shop-quince",
      "/api/entries?project=shop",
      "/api/search/entries?q=quince",
      "/api/search/entries?q=never",
      "/api/tree?project=shop&by=kind",
      "/api/review",
      `/api/review/${String(marked.reviewItemId)}`,
    ]) {
      const reply = await get(w, url);
      expect(reply.status, url).toBe(200);
      absent(url, reply.body);
    }
    const page = (await get<Record<string, unknown>>(w, "/api/entries/shop-quince")).body;
    // Shape is unchanged: the fields stay, blanked.
    expect(page).toMatchObject({ text: null, triggers: [], sensitive: true });

    const { ui, secret } = await sessionOf(w);
    const revealed = await call(ui.port, "POST", "/api/entries/shop-quince/reveal", {
      headers: authed(ui, secret),
      body: {},
    });
    expect(revealed.status).toBe(200);
    expect(JSON.stringify(revealed.body)).toContain("quince-text");
  });

  it("leaks none through the why view of a proposal whose result is that entry", async () => {
    const w = learningWorld();
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("ruler"),
        input: {
          kind: "new-entry",
          sourceClass: "stated",
          reason: "quince-reason",
          entry: {
            type: "constraint",
            text: "Never run quince-text unasked.",
            triggers: ["quince-trigger"],
            sensitive: true,
            action: { action: "ask-first", commands: ["quince-cmd"], instead: "quince-instead" },
          },
        },
      }),
    );
    const queue = await get<{ rows: { id: number; proposalId: number | null }[] }>(
      w,
      "/api/review",
    );
    const item = queue.body.rows.find((r) => r.proposalId === id);
    expect(item).toBeDefined();
    w.service.ownerDecide({ id, action: "approve" });
    const detail = await get(w, `/api/review/${String(item?.id)}`);
    expect(detail.status).toBe(200);
    absent("item detail", detail.body);
    absent("queue", (await get(w, "/api/review")).body);
  });

  it("names every field of an entry record in the placeholder", () => {
    const w = learningWorld();
    const entry = w.withDb((db) => getEntry(db, "shop-vat"));
    expect(entry).not.toBeNull();
    const named = new Set([...PLACEHOLDER_KEPT, ...PLACEHOLDER_BLANKED]);
    for (const key of Object.keys(entry ?? {})) expect(named.has(key), key).toBe(true);
  });

  it("keeps an absent instead absent, and blanks an unknown field", () => {
    const row = placeholder({
      sensitive: true,
      id: "x",
      action: { action: "never" as const, commands: ["quince-cmd"] },
      brandNew: "quince-new",
      brandNewList: ["quince-new"],
    });
    expect(row.action).toEqual({ action: "never", commands: ["sensitive entry"] });
    expect(row.brandNew).toBeNull();
    expect(row.brandNewList).toEqual([]);
    expect(row.id).toBe("x");
  });
  it("hides a member added to a revision item, and keeps only its named keys", () => {
    const row = placeholder({
      sensitive: true,
      revisions: [
        { revision: 2, at: "2026-01-01", reason: "quince-reason", newMember: "quince-new" },
      ],
    });
    expect(row.revisions).toEqual([{ revision: 2, at: "2026-01-01", reason: null }]);
    expect(JSON.stringify(row)).not.toContain("quince");
  });

  it("returns a missing action unchanged instead of throwing", () => {
    const none = { sensitive: true, action: undefined as never };
    expect(maskedEntryRule(none)).toBe(none);
    const nul = { sensitive: true, action: null };
    expect(maskedEntryRule(nul)).toBe(nul);
    expect(maskRule(undefined as never, "sensitive entry")).toBeUndefined();
    expect(maskRule(null as never, "sensitive entry")).toBeNull();
    const row = placeholder({ sensitive: true, action: undefined as never });
    expect(row.action).toBeUndefined();
  });
});
