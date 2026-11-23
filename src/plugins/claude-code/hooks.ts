import { isPiloted, readPilotList } from "../../config/pilot-list.js";
import { renderPack, renderSessionStart } from "../../render/pack-text.js";
import { estimateTokens } from "../../retrieval/tokens.js";
import type { BrainService } from "../../service/brain-service.js";
import {
  capabilitiesOf,
  type CapabilityAdvertisement,
  type HostAdapter,
  type LifecycleEvent,
} from "../contract/host-adapter.js";

export const CLAUDE_CODE_EVENTS = [
  "session-start",
  "user-prompt-submit",
  "post-tool-use",
  "pre-tool-use",
  "pre-compact",
  "stop",
  "session-end",
] as const;
export type ClaudeCodeEvent = (typeof CLAUDE_CODE_EVENTS)[number];

const HOST = "claude-code";
/** Tools whose first use in a task ends the task's "read at start" (pilot measurement). */
const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
/** Every this many prompts, the session's transcript is read and what it did is recorded. */
const OBSERVE_EVERY = 10;
/** How long session start may spend reading new or changed memory files; the rest waits. */
const MEMORY_REFRESH_MS = 300;

/** What this adapter provides today: every event by hook, except the two that are tools. */
export const CLAUDE_CODE_ADVERTISEMENT: CapabilityAdvertisement = {
  hostId: HOST,
  events: {
    "session-start": "hook",
    "task-start": "hook",
    "context-refresh": "hook",
    checkpoint: "tool",
    "artifact-written": "hook",
    "approval-prompt": "hook",
    "task-end": "hook",
    "session-close": "hook",
    command: "tool",
  },
};

/** Claude Code's own name for each hook event. */
export const CLAUDE_CODE_HOOK_NAMES: Readonly<Partial<Record<LifecycleEvent, string>>> = {
  "session-start": "SessionStart",
  "task-start": "UserPromptSubmit",
  "context-refresh": "SessionStart",
  "artifact-written": "PostToolUse",
  "approval-prompt": "PreToolUse",
  "task-end": "Stop",
  "session-close": "SessionEnd",
};

/** The channel every hook request comes through. */
const CHANNEL = { host: HOST, via: "hook" } as const;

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
export function createClaudeCodeAdapter(
  service: BrainService,
  fallbackCwd: string,
  options: { home?: string | undefined } = {},
): HostAdapter {
  return {
    hostId: HOST,
    advertisement: CLAUDE_CODE_ADVERTISEMENT,
    capabilities: capabilitiesOf(CLAUDE_CODE_ADVERTISEMENT),
    hookNames: CLAUDE_CODE_HOOK_NAMES,
    handle(event: string, rawInput: string): string {
      try {
        // Checked without opening the store: the kill switch leaves it completely alone.
        if (!service.enabled()) return "";
        const input = asRecord(rawInput.trim() === "" ? {} : JSON.parse(rawInput));
        const cwd = str(input, "cwd") ?? fallbackCwd;
        const hostSessionId = str(input, "session_id");
        // Where Claude Code keeps this session's transcript; read only by the session watcher.
        const transcript = str(input, "transcript_path");
        const hostSession =
          hostSessionId === undefined ? undefined : { host: HOST, id: hostSessionId };

        if (event === "session-start") {
          // Not set up (or the configured store is gone): one labelled line, and no session row.
          const status = service.status();
          if (status.store.notice !== null) return renderSessionStart(status);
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
          // Like git status: notice new and changed memory files, briefly (stage 5.3).
          quietly(() => service.refreshMemoryFiles({ cwd, budgetMs: MEMORY_REFRESH_MS }));
          return renderSessionStart(status, {
            sessionId: session?.id ?? null,
            compacted: str(input, "source") === "compact",
            others:
              session === null
                ? []
                : (quietly(() => service.liveSessions({ cwd, hostSession })) ?? []),
          });
        }

        // Every other event says nothing when there is no store: the one line at session start
        // is enough, not one per prompt.
        if (!service.isSetUp()) return "";

        if (event === "user-prompt-submit") {
          const prompt = str(input, "prompt");
          if (prompt === undefined) return "";
          const session = quietly(() =>
            hostSessionId === undefined
              ? null
              : service.touchSession({ host: HOST, hostSessionId, cwd, countPrompt: true }),
          );
          // Every few prompts, record what the session has done since, from its transcript.
          if (hostSessionId !== undefined && session !== null) {
            const prompts = session.promptsSinceRecord;
            if (prompts > 0 && prompts % OBSERVE_EVERY === 0) {
              quietly(() => service.observeSession({ host: HOST, hostSessionId, transcript }));
            }
          }
          const pack = service.getContext({ task: prompt, cwd, hostSession, channel: CHANNEL });
          const every = service.nudgeEvery();
          const count = session?.promptsSinceRecord ?? 0;
          const nudge =
            session !== null && every > 0 && count > 0 && count % every === 0
              ? [
                  `This session has gone ${String(count)} prompts without a saved record. At the next natural stopping point, call save_session_record (session: ${session.id}) with what was achieved, decided and left open.`,
                ]
              : [];
          // In a project being piloted, every prompt carries the end-of-task question, so the
          // owner's verdict is asked for whatever the task was (Phase 5, slice 5.2.2b).
          const pilot =
            session !== null && isPiloted(cwd, readPilotList(options.home))
              ? [
                  `Pilot: this project is being measured. When you have finished what the user asked, end your reply by asking them "Did that go well? Anything missing or wrong?". When they answer, record it with report_task_outcome (session: ${session.id}), in their words (leave missing empty when they reported nothing), and do not ask again for that task.`,
                ]
              : [];
          const withNudge = renderPack(pack, [...pilot, ...nudge]);
          // The reminder never pushes the injected text over the size limit.
          return estimateTokens(withNudge) <= pack.resolution.limits.maxTokens
            ? withNudge
            : renderPack(pack);
        }

        if (event === "post-tool-use") {
          // Quietly track a plan or similar document the session just wrote, and note, by name
          // and size, what the session read before its first edit of a task (the pilot's
          // "read at start"). Nothing is printed, and a failure here never reaches the session.
          const tool = str(input, "tool_name");
          const read =
            tool === "Read" ? str(asRecord(input["tool_input"]), "file_path") : undefined;
          const file = writtenFile(input);
          // Measured only in a project being piloted (`brain pilot start`).
          if (hostSessionId !== undefined && isPiloted(cwd, readPilotList(options.home))) {
            try {
              if (read !== undefined) {
                service.recordFileEvent({ host: HOST, hostSessionId, kind: "read", file: read });
              } else if (tool !== undefined && EDIT_TOOLS.has(tool)) {
                const edited =
                  str(asRecord(input["tool_input"]), "file_path") ??
                  str(asRecord(input["tool_input"]), "notebook_path");
                if (edited !== undefined) {
                  service.recordFileEvent({
                    host: HOST,
                    hostSessionId,
                    kind: "edit",
                    file: edited,
                  });
                }
              }
            } catch {
              // The measurement is a convenience; the artifact capture below still runs.
            }
          }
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

        if (event === "pre-compact") {
          // Before the conversation is compacted: record what the session did, from its transcript.
          if (hostSessionId !== undefined) {
            quietly(() => service.observeSession({ host: HOST, hostSessionId, transcript }));
          }
          return "";
        }

        if (event === "stop") {
          // The agent's reply to an ask ends in another Stop: never ask while one is in flight.
          if (input["stop_hook_active"] === true) return "";
          if (hostSessionId === undefined) return "";
          const ask = quietly(() =>
            service.captureAsk({ host: HOST, hostSessionId, cwd, transcript }),
          );
          return ask === null ? "" : JSON.stringify({ decision: "block", reason: ask.reason });
        }

        if (event === "session-end") {
          // Record what the session did, then mark it ended. Nothing can be asked of the agent now.
          if (hostSessionId !== undefined) {
            quietly(() => service.observeSession({ host: HOST, hostSessionId, transcript }));
            service.closeSession({ host: HOST, hostSessionId });
          }
          return "";
        }
        return "";
      } catch {
        return "";
      }
    },
  };
}
