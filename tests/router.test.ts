import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { ContextPack, PackEntry, Resolution } from "../src/domain/pack.js";
import { route } from "../src/service/router.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";

// The lane of a task, from its context pack alone (wave 5b).

afterEach(cleanup);

const PROVEN = { uses: 3, succeeded: 3, failed: 0, standing: "proven" } as const;

function entry(change: Partial<PackEntry> = {}): PackEntry {
  return {
    id: "e1",
    type: "skill",
    scope: "project",
    text: "text",
    critical: false,
    why: "why",
    strong: true,
    record: PROVEN,
    ...change,
  };
}

function pack(
  entries: readonly PackEntry[],
  resolution: Partial<Resolution> = {},
  change: Partial<ContextPack> = {},
): ContextPack {
  return {
    kind: "context-pack",
    version: 1,
    notice: null,
    capability: "full",
    capabilityNotice: null,
    instanceCard: [],
    projectCard: { registered: true, id: "p", name: "p", root: null, cwd: "x" },
    subjectKit: entries,
    sessionDelta: [],
    artifacts: [],
    resolution: {
      taskFrame: { goal: "g", object: "o", area: "unknown", role: "unknown", text: "t" },
      matchClass: "known",
      revisionWatermark: 0,
      omitted: 0,
      expansionHandle: null,
      estimatedTokens: 0,
      limits: {} as Resolution["limits"],
      overflow: false,
      unresolved: [],
      ...resolution,
    },
    lookup: null,
    denied: null,
    ...change,
  };
}

const lane = (p: ContextPack) => route(p).lane;

describe("the full lane", () => {
  it("takes a task the store does not know", () => {
    for (const matchClass of ["novel", "related-but-novel"] as const) {
      expect(route(pack([entry()], { matchClass }))).toEqual({
        lane: "full",
        reasons: [matchClass],
      });
    }
  });

  it("takes a lookup, a refusal, critical overflow and an incomplete variant scan", () => {
    const other = { id: "o", name: "o", root: null, purpose: null, private: false };
    expect(route(pack([entry()], {}, { lookup: other })).reasons).toEqual(["lookup"]);
    expect(route(pack([entry()], {}, { denied: "private-project" })).reasons).toEqual(["refused"]);
    expect(route(pack([entry()], { overflow: true })).reasons).toEqual(["critical-overflow"]);
    const scan = route(pack([entry()], { variantTraversalIncomplete: true }));
    expect(scan).toEqual({ lane: "full", reasons: ["variants-incomplete"] });
  });

  it("takes a known task with no strong entry, such as a document pointer", () => {
    expect(route(pack([]))).toEqual({ lane: "full", reasons: ["no-strong-match"] });
    expect(lane(pack([entry({ strong: undefined })]))).toBe("full");
  });

  it("takes a strong match that is not a procedure or skill, or is a poor one", () => {
    for (const type of ["fact", "decision", "constraint"] as const) {
      expect(lane(pack([entry({ type, record: undefined })])), type).toBe("full");
    }
    expect(lane(pack([entry({ record: { ...PROVEN, standing: "poor" } })]))).toBe("full");
  });
});

describe("the reflex lane", () => {
  it("takes a known task, fully covered, with a proven strong skill", () => {
    expect(route(pack([entry()]))).toEqual({ lane: "reflex", reasons: ["proven-skill"] });
    expect(lane(pack([], {}, { instanceCard: [entry()] }))).toBe("reflex");
  });

  it.each<[string, Partial<PackEntry>]>([
    ["is a procedure", { type: "procedure" }],
    ["has no record", { record: undefined }],
    ["is mixed", { record: { ...PROVEN, standing: "mixed" } }],
    ["is flagged", { flagged: true }],
    ["is stale", { stale: true }],
    ["is unconfirmed", { unconfirmed: true }],
    ["is disputed", { disputedWith: ["e2"] }],
    ["is disputed with what cannot be read", { disputedUnreadable: true }],
    ["failed its check", { check: "failed" }],
    ["comes with a fallback", { fallback: { id: "e0", reason: "r" } }],
    ["waits for a date", { takesEffect: { date: "2027-01-01", until: null } }],
  ])("is not given when the skill %s", (_name, change) => {
    expect(lane(pack([entry(change)]))).toBe("routine");
  });

  it("is not given with an uncovered word or a task that departs", () => {
    expect(lane(pack([entry()], { unresolved: ["refund"] }))).toBe("routine");
    expect(lane(pack([entry()], { matchClass: "known-with-delta" }))).toBe("routine");
  });
});

describe("the routine lane", () => {
  it("takes a strong procedure or skill that is not poor, known or with a delta", () => {
    for (const matchClass of ["known", "known-with-delta"] as const) {
      const procedure = entry({ type: "procedure", record: undefined });
      expect(route(pack([procedure], { matchClass }))).toEqual({
        lane: "routine",
        reasons: ["strong-match"],
      });
    }
  });
});

describe("a strong entry", () => {
  const seed = (brain: ReturnType<typeof testBrain>, root: string) => {
    brain.service.seed({
      version: 1,
      projects: [{ id: "p", name: "P", root }],
      entries: [
        {
          id: "direct",
          scope: "project",
          scopeKey: "p",
          type: "procedure",
          stability: "drift",
          fact: "Roll the harbour tickets forward.",
          triggers: ["harbour tickets"],
        },
        {
          id: "partly",
          scope: "project",
          scopeKey: "p",
          type: "procedure",
          stability: "drift",
          fact: "Print the harbour crane rota.",
          triggers: ["harbour crane rota printing"],
        },
        {
          id: "variant",
          scope: "project",
          scopeKey: "p",
          type: "constraint",
          stability: "drift",
          critical: true,
          fact: "Never roll the depot tickets twice.",
          triggers: ["depot pallet ledger"],
          variantOf: "direct",
        },
        {
          id: "other-side",
          scope: "project",
          scopeKey: "p",
          type: "procedure",
          stability: "drift",
          fact: "Leave the quarry folders as they are.",
          triggers: ["quarry folders"],
        },
        {
          id: "for-role",
          scope: "project",
          scopeKey: "p",
          type: "procedure",
          stability: "drift",
          fact: "Draw the harbour tables first.",
          triggers: ["harbour schema"],
        },
      ],
    });
    brain.service.openDispute({ first: "direct", second: "other-side" });
  };

  it("is one matched by a whole phrase, and no entry brought in beside it", () => {
    const brain = testBrain();
    const root = tmpDir("pb-root-");
    seed(brain, root);
    const got = brain.service.getContext({
      task: "harbour tickets crane",
      cwd: root,
      role: "architect",
    });
    const all = [...got.instanceCard, ...got.subjectKit];
    expect(all.map((e) => e.id).sort()).toEqual([
      "direct",
      "for-role",
      "other-side",
      "partly",
      "variant",
    ]);
    expect(all.filter((e) => e.strong === true).map((e) => e.id)).toEqual(["direct"]);
    expect(all.filter((e) => "strong" in e).map((e) => e.id)).toEqual(["direct"]);
  });
});

describe("what the router can reach", () => {
  it("is types and the tuned numbers, so it can run and call nothing", () => {
    const source = fs.readFileSync(new URL("../src/service/router.ts", import.meta.url), "utf8");
    const imports = source.match(/^\s*(?:import|export)\s[^;]*?from\s+["'][^"']+["']/gm) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    for (const line of imports) {
      expect(line).toMatch(/^\s*import type |["']\.\.\/config\/tuning\.js["']$/);
    }
    expect(source).not.toMatch(/\bimport\s*\(|\brequire\s*\(|\bfetch\s*\(|\bprocess\./);
  });
});
