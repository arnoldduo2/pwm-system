import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarkResult } from "../src/domain/learning.js";
import { sha256 } from "../src/safety/hash.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { createEntry } from "../src/storage/store.js";
import { boundHash, withWarning } from "../src/ui/changes.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId } from "./learning-world.js";
import { authed, call, closeServers, get, sessionOf } from "./ui-helpers.js";

afterEach(async () => {
  vi.restoreAllMocks();
  await closeServers();
  cleanup();
});

describe("the warning in the confirm text", () => {
  it("has one prefix, whether or not the text brings it", () => {
    expect(withWarning("Do it.", "it holds up x.")).toBe("Do it.\n\nWarning: it holds up x.");
    expect(withWarning("Do it.", "Warning: it holds up x.")).toBe(
      "Do it.\n\nWarning: it holds up x.",
    );
    expect(withWarning("Do it.", null)).toBe("Do it.");
  });

  it("vector 1: ASCII", () => {
    const shown = withWarning(
      "Archive shop-secret. It leaves use; reinstating brings it back.\n\nsensitive entry",
      "it holds up shop-rule.",
    );
    expect(shown).toBe(
      "Archive shop-secret. It leaves use; reinstating brings it back.\n\nsensitive entry\n\nWarning: it holds up shop-rule.",
    );
    const revealed = "The vault door code is marmalade.";
    expect(sha256(revealed)).toBe(
      "d756836e27ae57788a1a207d7a20557560d110132d4a1c469e890a64aa3ba052",
    );
    expect(boundHash(shown, revealed)).toBe(
      "91b94204f2e3105eb38b7483bf7e7aa076ff81ac4b6a7ad526b48b9f208f350b",
    );
  });

  it("vector 2: accented and CJK text, hashed as UTF-8", () => {
    const shown = withWarning(
      "Archive café-règle. 日本語のルール。\n\nsensitive entry",
      "Warning: ñandú 規則.",
    );
    expect(shown).toBe(
      "Archive café-règle. 日本語のルール。\n\nsensitive entry\n\nWarning: ñandú 規則.",
    );
    const revealed = "Le code du coffre est « marmelade » 蜜柑.";
    expect(sha256(revealed)).toBe(
      "a3d269436b71625c4b27c42f639846d9402923c0f7174acfb5eadd37b8fdbebd",
    );
    expect(boundHash(shown, revealed)).toBe(
      "be4b8e963d59ea8707faea290bfe5cde88bba4a26fe28f45cba93b9c7a162243",
    );
  });
});

describe("a reason that the service trims", () => {
  it("is shown trimmed and folded for a mark and a close, as it is stored", async () => {
    const w = learningWorld();
    const { ui, secret } = await sessionOf(w);
    const shownFor = async (q: Record<string, string>) => {
      const reply = await call(
        ui.port,
        "GET",
        `/api/changes/preview?${new URLSearchParams(q).toString()}`,
        { headers: authed(ui, secret) },
      );
      return (reply.body as { shown: string }).shown;
    };
    const typed = "  ｓｅａｌ   ok \u200B ";
    const mark = await shownFor({
      action: "mark",
      target: "shop-deploy",
      kind: "helpful",
      reason: typed,
    });
    expect(mark).toContain('Reason: "seal ok"');
    const made: MarkResult = w.service.markEntry({
      cwd: w.shop,
      hostSession: w.mcp("m"),
      entryId: "shop-deploy",
      kind: "harmful",
      severity: 2,
      reason: "Broke the build.",
    });
    if (made.outcome === "refused" || made.reviewItemId === null) throw new Error("no item");
    const close = await shownFor({
      action: "close",
      target: String(made.reviewItemId),
      outcome: "restored",
      reason: typed,
    });
    expect(close).toContain('Reason: "seal ok"');
  });
});

describe("the review queue's cut-off", () => {
  function queueOf(total: number) {
    const w = learningWorld();
    queuedId(w.propose("A fact for the queue.", { triggers: ["queue fact"] }));
    const file = path.join(w.storeDir, DB_FILENAME);
    const db = openDb(file);
    try {
      const cols = db.sqlite
        .prepare("SELECT name FROM pragma_table_info('review_item') WHERE name <> 'id'")
        .all()
        .map((r) => String(r["name"]))
        .join(", ");
      const have = Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM review_item").get()?.["n"]);
      const more = total - have;
      if (more > 0) {
        db.sqlite
          .prepare(
            `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
             INSERT INTO review_item (${cols}) SELECT ${cols} FROM review_item, n
             WHERE review_item.id = (SELECT MIN(id) FROM review_item)`,
          )
          .run(more);
      }
    } finally {
      db.close();
    }
    return w;
  }

  it("exactly 200 open items is not cut", async () => {
    const w = queueOf(200);
    const reply = await get<{ total: number; truncated: boolean }>(w, "/api/review");
    expect(reply.body.total).toBe(200);
    expect(reply.body.truncated).toBe(false);
  });

  it("201 open items lists 200 and says so", async () => {
    const w = queueOf(201);
    const reply = await get<{ total: number; truncated: boolean }>(w, "/api/review");
    expect(reply.body.total).toBe(200);
    expect(reply.body.truncated).toBe(true);
  });
});

describe("sorting the sessions", () => {
  it("a sort named after an Object property is a 400", async () => {
    const w = learningWorld();
    for (const bad of ["__proto__", "constructor", "nope"]) {
      expect((await get(w, `/api/sessions?sort=${bad}`)).status, bad).toBe(400);
    }
    expect((await get(w, "/api/sessions?sort=date")).status).toBe(200);
  });

  it("no route looks a sort up with a bare index", () => {
    const root = path.join(__dirname, "..", "src", "ui");
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        if (fs.statSync(file).isDirectory()) walk(file);
        else if (/\.ts$/.test(name) && /SORTS\[/.test(fs.readFileSync(file, "utf8")))
          found.push(file);
      }
    };
    walk(root);
    expect(found).toEqual([]);
  });
});

describe("the 500 log", () => {
  it("holds the class and frames, not the error's message", async () => {
    const w = learningWorld();
    const { ui, secret } = await sessionOf(w);
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    const file = path.join(w.storeDir, DB_FILENAME);
    const original = fs.readFileSync(file);
    try {
      for (const f of fs.readdirSync(w.storeDir).filter((n) => n.startsWith(DB_FILENAME))) {
        fs.writeFileSync(path.join(w.storeDir, f), Buffer.from("garbage ".repeat(300)));
      }
      await call(ui.port, "GET", "/api/entries", { headers: authed(ui, secret) });
    } finally {
      fs.writeFileSync(file, original);
    }
    const text = written.join("");
    expect(text).toMatch(/brain ui: internal error \(\w+\)\n\s+at /);
    // The first line of a stack is "Name: message"; it is not written.
    expect(text).not.toMatch(/\w+Error: /);
  });
});

describe("the blind form of a sensitive patch", () => {
  it("names only the keys the patch has, each with the label, so nothing reads as cleared", async () => {
    const w = learningWorld();
    w.withDb((db) => {
      createEntry(db, {
        id: "shop-target",
        type: "fact",
        scope: "project",
        scopeKey: "shop",
        text: "A target held back.",
        triggers: ["target phrase"],
        stability: "decision",
        sensitive: true,
      });
    });
    const id = queuedId(
      w.service.submitProposal({
        cwd: w.shop,
        hostSession: w.mcp("p"),
        input: {
          kind: "revision",
          entryId: "shop-target",
          expectedRevision: 1,
          sourceClass: "stated",
          reason: "r",
          patch: { text: "patch-words", triggers: ["patch-trigger"] },
        },
      }),
    );
    const item = w.withDb(
      (db) => db.sqlite.prepare("SELECT id FROM review_item WHERE proposal_id = ?").get(id)?.["id"],
    );
    const detail = await get<{ proposal: { payload: { patch: Record<string, unknown> } } }>(
      w,
      `/api/review/${String(item)}`,
    );
    const patch = detail.body.proposal.payload.patch;
    expect(Object.keys(patch).sort()).toEqual(["text", "triggers"]);
    expect(patch["text"]).toBe("sensitive entry");
    expect(patch["triggers"]).toEqual(["sensitive entry"]);
    expect(JSON.stringify(detail.body)).not.toContain("patch-words");
    expect(JSON.stringify(detail.body)).not.toContain("patch-trigger");
  });
});
