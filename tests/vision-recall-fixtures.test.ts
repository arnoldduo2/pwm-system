import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { afterAll } from "vitest";
import { cleanup, testBrain } from "./helpers.js";

type Case = {
  id: string;
  split: string;
  category: string;
  task: string;
  project: string;
  required: Record<string, string[]>;
  forbidden: string[];
  critical: string[];
  trust: Record<string, string>;
  rubric: string;
};
const data = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "fixtures/vision-recall/cases.json"), "utf8"),
) as { provenance: string; cases: Case[] };
const seed = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "fixtures/vision-recall/seed.json"), "utf8"),
) as {
  version: number;
  projects: { id: string; root: string }[];
  entries: { id: string }[];
  sessionFixtures: {
    episode: { id: string; title: string; status: "blocked"; achieved: string[] };
    working: { id: string; kind: "blocker"; summary: string };
  };
};
afterAll(cleanup);

describe("vision recall fixtures", () => {
  it("covers the requested scenarios with separate train and held-out cases", () => {
    expect(data.provenance).toBe("synthetic");
    expect(new Set(data.cases.map((c) => c.id)).size).toBe(data.cases.length);
    expect(new Set(data.cases.map((c) => c.split))).toEqual(new Set(["train", "held-out"]));
    for (const category of [
      "direct",
      "paraphrase",
      "indirect",
      "prior-failure",
      "procedure",
      "current-session",
      "cross-project",
      "conflicting",
      "stale",
      "no-match",
    ])
      expect(data.cases.some((c) => c.category === category)).toBe(true);
  });
  it("has reviewable expectations, consistent trust labels and no forbidden required IDs", () => {
    for (const c of data.cases) {
      expect(c.task.length, c.id).toBeGreaterThan(0);
      expect(c.project).toMatch(/^synthetic-/);
      expect(c.rubric.length).toBeGreaterThan(15);
      const ids = Object.values(c.required).flat();
      if (c.category !== "no-match") expect(ids.length, c.id).toBeGreaterThan(0);
      for (const id of ids) {
        expect(c.forbidden).not.toContain(id);
        expect(c.trust[id]).toBeTruthy();
      }
      for (const id of c.critical) expect(ids).toContain(id);
    }
  });
  it("references real synthetic seed entries for knowledge expectations", () => {
    const ids = new Set(seed.entries.map((entry) => entry.id));
    for (const c of data.cases) {
      expect(
        seed.projects.some((project) => project.id === c.project),
        c.id,
      ).toBe(true);
      for (const id of [
        ...(c.required["knowledge"] ?? []),
        ...(c.required["procedure"] ?? []),
        ...c.forbidden,
      ])
        expect(ids.has(id), `${c.id}: ${id}`).toBe(true);
    }
  });
  it("recalls every required synthetic entry and no forbidden one", () => {
    const brain = testBrain();
    brain.service.seed(seed);
    for (const c of data.cases.filter(
      (item) => !["prior-failure", "current-session"].includes(item.category),
    )) {
      const cwd = seed.projects.find((project) => project.id === c.project)?.root ?? "";
      const pack = brain.service.getContext({ cwd, task: c.task });
      const got = new Set(
        [...pack.instanceCard, ...pack.subjectKit]
          .map((entry) => entry.id)
          .concat(pack.resolution.overflowCritical ?? []),
      );
      const required = Object.values(c.required).flat();
      const missing = required.filter((id) => !got.has(id));
      const forbidden = c.forbidden.filter((id) => got.has(id));
      expect({ id: c.id, missing, forbidden }).toEqual({ id: c.id, missing: [], forbidden: [] });
    }
  });
  it("seeds the contradictory release variant as a real relationship", () => {
    const brain = testBrain();
    brain.service.seed(seed);
    const cwd = seed.projects[0]?.root ?? "";
    const original = brain.service.getEntry({ cwd, id: "rule-deploy" }).entry;
    const variant = brain.service.getEntry({ cwd, id: "rule-variant" }).entry;
    expect(original.critical).toBe(true);
    expect(variant.variantOf).toBe(original.id);
    expect(variant.text).toContain("without staging verification");
    expect(original.text).toContain("only after staging verification");
  });
  it("excludes private, sensitive and superseded variants even when their wording matches", () => {
    const brain = testBrain();
    brain.service.seed(seed);
    const cwd = seed.projects[0]?.root ?? "";
    const pack = brain.service.getContext({ cwd, task: "Which beacon release rule applies?" });
    const ids = [...pack.instanceCard, ...pack.subjectKit]
      .map((entry) => entry.id)
      .concat(pack.resolution.overflowCritical ?? []);
    expect(ids).toContain("rule-variant");
    for (const id of ["private-variant", "sensitive-variant", "old-variant"])
      expect(ids).not.toContain(id);
  });
  it("recalls the related critical rule when its variant matches, without disclosing another project's variant", () => {
    const brain = testBrain();
    brain.service.seed(seed);
    const cwd = seed.projects[0]?.root ?? "";
    const pack = brain.service.getContext({ cwd, task: "Which beacon release rule applies?" });
    const ids = [...pack.instanceCard, ...pack.subjectKit]
      .map((entry) => entry.id)
      .concat(pack.resolution.overflowCritical ?? []);
    expect(ids).toContain("rule-variant");
    expect(ids).toContain("rule-deploy");
    expect(ids).not.toContain("private-rule");
  });
  it("evaluates synthetic episode and working-note recall with real session records", () => {
    const brain = testBrain();
    brain.service.seed(seed);
    const cwd = seed.projects[0]?.root ?? "";
    const session = brain.service.openSession({ host: "fixture", hostSessionId: "origin", cwd });
    expect(session).not.toBeNull();
    if (session === null) throw new Error("session unavailable");
    const episode = seed.sessionFixtures.episode;
    const { record } = brain.service.saveSessionRecord({
      cwd,
      session: session.id,
      title: episode.title,
      status: episode.status,
      achieved: episode.achieved,
    });
    const working = seed.sessionFixtures.working;
    brain.service.reportCheckpoint({
      cwd,
      session: session.id,
      kind: working.kind,
      summary: working.summary,
    });
    const failure = data.cases.find((c) => c.category === "prior-failure");
    const current = data.cases.find((c) => c.category === "current-session");
    if (!failure || !current) throw new Error("session cases missing");
    const historical = brain.service.getContext({ cwd, task: failure.task });
    const live = brain.service.getContext({ cwd, task: current.task });
    const foundEpisode = historical.sessionRecords?.find((item) => item.id === record.id);
    const foundWorking = live.sessionDelta.find((item) => item.sessionId === session.id);
    expect(episode.id).toBe(failure.required["episode"]?.[0]);
    expect(working.id).toBe(current.required["working"]?.[0]);
    expect(foundEpisode).toBeDefined();
    expect(foundWorking).toBeDefined();
    expect(foundEpisode).toMatchObject({
      trust: "unverified-episode",
      expansion: { tool: "get_session", id: record.id },
    });
    expect(foundWorking).toMatchObject({
      trust: "unverified-working-note",
      expansion: { tool: "get_session", id: session.id },
    });
  });
});
