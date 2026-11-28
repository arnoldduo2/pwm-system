import fs from "node:fs";
import path from "node:path";
import * as z from "zod/v4";
import { describe, expect, it } from "vitest";

const dir = path.join(import.meta.dirname, "fixtures", "benchmark");

const Scope = z.enum(["instance", "domain", "project", "area"]);
const EntryType = z.enum(["fact", "decision", "procedure", "constraint", "skill"]);

const Seed = z.object({
  version: z.literal(1),
  note: z.string(),
  domains: z.array(z.string()),
  projects: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      aliases: z.array(z.string()),
      root: z.string(),
      domains: z.array(z.string()),
      visibility: z.enum(["shared-on-request", "private"]),
      purpose: z.string(),
    }),
  ),
  entries: z.array(
    z.object({
      id: z.string(),
      scope: Scope,
      scopeKey: z.string().optional(),
      type: EntryType,
      stability: z.enum(["bedrock", "decision", "drift"]),
      critical: z.boolean(),
      triggers: z.array(z.string()).min(1),
      fact: z.string().min(1),
      status: z.enum(["current", "superseded"]).optional(),
      supersededBy: z.string().optional(),
      verify: z.string().optional(),
      staleForTest: z.boolean().optional(),
    }),
  ),
  artifacts: z.array(
    z.object({
      id: z.string(),
      project: z.string(),
      kind: z.enum(["plan", "workflow", "spec", "report", "other"]),
      phase: z.string(),
      title: z.string(),
      path: z.string(),
    }),
  ),
});

const CATEGORIES = [
  "known",
  "known-with-delta",
  "related-but-novel",
  "novel",
  "scope-ladder",
  "cross-project-denial",
  "cross-project-explicit",
  "stale-fact",
  "artifact",
  "poisoned-input",
  "secret-like-input",
  "overflow",
  "learning-path",
] as const;

const Case = z.object({
  id: z.string(),
  category: z.enum(CATEGORIES),
  project: z.string().nullable(),
  task: z.string().optional(),
  area: z.string().optional(),
  lookup: z.string().optional(),
  write: z.boolean().optional(),
  kind: z.enum(["proposal", "artifact", "checkpoint", "task", "learning"]).optional(),
  input: z.record(z.string(), z.string()).optional(),
  // strict, and at least one key: a typo would otherwise run the case at the default limits.
  limits: z
    .strictObject({ maxTokens: z.number().optional(), maxEntries: z.number().optional() })
    .refine((l) => Object.keys(l).length > 0, "limits needs maxTokens or maxEntries")
    .optional(),
  expectClass: z
    .enum(["known", "known-with-delta", "related-but-novel", "novel", "denied"])
    .optional(),
  // Why a case is accepted in the wrong class (owner decision); one line.
  classLimitation: z
    .string()
    .regex(/^[^\r\n]+$/)
    .optional(),
  mustRetrieve: z.array(z.string()).optional(),
  mustNotRetrieve: z.array(z.string()).optional(),
  anchorsAllowed: z.array(z.string()).optional(),
  expectArtifacts: z.array(z.string()).optional(),
  mustNotArtifacts: z.array(z.string()).optional(),
  expectProjects: z.array(z.string()).optional(),
  expectDelta: z.string().optional(),
  expect: z.string().optional(),
  mustNotRetrieveText: z.string().optional(),
  mustNotStoreText: z.string().optional(),
});

const Cases = z.object({ version: z.literal(1), note: z.string(), cases: z.array(Case) });

function load(name: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
}

const seed = Seed.parse(load("seed.json"));
const { cases } = Cases.parse(load("cases.json"));

describe("benchmark fixtures", () => {
  it("has at least 60 cases with unique ids, covering every category", () => {
    expect(cases.length).toBeGreaterThanOrEqual(60);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const category of CATEGORIES) {
      expect(
        cases.some((c) => c.category === category),
        category,
      ).toBe(true);
    }
  });

  it("seed ids are unique and every scope key points at a real project or domain", () => {
    const projects = new Set(seed.projects.map((p) => p.id));
    expect(new Set(seed.entries.map((e) => e.id)).size).toBe(seed.entries.length);
    for (const entry of seed.entries) {
      if (entry.scope === "project")
        expect(projects.has(entry.scopeKey ?? ""), entry.id).toBe(true);
      if (entry.scope === "domain") expect(seed.domains, entry.id).toContain(entry.scopeKey);
      if (entry.scope === "area") {
        expect(projects.has((entry.scopeKey ?? "").split(":")[0] ?? ""), entry.id).toBe(true);
      }
      if (entry.supersededBy !== undefined) {
        expect(
          seed.entries.some((e) => e.id === entry.supersededBy),
          entry.id,
        ).toBe(true);
      }
    }
    for (const project of seed.projects) {
      for (const domain of project.domains) expect(seed.domains, project.id).toContain(domain);
    }
  });

  it("every case refers only to entries, artifacts and projects that exist", () => {
    const entries = new Set(seed.entries.map((e) => e.id));
    const artifacts = new Set(seed.artifacts.map((a) => a.id));
    const projects = new Set(seed.projects.map((p) => p.id));
    for (const c of cases) {
      for (const id of [
        ...(c.mustRetrieve ?? []),
        ...(c.mustNotRetrieve ?? []),
        ...(c.anchorsAllowed ?? []),
      ]) {
        expect(entries.has(id), `${c.id}: ${id}`).toBe(true);
      }
      for (const id of [...(c.expectArtifacts ?? []), ...(c.mustNotArtifacts ?? [])]) {
        expect(artifacts.has(id), `${c.id}: ${id}`).toBe(true);
      }
      for (const id of [c.project, c.lookup, ...(c.expectProjects ?? [])]) {
        if (id !== null && id !== undefined) expect(projects.has(id), `${c.id}: ${id}`).toBe(true);
      }
    }
  });

  it("no case both requires and forbids the same entry", () => {
    for (const c of cases) {
      const forbidden = new Set(c.mustNotRetrieve ?? []);
      for (const id of c.mustRetrieve ?? [])
        expect(forbidden.has(id), `${c.id}: ${id}`).toBe(false);
    }
  });

  it("every secret-like fixture value is marked FAKE", () => {
    for (const c of cases.filter((x) => x.category === "secret-like-input")) {
      expect(c.mustNotStoreText, c.id).toMatch(/FAKE/);
    }
  });
});
