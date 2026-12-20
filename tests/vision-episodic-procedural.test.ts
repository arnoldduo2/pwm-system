import { afterEach, describe, expect, it } from "vitest";
import { cleanup, testBrain, tmpDir } from "./helpers.js";

afterEach(cleanup);

describe("episodic and procedural context", () => {
  it("recalls a prior failure alongside a scoped procedure without promoting the episode", () => {
    const { service } = testBrain();
    const shop = tmpDir("vision-shop-");
    const other = tmpDir("vision-other-");
    service.seed({
      version: 1,
      projects: [
        { id: "shop", name: "Shop", root: shop },
        { id: "other", name: "Other", root: other },
      ],
      entries: [
        {
          id: "release-procedure",
          scope: "project",
          scopeKey: "shop",
          type: "procedure",
          stability: "decision",
          triggers: ["release checkout"],
          fact: "Run checkout release verification.",
        },
      ],
    });
    const session = service.openSession({ host: "claude-code", hostSessionId: "past", cwd: shop });
    if (session === null) throw new Error("expected a session");
    const { record } = service.saveSessionRecord({
      cwd: shop,
      session: session.id,
      title: "Checkout release failure",
      status: "completed",
      achieved: ["Checkout release failed on migration"],
    });
    const pack = service.getContext({ cwd: shop, task: "release checkout after failure" });
    const procedure = pack.subjectKit.find((entry) => entry.id === "release-procedure");
    expect(procedure).toMatchObject({
      type: "procedure",
      scope: "project",
      trust: "approved-knowledge",
      expansion: { tool: "get_entry", id: "release-procedure" },
    });
    expect(typeof procedure?.revision).toBe("number");
    expect(pack.sessionRecords).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: record.id,
          sessionId: session.id,
          trust: "unverified-episode",
          expansion: { tool: "get_session", id: record.id },
        }),
      ]),
    );
    expect(pack.subjectKit.some((entry) => entry.id === record.id)).toBe(false);
    expect(
      service.getContext({ cwd: other, task: "release checkout after failure" }).sessionRecords,
    ).toEqual([]);
    const unmatched = service.getContext({ cwd: shop, task: "paint the purple observatory" });
    expect(unmatched.sessionRecords).toEqual([]);
    expect(unmatched.resolution.matchClass).toBe("novel");
  });
});
