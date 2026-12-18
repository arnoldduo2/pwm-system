import { afterEach, describe, expect, it, vi } from "vitest";
import { createAntigravityAdapter } from "../../src/plugins/antigravity/adapter.js";
import { createCodexAdapter } from "../../src/plugins/codex/adapter.js";
import { cleanup } from "../helpers.js";
import { learningWorld } from "../learning-world.js";

// A host that is handed an empty reply may inject an empty message or reject it: the hooks of the
// new adapters print nothing when the text to add is empty.

vi.mock("../../src/plugins/lifecycle.js", () => ({
  handleLifecycle: () => ({ kind: "text", text: "  \n" }),
}));

afterEach(cleanup);

describe("an empty pack text", () => {
  it("prints nothing on Codex, whatever the event", () => {
    const w = learningWorld();
    const adapter = createCodexAdapter(w.service, w.shop, { home: w.home });
    for (const event of ["session-start", "user-prompt-submit"]) {
      expect(adapter.handle(event, JSON.stringify({ session_id: "e", cwd: w.shop })), event).toBe(
        "",
      );
    }
  });

  it("prints nothing on Antigravity, whatever the event", () => {
    const w = learningWorld();
    const adapter = createAntigravityAdapter(w.service, w.shop, { home: w.home });
    for (const event of ["session-start", "pre-invocation", "post-tool-use"]) {
      const raw = JSON.stringify({
        conversationId: "e",
        workspacePaths: [w.shop],
        invocationNum: 0,
        lastUserInput: "x",
        toolCall: { name: "run_command", args: { CommandLine: "echo" } },
      });
      expect(adapter.handle(event, raw), event).toBe("");
    }
  });
});
