import { TUNING } from "../config/tuning.js";
import type { Lane } from "../domain/pack.js";
import { renderClassCard, renderSubagentStart, routeLine } from "../render/pack-text.js";
import { route } from "../service/router.js";
import { DRAIN_MS, SESSION_END_DRAIN_MS } from "../config/limits.js";
import { provesOwnerWords } from "../config/host-trust.js";
import { isPiloted, readPilotList } from "../config/pilot-list.js";
import { handoffNotice, verdictOf } from "../render/action-text.js";
import { renderIndex, renderPack, renderSessionStart } from "../render/pack-text.js";
import { estimateTokens } from "../retrieval/tokens.js";
import type { BrainService } from "../service/brain-service.js";
import type { HookInput, HookResult } from "./contract/hook-input.js";

/** Tools whose first use in a task ends the task's "read at start" (pilot measurement). */
const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const isWriteTool = (tool: string): boolean => EDIT_TOOLS.has(tool) || tool === "ExitPlanMode";
/** Every this many prompts, the session's transcript is read and what it did is recorded. */
const OBSERVE_EVERY = 10;
/** How long session start may spend reading new or changed memory files; the rest waits. */
const MEMORY_REFRESH_MS = 300;

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function str(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** A check's or a report's context, with the line that says the task was handed up. */
const withAdvice = (context: string | null, raised: Lane | undefined): string | null =>
  raised === undefined
    ? context
    : [context, routeLine(raised, true)].filter((line) => line !== null).join("\n");

/** Project Brain's own tool that queues a command for the user. */
const isHandoffTool = (tool: string): boolean =>
  /^mcp__(plugin_project-brain_)?project-brain__request_handoff$/.test(tool);

/** The file a tool call wrote, for the tools that write plans and documents. */
function writtenFile(
  tool: string | undefined,
  toolInput: unknown,
  toolResponse: unknown,
): string | undefined {
  const input = asRecord(toolInput);
  const response = asRecord(toolResponse);
  if (tool === "Write" || tool === "Edit") return str(input, "file_path");
  if (tool === "ExitPlanMode") return str(input, "planFilePath") ?? str(response, "filePath");
  return undefined;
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

/**
 * The capture decision core, shared by every host adapter.
 *
 * Keyed off `input.event`/`input.session`, mirroring the Claude Code adapter exactly. Returns a
 * host-neutral `HookResult`; the adapter renders it into whatever the host expects.
 */
export function handleLifecycle(
  service: BrainService,
  input: HookInput,
  options: { home?: string } = {},
): HookResult {
  const {
    host,
    event,
    session,
    cwd,
    prompt,
    tool,
    toolInput,
    toolResponse,
    transcript,
    source,
    stopActive,
    agentType,
    permissionMode,
    lines,
    mark,
  } = input;
  const hostSessionId = session?.id;
  const hostSession = session === undefined ? undefined : { host, id: session.id };
  const channel = { host, via: "hook" } as const;
  const transcriptPayload = transcript ?? undefined;
  // A host with no transcript file reports its context itself (OpenCode).
  const reported =
    lines === undefined
      ? undefined
      : { lines, mark: mark ?? undefined, ...(source === "fork" ? { fork: true } : {}) };

  if (event === "session-start") {
    // Not set up (or the configured store is gone): one labelled line, and no session row.
    const status = service.status();
    if (status.store.notice !== null) return { kind: "text", text: renderSessionStart(status) };
    const sessionInfo = quietly(() =>
      hostSessionId === undefined
        ? null
        : service.openSession({
            host,
            hostSessionId,
            cwd,
            transcriptPointer: transcriptPayload,
            source: source ?? undefined,
          }),
    );
    // Facts that have faded out are checked once more and archived.
    quietly(() => service.sweepAging());
    // Shell commands the allowlisted shells noted since last time, if the owner turned that on.
    quietly(() => service.ingestShell());
    // Like git status: notice new and changed memory files, briefly.
    quietly(() => service.refreshMemoryFiles({ cwd, budgetMs: MEMORY_REFRESH_MS }));
    // The index is a convenience: failing to build it never holds up the session.
    const index = quietly(() => renderIndex(service.getIndex({ cwd }))) ?? [];
    const missing = quietly(() => service.missingFolders({ cwd })) ?? [];
    const card = quietly(() => service.classCard({ cwd })) ?? null;
    // One line, once per session, only when a weekly review is due and something waits.
    const weekly =
      hostSessionId === undefined || sessionInfo === null
        ? null
        : quietly(() => service.weeklyNudge({ host, hostSessionId }));
    return {
      kind: "text",
      text: renderSessionStart(status, {
        index,
        card: card === null ? [] : renderClassCard(card),
        missing,
        sessionId: sessionInfo?.id ?? null,
        handoffs: quietly(() => service.startHandoffs({ cwd })) ?? [],
        compacted: source === "compact",
        weekly: weekly ?? null,
        others:
          sessionInfo === null
            ? []
            : (quietly(() => service.liveSessions({ cwd, hostSession })) ?? []),
      }),
    };
  }

  // Every other event says nothing when there is no store: the one line at session start
  // is enough, not one per prompt. The check before a tool still runs where the configured
  // store has gone, as a delete is asked about there.
  if (!service.isSetUp() && !(event === "tool-check" && service.storeGone())) {
    return { kind: "none" };
  }

  if (event === "subagent-start") {
    // A sub-agent starts with the project's card, and is told to ask for the rest.
    const found = quietly(() => service.classCard({ cwd })) ?? null;
    if (found === null) return { kind: "none" };
    return { kind: "tool", event: "SubagentStart", context: renderSubagentStart(found) };
  }

  if (event === "task-start") {
    if (prompt === undefined) return { kind: "none" };
    const sessionInfo = quietly(() =>
      hostSessionId === undefined
        ? null
        : service.touchSession({ host, hostSessionId, cwd, countPrompt: true }),
    );
    // Every few prompts, record what the session has done since, from its transcript.
    if (hostSessionId !== undefined && sessionInfo !== null) {
      const prompts = sessionInfo.promptsSinceRecord;
      if (prompts > 0 && prompts % OBSERVE_EVERY === 0) {
        quietly(() =>
          service.observeSession({ host, hostSessionId, transcript: transcriptPayload }),
        );
      }
    }
    const pack = service.getContext({ task: prompt, cwd, hostSession, channel, newTask: true });
    const every = service.nudgeEvery();
    const count = sessionInfo?.promptsSinceRecord ?? 0;
    const nudge =
      sessionInfo !== null && every > 0 && count > 0 && count % every === 0
        ? [
            `This session has gone ${String(count)} prompts without a saved record. At the next natural stopping point, call save_session_record (session: ${sessionInfo.id}) with what was achieved, decided and left open.`,
          ]
        : [];
    // In a project being piloted, every prompt carries the end-of-task question, on a host
    // that can show the answer is the user's own.
    const pilot =
      sessionInfo !== null && provesOwnerWords(host) && isPiloted(cwd, readPilotList(options.home))
        ? [
            `Pilot: this project is being measured. When you have finished what the user asked, end your reply by asking them "Did that go well? Anything missing or wrong?". When they answer, record it with report_task_outcome (session: ${sessionInfo.id}), in their words (leave missing empty when they reported nothing), and do not ask again for that task.`,
          ]
        : [];
    // Neither the reminder nor the advice pushes the injected text over the size limit.
    const fits = (text: string) => estimateTokens(text) <= pack.resolution.limits.maxTokens;
    const extras = fits(renderPack(pack, [...pilot, ...nudge])) ? [...pilot, ...nudge] : [];
    const text = renderPack(pack, extras);
    if (!TUNING.routeShown) return { kind: "text", text };
    const advised = renderPack(pack, [...extras, routeLine(route(pack).lane)]);
    return { kind: "text", text: fits(advised) ? advised : text };
  }

  if (event === "artifact-written") {
    // Quietly track a plan or similar document the session just wrote, and note, by name
    // and size, what the session read before its first edit of a task (the pilot's
    // "read at start"). Nothing is printed, and a failure here never reaches the session.
    const read = tool === "Read" ? str(asRecord(toolInput), "file_path") : undefined;
    const file = writtenFile(tool, toolInput, toolResponse);
    // Measured only in a project being piloted (`brain pilot start`).
    if (hostSessionId !== undefined && isPiloted(cwd, readPilotList(options.home))) {
      try {
        if (read !== undefined) {
          service.recordFileEvent({ host, hostSessionId, kind: "read", file: read });
        } else if (tool !== undefined && EDIT_TOOLS.has(tool)) {
          const edited =
            str(asRecord(toolInput), "file_path") ?? str(asRecord(toolInput), "notebook_path");
          if (edited !== undefined) {
            service.recordFileEvent({ host, hostSessionId, kind: "edit", file: edited });
          }
        }
      } catch {
        // The measurement is a convenience; the artifact capture below still runs.
      }
    }
    // Reads are measured above; the trace holds only the tools that write.
    if (hostSessionId !== undefined && tool !== undefined && isWriteTool(tool)) {
      quietly(() => {
        service.traceTool({ host, hostSessionId, cwd, tool, ok: true });
      });
    }
    if (file !== undefined) {
      const writer = host === "claude-code" ? {} : { host };
      service.captureHostArtifact({
        file,
        cwd,
        sessionId: hostSessionId,
        hostSession,
        ...writer,
      });
    }
    return { kind: "none" };
  }

  if (event === "approval-prompt") {
    // Chat approval. On any doubt it prints nothing: no ticket is written and the tool then refuses.
    if (tool === undefined || hostSessionId === undefined) return { kind: "none" };
    const verdict = service.prepareChatDecision({
      host,
      hostSessionId,
      cwd,
      toolName: tool,
      toolInput,
      permissionMode: permissionMode ?? undefined,
      agentType: agentType ?? undefined,
    });
    if (verdict === null) return { kind: "none" };
    return { kind: "permission", decision: verdict.decision, reason: verdict.reason };
  }

  if (event === "tool-check") {
    // The tier is decided before the store is read: a locked store cannot drop an ask.
    if (tool === undefined) return { kind: "none" };
    const check = service.checkAction({ tool, input: toolInput, cwd, hostSession, channel });
    const verdict = verdictOf(check, permissionMode ?? undefined);
    const { decision, reason } = verdict;
    const context = withAdvice(verdict.context, check.raised);
    if (decision === null && context === null) return { kind: "none" };
    return {
      kind: "tool",
      event: "PreToolUse",
      ...(decision === null ? {} : { decision, reason: reason ?? "" }),
      ...(context === null ? {} : { context }),
    };
  }

  if (event === "tool-result") {
    const command = str(asRecord(toolInput), "command");
    if (tool === undefined || command === undefined) return { kind: "none" };
    // A hand-off's command is for the user to run: only that the tool was called is traced.
    if (isHandoffTool(tool) && hostSessionId !== undefined) {
      quietly(() => {
        service.traceTool({ host, hostSessionId, cwd, tool, ok: input.failed !== true });
      });
    }
    if (!isHandoffTool(tool)) {
      // A shell command has run: learn from a refusal, notice a rule that no longer holds.
      const response = asRecord(toolResponse);
      const report = quietly(() =>
        service.reportToolResult({
          tool,
          command,
          cwd,
          hostSession,
          channel,
          failed: input.failed === true,
          error: input.error ?? undefined,
          background:
            asRecord(toolInput)["run_in_background"] === true ||
            str(response, "backgroundTaskId") !== undefined,
          interrupted: input.interrupted === true || response["interrupted"] === true,
        }),
      );
      const context = withAdvice(report?.context ?? null, report?.raised);
      if (context === null) return { kind: "none" };
      return { kind: "tool", event: "PostToolUseFailure", context };
    }
    // A command was just queued for the user: say so to them, in fixed words.
    const waiting = quietly(() => service.waitingHandoff({ cwd, command }));
    return waiting === null
      ? { kind: "none" }
      : { kind: "tool", event: "PostToolUse", notice: handoffNotice(waiting) };
  }

  if (event === "context-refresh") {
    // Before the conversation is compacted: record what the session did, from its transcript.
    if (hostSessionId !== undefined) {
      quietly(() =>
        service.observeSession({
          host,
          hostSessionId,
          transcript: transcriptPayload,
          drainMs: DRAIN_MS,
          ...reported,
        }),
      );
    }
    return { kind: "none" };
  }

  if (event === "task-end") {
    if (hostSessionId === undefined) return { kind: "none" };
    // A host that reports lines gives no usable signal at session close, so its work is
    // recorded at the end of each task.
    if (reported !== undefined) {
      quietly(() => service.observeSession({ host, hostSessionId, ...reported }));
    }
    // Shell commands noted so far, so the ask can say what was run.
    quietly(() => service.ingestShell());
    // The agent's reply to an ask ends in another Stop: never ask while one is in flight, only
    // move past the reply.
    const ask = quietly(() =>
      service.captureAsk({
        host,
        hostSessionId,
        cwd,
        transcript: transcriptPayload,
        ...reported,
        ...(stopActive === true ? { spendOnly: true } : {}),
      }),
    );
    return ask === null ? { kind: "none" } : { kind: "ask", text: ask.reason };
  }

  if (event === "session-close") {
    // Mark the session ended first: the host gives this hook very little time. Then record what
    // the session did. Nothing can be asked of the agent now.
    if (hostSessionId !== undefined) {
      quietly(() => {
        service.closeSession({ host, hostSessionId });
      });
      quietly(() =>
        service.observeSession({
          host,
          hostSessionId,
          transcript: transcriptPayload,
          drainMs: SESSION_END_DRAIN_MS,
        }),
      );
    }
    return { kind: "none" };
  }

  return { kind: "none" };
}

export type { HookResult };
