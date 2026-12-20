import fs from "node:fs";
import type { EvalEntry, EvalSeed } from "../src/service/eval.js";
import { blindSeed } from "./eval-world.js";
import type { TestBrain } from "./helpers.js";

// The blind route set of wave 5b, loaded for a test on top of the wave 5a facts. Read only:
// nothing under tests/fixtures/route that was written before the first run is ever edited.

export type Lane = "reflex" | "routine" | "full";

export interface RouteCase {
  readonly id: string;
  readonly project: string | null;
  readonly task: string;
  readonly lane: Lane;
  readonly mustRetrieve: readonly string[];
}

export interface RouteSkill extends Omit<EvalEntry, "critical"> {
  readonly critical?: boolean;
  readonly runs: { readonly success: number; readonly failure: number };
}

export const routeText = (name: string): string =>
  fs.readFileSync(new URL(`./fixtures/route/${name}`, import.meta.url), "utf8");
export const routeJson = (name: string): unknown => JSON.parse(routeText(name));

export const routeSkills = (): RouteSkill[] =>
  (routeJson("skills.json") as { entries: RouteSkill[] }).entries;
export const routeCases = (): RouteCase[] =>
  (routeJson("cases.json") as { cases: RouteCase[] }).cases;
export const routeTriggers = (): Record<string, string[]> =>
  (routeJson("triggers.json") as { entries: Record<string, string[]> }).entries;

/** The facts and the route set's skills as one seed. */
export function routeSeed(): EvalSeed {
  const facts = blindSeed();
  const skills = routeSkills().map((s): EvalEntry => {
    const entry: Record<string, unknown> = { ...s, critical: s.critical === true };
    delete entry["runs"];
    return entry as unknown as EvalEntry;
  });
  return { projects: facts.projects, entries: [...facts.entries, ...skills] };
}

/** Seed a test store with facts, skills, triggers, reversed decisions and the skills' runs. */
export function seedRoute(brain: TestBrain): void {
  const seed = routeSeed();
  const factTriggers = (
    JSON.parse(
      fs.readFileSync(new URL("./fixtures/eval/triggers.json", import.meta.url), "utf8"),
    ) as { entries: Record<string, string[]> }
  ).entries;
  const triggers = { ...factTriggers, ...routeTriggers() };
  brain.service.seed({
    version: 1,
    ...seed,
    entries: seed.entries.map((e) => ({ ...e, triggers: triggers[e.id] ?? [] })),
  });
  for (const e of seed.entries) {
    if (e.reversed !== true) continue;
    brain.service.reverseDecision({ entryId: e.id, reason: "Reversed in the blind set." });
  }
  // As the owner reports them: the store takes run records for skills only.
  for (const s of routeSkills()) {
    if (s.type !== "skill") continue;
    const report = (outcome: string, note: string, times: number) => {
      for (let i = 0; i < times; i += 1) {
        brain.service.ownerSkillOutcome({ entryId: s.id, outcome, note });
      }
    };
    report("failed", "A run of the blind set that failed.", s.runs.failure);
    report("success", "", s.runs.success);
  }
}
