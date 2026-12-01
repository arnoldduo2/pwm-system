import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DAY_MS } from "../src/config/limits.js";
import type { EntryInput, EntryRecord } from "../src/domain/entry.js";
import type { ContextPack, PackEntry } from "../src/domain/pack.js";
import { chooseVariants, families } from "../src/memory/variants.js";
import { renderPack } from "../src/render/pack-text.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { createEntry } from "../src/storage/store.js";
import { tokenize } from "../src/text/tokens.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";

afterEach(cleanup);

function world() {
  const brain = testBrain();
  const root = tmpDir("pb-shop-");
  brain.service.seed({
    version: 1,
    projects: [
      { id: "shop", name: "Shop", root },
      { id: "depot", name: "Depot", root: tmpDir("pb-depot-") },
    ],
    entries: [],
  });
  const withDb = <T>(work: (db: BrainDb) => T): T => {
    const db = openDb(path.join(brain.storeDir, DB_FILENAME));
    try {
      return work(db);
    } finally {
      db.close();
    }
  };
  return {
    ...brain,
    root,
    add(id: string, over: Partial<EntryInput> = {}, daysOld = 0): void {
      withDb((db) =>
        createEntry(
          db,
          {
            id,
            scope: "project",
            scopeKey: "shop",
            type: "procedure",
            text: `Way ${id}.`,
            triggers: [`unrelated ${id}`],
            stability: "decision",
            ...over,
          },
          { lastConfirmed: new Date(Date.now() - daysOld * DAY_MS).toISOString() },
        ),
      );
    },
    pack(task: string): ContextPack {
      return brain.service.getContext({ cwd: root, task });
    },
    rejected(): string {
      return withDb((db) =>
        String(
          db.sqlite
            .prepare("SELECT rejected FROM retrieval_trace ORDER BY id DESC LIMIT 1")
            .get()?.["rejected"],
        ),
      );
    },
  };
}

const all = (pack: ContextPack): PackEntry[] => [...pack.instanceCard, ...pack.subjectKit];
const ids = (pack: ContextPack): string[] =>
  all(pack)
    .map((e) => e.id)
    .sort();
const member = (id: string, fits: string | null, variantOf: string | null = null) => ({
  entry: { id, fits, critical: false, variantOf } as unknown as EntryRecord,
});

describe("variants chosen by the context they fit", () => {
  const readPdf = (w: ReturnType<typeof world>): void => {
    w.add("digital", { triggers: ["extract pdf text"], fits: "digital born document" });
    w.add("ocr", { variantOf: "digital", fits: "scanned image document" });
  };

  it("a scanned PDF task picks the OCR variant though the digital one matched", () => {
    const w = world();
    readPdf(w);
    const pack = w.pack("extract the pdf text of this scanned document");
    expect(ids(pack)).toEqual(["ocr"]);
    expect(all(pack)[0]?.otherVariants).toEqual(["digital"]);
    expect(renderPack(pack)).toContain("other variants for other cases: digital");
    expect(w.rejected()).toContain("digital");
    // Not omitted for size: nothing to continue.
    expect(pack.resolution.omitted).toBe(0);
  });

  it("with no fits match keeps the matched one and names the other", () => {
    const w = world();
    readPdf(w);
    const pack = w.pack("extract pdf text");
    expect(ids(pack)).toEqual(["digital"]);
    expect(all(pack)[0]?.otherVariants).toEqual(["ocr"]);
  });

  it("always offers a critical sibling", () => {
    const w = world();
    readPdf(w);
    w.add("warning", {
      variantOf: "digital",
      critical: true,
      type: "constraint",
      fits: "encrypted file",
    });
    const pack = w.pack("extract the pdf text of this scanned document");
    expect(ids(pack)).toEqual(["ocr", "warning"]);
    expect(all(pack)[0]?.id).toBe("warning");
    expect(all(pack)[0]?.otherVariants).toEqual(["digital"]);
  });

  it("neither shows nor names a sibling in another project, or a sensitive one", () => {
    const w = world();
    readPdf(w);
    w.add("foreign", { variantOf: "digital", scopeKey: "depot", fits: "scanned image document" });
    w.add("hidden", { variantOf: "digital", sensitive: true, fits: "scanned image document" });
    const pack = w.pack("extract the pdf text of this scanned document");
    expect(ids(pack)).toEqual(["ocr"]);
    expect(all(pack)[0]?.otherVariants).toEqual(["digital"]);
    expect(JSON.stringify(pack)).not.toMatch(/foreign|hidden/);
  });

  const critical = { critical: true, type: "constraint" } as const;
  const weak: Partial<EntryInput> = {
    source: "inferred",
    confidence: 1,
    triggers: ["extract pdf text"],
  };

  it("reaches a critical variant through one too little trusted to be offered", () => {
    const w = world();
    w.add("matched", { triggers: ["extract pdf text"] });
    w.add("middle", { variantOf: "matched", source: "inferred", confidence: 1 });
    w.add("warning", { variantOf: "middle", ...critical });
    expect(ids(w.pack("extract pdf text"))).toEqual(["matched", "warning"]);
    expect(w.rejected()).toContain("middle");
  });

  it("offers the critical variant of a matched entry that is below the floor", () => {
    const w = world();
    w.add("faint", { ...weak });
    w.add("warning", { variantOf: "faint", ...critical });
    expect(ids(w.pack("extract pdf text"))).toEqual(["warning"]);
  });

  it("does the same for a drifting fact that has aged below the floor", () => {
    const w = world();
    w.add(
      "aged",
      { type: "fact", stability: "drift", confidence: 3, triggers: ["extract pdf text"] },
      100,
    );
    w.add("warning", { variantOf: "aged", ...critical });
    expect(ids(w.pack("extract pdf text"))).toEqual(["warning"]);
  });

  it("keeps the best share, and every member that ties for it", () => {
    const chosen = chooseVariants(
      [member("a", "scanned image"), member("b", "scanned"), member("c", "scanned")],
      new Set(tokenize("scanned")),
      new Set(["a"]),
    );
    expect(chosen.others).toEqual(["a"]);
    expect(chosen.keep).toHaveLength(2);
  });

  it("joins variants of a parent that is not in the list", () => {
    const groups = families([
      member("a", null, "gone"),
      member("x", null),
      member("b", null, "gone"),
      member("c", null, "b"),
    ]);
    expect(groups.map((g) => g.map((m) => m.entry.id))).toEqual([["a", "b", "c"], ["x"]]);
  });
});
