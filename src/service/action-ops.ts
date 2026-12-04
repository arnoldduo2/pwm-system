/**
 * What is known about a command or tool call before it runs. The answer is a question for the
 * user at most: nothing here runs, allows or blocks anything by itself.
 */
import os from "node:os";
import { operands, readCommand, type Segment } from "../actions/command.js";
import { rankCommand, rankTool, segmentDanger } from "../actions/tiers.js";
import type { PackLimits } from "../config/limits.js";
import type { ActionCheck, Handoff, RuleMatch } from "../domain/action.js";
import { advertisementOf } from "../install/hosts.js";
import { handoffNotice } from "../render/action-text.js";
import {
  getHandoff,
  handoffsToShow,
  listHandoffs,
  markSeen,
  plainCommand,
  requestHandoff,
  setHandoff,
} from "../sessions/handoff.js";
import { asks, matchingRules, recordConstraintEvent } from "../memory/constraints.js";
import { isClean, scan } from "../safety/redact.js";
import { plain } from "../safety/text.js";
import { inline } from "../render/pack-text.js";
import type { BrainDb } from "../storage/db.js";
import { NotFoundError, projectForPath } from "../storage/store.js";
import { adoptedSession, ownSessionId, type SessionWhere } from "./session-ops.js";

export interface ActionRequest extends SessionWhere {
  /** The host's name for the tool: Bash, PowerShell or a full MCP tool name. */
  readonly tool: string;
  readonly input: unknown;
}

export interface HandoffAsk extends SessionWhere {
  readonly command: string;
  readonly reason: string;
  readonly entryId?: string | undefined;
}

export interface HandoffAnswer {
  readonly outcome: "queued" | "already" | "refused";
  readonly id?: number;
  readonly note: string;
}

export interface ActionOps {
  checkAction(request: ActionRequest): ActionCheck;
  requestHandoff(request: HandoffAsk): HandoffAnswer;
  /** The queue of the folder asked from. `everywhere` is for the owner at a terminal only. */
  listHandoffs(request: SessionWhere & { everywhere?: boolean }): Handoff[];
  /** An agent sets one of its own project's aside. */
  parkHandoff(request: SessionWhere & { id: number; note: string }): Handoff;
  /** The owner, at a terminal. */
  ownerSetHandoff(request: {
    id: number;
    state: "done" | "parked" | "cancelled";
    worked?: boolean;
    note?: string | undefined;
  }): Handoff;
  /** Hook: what the project is told at session start. */
  startHandoffs(request: { cwd: string }): Handoff[];
  /** Hook: the waiting hand-off for a command just queued here, if there is one. */
  waitingHandoff(request: { cwd: string; command: string }): Handoff | null;
}

export interface ActionOpsContext {
  readonly limits: PackLimits;
  requireEnabled(): void;
  read<T>(work: (db: BrainDb, storeDir: string) => T, whenMissing: () => T): T;
  write<T>(work: (db: BrainDb, storeDir: string) => T): T;
  /** Throws the one-line notice where Project Brain is not set up. */
  storeFile(): unknown;
  readIfCurrent(work: (db: BrainDb, storeDir: string) => void): void;
  sessionCwd(db: BrainDb, where: SessionWhere): string;
}

const SHELLS: Readonly<Record<string, "bash" | "powershell">> = {
  Bash: "bash",
  PowerShell: "powershell",
};

function commandOf(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const command = (input as Record<string, unknown>)["command"];
  return typeof command === "string" ? command : "";
}

const safe = (text: string): boolean => isClean(scan(plain(text)));

/** One part of a command as it may be shown. With anything secret-looking, only its first words. */
function shown(segment: Segment): string {
  if (segment.raw.trim() === "") return "(a part of the command that was not read)";
  const whole = inline(segment.raw);
  if (safe(whole)) return whole;
  const program = segment.words[0] ?? "";
  const named = inline([program, operands(segment)[0] ?? ""].join(" "));
  const words = safe(named) ? named : safe(program) ? inline(program) : "a command";
  return `${words} (arguments withheld)`;
}

export function createActionOps(ctx: ActionOpsContext): ActionOps {
  const folder = (db: BrainDb, where: SessionWhere) =>
    projectForPath(db, ctx.sessionCwd(db, where))?.id ?? null;

  return {
    requestHandoff(request: HandoffAsk): HandoffAnswer {
      ctx.requireEnabled();
      return ctx.write((db) => {
        const host = request.channel?.host ?? "unknown";
        const result = requestHandoff(db, {
          projectId: folder(db, request),
          sessionId: adoptedSession(db, request)?.id ?? ownSessionId(request),
          host,
          command: request.command,
          reason: request.reason,
          entryId: request.entryId?.trim() || null,
        });
        if (result.outcome === "refused") return result;
        const waiting = getHandoff(db, result.id);
        const shown = advertisementOf(host).events["tool-result"] === "hook";
        const say =
          waiting === null || shown
            ? "The user is shown it."
            : `Tell the user: ${handoffNotice(waiting)}`;
        return { ...result, note: `${say} Do other work or stop; only the user closes it.` };
      });
    },

    listHandoffs(request): Handoff[] {
      ctx.requireEnabled();
      return ctx.read(
        (db) =>
          listHandoffs(db, {
            ...(request.everywhere === true ? {} : { projectId: folder(db, request) }),
            states: ["open", "parked"],
          }),
        () => [],
      );
    },

    parkHandoff(request): Handoff {
      ctx.requireEnabled();
      return ctx.write((db) => {
        const found = getHandoff(db, request.id);
        // One of another project is answered as one that is not there.
        if (found === null || found.projectId !== folder(db, request)) {
          throw new NotFoundError(`Hand-off ${String(request.id)}`);
        }
        return setHandoff(db, request.id, "parked", { by: "agent", note: request.note });
      });
    },

    ownerSetHandoff(request): Handoff {
      ctx.requireEnabled();
      return ctx.write((db) =>
        setHandoff(db, request.id, request.state, {
          by: "owner",
          ...(request.worked === undefined ? {} : { worked: request.worked }),
          ...(request.note === undefined ? {} : { note: request.note }),
        }),
      );
    },

    startHandoffs(request): Handoff[] {
      ctx.requireEnabled();
      return ctx.read(
        (db) => {
          const project = projectForPath(db, request.cwd);
          if (project === null) return [];
          const shown = handoffsToShow(db, project.id, ctx.limits.maxHandoffs);
          markSeen(db, shown);
          return shown;
        },
        () => [],
      );
    },

    waitingHandoff(request): Handoff | null {
      ctx.requireEnabled();
      return ctx.read(
        (db) => {
          const command = plainCommand(request.command);
          const waiting = listHandoffs(db, {
            projectId: projectForPath(db, request.cwd)?.id ?? null,
            states: ["open", "parked"],
          });
          return waiting.find((h) => h.command === command) ?? null;
        },
        () => null,
      );
    },

    checkAction(request: ActionRequest): ActionCheck {
      ctx.requireEnabled();
      ctx.storeFile();
      const shell = SHELLS[request.tool];
      if (shell === undefined) {
        const ranked = rankTool(request.tool);
        const name = inline(request.tool);
        return { ...ranked, rules: [], storeRead: false, subject: safe(name) ? name : "a tool" };
      }
      // Decided from the text alone, before anything can fail.
      const segments = readCommand(commandOf(request.input), shell);
      const tempDir = os.tmpdir();
      const ranked = rankCommand(segments, { tempDir, cwd: request.cwd });
      const risky =
        segments.find((s) => segmentDanger(s, tempDir) !== null) ??
        segments.find((s) => s.unread === true);
      let rules: readonly RuleMatch[] = [];
      let storeRead = false;
      let ruled: Segment | undefined;
      try {
        if (segments.length > 0) {
          ctx.readIfCurrent((db) => {
            const cwd = ctx.sessionCwd(db, request);
            const project = projectForPath(db, cwd);
            rules = matchingRules(db, project, segments, db.now(), cwd);
            storeRead = true;
            if (risky === undefined && rules.some(asks)) {
              ruled = segments.find((s) =>
                matchingRules(db, project, [s], db.now(), cwd).some(asks),
              );
            }
            const sessionId = adoptedSession(db, request)?.id ?? ownSessionId(request);
            for (const rule of rules.filter((r) => r.confirmed)) {
              recordConstraintEvent(db, {
                entryId: rule.ref,
                kind: "surfaced",
                sessionId,
                projectId: project?.id ?? null,
              });
            }
          });
        }
      } catch {
        // A locked or damaged store: what was read stands, and the tier needs no store.
      }
      const subject = risky ?? ruled ?? segments[0];
      return { ...ranked, rules, storeRead, subject: subject === undefined ? "" : shown(subject) };
    },
  };
}
