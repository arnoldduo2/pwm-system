import { renderPack, renderSessionStart } from "../../render/pack-text.js";
import type { BrainService } from "../../service/brain-service.js";
import type { HostAdapter, HostCapabilities } from "../contract/host-adapter.js";

export const CLAUDE_CODE_EVENTS = [
  "session-start",
  "user-prompt-submit",
  "post-tool-use",
  "session-end",
] as const;
export type ClaudeCodeEvent = (typeof CLAUDE_CODE_EVENTS)[number];

/** What this adapter provides today. Session checkpoints arrive with Phase 2. */
const CAPABILITIES: HostCapabilities = {
  sessionStart: true,
  taskStartInjection: true,
  checkpoints: false,
  artifactCapture: true,
  commands: true,
};

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return typeof value === "object" && value !== null ? (value as Json) : {};
}

function str(record: Json, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The file a tool call wrote, for the tools that write plans and documents. */
function writtenFile(input: Json): string | undefined {
  const tool = str(input, "tool_name");
  const toolInput = asRecord(input["tool_input"]);
  const toolResponse = asRecord(input["tool_response"]);
  if (tool === "Write" || tool === "Edit") return str(toolInput, "file_path");
  if (tool === "ExitPlanMode")
    return str(toolInput, "planFilePath") ?? str(toolResponse, "filePath");
  return undefined;
}

/**
 * Claude Code hook adapter. Whatever goes wrong (bad input, missing store, kill switch),
 * it returns an empty string so the hook prints nothing and the session carries on.
 */
export function createClaudeCodeAdapter(service: BrainService, fallbackCwd: string): HostAdapter {
  return {
    hostId: "claude-code",
    capabilities: CAPABILITIES,
    handle(event: string, rawInput: string): string {
      try {
        // Checked without opening the store: the kill switch leaves it completely alone.
        if (!service.enabled()) return "";
        if (event === "session-start") return renderSessionStart(service.status());
        const input = asRecord(rawInput.trim() === "" ? {} : JSON.parse(rawInput));
        const cwd = str(input, "cwd") ?? fallbackCwd;
        if (event === "user-prompt-submit") {
          const prompt = str(input, "prompt");
          if (prompt === undefined) return "";
          return renderPack(service.getContext({ task: prompt, cwd }));
        }
        if (event === "post-tool-use") {
          // Quietly track a plan or similar document the session just wrote. Nothing is printed.
          const file = writtenFile(input);
          if (file !== undefined) {
            service.captureHostArtifact({ file, cwd, sessionId: str(input, "session_id") });
          }
          return "";
        }
        // session-end and unknown events: nothing to do yet.
        return "";
      } catch {
        return "";
      }
    },
  };
}
