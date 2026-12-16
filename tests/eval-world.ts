import fs from "node:fs";
import type { EvalCase, EvalSeed } from "../src/service/eval.js";
import type { TestBrain } from "./helpers.js";

// The blind set of wave 5a, loaded for a test. Read only: nothing under tests/fixtures/eval that
// was written before the first run is ever edited.

const json = (name: string): unknown =>
  JSON.parse(fs.readFileSync(new URL(`./fixtures/eval/${name}`, import.meta.url), "utf8"));

export const blindSeed = (): EvalSeed => json("facts.json") as EvalSeed;
export const blindCases = (): EvalCase[] => (json("cases.json") as { cases: EvalCase[] }).cases;

/**
 * Seed a test store with the facts and their triggers, then take back the reversed decisions,
 * which a seed file cannot say. `roots` replaces a project's folder where a test needs a real one.
 */
export function seedBlind(brain: TestBrain, roots: ReadonlyMap<string, string> = new Map()): void {
  const seed = blindSeed();
  const triggers = (json("triggers.json") as { entries: Record<string, string[]> }).entries;
  brain.service.seed({
    ...seed,
    projects: seed.projects.map((p) => ({ ...p, root: roots.get(p.id) ?? p.root })),
    entries: seed.entries.map((e) => ({ ...e, triggers: triggers[e.id] ?? [] })),
  });
  for (const e of seed.entries) {
    if (e.reversed !== true) continue;
    brain.service.reverseDecision({ entryId: e.id, reason: "Reversed in the blind set." });
  }
}
