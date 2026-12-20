import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "./api";
import { ApiError } from "./api";
import {
  applyChange,
  argsOf,
  boundHash,
  closeChange,
  entryChange,
  previewChange,
  proposalChange,
  refusalNote,
  settleChange,
  verifyChange,
} from "./changes";

vi.mock("./api", async (original) => {
  const real = await original<typeof import("./api")>();
  return { ...real, get: vi.fn(), post: vi.fn() };
});

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  get.mockResolvedValue({});
  post.mockResolvedValue({});
});

describe("changes client", () => {
  it("asks for a preview with the action, the target and each arg", async () => {
    await previewChange({
      action: "approve",
      target: "12",
      args: { onConflict: "keep-both", reason: "seen twice & checked", block: false },
    });
    expect(get).toHaveBeenCalledWith(
      "/api/changes/preview?action=approve&target=12&onConflict=keep-both&reason=seen+twice+%26+checked&block=false",
    );
    await previewChange({
      action: "verify",
      target: "3",
      args: { evidence: { kind: "file", pointer: "docs/a.md" } },
    });
    expect(get).toHaveBeenLastCalledWith(
      "/api/changes/preview?action=verify&target=3&evidenceKind=file&evidencePointer=docs%2Fa.md",
    );
  });

  it("posts the same action, target and args with the hash", async () => {
    await applyChange(
      { action: "mark", target: "e1", args: { kind: "harmful", severity: 3 } },
      "h",
    );
    expect(post).toHaveBeenCalledWith("/api/changes", {
      action: "mark",
      target: "e1",
      args: { kind: "harmful", severity: 3 },
      shownHash: "h",
    });
  });

  it("binds a sensitive entry's confirm text to the hash of its revealed text", async () => {
    expect(await boundHash("shown", "abc")).toMatch(/^[0-9a-f]{64}$/);
    expect(await boundHash("shown", "abc")).not.toBe(await boundHash("shown", "abd"));
    // sha256 of the one newline that joins the two parts.
    expect(await boundHash("", "")).toBe(
      "01ba4719c80b6fe911b091a7c05124b64eeece964e09c058ef8f9805daca546b",
    );
  });

  it("reads a refusal out of a 200 answer", () => {
    expect(refusalNote({ outcome: "refused", why: "not-open", note: "It is not open." })).toBe(
      "It is not open.",
    );
    expect(refusalNote({ error: "refused", note: "Proposal 7 is not open." })).toBe(
      "Proposal 7 is not open.",
    );
    expect(refusalNote({ outcome: "undone", proposalId: 7, note: "Undone." })).toBeNull();
    expect(refusalNote({ disputed: ["e1", "e2"] })).toBeNull();
  });

  it("hands back a 422 refusal as a value with the server's note, and throws anything else", async () => {
    const change = { action: "approve", target: "7", args: {} } as const;
    post.mockRejectedValueOnce(new ApiError("refused", "Proposal 7 is not open."));
    expect(await applyChange(change, "h")).toEqual({
      error: "refused",
      note: "Proposal 7 is not open.",
    });
    post.mockRejectedValueOnce(new ApiError("shown-mismatch"));
    await expect(applyChange(change, "h")).rejects.toMatchObject({ code: "shown-mismatch" });
  });

  it("builds args from what was filled in, and waits while something needed is missing", () => {
    const approve = proposalChange("approve", 7);
    expect(argsOf(approve, {})).toEqual({});
    expect(argsOf(approve, { onConflict: "dispute", reason: "  why  " })).toEqual({
      onConflict: "dispute",
      reason: "why",
    });
    const reject = proposalChange("reject", 7);
    expect(argsOf(reject, { block: true })).toEqual({ block: false });
    expect(argsOf(reject, { block: false })).toEqual({});

    const mark = entryChange("mark", "e1", null);
    expect(argsOf(mark, {})).toBeNull();
    expect(argsOf(mark, { kind: "helpful" })).toEqual({ kind: "helpful" });
    expect(argsOf(mark, { kind: "harmful", severity: "4" })).toBeNull();
    expect(argsOf(mark, { kind: "harmful", severity: "4", reason: "wrong file" })).toEqual({
      kind: "harmful",
      severity: 4,
      reason: "wrong file",
    });
    expect(argsOf(entryChange("archive", "e1", null), { block: true })).toEqual({ block: true });
    expect(argsOf(entryChange("dispute", "e1", null), { other: " " })).toBeNull();
    expect(argsOf(entryChange("dispute", "e1", null), { other: "e2" })).toEqual({ other: "e2" });
    expect(argsOf(settleChange("e1", "e2"), {})).toEqual({ loser: "e2" });
    expect(argsOf(closeChange(4, null), { reason: "x" })).toBeNull();
    expect(argsOf(closeChange(4, null), { outcome: "retired" })).toEqual({ outcome: "retired" });
    expect(argsOf(verifyChange(9), { evidenceKind: "tool" })).toBeNull();
    expect(argsOf(verifyChange(9), { evidenceKind: "tool", evidencePointer: "tsc: ok" })).toEqual({
      evidence: { kind: "tool", pointer: "tsc: ok" },
    });
  });

  it("names the action and its target on the confirm button, and marks the destructive ones", () => {
    expect(proposalChange("approve", 12).confirmLabel).toBe("Approve proposal p12");
    expect(proposalChange("approve", 12).destructive).toBe(false);
    expect(proposalChange("reject", 12).destructive).toBe(true);
    expect(entryChange("archive", "e1", null).destructive).toBe(true);
    expect(entryChange("contradict", "e1", null).destructive).toBe(true);
    expect(entryChange("confirm", "e1", "rh")).toMatchObject({
      confirmLabel: "Confirm entry e1",
      destructive: false,
      entry: { id: "e1", revealHash: "rh" },
    });
    expect(closeChange(4, "e9").entry).toEqual({ id: "e9", revealHash: null });
  });
});
