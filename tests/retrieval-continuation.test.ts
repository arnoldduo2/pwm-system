import { describe, expect, it } from "vitest";
import { ContinuationStore, type ContinuationBinding } from "../src/retrieval/continuation.js";

const binding: ContinuationBinding = { taskDigest: "task-a", projectId: "shop", area: null, types: ["constraint"], revision: 7 };

describe("bounded retrieval continuation demo", () => {
  it("pages with an opaque handle and completes", () => {
    const store = new ContinuationStore<string>(1000, () => 10);
    const first = store.start(binding, ["a", "b", "c"], 2);
    expect(first.items).toEqual(["a", "b"]);
    expect(first.next).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const second = store.next(first.next as string, binding, 2);
    expect(second.items).toEqual(["c"]);
    expect(second.next).toBeNull();
    expect(second.complete).toBe(true);
  });

  it("rejects replay, cross-scope use and changed revision", () => {
    const store = new ContinuationStore<string>();
    const first = store.start(binding, ["a", "b"], 1);
    expect(() => store.next(first.next as string, { ...binding, projectId: "other" }, 1)).toThrow(/scope/);
    expect(() => store.next(first.next as string, { ...binding, revision: 8 }, 1)).toThrow(/task or scope/);
    expect(() => store.next(first.next as string, binding, 1)).not.toThrow();
    expect(() => store.next(first.next as string, binding, 1)).toThrow(/expired or unknown/);
  });

  it("expires handles and bounds page sizes", () => {
    let now = 0;
    const store = new ContinuationStore<string>(10, () => now);
    const first = store.start(binding, ["a", "b"], 1);
    now = 11;
    expect(() => store.next(first.next as string, binding, 1)).toThrow(/expired/);
    expect(() => store.start(binding, ["a"], 0)).toThrow(/1..128/);
  });
});
