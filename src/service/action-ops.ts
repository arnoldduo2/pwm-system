/**
 * What is known about a command or tool call before it runs. The answer is a question for the
 * user at most: nothing here runs, allows or blocks anything by itself.
 */
import os from "node:os";
import { blamedSegment, classOf, failureKind, type FailureKind } from "../actions/failures.js";
import { operands, readCommand, type Segment } from "../actions/command.js";
import { rankTool, readRank } from "../actions/tiers.js";
import { DAY_MS, type PackLimits } from "../config/limits.js";
import { TUNING } from "../config/tuning.js";
import { proposedBy } from "../learning/proposals.js";
import { hasOpenFlag, openItem } from "../learning/review.js";
import type { ActionCheck, Handoff, Ranked, RuleMatch } from "../domain/action.js";
import type { Lane } from "../domain/pack.js";
import { advertisementOf } from "../install/hosts.js";
import { handoffNotice } from "../render/action-text.js";
import {
  getHandoff,
  handoffsToShow,
  listHandoffs,
  markSeen,
  asStored,
  requestHandoff,
  setHandoff,
} from "../sessions/handoff.js";
import { matchingRules, matchRules, recordConstraintEvent } from "../memory/constraints.js";
import { recordSignal, signalsSince } from "../memory/records.js";
import { isClean, scan } from "../safety/redact.js";
import { plain } from "../safety/text.js";
import { DATA_LABEL, END_LABEL, inline } from "../render/pack-text.js";
import { DAILY_CAP, registerSession } from "../sessions/ledger.js";
import { withTransaction, type BrainDb } from "../storage/db.js";
import { getEntry, NotFoundError, projectForPath } from "../storage/store.js";
import { adoptedSession, ownSessionId, type SessionWhere } from "./session-ops.js";

export interface ActionRequest extends SessionWhere {
  /** The host's name for the tool: Bash, PowerShell or a full MCP tool name. */
  readonly tool: string;
  readonly input: unknown;
}

export interface ToolReport extends SessionWhere {
  readonly tool: string;
  readonly command: string;
  readonly failed: boolean;
  readonly error?: string | undefined;
  readonly background: boolean;
  readonly interrupted: boolean;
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
  /** Hook: a shell command has run. Learns from a refusal; notes a rule that no longer holds. */
  reportToolResult(request: ToolReport): { context: string | null; raised?: Lane };
  /** Hook: what the project is told at session start. */
  startHandoffs(request: { cwd: string }): Handoff[];
  /** Hook: the waiting hand-off for a command just queued here, if there is one. */
  waitingHandoff(request: { cwd: string; command: string }): Handoff | null;
}

export interface ActionOpsContext {
  /** Put a tool the host ran on the trace bound to `db`. */
  traceRan(
    db: BrainDb,
    ran: SessionWhere & { tool: string; command?: string | undefined; ok: boolean },
  ): void;
  /** A failed command hands the bound trace's task up; the new lane, or null. */
  toolSurprise(db: BrainDb): Lane | null;
  /** So does a command rule whose entry the task had not retrieved. */
  ruleSurprise(db: BrainDb, entryIds: readonly string[]): Lane | null;
  readonly limits: PackLimits;
  requireEnabled(): void;
  read<T>(work: (db: BrainDb, storeDir: string) => T, whenMissing: () => T): T;
  write<T>(work: (db: BrainDb, storeDir: string) => T): T;
  /** Ordinary proposal intake: dedup, block list, daily cap. */
  propose(request: SessionWhere & { input: unknown }): unknown;
  /** Throws the one-line notice where Project Brain is not set up. */
  /** Throws the one-line notice where Project Brain is not set up. */
  storeFile(): unknown;
  /** Set up, but the configured store cannot be found. */
  storeGone(): boolean;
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

/** A failure's lesson as an ordinary proposal: fixed words, or the program and subcommand. */
function lesson(segment: Segment, kind: FailureKind, inProject: boolean): object | null {
  const known = classOf(segment, kind);
  const common = {
    kind: "new-entry",
    sourceClass: "observed",
    reason:
      kind === "permission"
        ? "A command was refused here for lack of rights."
        : "A command needed a person at a terminal here.",
  };
  const entry = (scope: string, text: string, commands: readonly string[], instead: string) => ({
    ...common,
    entry: {
      type: "constraint",
      scope,
      text,
      triggers: commands.slice(0, 8),
      stability: "drift",
      action: { action: "hand-off", commands, instead },
    },
  });
  if (known !== null) return entry("instance", known.text, known.commands, known.instead);
  const name = programWords(segment);
  if (name === null || !inProject) return null;
  const text =
    kind === "permission"
      ? `Running "${name}" fails here for lack of rights.`
      : `Running "${name}" needs a person at a terminal here.`;
  return entry("project", text, [name], "Give the user the exact command with request_handoff.");
}

/** The program and, when it is plainly a word of letters, its subcommand. Nothing else. */
function programWords(segment: Segment): string | null {
  const program = segment.words[0] ?? "";
  if (!/^[A-Za-z0-9_.+-]{1,29}$/.test(program) || !safe(program)) return null;
  const sub = operands(segment)[0] ?? "";
  return /^[a-z][a-z-]{0,24}$/i.test(sub) && safe(sub) ? `${program} ${sub}` : program;
}

const BLOCKED_ADVICE = [
  DATA_LABEL,
  "That command was blocked for lack of rights or because it needs a person. Do not retry variants of it. Compose the exact command the user has to run and call request_handoff; then continue with independent work, or park.",
  END_LABEL,
].join("\n");

const missing = (gone: boolean) => (gone ? { storeMissing: true as const } : {});

export function createActionOps(ctx: ActionOpsContext): ActionOps {
  /**
   * The project whose hand-offs a call may write or read: that of the folder the host runs in.
   * A folder the agent only names does not decide it.
   */
  const folder = (db: BrainDb, where: SessionWhere) => projectForPath(db, where.cwd)?.id ?? null;

  /** The host's session this report belongs to, registered if the host never said it began. */
  const sessionOf = (db: BrainDb, where: SessionWhere): string | null => {
    const host = where.hostSession;
    if (host === undefined) return null;
    const adopted = adoptedSession(db, where);
    if (adopted !== null) return adopted.id;
    return registerSession(db, { host: host.host, hostSessionId: host.id, cwd: where.cwd }).id;
  };

  /** A refusal ran into rules already approved: noted, and each counts as confirmed once. */
  function blocked(
    db: BrainDb,
    rules: readonly RuleMatch[],
    sessionId: string | null,
    projectId: string | null,
  ): void {
    for (const rule of rules) {
      recordConstraintEvent(db, { entryId: rule.ref, kind: "blocked", sessionId, projectId });
      const entry = getEntry(db, rule.ref);
      if (sessionId === null || entry === null || entry.stability === "bedrock") continue;
      // A session cannot confirm its own entry, and has a daily limit like any signal.
      const since = new Date(db.now().getTime() - DAY_MS).toISOString();
      if (proposedBy(db, entry.id, [sessionId])) continue;
      if (signalsSince(db, sessionId, since) >= DAILY_CAP.signal) continue;
      recordSignal(db, { entryId: entry.id, signal: "restated", sessionId, projectId });
    }
  }

  function onFailure(
    request: ToolReport,
    segments: readonly Segment[],
    trace: (db: BrainDb) => void,
  ): string | null {
    const kind = failureKind(segments, request.error ?? "");
    const segment = kind === null ? null : blamedSegment(segments, kind);
    if (kind === null || segment === null) return null;
    // A report after every failed command must never be what migrates a store: with an older
    // one, or none, only the advice is given.
    const seen: { lesson?: object | null } = {};
    ctx.readIfCurrent((db) => {
      trace(db);
      const cwd = ctx.sessionCwd(db, request);
      const project = projectForPath(db, cwd);
      const rules = matchingRules(db, project, [segment], db.now(), cwd).filter((r) => r.confirmed);
      if (rules.length > 0) blocked(db, rules, sessionOf(db, request), project?.id ?? null);
      seen.lesson = rules.length > 0 ? null : lesson(segment, kind, project !== null);
    });
    const input = seen.lesson ?? null;
    if (input !== null) ctx.propose({ ...request, input });
    return BLOCKED_ADVICE;
  }

  /** A command a rule hands to the user ran fine: the machine may have changed. */
  function onSuccess(
    request: ToolReport,
    segments: readonly Segment[],
    trace: (db: BrainDb) => void,
  ): void {
    ctx.readIfCurrent((db) => {
      trace(db);
      const cwd = ctx.sessionCwd(db, request);
      const project = projectForPath(db, cwd);
      const passed = matchingRules(db, project, segments, db.now(), cwd).filter(
        (r) => r.confirmed && r.action === "hand-off",
      );
      if (passed.length === 0) return;
      const sessionId = sessionOf(db, request);
      for (const rule of passed) {
        withTransaction(db, () => {
          const added = recordConstraintEvent(db, {
            entryId: rule.ref,
            kind: "passed",
            sessionId,
            projectId: project?.id ?? null,
          });
          if (added === "already" || hasOpenFlag(db, rule.ref, "constraint-passed")) return;
          openItem(db, {
            kind: "flag",
            reason: "constraint-passed",
            projectId: getEntry(db, rule.ref)?.projectId ?? null,
            entryId: rule.ref,
            raisedSessionId: sessionId,
          });
        });
      }
    });
  }

  return {
    reportToolResult(request: ToolReport): { context: string | null; raised?: Lane } {
      ctx.requireEnabled();
      // The tool goes on the task's trace over the connection the report opens anyway, and
      // before anything it teaches is written. Where none is opened, one is opened for this.
      const done = { traced: false };
      // Returned as it stands after the `finally`, which may still hand the task up.
      const answer: { context: string | null; raised?: Lane } = { context: null };
      const trace = (db: BrainDb): void => {
        if (done.traced) return;
        done.traced = true;
        ctx.traceRan(db, {
          ...request,
          ok: !request.failed && !request.interrupted,
        });
        // A command the user stopped is no surprise.
        if (request.failed && !request.interrupted && SHELLS[request.tool] !== undefined) {
          const raised = ctx.toolSurprise(db);
          if (raised !== null && TUNING.routeShown) answer.raised = raised;
        }
      };
      try {
        const shell = SHELLS[request.tool];
        if (shell === undefined || request.interrupted) return answer;
        const segments = readCommand(request.command, shell);
        if (segments.length === 0) return answer;
        if (request.failed) answer.context = onFailure(request, segments, trace);
        else if (!request.background) onSuccess(request, segments, trace);
        return answer;
      } finally {
        if (!done.traced) ctx.readIfCurrent(trace);
      }
    },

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
          const command = asStored(request.command);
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
      // Throws where nothing is set up: the host contract then has every event stay silent but
      // the one line at session start, so nothing is asked either. Where the configured store
      // has gone, a delete and what could not be read are still asked about (owner decision of
      // 2026-12-04); for anything else it throws the same way.
      const gone = ctx.storeGone();
      if (!gone) ctx.storeFile();
      const shell = SHELLS[request.tool];
      if (shell === undefined) {
        const ranked = rankTool(request.tool);
        if (gone && !ranked.dangers.includes("delete")) ctx.storeFile();
        const name = inline(request.tool);
        const subject = safe(name) ? name : "a tool";
        return { ...ranked, rules: [], storeRead: false, ...missing(gone), subject };
      }
      // The tier is decided from the text alone: nothing about the store changes it.
      let segments: readonly Segment[] = [];
      let ranked: Ranked = { tier: 2, dangers: [] };
      let risky: Segment | undefined;
      // A fault in reading or matching must end in a question, never in silence.
      let unchecked = false;
      try {
        segments = readCommand(commandOf(request.input), shell);
        const read = readRank(segments, { tempDir: os.tmpdir(), cwd: request.cwd });
        ranked = read.ranked;
        risky = read.risky ?? undefined;
      } catch {
        unchecked = true;
      }
      if (gone) {
        const notRead = unchecked || segments.some((s) => s.unread === true || s.opaque);
        if (!notRead && !ranked.dangers.includes("delete")) ctx.storeFile();
      }
      let rules: readonly RuleMatch[] = [];
      let storeRead = false;
      let ruled: Segment | undefined;
      let raised: Lane | null = null;
      // Told to the agent only while the advice line is on: otherwise the answer is as before.
      const handedUp = () => (raised === null || !TUNING.routeShown ? {} : { raised });
      try {
        if (segments.length > 0) {
          ctx.readIfCurrent((db) => {
            const cwd = ctx.sessionCwd(db, request);
            const project = projectForPath(db, cwd);
            let matched: ReturnType<typeof matchRules>;
            try {
              matched = matchRules(db, project, segments, db.now(), cwd);
            } catch {
              unchecked = true;
              return;
            }
            rules = matched.rules;
            storeRead = true;
            // Named only when nothing else made it ask.
            if (risky === undefined) ruled = matched.ruled;
            const sessionId = adoptedSession(db, request)?.id ?? ownSessionId(request);
            for (const rule of rules.filter((r) => r.confirmed)) {
              recordConstraintEvent(db, {
                entryId: rule.ref,
                kind: "surfaced",
                sessionId,
                // Where the host is, not a folder that was only named.
                projectId: projectForPath(db, request.cwd)?.id ?? null,
              });
            }
            // Recorded beside the check: it changes nothing in the answer.
            raised = ctx.ruleSurprise(
              db,
              rules.map((r) => r.ref),
            );
          });
        }
      } catch {
        // A locked or damaged store: what was read stands, and the tier needs no store.
      }
      const subject = risky ?? ruled ?? segments[0];
      try {
        if (!unchecked) {
          const named = subject === undefined ? "" : shown(subject);
          return { ...ranked, rules, storeRead, ...missing(gone), subject: named, ...handedUp() };
        }
      } catch {
        // As above: what cannot be put into words is still asked about.
      }
      return {
        tier: 2,
        dangers: ranked.dangers,
        rules,
        storeRead,
        ...missing(gone),
        subject: "(a command that could not be checked)",
        ...handedUp(),
      };
    },
  };
}
