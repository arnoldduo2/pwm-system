import { afterEach, expect, it } from "vitest";
import { cleanup, testBrain, tmpDir } from "./helpers.js";
import { renderPack } from "../src/render/pack-text.js";

afterEach(cleanup);

it("excludes unrelated areas before applying the critical scan limit", () => {
  const brain = testBrain();
  const root = tmpDir();
  brain.service.seed({ version: 1, projects: [{ id: "p", name: "P", root }], entries:
    [...Array.from({ length: 513 }, (_, i) => ({ id: `critical-${String(i).padStart(3, "0")}`,
      scope: "area" as const, scopeKey: "p:elsewhere", type: "constraint" as const,
      stability: "decision" as const, critical: true, triggers: ["beacon launch"],
      fact: "Beacon launch requires approval." })), { id: "z-eligible", scope: "project" as const,
        scopeKey: "p", type: "constraint" as const, stability: "decision" as const, critical: true,
        triggers: ["beacon launch"], fact: "Beacon launch requires review." }] });
  const pack = brain.service.getContext({ cwd: root, task: "beacon launch" });
  expect(pack.resolution.criticalCandidatesTruncated).toBe(false);
  expect(pack.subjectKit.map((entry) => entry.id)).toContain("z-eligible");
  expect(renderPack(pack)).not.toContain("Critical candidate scan incomplete");
});

it("names every matched critical constraint that cannot fit the entry limit", () => {
  const brain = testBrain();
  const root = tmpDir();
  brain.service.seed({
    version: 1,
    projects: [{ id: "shop", name: "Shop", root }],
    entries: ["a", "b", "c"].map((id) => ({
      id: `critical-${id}`,
      scope: "project" as const,
      scopeKey: "shop",
      type: "constraint" as const,
      stability: "decision" as const,
      critical: true,
      triggers: ["release package"],
      fact: `Release package requires check ${id}.`,
    })),
  });
  const pack = brain.with({ limits: { maxEntries: 1 } }).getContext({
    task: "release package",
    cwd: root,
  });
  const selected = [...pack.instanceCard, ...pack.subjectKit].map((entry) => entry.id);
  expect(selected).toHaveLength(1);
  expect(pack.resolution.overflowCritical).toHaveLength(2);
  expect([...selected, ...(pack.resolution.overflowCritical ?? [])].sort()).toEqual([
    "critical-a", "critical-b", "critical-c",
  ]);
  expect(pack.notice).toMatch(/critical constraint/);
});

it("reports uncertainty when wording finds no applicable knowledge", () => {
  const brain = testBrain();
  const root = tmpDir();
  brain.service.seed({
    version: 1,
    projects: [{ id: "shop", name: "Shop", root }],
    entries: [{ id: "release-rule", scope: "project", scopeKey: "shop", type: "constraint",
      stability: "decision", critical: true, triggers: ["release package"],
      fact: "Release package requires approval." }],
  });
  const pack = brain.service.getContext({ task: "paint a landscape", cwd: root });
  expect(pack.resolution.matchClass).toBe("novel");
  expect(pack.notice).toMatch(/does not prove that nothing applies/);
});

it("covers indirect release wording through stored triggers only", () => {
  const brain = testBrain();
  const root = tmpDir();
  brain.service.seed({ version: 1, projects: [{ id: "beacon", name: "Beacon", root }],
    entries: [{ id: "rule-deploy", scope: "project", scopeKey: "beacon",
      type: "constraint", stability: "decision", critical: true,
      triggers: ["deploy beacon service"],
      fact: "Deploy the beacon service only after staging verification." }] });
  const ids = (task: string) => {
    const pack = brain.service.getContext({ task, cwd: root });
    return [...pack.instanceCard, ...pack.subjectKit].map((entry) => entry.id);
  };
  expect(ids("deploy beacon service")).toContain("rule-deploy");
  expect(ids("release beacon service")).toContain("rule-deploy");
  // No phrase rule: wording no trigger covers does not select the rule.
  expect(ids("make beacon available to customers")).not.toContain("rule-deploy");
  expect(ids("make beacon available for debugging")).not.toContain("rule-deploy");
  brain.service.seed({ version: 1, projects: [{ id: "beacon", name: "Beacon", root }],
    entries: [{ id: "rule-announce", scope: "project", scopeKey: "beacon",
      type: "constraint", stability: "decision", critical: true,
      triggers: ["beacon available to customers"],
      fact: "Announce beacon availability only after approval." }] });
  const pack = brain.service.getContext({ task: "make beacon available to customers", cwd: root });
  expect(pack.subjectKit.map((entry) => entry.id)).toContain("rule-announce");
  for (const entry of pack.subjectKit) expect(entry.why).not.toContain("interpreted as deployment");
  expect(brain.service.getContext({ task: "make beacon available to customers", cwd: tmpDir() }).subjectKit).toEqual([]);
});

it("does not let ordinary lexical candidates crowd out an in-scope critical rule", () => {
  const brain = testBrain();
  const root = tmpDir();
  const other = tmpDir();
  brain.service.seed({ version: 1,
    projects: [{ id: "p", name: "P", root }, { id: "other", name: "Other", root: other }],
    entries: [
      ...Array.from({ length: 501 }, (_, i) => ({ id: `a-${String(i).padStart(3, "0")}`,
        scope: "project" as const, scopeKey: "p", type: "fact" as const,
        stability: "decision" as const, triggers: ["beacon launch"], fact: "Beacon launch detail." })),
      ...["p", "other"].map((scopeKey) => ({ id: `z-critical-${scopeKey}`,
        scope: "project" as const, scopeKey, type: "constraint" as const,
        stability: "decision" as const, critical: true, triggers: ["beacon launch"],
        fact: "Beacon launch requires approval." })),
    ] });
  const pack = brain.service.getContext({ task: "beacon launch", cwd: root });
  expect(pack.subjectKit.map((entry) => entry.id)).toContain("z-critical-p");
  expect(JSON.stringify(pack)).not.toContain("z-critical-other");
});

it("keeps all weak topical critical matches instead of truncating them as anchors", () => {
  const brain = testBrain();
  const root = tmpDir();
  brain.service.seed({ version: 1, projects: [{ id: "p", name: "P", root }],
    entries: ["a", "b", "c", "d"].map((id) => ({ id: `weak-${id}`,
      scope: "project" as const, scopeKey: "p", type: "constraint" as const,
      stability: "decision" as const, critical: true, triggers: ["beacon launch"],
      fact: `Beacon check ${id}.` })) });
  const pack = brain.service.getContext({ task: "beacon", cwd: root });
  expect(pack.subjectKit.map((entry) => entry.id).sort()).toEqual(["weak-a", "weak-b", "weak-c", "weak-d"]);
});

it("expands an approved variant chain in both directions", () => {
  const brain = testBrain();
  const root = tmpDir();
  brain.service.seed({ version: 1, projects: [{ id: "p", name: "P", root }], entries: [
    { id: "parent", scope: "project", scopeKey: "p", type: "decision", stability: "decision", triggers: ["parent policy"], fact: "Parent." },
    { id: "child", scope: "project", scopeKey: "p", type: "decision", stability: "decision", variantOf: "parent", triggers: ["child policy"], fact: "Child." },
    { id: "grandchild", scope: "project", scopeKey: "p", type: "decision", stability: "decision", variantOf: "child", triggers: ["grandchild policy"], fact: "Grandchild." },
  ] });
  const pack = brain.service.getContext({ task: "grandchild policy", cwd: root });
  expect(pack.subjectKit.map((e) => e.id).sort()).toEqual(["child", "grandchild", "parent"]);
  expect(renderPack(pack)).toContain("Variant relationships outside the accessible scope are not checked");
});

it("carries no variant warning without a relationship", () => {
  const brain = testBrain();
  const root = tmpDir();
  brain.service.seed({ version: 1, projects: [{ id: "p", name: "P", root }], entries: [
    { id: "alone", scope: "project", scopeKey: "p", type: "decision", stability: "decision", triggers: ["parent policy"], fact: "Alone." },
  ] });
  const pack = brain.service.getContext({ cwd: root, task: "parent policy" });
  expect(pack.subjectKit.map((e) => e.id)).toEqual(["alone"]);
  expect(pack.resolution.variantScanPerformed).toBe(false);
  expect(renderPack(pack)).not.toContain("Variant relationships");
});

it("renders a warning when variant traversal is bounded", () => {
  const brain = testBrain();
  const root = tmpDir();
  brain.service.seed({ version: 1, projects: [{ id: "p", name: "P", root }], entries: [
    { id: "parent", scope: "project", scopeKey: "p", type: "decision", stability: "decision", triggers: ["parent policy"], fact: "Parent." },
    ...Array.from({ length: 129 }, (_, i) => ({ id: `variant-${String(i).padStart(3, "0")}`, scope: "project" as const, scopeKey: "p", type: "constraint" as const, stability: "decision" as const, critical: true, variantOf: "parent", triggers: ["other topic"], fact: "Variant." })),
  ] });
  const pack = brain.service.getContext({ task: "parent policy", cwd: root });
  expect(pack.resolution.variantTraversalIncomplete).toBe(true);
  expect(renderPack(pack)).toContain("Variant relationship scan incomplete");
  expect(pack.notice).toContain("Read them with get_entry");
});

it("does not spend the relationship budget on unrelated matched entries", () => {
  const brain = testBrain();
  const root = tmpDir();
  brain.service.seed({ version: 1, projects: [{ id: "p", name: "P", root }], entries: [
    ...Array.from({ length: 129 }, (_, i) => ({ id: `a-${String(i).padStart(3, "0")}`,
      scope: "project" as const, scopeKey: "p", type: "constraint" as const,
      stability: "decision" as const, critical: true, triggers: ["beacon launch"], fact: "Launch check." })),
    { id: "z-parent", scope: "project", scopeKey: "p", type: "constraint", stability: "decision", critical: true, triggers: ["beacon launch"], fact: "Launch parent." },
    { id: "z-variant", scope: "project", scopeKey: "p", type: "constraint", stability: "decision", critical: true, variantOf: "z-parent", triggers: ["other policy"], fact: "Variant check." },
  ] });
  const pack = brain.service.getContext({ task: "beacon launch", cwd: root });
  // The result lists only the first omitted ids; the continuation holds the rest.
  const rest = brain.service.continueContext({ cwd: root, task: "beacon launch", pageSize: 128,
    handle: pack.resolution.continuationHandle ?? "", revision: pack.resolution.revisionWatermark });
  expect(rest.complete).toBe(true);
  const ids = [...pack.subjectKit.map((entry) => entry.id), ...rest.ids];
  expect(ids).toContain("z-variant");
  expect(pack.resolution.variantTraversalIncomplete).toBe(false);
});

