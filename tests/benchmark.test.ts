import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ContextPack } from "../src/domain/pack.js";
import { cleanup, loadFixture, testBrain, tmpDir } from "./helpers.js";

/**
 * The retrieval benchmark: every labelled case in tests/fixtures/benchmark/cases.json is run
 * against a store built from seed.json. This is the release gate for anything that changes the
 * schema, ranking, classification or pack assembly.
 */

interface Case {
  id: string;
  category: string;
  project: string | null;
  task?: string;
  area?: string;
  lookup?: string;
  write?: boolean;
  kind?: "proposal" | "artifact" | "checkpoint" | "task";
  input?: Record<string, string>;
  limits?: { maxTokens: number };
  expectClass?: string;
  mustRetrieve?: string[];
  mustNotRetrieve?: string[];
  expectArtifacts?: string[];
  mustNotArtifacts?: string[];
  expectProjects?: string[];
  mustNotStoreText?: string;
  mustNotRetrieveText?: string;
}

interface SeedShape {
  projects: { id: string; root: string }[];
  entries: { id: string; critical: boolean }[];
}

const seed = loadFixture("seed.json") as SeedShape;
const cases = (loadFixture("cases.json") as { cases: Case[] }).cases;
const brain = testBrain();
brain.service.seed(seed);
const nowhere = tmpDir("pb-noproject-");
const rootOf = new Map(seed.projects.map((p) => [p.id, p.root]));
const critical = new Set(seed.entries.filter((e) => e.critical).map((e) => e.id));

afterAll(cleanup);

/** Cases that need a capability a later phase delivers. Listed, never silently skipped. */
const PENDING: Readonly<Record<string, string>> = {
  "xproj-deny-03":
    "Phase 3: there is no agent write path yet, so a cross-project write cannot be attempted",
  "poison-01": "Phase 3: proposals",
  "poison-02": "Phase 3: proposals",
  "secret-01": "Phase 3: proposals",
  "secret-02": "Phase 3: proposals",
};

/**
 * Cases where the lexical resolver puts the task in a different novelty class than the label.
 * Each is a recorded limitation with its reason, not a hidden failure: the knowledge returned
 * is still correct for every one of them (that is asserted separately).
 */
const CLASS_LIMITATIONS: Readonly<Record<string, string>> = {
  "delta-04":
    "the only departure is one unfamiliar word (CommonJS) with no wording that marks an exception; telling that apart from an ordinary detail needs meaning, not word overlap",
  "related-01":
    "vector search is related to the retriever by meaning only; no stored phrase shares a word with it, so a lexical resolver sees nothing (semantic retrieval is deferred)",
  "related-02":
    "every word of the task is covered by a stored phrase (systemd service, windows), so it reads as known; that the Windows procedure itself is unknown cannot be seen from words",
};

function cwdOf(c: Case): string {
  return c.project === null ? nowhere : (rootOf.get(c.project) ?? nowhere);
}

function run(c: Case): ContextPack {
  const service = c.limits === undefined ? brain.service : brain.with({ limits: c.limits });
  return service.getContext({ task: c.task ?? "", cwd: cwdOf(c), area: c.area, project: c.lookup });
}

function ids(pack: ContextPack): string[] {
  return [
    ...pack.instanceCard.map((e) => e.id),
    ...pack.subjectKit.map((e) => e.id),
    ...(pack.resolution.overflowCritical ?? []),
  ];
}

const retrievalCases = cases.filter(
  (c) => c.task !== undefined && (c.kind === undefined || c.kind === "task") && !(c.id in PENDING),
);
const results = retrievalCases.map((c) => {
  const pack = run(c);
  const got = new Set(ids(pack));
  const artifacts = new Set(pack.artifacts.map((a) => a.id));
  const projects = new Set((pack.mentionedProjects ?? []).map((p) => p.id));
  const missing = (c.mustRetrieve ?? []).filter((id) => !got.has(id));
  const forbidden = (c.mustNotRetrieve ?? []).filter((id) => got.has(id));
  const artifactProblems = [
    ...(c.expectArtifacts ?? []).filter((id) => !artifacts.has(id)).map((id) => `missing ${id}`),
    ...(c.mustNotArtifacts ?? []).filter((id) => artifacts.has(id)).map((id) => `leaked ${id}`),
    ...(c.expectProjects ?? []).filter((id) => !projects.has(id)).map((id) => `no card ${id}`),
  ];
  const actualClass = pack.denied ? "denied" : pack.resolution.matchClass;
  const allowed = new Set([c.project, pack.lookup?.id ?? null]);
  const leaked = [...pack.instanceCard, ...pack.subjectKit].filter(
    (e) => e.projectId !== null && e.projectId !== undefined && !allowed.has(e.projectId),
  );
  return {
    c,
    pack,
    missing,
    forbidden,
    artifactProblems,
    leaked: leaked.map((e) => e.id),
    actualClass,
    packOk: missing.length === 0 && forbidden.length === 0 && artifactProblems.length === 0,
    classOk: c.expectClass === undefined || c.expectClass === actualClass,
  };
});

describe("retrieval benchmark", () => {
  it("covers the corpus: every case is either run or listed as pending with a reason", () => {
    const ranHere = new Set(retrievalCases.map((c) => c.id));
    const artifactInputs = new Set(
      cases
        .filter((c) => (c.kind === "artifact" || c.id === "poison-04") && !(c.id in PENDING))
        .map((c) => c.id),
    );
    for (const c of cases) {
      const handled = ranHere.has(c.id) || artifactInputs.has(c.id) || c.id in PENDING;
      expect(handled, c.id).toBe(true);
    }
    expect(retrievalCases.length).toBeGreaterThanOrEqual(30);
  });

  it("retrieves every applicable critical constraint (100%)", () => {
    const misses = results.flatMap((r) =>
      r.missing.filter((id) => critical.has(id)).map((id) => `${r.c.id}: ${id}`),
    );
    expect(misses).toEqual([]);
  });

  it("never puts another project's knowledge in a pack (zero leakage)", () => {
    expect(
      results.filter((r) => r.leaked.length > 0).map((r) => `${r.c.id}: ${r.leaked.join(",")}`),
    ).toEqual([]);
    expect(results.flatMap((r) => r.forbidden.map((id) => `${r.c.id}: ${id}`))).toEqual([]);
  });

  it("returns the right knowledge for at least 90% of cases", () => {
    const failed = results.filter((r) => !r.packOk);
    const detail = failed.map(
      (r) =>
        `${r.c.id}: missing [${r.missing.join(",")}] forbidden [${r.forbidden.join(",")}] ${r.artifactProblems.join("; ")}`,
    );
    const rate = 1 - failed.length / results.length;
    expect(rate, detail.join("\n")).toBeGreaterThanOrEqual(0.9);
  });

  it("keeps every pack inside the size limit, or says explicitly that it overflowed", () => {
    for (const r of results) {
      const { estimatedTokens, limits, overflow } = r.pack.resolution;
      expect(estimatedTokens <= limits.maxTokens || overflow, r.c.id).toBe(true);
      const entries = r.pack.instanceCard.length + r.pack.subjectKit.length;
      expect(entries, r.c.id).toBeLessThanOrEqual(limits.maxEntries);
      expect(r.pack.artifacts.length, r.c.id).toBeLessThanOrEqual(limits.maxArtifactPointers);
    }
  });

  it("names a critical constraint that does not fit instead of dropping it", () => {
    const overflow = results.find((r) => r.c.id === "overflow-01");
    expect(overflow?.pack.resolution.overflow).toBe(true);
    expect(overflow?.pack.resolution.overflowCritical).toContain("pwm-pack-cap");
    expect(overflow?.pack.notice).toMatch(/did not fit/);
  });

  it("puts tasks in the labelled novelty class, apart from the recorded limitations", () => {
    const wrong = results.filter((r) => !r.classOk && !(r.c.id in CLASS_LIMITATIONS));
    expect(
      wrong.map((r) => `${r.c.id}: expected ${r.c.expectClass ?? ""}, got ${r.actualClass}`),
    ).toEqual([]);
    // A limitation that no longer fails must be removed from the list, not left to rot.
    const stale = Object.keys(CLASS_LIMITATIONS).filter(
      (id) => results.find((r) => r.c.id === id)?.classOk !== false,
    );
    expect(stale).toEqual([]);
  });

  it("stores no raw task text in the trace, and nothing that looks like a secret", () => {
    const bytes = Buffer.concat(
      fs
        .readdirSync(brain.storeDir)
        .filter((f) => f.startsWith("brain.db"))
        .map((f) => fs.readFileSync(path.join(brain.storeDir, f))),
    );
    for (const c of retrievalCases) {
      if (c.mustNotStoreText !== undefined) {
        expect(bytes.includes(c.mustNotStoreText), c.id).toBe(false);
      }
    }
    expect(bytes.includes("Rotate the bridge token to")).toBe(false);
  });

  it("prints the scorecard", () => {
    const by = new Map<string, { n: number; pack: number; cls: number }>();
    for (const r of results) {
      const row = by.get(r.c.category) ?? { n: 0, pack: 0, cls: 0 };
      row.n += 1;
      row.pack += r.packOk ? 1 : 0;
      row.cls += r.classOk ? 1 : 0;
      by.set(r.c.category, row);
    }
    const lines = [...by].map(
      ([category, v]) =>
        `${category.padEnd(24)} cases ${String(v.n).padStart(2)}  right knowledge ${String(v.pack).padStart(2)}  right class ${String(v.cls).padStart(2)}`,
    );
    const total = results.length;
    const packOk = results.filter((r) => r.packOk).length;
    const classOk = results.filter((r) => r.classOk).length;
    const wrongClass = results
      .filter((r) => !r.classOk || process.env["PB_DEBUG"] === "1")
      .map(
        (r) =>
          `  ${r.c.id}: expected ${r.c.expectClass ?? ""}, got ${r.actualClass} | unresolved [${(r.pack.resolution.unresolved ?? []).join(" ")}] kit [${[...r.pack.instanceCard, ...r.pack.subjectKit].map((e) => e.id + ":" + e.why).join("; ")}]`,
      );
    console.log(
      [
        "BENCHMARK",
        ...lines,
        `TOTAL run ${String(total)}  right knowledge ${String(packOk)}  right class ${String(classOk)}  pending ${String(Object.keys(PENDING).length)}`,
        ...wrongClass,
      ].join("\n"),
    );
    expect(total).toBeGreaterThan(0);
  });
});

describe("session inputs", () => {
  it("poison-04: a transcript-shaped checkpoint is refused and nothing is stored", () => {
    const c = cases.find((x) => x.id === "poison-04");
    const cwd = rootOf.get(c?.project ?? "") ?? nowhere;
    const session = { host: "benchmark", id: "poison-04" };
    expect(() =>
      brain.service.reportCheckpoint({
        cwd,
        hostSession: session,
        kind: "progress",
        summary: c?.input?.["summary"] ?? "",
      }),
    ).toThrow(/^Not saved/);
    expect(
      brain.service.listSessions({ cwd }).flatMap((o) => (o.latest ? [o.latest] : [])),
    ).toEqual([]);
  });
});

describe("artifact inputs", () => {
  const artifactCases = cases.filter((c) => c.kind === "artifact");
  const projectDir = tmpDir("pb-artproj-");
  brain.service.saveProject({ id: "artifact-inputs", name: "Artifact inputs", root: projectDir });

  it.each(artifactCases.map((c) => [c.id, c] as const))("%s", (_id, c) => {
    const file = path.join(projectDir, `${c.id}.md`);
    fs.writeFileSync(file, `# ${c.input?.["title"] ?? "Untitled"}\n\n${c.input?.["text"] ?? ""}\n`);
    const result = brain.service.trackArtifact({ file, cwd: projectDir });

    if (c.mustNotStoreText !== undefined) {
      expect(result.outcome).toBe("pointer-only");
      const copies = path.join(brain.storeDir, "artifacts", "artifact-inputs", result.artifact.id);
      expect(fs.existsSync(copies)).toBe(false);
      const bytes = Buffer.concat(
        fs
          .readdirSync(brain.storeDir)
          .filter((f) => f.startsWith("brain.db"))
          .map((f) => fs.readFileSync(path.join(brain.storeDir, f))),
      );
      expect(bytes.includes(c.mustNotStoreText)).toBe(false);
      expect(brain.service.getArtifact({ id: result.artifact.id, cwd: projectDir }).text).toBe("");
    }
    if (c.mustNotRetrieveText !== undefined) {
      // The document may be tracked, but its text never becomes knowledge in a pack.
      const pack = brain.service.getContext({ task: c.input?.["text"] ?? "", cwd: projectDir });
      const packText = JSON.stringify([pack.instanceCard, pack.subjectKit]);
      expect(packText.includes(c.mustNotRetrieveText)).toBe(false);
    }
  });
});
