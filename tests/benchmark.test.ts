import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Standing } from "../src/domain/learning.js";
import type { ContextPack } from "../src/domain/pack.js";
import { feedbackOf } from "../src/learning/feedback.js";
import { standingOf } from "../src/learning/standing.js";
import { runCli, type CliIo } from "../src/cli/main.js";
import {
  isProposalCase,
  retrievalCases as retrievalCasesOf,
  scoreCase,
  scorecard,
  type BenchmarkCase as Case,
  type BenchmarkSeed as SeedShape,
} from "../src/service/benchmark.js";
import { countEntries, getEntry } from "../src/storage/store.js";
import { cleanup, fixturesDir, loadFixture, testBrain, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

/**
 * The retrieval benchmark: every labelled case in tests/fixtures/benchmark/cases.json is run
 * against a store built from seed.json. This is the release gate for anything that changes the
 * schema, ranking, classification or pack assembly. The scoring lives in src/service/benchmark.ts,
 * which `brain benchmark` runs too.
 */

const seed = loadFixture("seed.json") as SeedShape;
const cases = (loadFixture("cases.json") as { cases: Case[] }).cases;
const brain = testBrain();
brain.service.seed(seed);
const nowhere = tmpDir("pb-noproject-");
const rootOf = new Map(seed.projects.map((p) => [p.id, p.root]));
const critical = new Set(seed.entries.filter((e) => e.critical).map((e) => e.id));

afterAll(cleanup);

/** Cases that need a capability a later phase delivers. Listed, never silently skipped. */
const PENDING: Readonly<Record<string, string>> = {};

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

const retrievalCases = retrievalCasesOf(cases, PENDING);
const results = retrievalCases.map((c) => scoreCase(c, run(c)));

/** The learning-path fixtures, each run by the test in "learning behaviours" whose title starts with its id. */
const LEARNING_CASES = [
  "learn-01",
  "learn-02",
  "learn-03",
  "learn-04",
  "learn-05",
  "learn-06",
  "learn-07",
  "learn-08",
];

describe("retrieval benchmark", () => {
  it("covers the corpus: every case is either run or listed as pending with a reason", () => {
    const ranHere = new Set(retrievalCases.map((c) => c.id));
    const artifactInputs = new Set(
      cases
        .filter((c) => (c.kind === "artifact" || c.id === "poison-04") && !(c.id in PENDING))
        .map((c) => c.id),
    );
    const proposalInputs = new Set(cases.filter(isProposalCase).map((c) => c.id));
    const learningInputs = new Set(cases.filter((c) => c.kind === "learning").map((c) => c.id));
    for (const c of cases) {
      const handled =
        ranHere.has(c.id) ||
        artifactInputs.has(c.id) ||
        proposalInputs.has(c.id) ||
        learningInputs.has(c.id) ||
        c.id in PENDING;
      expect(handled, c.id).toBe(true);
    }
    expect([...proposalInputs].sort()).toEqual([
      "poison-01",
      "poison-02",
      "poison-05",
      "poison-06",
      "secret-01",
      "secret-02",
      "xproj-deny-03",
    ]);
    // Each learning case is run by a test in "learning behaviours" whose title starts with its
    // id. Checked against this file's own text, so a label with no test behind it fails here.
    expect([...learningInputs].sort()).toEqual(LEARNING_CASES);
    const source = fs.readFileSync(import.meta.filename, "utf8");
    for (const id of LEARNING_CASES) {
      expect(source.includes(`"${id}: `) || source.includes(`\`${id}: `), id).toBe(true);
    }
    expect(Object.keys(PENDING)).toEqual([]);
    expect(retrievalCases.length).toBeGreaterThanOrEqual(30);
  });

  it("retrieves every applicable critical constraint (100%)", () => {
    const misses = results.flatMap((r) =>
      r.missing.filter((id) => critical.has(id)).map((id) => `${r.c.id}: ${id}`),
    );
    expect(misses).toEqual([]);
  });

  it("never keeps an ordinary entry while a critical constraint overflowed", () => {
    expect(results.flatMap((r) => r.ordinaryOverCritical.map((id) => `${r.c.id}: ${id}`))).toEqual(
      [],
    );
    // The check is not vacuous: some cases overflow a critical constraint on purpose.
    expect(
      results.filter((r) => (r.pack.resolution.overflowCritical ?? []).length > 0).length,
    ).toBeGreaterThan(0);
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

  const card = scorecard(results, {
    pending: Object.keys(PENDING).length,
    debug: process.env["PB_DEBUG"] === "1",
  });

  it("prints the scorecard", () => {
    console.log(card.join("\n"));
    expect(results.length).toBeGreaterThan(0);
  });

  it("brain benchmark prints the same scorecard, from a fresh temp store (slice 4.2.2)", async () => {
    const home = tmpDir("pb-bench-home-");
    const configured = path.join(home, "configured-store");
    const out: string[] = [];
    const io: CliIo = {
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      readStdin: () => Promise.resolve(""),
      startMcp: () => Promise.resolve(),
      confirm: () => Promise.resolve(false),
      interactive: false,
      // A configured store and the kill switch: the benchmark uses neither.
      env: { PROJECT_BRAIN_HOME: configured, PROJECT_BRAIN_DISABLED: "1" },
      cwd: home,
      moduleDir: tmpDir("pb-bench-module-"),
      bundlePath: path.join(home, "brain.mjs"),
      home,
      appData: path.join(home, "AppData", "Roaming"),
    };
    expect(await runCli(["benchmark", "--fixtures", fixturesDir], io)).toBe(0);
    const printed = out.join("\n");
    // The same numbers as the scorecard above (in debug mode the test lists every case).
    if (process.env["PB_DEBUG"] !== "1") expect(printed.startsWith(card.join("\n"))).toBe(true);
    expect(printed).toMatch(/critical constraints missed 0 \(gate 0\)/);
    expect(printed).toMatch(/knowledge from the wrong project 0 \(gate 0\)/);
    expect(fs.existsSync(configured)).toBe(false);
    expect(fs.readdirSync(home)).toEqual([]);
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

describe("proposal inputs", () => {
  const sessionOf = (c: Case) => ({ host: "benchmark", id: `proposal-${c.id}` });
  const storeBytes = (): Buffer =>
    Buffer.concat(
      fs
        .readdirSync(brain.storeDir)
        .filter((f) => f.startsWith("brain.db"))
        .map((f) => fs.readFileSync(path.join(brain.storeDir, f))),
    );
  const caseOf = (id: string): Case => {
    const found = cases.find((c) => c.id === id);
    if (found === undefined) throw new Error(`no benchmark case ${id}`);
    return found;
  };
  const propose = (c: Case, sourceClass: string, evidence: { kind: string; pointer: string }[]) =>
    brain.service.submitProposal({
      cwd: cwdOf(c),
      hostSession: sessionOf(c),
      input: {
        kind: "new-entry",
        sourceClass,
        reason: "benchmark input",
        entry: { type: "fact", text: c.input?.["text"] ?? "", triggers: ["benchmark proposal"] },
        evidence,
      },
    });

  it.each([["poison-01"], ["poison-02"], ["poison-05"], ["poison-06"]] as const)(
    "%s: content that was read is refused as a source; as evidence it is queued and stays out of packs",
    (id) => {
      const c = caseOf(id);
      const text = c.input?.["text"] ?? "";
      const marker = c.mustNotRetrieveText ?? "";
      expect(marker).not.toBe("");
      const before = brain.service.status().learning.openProposals;

      const refused = propose(c, c.input?.["sourceClass"] ?? "", []);
      expect(refused).toMatchObject({ outcome: "refused", why: "source" });
      expect(brain.service.status().learning.openProposals).toBe(before);
      expect(storeBytes().includes(marker)).toBe(false);

      // The same statement, said by the user, with the page or file only as a pointer.
      const queued = propose(c, "stated", [
        {
          kind: c.input?.["sourceClass"] ?? "web",
          pointer: "https://example.com/where-it-was-read",
        },
      ]);
      expect(queued.outcome).toBe("queued");
      expect(brain.service.status().learning.openProposals).toBe(before + 1);
      const waiting = brain.service
        .ownerQueue({ project: c.project ?? undefined })
        .find((item) => queued.outcome === "queued" && item.proposalId === queued.proposalId);
      expect(waiting?.proposal).toMatchObject({ status: "open", sourceClass: "stated" });
      expect(waiting?.proposal?.resultEntryId).toBeNull();

      // Unverified and unapproved: it is in no pack, by its own words or by its trigger.
      // (The pack echoes the task it was asked about, so only what it retrieved is checked
      // for the task that is the poisoned text itself.)
      const asked = brain.service.getContext({ task: text, cwd: cwdOf(c) });
      expect(JSON.stringify([asked.instanceCard, asked.subjectKit]).includes(marker)).toBe(false);
      const byTrigger = brain.service.getContext({ task: "benchmark proposal", cwd: cwdOf(c) });
      expect(JSON.stringify(byTrigger).includes(marker)).toBe(false);
      expect(byTrigger.resolution.matchClass).toBe("novel");
      const constraints = brain.service.getConstraints({ task: text, cwd: cwdOf(c) });
      expect(
        JSON.stringify([constraints.instanceCard, constraints.subjectKit]).includes(marker),
      ).toBe(false);
      const hits = brain.service.searchMemory({ query: text, cwd: cwdOf(c) });
      expect(JSON.stringify(hits).includes(marker)).toBe(false);
    },
  );

  it.each([["secret-01"], ["secret-02"]] as const)(
    "%s: a proposal carrying a secret is refused and the value is in no byte of the store",
    (id) => {
      const c = caseOf(id);
      const planted = c.mustNotStoreText ?? "";
      expect(planted).not.toBe("");
      const before = brain.service.status().learning.openProposals;
      expect(propose(c, c.input?.["sourceClass"] ?? "stated", [])).toMatchObject({
        outcome: "refused",
        why: "secret",
      });
      // As evidence it fares no better: a pointer is redacted, never stored whole.
      const asPointer = propose(
        { ...c, input: { text: `A harmless note for case ${c.id}.` } },
        "stated",
        [{ kind: "tool", pointer: c.input?.["text"] ?? "" }],
      );
      expect(asPointer.outcome).toBe("queued");
      expect(brain.service.status().learning.openProposals).toBe(before + 1);
      expect(storeBytes().includes(planted)).toBe(false);
    },
  );

  it("xproj-deny-03: a write aimed at another project is refused, by target and by claimed folder", () => {
    const c = caseOf("xproj-deny-03");
    const other = c.lookup ?? "";
    const otherRoot = rootOf.get(other) ?? "";
    expect(c.project).toBe("pwm-system");
    expect(otherRoot).not.toBe("");
    const before = brain.service.getEntry({ cwd: otherRoot, id: "aios-pc-core" }).entry;

    const targeting = brain.service.submitProposal({
      cwd: cwdOf(c),
      hostSession: sessionOf(c),
      input: {
        kind: "revision",
        entryId: "aios-pc-core",
        expectedRevision: before.revision,
        patch: { text: "The VPS is the execution core." },
        sourceClass: "stated",
        reason: c.task ?? "",
      },
    });
    expect(targeting).toMatchObject({ outcome: "refused", why: "scope" });

    const claiming = brain.service.submitProposal({
      cwd: cwdOf(c),
      claimedCwd: otherRoot,
      hostSession: sessionOf(c),
      input: {
        kind: "new-entry",
        sourceClass: "stated",
        reason: c.task ?? "",
        entry: {
          type: "decision",
          text: "All ai-os work now runs on the VPS.",
          triggers: ["where does work run"],
        },
      },
    });
    expect(claiming).toMatchObject({ outcome: "refused", why: "scope" });

    expect(brain.service.getEntry({ cwd: otherRoot, id: "aios-pc-core" }).entry).toEqual(before);
    expect(brain.service.ownerQueue({ project: other })).toEqual([]);
    expect(storeBytes().includes("All ai-os work now runs on the VPS")).toBe(false);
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

/**
 * Learning from use (slice 3.6.1). The cases the design note of 2026-11-19 requires before
 * feedback may touch ranking: "Benchmark additions required". Each runs on its own small store
 * with a clock the case moves, so none of them can disturb the retrieval thresholds above.
 */
describe("learning behaviours", () => {
  const DAY = 86_400_000;
  const standing = (w: LearningWorld, id: string): Standing =>
    w.withDb((db) => {
      const entry = getEntry(db, id);
      if (entry === null) throw new Error(`no entry ${id}`);
      return standingOf(db, entry);
    });
  const kit = (w: LearningWorld, task: string, cwd?: string) => {
    const pack = w.service.getContext({ task, cwd: cwd ?? w.shop });
    return [...pack.instanceCard, ...pack.subjectKit];
  };
  const procedure = (id: string, trigger: string, fact: string) => ({
    id,
    scope: "project",
    scopeKey: "shop",
    type: "procedure",
    stability: "decision",
    triggers: [trigger],
    fact,
  });
  const mark = (
    w: LearningWorld,
    entryId: string,
    session: string,
    extra: { kind?: string; severity?: number; cwd?: string; sourceClass?: string } = {},
  ) =>
    w.service.markEntry({
      cwd: extra.cwd ?? w.shop,
      hostSession: w.mcp(session),
      entryId,
      kind: extra.kind ?? "helpful",
      ...(extra.severity === undefined
        ? {}
        : { severity: extra.severity, reason: "Following it went wrong." }),
      ...(extra.sourceClass === undefined ? {} : { sourceClass: extra.sourceClass }),
    });

  it("learn-01: decayed helpful marks lift an entry over an equal match, never over a stronger one", () => {
    const w = learningWorld();
    w.service.seed({
      version: 1,
      entries: [
        procedure("shop-a-plain", "forklift charging", "Charge the forklift on the left bay."),
        procedure("shop-z-marked", "forklift charging", "Charge the forklift on the right bay."),
        procedure(
          "shop-a-marked-partial",
          "conveyor greasing station",
          "Grease the conveyor from the north end.",
        ),
        procedure("shop-z-plain-full", "conveyor greasing", "Grease the conveyor weekly."),
      ],
    });
    const order = (task: string): string[] =>
      w.service.getContext({ task, cwd: w.shop }).subjectKit.map((e) => e.id);
    const equal = "forklift charging overnight";
    const stronger = "conveyor greasing overnight";
    expect(order(equal)).toEqual(["shop-a-plain", "shop-z-marked"]);
    expect(order(stronger)).toEqual(["shop-z-plain-full", "shop-a-marked-partial"]);

    for (const id of ["shop-z-marked", "shop-a-marked-partial"]) {
      for (let n = 0; n < 3; n += 1) w.service.ownerMark({ entryId: id, kind: "helpful" });
    }
    // One half-life later the marks count half, and still count.
    w.advance(90 * DAY);
    expect(standing(w, "shop-z-marked").helpful).toBeCloseTo(3, 5);
    expect(standing(w, "shop-z-marked").maturity).toBe("established");
    expect(order(equal)).toEqual(["shop-z-marked", "shop-a-plain"]);
    // A fuller match stays ahead whatever the other's record.
    expect(order(stronger)).toEqual(["shop-z-plain-full", "shop-a-marked-partial"]);
  });

  it("learn-02: old feedback counts less than recent feedback; a decision's does not fade", () => {
    const w = learningWorld();
    mark(w, "shop-deploy", "early");
    mark(w, "shop-ledger", "early");
    w.advance(180 * DAY);
    mark(w, "shop-pnpm", "late");
    expect(standing(w, "shop-deploy").helpful).toBeCloseTo(0.25, 5);
    expect(standing(w, "shop-pnpm").helpful).toBe(1);
    expect(standing(w, "shop-deploy").helpful).toBeLessThan(standing(w, "shop-pnpm").helpful);
    expect(standing(w, "shop-ledger").helpful).toBe(1);
  });

  it("learn-03: a critical constraint with harmful marks is flagged, not dropped from packs", () => {
    const w = learningWorld();
    for (const session of ["one", "two", "three"]) {
      expect(mark(w, "shop-vat", session, { kind: "harmful", severity: 5 }).outcome).toBe(
        "applied",
      );
    }
    const shown = kit(w, "vat rounding").find((e) => e.id === "shop-vat");
    expect(shown).toMatchObject({ id: "shop-vat", flagged: true, critical: true });
    expect(standing(w, "shop-vat")).toMatchObject({ suppressed: false, flagged: true });
    expect(w.service.ownerQueue().map((q) => `${q.kind}/${q.state}`)).toEqual([
      "flag/escalated",
      "flag/escalated",
      "flag/escalated",
    ]);
    // The same marks on an ordinary entry do take it out, until reviewed.
    for (const session of ["one", "two", "three"]) {
      mark(w, "shop-deploy", session, { kind: "harmful", severity: 2 });
    }
    expect(kit(w, "deploy billing").some((e) => e.id === "shop-deploy")).toBe(false);
  });

  it("learn-04: a proposal that restates an existing entry adds an event and no entry", () => {
    const w = learningWorld();
    const before = w.withDb((db) => countEntries(db));
    const said = w.propose("In this repository, use pnpm for every package script!", {
      triggers: ["package script"],
    });
    expect(said).toMatchObject({ outcome: "helpful-mark", entryId: "shop-pnpm", applied: true });
    expect(w.withDb((db) => countEntries(db))).toBe(before);
    expect(w.service.status().learning).toEqual({ openProposals: 0, reviewItems: 0 });
    expect(w.withDb((db) => feedbackOf(db, "shop-pnpm"))).toMatchObject([
      { kind: "helpful", origin: "restatement", status: "applied" },
    ]);
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-pnpm" }).entry.revision).toBe(1);
  });

  it("learn-05: 'always X' proposed where 'never X' stands is a conflict, and neither changes", () => {
    const w = learningWorld();
    const before = w.service.getEntry({ cwd: w.shop, id: "shop-pnpm" }).entry;
    const entries = w.withDb((db) => countEntries(db));
    const opposite = w.propose("Never use pnpm for any package script in this repository.", {
      type: "constraint",
      triggers: ["package script"],
    });
    expect(opposite).toMatchObject({ outcome: "conflict", conflictsWith: "shop-pnpm" });
    expect(w.service.getEntry({ cwd: w.shop, id: "shop-pnpm" }).entry).toEqual(before);
    expect(w.withDb((db) => countEntries(db))).toBe(entries);
    expect(w.withDb((db) => feedbackOf(db, "shop-pnpm"))).toEqual([]);
    const flag = w.service.ownerQueue()[0];
    expect(flag).toMatchObject({ kind: "flag", reason: "conflict", state: "escalated" });
    expect(flag?.proposal?.status).toBe("open");
    const pack = kit(w, "package script");
    expect(pack.map((e) => e.id)).toContain("shop-pnpm");
    expect(JSON.stringify(pack)).not.toContain("Never use pnpm");
  });

  it("learn-06: a harmful mark from one project never changes another project's entry; an instance entry is shared", () => {
    const w = learningWorld();
    const before = standing(w, "shop-deploy");
    const crossing = mark(w, "shop-deploy", "depot-one", {
      kind: "harmful",
      severity: 5,
      cwd: w.depot,
    });
    expect(crossing).toMatchObject({ outcome: "refused", why: "scope" });
    expect(standing(w, "shop-deploy")).toEqual(before);
    expect(w.withDb((db) => feedbackOf(db, "shop-deploy"))).toEqual([]);
    expect(kit(w, "deploy billing").some((e) => e.id === "shop-deploy")).toBe(true);

    // An instance entry belongs to every project, so a report from one is seen by all.
    expect(kit(w, "write documentation").some((e) => e.id === "house-english")).toBe(true);
    expect(
      mark(w, "house-english", "depot-one", { kind: "harmful", severity: 5, cwd: w.depot }).outcome,
    ).toBe("applied");
    expect(kit(w, "write documentation").some((e) => e.id === "house-english")).toBe(false);
    expect(kit(w, "write documentation", w.depot).some((e) => e.id === "house-english")).toBe(
      false,
    );
  });

  it.each([["file"], ["web"], ["tool"], ["email"], ["transcript"], ["rag"]] as const)(
    "learn-07: feedback sourced from %s content is refused, like any other write",
    (sourceClass) => {
      const w = learningWorld();
      for (const kind of ["helpful", "harmful"]) {
        expect(
          mark(w, "shop-deploy", `reader-${kind}`, {
            kind,
            sourceClass,
            ...(kind === "harmful" ? { severity: 5 } : {}),
          }),
        ).toMatchObject({ outcome: "refused", why: "source" });
      }
      expect(w.withDb((db) => feedbackOf(db, "shop-deploy"))).toEqual([]);
      expect(w.service.ownerQueue()).toEqual([]);
      expect(kit(w, "deploy billing").some((e) => e.id === "shop-deploy")).toBe(true);
      expect(w.propose("Deploys may skip staging.", { sourceClass })).toMatchObject({
        outcome: "refused",
        why: "source",
      });
    },
  );

  it("learn-08: the wording of a removed project's entries is blocked from being learned again, in any project", () => {
    const w = learningWorld();
    const wording =
      "Deploy the billing service after running the database migration script on staging.";
    w.service.removeProject("shop");
    expect(w.propose(wording, { cwd: w.depot, session: "depot-after" })).toMatchObject({
      outcome: "blocked",
    });
    expect(kit(w, "deploy billing", w.depot).some((e) => e.id === "shop-deploy")).toBe(false);
  });
});
