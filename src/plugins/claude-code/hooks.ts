import { renderPack, renderSessionStart } from "../../render/pack-text.js";
import { estimateTokens } from "../../retrieval/tokens.js";
import type { BrainService } from "../../service/brain-service.js";
import type { HostAdapter, HostCapabilities } from "../contract/host-adapter.js";

export const CLAUDE_CODE_EVENTS = [
  "session-start",
  "user-prompt-submit",
  "post-tool-use",
  "pre-tool-use",
  "session-end",
] as const;
export type ClaudeCodeEvent = (typeof CLAUDE_CODE_EVENTS)[number];

const HOST = "claude-code";

/** What this adapter provides today. */
const CAPABILITIES: HostCapabilities = {
  sessionStart: true,
  taskStartInjection: true,
  checkpoints: true,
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

/**
 * Session bookkeeping is a convenience. If it fails (a locked store, a bad value from the host),
 * the knowledge a hook is there to deliver must still be delivered.
 */
function quietly<T>(work: () => T): T | null {
  try {
    return work();
  } catch {
    return null;
  }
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
 *
 * The session id and folder come from the host's own hook input, so they are trusted in a way
 * that an id or folder typed by the agent is not.
 */
export function createClaudeCodeAdapter(service: BrainService, fallbackCwd: string): HostAdapter {
  return {
    hostId: HOST,
    capabilities: CAPABILITIES,
    handle(event: string, rawInput: string): string {
      try {
        // Checked without opening the store: the kill switch leaves it completely alone.
        if (!service.enabled()) return "";
        const input = asRecord(rawInput.trim() === "" ? {} : JSON.parse(rawInput));
        const cwd = str(input, "cwd") ?? fallbackCwd;
        const hostSessionId = str(input, "session_id");
        const hostSession =
          hostSessionId === undefined ? undefined : { host: HOST, id: hostSessionId };

        if (event === "session-start") {
          const session = quietly(() =>
            hostSessionId === undefined
              ? null
              : service.openSession({
                  host: HOST,
                  hostSessionId,
                  cwd,
                  transcriptPointer: str(input, "transcript_path"),
                }),
          );
          return renderSessionStart(service.status(), {
            sessionId: session?.id ?? null,
            compacted: str(input, "source") === "compact",
            others:
              session === null
                ? []
                : (quietly(() => service.liveSessions({ cwd, hostSession })) ?? []),
          });
        }

        if (event === "user-prompt-submit") {
          const prompt = str(input, "prompt");
          if (prompt === undefined) return "";
          const session = quietly(() =>
            hostSessionId === undefined
              ? null
              : service.touchSession({ host: HOST, hostSessionId, cwd, countPrompt: true }),
          );
          const pack = service.getContext({ task: prompt, cwd, hostSession });
          const every = service.nudgeEvery();
          const count = session?.promptsSinceRecord ?? 0;
          const nudge =
            session !== null && every > 0 && count > 0 && count % every === 0
              ? [
                  `This session has gone ${String(count)} prompts without a saved record. At the next natural stopping point, call save_session_record (session: ${session.id}) with what was achieved, decided and left open.`,
                ]
              : [];
          const withNudge = renderPack(pack, nudge);
          // The reminder never pushes the injected text over the size limit.
          return estimateTokens(withNudge) <= pack.resolution.limits.maxTokens
            ? withNudge
            : renderPack(pack);
        }

        if (event === "post-tool-use") {
          // Quietly track a plan or similar document the session just wrote. Nothing is printed.
          const file = writtenFile(input);
          if (file !== undefined) {
            service.captureHostArtifact({ file, cwd, sessionId: hostSessionId });
          }
          return "";
        }

        if (event === "pre-tool-use") {
          // Chat approval. The host's own prompt is the approval, so this hook only says what
          // is being decided and records that it was shown. On any doubt it prints nothing:
          // no ticket is written and the tool then refuses.
          const tool = str(input, "tool_name");
          if (tool === undefined || hostSessionId === undefined) return "";
          const verdict = service.prepareChatDecision({
            host: HOST,
            hostSessionId,
            cwd,
            toolName: tool,
            toolInput: input["tool_input"],
            permissionMode: str(input, "permission_mode"),
            agentType: str(input, "agent_type"),
          });
          if (verdict === null) return "";
          return JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: verdict.decision,
              permissionDecisionReason: verdict.reason,
            },
          });
        }

        if (event === "session-end") {
          // One small write. Nothing can be asked of the agent once a session has ended.
          if (hostSessionId !== undefined) service.closeSession({ host: HOST, hostSessionId });
          return "";
        }
        return "";
      } catch {
        return "";
      }
    },
  };
}
