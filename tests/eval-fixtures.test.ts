import crypto from "node:crypto";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import type { EvalCase, EvalSeed } from "../src/service/eval.js";
import { visibleTo } from "../src/service/heldout.js";

// The blind set of wave 5a (tests/fixtures/eval). It is checked, never tuned or edited.

const file = (name: string): string =>
  fs.readFileSync(new URL(`./fixtures/eval/${name}`, import.meta.url), "utf8");
const json = (name: string): unknown => JSON.parse(file(name));

const facts = () => json("facts.json") as EvalSeed;
const cases = () => (json("cases.json") as { cases: EvalCase[] }).cases;

describe("the blind set", () => {
  it("still has the cases that were written before any trigger", () => {
    const text = file("cases.json").replaceAll("\r\n", "\n");
    expect((json("manifest.json") as { cases: string }).cases).toBe(
      crypto.createHash("sha256").update(text).digest("hex"),
    );
  });

  it("still has the facts, triggers and held-out cases it was measured with", () => {
    const hashes = json("manifest.json") as Record<string, string>;
    const sha = (name: string) =>
      crypto.createHash("sha256").update(file(name).replaceAll("\r\n", "\n")).digest("hex");
    expect(hashes.facts).toBe(sha("facts.json"));
    expect(hashes.triggers).toBe(sha("triggers.json"));
    expect(hashes.heldout).toBe(sha("../benchmark/heldout-cases.json"));
  });

  it("has unique ids that name real entries, and at least 70 cases", () => {
    const ids = facts().entries.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(cases().length).toBeGreaterThanOrEqual(70);
    expect(new Set(cases().map((c) => c.id)).size).toBe(cases().length);
    const known = new Set(ids);
    for (const c of cases()) {
      for (const id of [...c.mustRetrieve, ...c.mayRetrieve, ...c.mustNotRetrieve]) {
        expect(known.has(id), `${c.id} ${id}`).toBe(true);
      }
    }
  });

  it("requires only what the case's project may be given", () => {
    const seed = facts();
    const byId = new Map(seed.entries.map((e) => [e.id, e]));
    for (const c of cases()) {
      const visible = new Set(visibleTo(seed, c.project));
      for (const id of c.mustRetrieve) {
        const e = byId.get(id);
        expect(visible.has(id), `${c.id} ${id} is not visible`).toBe(true);
        const unusable = e?.sensitive === true || e?.reversed === true || e?.status !== undefined;
        expect(unusable, `${c.id} ${id} is stale or sensitive`).toBe(false);
        expect(c.mustNotRetrieve, `${c.id} ${id}`).not.toContain(id);
      }
    }
  });

  it("was written from facts that had no trigger, and every fact has its own since", () => {
    for (const e of facts().entries) {
      expect(Object.keys(e), e.id).not.toContain("triggers");
      expect(Object.keys(e), e.id).not.toContain("examples");
    }
    const written = (json("triggers.json") as { entries: Record<string, string[]> }).entries;
    for (const e of facts().entries) expect(written[e.id]?.length ?? 0, e.id).toBeGreaterThan(0);
  });

  it("asks a ux and an architect about one project", () => {
    const roles = (role: string) =>
      new Set(
        cases()
          .filter((c) => c.role === role)
          .map((c) => c.project),
      );
    expect([...roles("ux")].some((p) => roles("architect").has(p))).toBe(true);
  });

  it("holds the owner's targets", () => {
    expect(json("targets.json")).toEqual({
      against: "load-all",
      maxTokenShare: 0.5,
      maxCriticalMisses: 0,
      minRecall: 0.8,
      maxDuplicates: 0,
      maxWrongDecisions: 0,
      precision: "reported, not gated",
    });
  });
});
