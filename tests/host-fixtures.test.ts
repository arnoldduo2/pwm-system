import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { antigravityHookInput } from "../src/plugins/antigravity/payload.js";
import { codexHookInput } from "../src/plugins/codex/payload.js";
import { LIFECYCLE_EVENTS } from "../src/plugins/contract/host-adapter.js";

const DIR = path.join(import.meta.dirname, "fixtures", "hosts");
const read = (file: string): Record<string, unknown> =>
  JSON.parse(fs.readFileSync(path.join(DIR, file), "utf8")) as Record<string, unknown>;
const manifest = read("manifest.json") as Record<string, Record<string, string>>;

/** The keys each documented payload has, and no others: a pasted real payload would add some. */
const KEYS: Record<string, string[]> = {
  "codex-session-start.json": [
    "cwd",
    "hook_event_name",
    "model",
    "permission_mode",
    "session_id",
    "source",
    "transcript_path",
  ],
  "codex-user-prompt-submit.json": [
    "cwd",
    "hook_event_name",
    "model",
    "permission_mode",
    "prompt",
    "session_id",
    "transcript_path",
    "turn_id",
  ],
  "codex-pre-tool-use-bash.json": [
    "cwd",
    "hook_event_name",
    "model",
    "permission_mode",
    "session_id",
    "tool_input",
    "tool_name",
    "tool_use_id",
    "transcript_path",
    "turn_id",
  ],
  "codex-post-tool-use-bash.json": [
    "cwd",
    "hook_event_name",
    "model",
    "permission_mode",
    "session_id",
    "tool_input",
    "tool_name",
    "tool_response",
    "tool_use_id",
    "transcript_path",
    "turn_id",
  ],
  "antigravity-session-start.json": [
    "artifactDirectoryPath",
    "conversationId",
    "cwd",
    "hookEventName",
    "lastUserInput",
    "modelName",
    "transcriptPath",
    "workspacePaths",
  ],
  "antigravity-pre-invocation.json": [
    "artifactDirectoryPath",
    "conversationId",
    "cwd",
    "hookEventName",
    "initialNumSteps",
    "invocationNum",
    "lastUserInput",
    "modelName",
    "transcriptPath",
    "workspacePaths",
  ],
  "antigravity-post-tool-use-run-command.json": [
    "artifactDirectoryPath",
    "conversationId",
    "cwd",
    "error",
    "hookEventName",
    "lastUserInput",
    "modelName",
    "stepIdx",
    "toolCall",
    "transcriptPath",
    "workspacePaths",
  ],
};

function without(payload: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(payload).filter(([key]) => !keys.includes(key)));
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(strings);
  return [];
}

describe("host payload fixtures", () => {
  it("every fixture is listed here, in the manifest and in the README, and nothing else is", () => {
    const files = fs
      .readdirSync(DIR)
      .filter((f) => f.endsWith(".json") && f !== "manifest.json")
      .sort();
    expect(files).toEqual(Object.keys(KEYS).sort());
    const named = Object.values(manifest).flatMap((host) => Object.values(host));
    expect([...new Set(named)].sort()).toEqual(files);
    const readme = fs.readFileSync(path.join(DIR, "README.md"), "utf8");
    for (const file of files) expect(readme, file).toContain(file);
    expect(readme).toMatch(/made-up/i);
    expect(readme).toMatch(/none was observed|no captured payload/i);
  });

  it("the manifest names real lifecycle events", () => {
    for (const events of Object.values(manifest)) {
      for (const event of Object.keys(events)) {
        expect(LIFECYCLE_EVENTS as readonly string[]).toContain(event);
      }
    }
  });

  it("holds only the documented keys, and only made-up values", () => {
    for (const [file, keys] of Object.entries(KEYS)) {
      const payload = read(file);
      expect(Object.keys(payload).sort(), file).toEqual(keys);
      for (const value of strings(payload)) {
        expect(value.length, `${file}: ${value}`).toBeLessThan(80);
        // Real folders, names and addresses would show here.
        expect(value, file).not.toMatch(/[A-Za-z]:[\\/]|\\|\/Users\/|\/home\/|@|\.\.|https?:/);
      }
    }
  });

  it("a Codex fixture parses to the same internal input as its neighbours' shape", () => {
    const start = codexHookInput("session-start", read("codex-session-start.json"), null);
    expect(start).toEqual({
      host: "codex",
      event: "session-start",
      session: { host: "codex", id: "demo-session-0001" },
      cwd: "/workspace/demo-project",
      source: "startup",
      permissionMode: "default",
    });
    const prompt = codexHookInput(
      "user-prompt-submit",
      read("codex-user-prompt-submit.json"),
      null,
    );
    expect(prompt).toMatchObject({
      event: "task-start",
      prompt: "deploy the demo service after the release",
    });
    const check = codexHookInput("pre-tool-check", read("codex-pre-tool-use-bash.json"), null);
    expect(check).toMatchObject({
      event: "tool-check",
      tool: "Bash",
      toolInput: { command: "echo demo" },
    });
    const result = codexHookInput("tool-result", read("codex-post-tool-use-bash.json"), null);
    expect(result).toMatchObject({
      event: "tool-result",
      tool: "Bash",
      toolResponse: "demo output",
    });
  });

  it("an Antigravity fixture parses to the same internal input", () => {
    const start = antigravityHookInput("session-start", read("antigravity-session-start.json"));
    expect(start).toEqual({
      host: "antigravity",
      event: "session-start",
      session: { host: "antigravity", id: "00000000-0000-4000-8000-000000000001" },
      cwd: "/workspace/demo-project",
    });
    expect(
      antigravityHookInput("pre-invocation", read("antigravity-pre-invocation.json")),
    ).toMatchObject({ event: "task-start", prompt: "deploy the demo service after the release" });
    const tool = antigravityHookInput(
      "post-tool-use",
      read("antigravity-post-tool-use-run-command.json"),
    );
    expect(tool).toMatchObject({
      event: "tool-result",
      tool: "Bash",
      toolInput: { command: "echo demo" },
      failed: false,
    });
  });

  it("ignores an unknown field", () => {
    const withExtra = { ...read("codex-user-prompt-submit.json"), unknownKey: { nested: 1 } };
    expect(codexHookInput("user-prompt-submit", withExtra, null)).toEqual(
      codexHookInput("user-prompt-submit", read("codex-user-prompt-submit.json"), null),
    );
    const agy = { ...read("antigravity-session-start.json"), unknownKey: [1, 2] };
    expect(antigravityHookInput("session-start", agy)).toEqual(
      antigravityHookInput("session-start", read("antigravity-session-start.json")),
    );
  });

  it("a missing folder gives null, not a throw", () => {
    const noCwd = without(read("codex-session-start.json"), "cwd");
    expect(codexHookInput("session-start", noCwd, null)).toBeNull();
    // Only a folder the caller names is a fallback.
    expect(codexHookInput("session-start", noCwd, "/workspace/other")?.cwd).toBe(
      "/workspace/other",
    );
    const agyNone = without(read("antigravity-session-start.json"), "cwd", "workspacePaths");
    expect(antigravityHookInput("session-start", agyNone)).toBeNull();
    for (const raw of ["", "not json", "[]", "42", null, undefined]) {
      expect(codexHookInput("session-start", raw, null)).toBeNull();
      expect(antigravityHookInput("session-start", raw)).toBeNull();
    }
  });

  it("Antigravity: a model call after the first of a turn adds no task, and cwd is the fallback", () => {
    const later = { ...read("antigravity-pre-invocation.json"), invocationNum: 3 };
    expect(antigravityHookInput("pre-invocation", later)).toBeNull();
    const onlyCwd = without(read("antigravity-session-start.json"), "workspacePaths");
    expect(antigravityHookInput("session-start", onlyCwd)?.cwd).toBe("/workspace/demo-project");
  });

  it("Antigravity: a tool error is a failure with its text", () => {
    const failed = {
      ...read("antigravity-post-tool-use-run-command.json"),
      error: "exit status 1",
    };
    expect(antigravityHookInput("post-tool-use", failed)).toMatchObject({
      failed: true,
      error: "exit status 1",
    });
  });
});
