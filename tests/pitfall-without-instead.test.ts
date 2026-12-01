import { afterEach, describe, expect, it } from "vitest";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId } from "./learning-world.js";

// A pitfall proposal may leave `instead` out. It is read back from the store before it is shown,
// decided or undone, and must come back as absent.

afterEach(cleanup);

function waiting() {
  const w = learningWorld();
  const submitted = w.service.submitProposal({
    cwd: w.shop,
    hostSession: w.mcp("p"),
    input: {
      kind: "pitfall",
      entryId: "shop-deploy",
      pitfall: "running the migration script on staging while the nightly import is writing",
      sourceClass: "observed",
      reason: "it locked the tables twice",
    },
  });
  const id = queuedId(submitted);
  const item = w.service.ownerQueue()[0]?.id ?? 0;
  return { w, id, item };
}

const AVOID = "Avoid: running the migration script on staging while the nightly import is writing.";

describe("a pitfall without `instead`", () => {
  it("is shown to the owner and a reviewer with no instead", () => {
    const { w, item } = waiting();
    const described = w.service.describeItem(item);
    expect(described).toContain("running the migration script");
    expect(described).not.toContain("Instead:");
    const grant = w.service.createGrant({ role: "reviewer", name: "rev", project: "shop" });
    const reviewer = w.with({ env: { PROJECT_BRAIN_GRANT: grant.token }, now: w.clock });
    const detail = reviewer.getReviewItem({ cwd: w.shop, hostSession: w.mcp("rev"), id: item });
    expect(detail.proposal?.payload).not.toHaveProperty("instead");
  });

  it("can be approved, and the approval undone", () => {
    const { w, id } = waiting();
    const result = w.service.ownerDecide({ id, action: "approve" });
    if (result.outcome !== "approved") throw new Error(JSON.stringify(result));
    expect(result.entry.text).toBe(AVOID);
    expect(w.service.ownerUndo(id).outcome).toBe("undone");
  });

  it("can be rejected", () => {
    const { w, id } = waiting();
    expect(w.service.ownerDecide({ id, action: "reject" }).outcome).toBe("rejected");
  });
});
