import crypto from "node:crypto";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { visibleTo } from "../src/service/heldout.js";
import {
  routeCases,
  routeJson,
  routeSeed,
  routeSkills,
  routeText,
  routeTriggers,
} from "./route-world.js";

// The blind route set of wave 5b (tests/fixtures/route). It is checked, never tuned or edited.

const sha = (text: string): string =>
  crypto.createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("hex");
const evalText = (name: string): string =>
  fs.readFileSync(new URL(`./fixtures/eval/${name}`, import.meta.url), "utf8");

describe("the blind route set", () => {
  it("still has the files it was written and measured with", () => {
    expect(routeJson("manifest.json")).toEqual({
      cases: sha(routeText("cases.json")),
      skills: sha(routeText("skills.json")),
      triggers: sha(routeText("triggers.json")),
      facts: sha(evalText("facts.json")),
      factTriggers: sha(evalText("triggers.json")),
    });
  });

  it("has at least 60 cases, 15 to a lane, that name real and visible entries", () => {
    const cases = routeCases();
    expect(cases.length).toBeGreaterThanOrEqual(60);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const lane of ["reflex", "routine", "full"]) {
      expect(cases.filter((c) => c.lane === lane).length, lane).toBeGreaterThanOrEqual(15);
    }
    const seed = routeSeed();
    const ids = new Set(seed.entries.map((e) => e.id));
    expect(ids.size).toBe(seed.entries.length);
    for (const c of cases) {
      const visible = new Set(visibleTo(seed, c.project));
      for (const id of c.mustRetrieve) {
        expect(ids.has(id), `${c.id} ${id}`).toBe(true);
        expect(visible.has(id), `${c.id} ${id} is not visible`).toBe(true);
      }
    }
  });

  it("has skills with no trigger of their own, and a written trigger for each", () => {
    const skills = routeSkills();
    expect(skills.length).toBeGreaterThanOrEqual(15);
    const written = routeTriggers();
    for (const s of skills) {
      expect(Object.keys(s), s.id).not.toContain("triggers");
      expect(Object.keys(s), s.id).not.toContain("examples");
      expect(written[s.id]?.length ?? 0, s.id).toBeGreaterThan(0);
    }
  });

  it("holds the owner's targets", () => {
    expect(routeJson("targets.json")).toEqual({
      maxReflexWrong: 0,
      maxCheapWithCriticalMiss: 0,
      maxRoutineWhereFullShare: 0.1,
      exact: "better than always-full",
      reflexGiven: "reported, not gated",
    });
  });
});
