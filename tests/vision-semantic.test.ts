import { describe, expect, it } from "vitest";
import { semanticCandidates } from "../src/retrieval/semantic/candidate.js";

const records = [
  { id: "rule-deploy", text: "Beacon release deployment constraint for customers" },
  { id: "episode-startup", text: "Prior beacon startup failure and recovery attempt" },
  { id: "private-rule", text: "Private unrelated deployment rule" },
];

describe("offline semantic candidate experiment", () => {
  it("recovers a synonym-only release query", () => {
    const hits = semanticCandidates("release beacon", records);
    expect(hits[0]?.id).toBe("rule-deploy");
  });

  it("returns ranked candidates without authorizing them", () => {
    const hits = semanticCandidates("recover beacon", records);
    expect(hits.map((hit) => hit.id)).toContain("episode-startup");
    expect(hits[0]?.score).toBeGreaterThan(0);
  });

  it("is deterministic and bounded", () => {
    expect(semanticCandidates("beacon", records, 2)).toEqual(
      semanticCandidates("beacon", records, 2),
    );
    expect(() => semanticCandidates("beacon", records, 0)).toThrow("limit");
  });
});
