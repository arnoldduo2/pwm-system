import path from "node:path";
import { describe, expect, it } from "vitest";
import { toLines, toolWrite } from "../../src/plugins/opencode/translate.js";
import { extract } from "../../src/sessions/observe.js";

const root = path.resolve("pb-translate-root");

const owner = (id: string, stamped = true) => ({
  id,
  type: "user",
  text: "OWNER-WORDS always use tabs",
  files: [{ data: "ATTACHMENT-BASE64", mime: "text/plain" }],
  ...(stamped ? { metadata: { projectBrain: true } } : {}),
});
const tool = (name: string, state: Record<string, unknown>, id = "call_1") => ({
  type: "tool",
  id,
  name,
  state,
});
const assistant = (id: string, ...content: unknown[]) => ({ id, type: "assistant", content });
const done = (input: unknown, extra: Record<string, unknown> = {}) => ({
  status: "completed",
  input,
  content: [],
  ...extra,
});
const observe = (messages: unknown[]) => extract(toLines(messages, root).lines, root);

describe("messages to capture lines", () => {
  it("sends no typed text, attachment, assistant text or other message content", () => {
    const messages = [
      owner("m1"),
      { id: "m2", type: "synthetic", text: "SYNTHETIC subagent report", metadata: {} },
      { id: "m3", type: "system", text: "SYSTEM-TEXT" },
      { id: "m4", type: "skill", text: "SKILL-TEXT" },
      { id: "m5", type: "compaction", summary: "COMPACTION-SUMMARY" },
      { id: "m6", type: "shell", command: "SHELL-COMMAND", output: "SHELL-OUTPUT" },
      assistant("m7", { type: "text", text: "AGENT-TEXT" }, { type: "reasoning", text: "WHY" }),
    ];
    const { lines, mark } = toLines(messages, root);
    expect(mark).toBe("m7");
    expect(lines.join("\n")).not.toMatch(
      /OWNER-WORDS|ATTACHMENT|SYNTHETIC|SYSTEM-TEXT|SKILL-TEXT|SUMMARY|SHELL-|AGENT-TEXT|WHY/,
    );
    const parsed = lines.map((l) => JSON.parse(l) as { id: string; type: string });
    expect(parsed.map((p) => p.id)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
    expect(parsed[4]?.type).toBe("compaction");
    expect(parsed[0]).toMatchObject({ type: "user", stamped: true });
    expect(observe(messages).asked).toEqual([]);
  });

  it("turns completed writes and edits into changed files; failed ones change nothing", () => {
    const seen = observe([
      assistant("m1", tool("write", done({ path: "src/a.ts", content: "SECRET-BODY" }))),
      assistant("m2", tool("edit", done({ path: path.join(root, "b.ts") }), "call_2")),
      assistant("m3", tool("write", { status: "error", input: { path: "c.ts" } }, "call_3")),
    ]);
    expect(seen.filesChanged).toEqual(["src/a.ts", "b.ts"]);
    expect(
      toLines(
        [assistant("m1", tool("write", done({ path: "a", content: "SECRET-BODY" })))],
        root,
      ).lines.join(""),
    ).not.toContain("SECRET-BODY");
  });

  it("turns shell calls into commands, tests and commits using the exit code", () => {
    const shell = (command: string, exit: number, output: string, id: string) =>
      tool(
        "shell",
        done({ command }, { content: [{ type: "text", text: output }], metadata: { exit } }),
        id,
      );
    const seen = observe([
      assistant(
        "m1",
        shell("pnpm test", 1, "boom", "c1"),
        shell("git commit -m x", 0, "[main abc1234] Fix the scanner\n", "c2"),
        tool("shell", done({ command: "pnpm lint" }), "c3"),
      ),
    ]);
    expect(seen.tests).toEqual([{ command: "pnpm test", passed: false }]);
    expect(seen.commits).toEqual(["abc1234 Fix the scanner"]);
    // Without an exit code nothing is claimed about the command.
    expect(seen.commandsRun).toBe(2);
  });

  it("turns dialog answers into choices", () => {
    const seen = observe([
      assistant(
        "m1",
        tool(
          "question",
          done(
            {
              questions: [
                { question: 'Which "store"?', options: [{ label: "Alpha" }, { label: "Beta" }] },
              ],
            },
            { metadata: { answers: [["Beta"]] } },
          ),
        ),
      ),
    ]);
    expect(seen.choices).toEqual([
      { question: "Which 'store'?", options: ["Alpha", "Beta"], chosen: "Beta" },
    ]);
  });

  it("ignores subagent calls, and holds back a call still running while nothing follows", () => {
    const { lines, mark } = toLines(
      [
        assistant("m1", tool("subagent", done({ prompt: "SUBAGENT-PROMPT" }))),
        assistant("m2", tool("write", { status: "running", input: { path: "a.ts" } })),
        { id: "m3", type: "synthetic", text: "x" },
      ],
      root,
    );
    expect(mark).toBe("m1");
    expect(lines.join("")).not.toContain("SUBAGENT-PROMPT");
  });

  it("skips a call that never finished once a later user message follows", () => {
    const messages = [
      assistant(
        "m1",
        tool("write", { status: "running", input: { path: "never.ts" } }),
        tool("write", done({ path: "beside.ts" }), "call_2"),
      ),
      owner("m2"),
      assistant("m3", tool("write", done({ path: "later.ts" }))),
      assistant("m4", tool("shell", { status: "pending", input: { command: "x" } })),
    ];
    expect(toLines(messages, root).mark).toBe("m3");
    expect(observe(messages).filesChanged).toEqual(["beside.ts", "later.ts"]);
  });

  it("keeps only the newest messages within the size limit, whole", () => {
    const many = Array.from({ length: 50 }, (_, i) =>
      assistant(`m${String(i)}`, tool("write", done({ path: `f${String(i)}.ts` }))),
    );
    const { lines, mark } = toLines(many, root, 2000);
    expect(Buffer.byteLength(lines.join("\n"))).toBeLessThanOrEqual(2000);
    expect(mark).toBe("m49");
    expect(lines.length % 2).toBe(0);
  });

  it("gives nothing for anything that is not a message list", () => {
    for (const bad of [undefined, null, "x", {}, [null, 4, { type: "user" }]]) {
      expect(toLines(bad, root)).toEqual({ lines: [], mark: undefined });
    }
  });
});

describe("tool after payloads", () => {
  const base = { tool: "write", sessionID: "s", status: "completed", input: { path: "a.md" } };

  it("names a completed write or edit by its absolute path", () => {
    expect(toolWrite(base, root)).toEqual({ tool: "Write", file: path.join(root, "a.md") });
    expect(toolWrite({ ...base, tool: "edit" }, root)).toMatchObject({ tool: "Edit" });
  });

  it("ignores failures, other tools and shapes it does not know", () => {
    for (const bad of [
      { ...base, status: "error" },
      { ...base, tool: "shell" },
      { ...base, tool: "patch" },
      { ...base, input: {} },
      {},
      null,
    ]) {
      expect(toolWrite(bad, root)).toBeNull();
    }
  });
});
