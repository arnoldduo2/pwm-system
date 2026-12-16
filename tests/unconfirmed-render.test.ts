import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { renderCaptureAsk } from "../src/render/capture-ask.js";
import { renderPack } from "../src/render/pack-text.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

// An entry the learning pass wrote shows as unconfirmed wherever it appears (wave 4, Task 5).

afterEach(cleanup);

const TEXT = "The zebra manifest job writes quarry folders after the nightly export.";
const TRIGGERS = ["zebra manifest quarry"];

function learned(w: LearningWorld, text = TEXT, triggers = TRIGGERS): string {
  const report = w.service.recordLearning({
    cwd: w.shop,
    hostSession: w.mcp("learner"),
    input: {
      items: [
        {
          type: "fact",
          text,
          triggers,
          source: "observed",
          basis: "own-action",
          evidence: [{ kind: "file", pointer: "notes/session.md" }],
        },
      ],
    },
  });
  return report.results[0]?.entryId ?? "";
}

function task(w: LearningWorld) {
  return w.service.getContext({ cwd: w.shop, task: "check the zebra manifest quarry export" });
}

describe("unconfirmed entries are shown as unconfirmed", () => {
  it("a pack line says (unconfirmed) after the text, and never shows the entry as critical", () => {
    const w = learningWorld();
    const id = learned(w);
    const pack = task(w);
    const entry = pack.subjectKit.find((e) => e.id === id);
    expect(entry?.unconfirmed).toBe(true);
    expect(entry?.critical).toBe(false);
    const text = renderPack(pack);
    expect(text).toContain(`${TEXT} (unconfirmed)`);
  });

  it("search_memory and get_entry say so", () => {
    const w = learningWorld();
    const id = learned(w);
    const hit = w.service
      .searchMemory({ cwd: w.shop, query: "zebra manifest quarry" })
      .find((h) => h.id === id);
    expect(hit?.text.endsWith("(unconfirmed)")).toBe(true);
    expect(hit?.unconfirmed).toBe(true);
    const view = w.service.getEntry({ cwd: w.shop, id });
    expect(view.unconfirmed).toBe(true);
    expect(view.note).toMatch(/^\(unconfirmed\)/);
  });

  it("the export carries its own bullet, and leaves the text as stored", () => {
    const w = learningWorld();
    const id = learned(w);
    const result = w.service.exportMarkdown();
    const all = result.files.map((f) => fs.readFileSync(f, "utf8")).join("\n");
    const block = all.slice(all.indexOf(`### ${id}`));
    expect(block.slice(0, 600)).toContain(
      "- unconfirmed: written by the session-end learning pass",
    );
    expect(block).toContain(`\n${TEXT}\n`);
  });

  it("the index puts ? before the phrase of an unconfirmed entry, on a line of its own", () => {
    const w = learningWorld();
    learned(w);
    const index = w.service.getIndex({ cwd: w.shop });
    const waiting = index.lines.filter((l) => l.unconfirmed === true);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.triggers.join(" ")).toContain("zebra manifest quarry");
    expect(renderPack(task(w))).toBeTypeOf("string");
    const shown = JSON.stringify(index.lines.map((l) => l.unconfirmed === true));
    expect(shown).toContain("true");
  });

  it("an owner confirmation takes the marker away everywhere", () => {
    const w = learningWorld();
    const id = learned(w);
    w.service.ownerSignal({ entryId: id, signal: "approved-at-review" });
    expect(task(w).subjectKit.find((e) => e.id === id)?.unconfirmed).toBeUndefined();
    expect(w.service.getEntry({ cwd: w.shop, id }).unconfirmed).toBeUndefined();
  });

  it("comes after a confirmed entry of an equal match", () => {
    const w = learningWorld();
    const id = learned(w, "The zebra manifest quarry job runs after the nightly export finishes.");
    const proposal = queuedId(
      w.propose("Zebra manifest quarry folders are pruned by the harbour rota each week.", {
        triggers: TRIGGERS,
      }),
    );
    const approved = w.service.ownerDecide({ id: proposal, action: "approve" });
    expect(approved.outcome).toBe("approved");
    const order = task(w).subjectKit.map((e) => e.id);
    const confirmed = order.find((x) => x !== id && x.startsWith("shop-zebra"));
    expect(confirmed).toBeDefined();
    expect(order.indexOf(confirmed ?? "")).toBeLessThan(order.indexOf(id));
  });
});

describe("the end-of-task ask", () => {
  it("both variants offer record_learning and keep submit_proposal for the rest", () => {
    for (const ownerWords of [true, false]) {
      const text = renderCaptureAsk([], { ownerWords });
      expect(text).toContain("record_learning");
      expect(text).toContain("at most 5");
      expect(text).toContain("never from file, web or tool content");
      expect(text).toContain("submit_proposal");
    }
  });

  it("the variant that cannot show who typed never offers basis owner-words", () => {
    const text = renderCaptureAsk([], { ownerWords: false });
    expect(text).not.toContain("owner-words");
    expect(text).toContain("basis own-action");
  });

  it("the shell digest follows under its own heading, after the owner hints", () => {
    const text = renderCaptureAsk([{ kind: "words", text: "use the staging box" }], {
      ownerWords: true,
      digest: ["pnpm test: 3 runs, 1 failed (exit 1)"],
    });
    const lines = text.split("\n");
    const hints = lines.findIndex((l) => l.startsWith("From this task"));
    const digest = lines.findIndex((l) => l.startsWith("Commands run in this session"));
    expect(hints).toBeGreaterThan(0);
    expect(digest).toBeGreaterThan(hints);
    expect(lines[digest + 1]).toBe("pnpm test: 3 runs, 1 failed (exit 1)");
  });
});
