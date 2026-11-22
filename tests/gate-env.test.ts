import { describe, expect, it } from "vitest";

// PB_GATE_FAST shortens a few latency rows for the commit gate, which sets it itself. Set
// anywhere else it would quietly shorten the full suite, so the full suite refuses to run with it.
// (This file is not in the gate's safety list.)
describe("full suite environment", () => {
  it("does not run with the commit gate's fast switch", () => {
    expect(process.env["PB_GATE_FAST"]).toBeUndefined();
  });
});
