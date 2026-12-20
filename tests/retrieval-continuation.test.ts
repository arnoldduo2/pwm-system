import { describe, expect, it } from "vitest";
import { ContinuationStore, type ContinuationBinding } from "../src/retrieval/continuation.js";

const binding: ContinuationBinding = {
  taskDigest: "task-a",
  cwdProjectId: "shop",
  projectId: "shop",
  area: null,
  session: null,
};

describe("bounded retrieval continuation demo", () => {
  it("pages with an opaque handle and completes", () => {
    const store = new ContinuationStore<string>(1000, () => 10);
    const first = store.next(store.start(binding, ["a", "b", "c"]), binding, 2);
    expect(first.items).toEqual(["a", "b"]);
    expect(first.next).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const second = store.next(first.next as string, binding, 2);
    expect(second.items).toEqual(["c"]);
    expect(second.next).toBeNull();
    expect(second.complete).toBe(true);
  });

  it("the same handle returns the same page twice", () => {
    const store = new ContinuationStore<string>();
    const handle = store.start(binding, ["a", "b", "c"]);
    const first = store.next(handle, binding, 2);
    const again = store.next(handle, binding, 2);
    expect(again.items).toEqual(first.items);
    expect(again.complete).toBe(first.complete);
    expect(again.next).toBe(first.next);
    expect(store.size).toBe(1);
    expect(store.next(again.next as string, binding, 2).items).toEqual(["c"]);
  });

  it("does not count pages against the handles it holds", () => {
    const store = new ContinuationStore<number>();
    const items = Array.from({ length: 100 }, (_, i) => i);
    const first = store.start(binding, items);
    const other = store.start(binding, items);
    let handle: string | null = first;
    while (handle !== null) handle = store.next(handle, binding, 1).next;
    expect(store.size).toBe(2);
    expect(store.next(first, binding, 1).items).toEqual([0]);
    expect(store.next(other, binding, 1).items).toEqual([0]);
  });

  it("expires the later pages with the first", () => {
    let now = 0;
    const store = new ContinuationStore<string>(10, () => now);
    const next = store.next(store.start(binding, ["a", "b"]), binding, 1).next as string;
    now = 11;
    expect(() => store.next(next, binding, 1)).toThrow(/expired or unknown/);
  });

  it("rejects cross-scope use and keeps the handle for its owner", () => {
    const store = new ContinuationStore<string>();
    const handle = store.start(binding, ["a", "b"]);
    expect(() => store.next(handle, { ...binding, cwdProjectId: null }, 1)).toThrow(/scope/);
    expect(() => store.next(handle, { ...binding, projectId: "other" }, 1)).toThrow(/scope/);
    expect(() => store.next(handle, { ...binding, taskDigest: "task-b" }, 1)).toThrow(
      /task or scope/,
    );
    expect(store.next(handle, binding, 1).items).toEqual(["a"]);
  });

  it("keeps a handle for ten minutes", () => {
    let now = 0;
    const store = new ContinuationStore<string>(undefined, () => now);
    const handle = store.start(binding, ["a"]);
    now = 599_999;
    expect(store.next(handle, binding, 1).items).toEqual(["a"]);
    now = 600_001;
    expect(() => store.next(handle, binding, 1)).toThrow(/expired or unknown/);
  });

  it("holds at most 64 handles, dropping the oldest", () => {
    const store = new ContinuationStore<string>();
    const handles = Array.from({ length: 65 }, () => store.start(binding, ["a"]));
    expect(store.size).toBe(64);
    expect(() => store.next(handles[0] as string, binding, 1)).toThrow(/expired or unknown/);
    expect(store.next(handles[1] as string, binding, 1).items).toEqual(["a"]);
  });

  it("expires handles and bounds page sizes", () => {
    let now = 0;
    const store = new ContinuationStore<string>(10, () => now);
    const handle = store.start(binding, ["a", "b"]);
    now = 11;
    expect(() => store.next(handle, binding, 1)).toThrow(/expired/);
    expect(() => store.next(store.start(binding, ["a"]), binding, 0)).toThrow(/1..128/);
  });
});
