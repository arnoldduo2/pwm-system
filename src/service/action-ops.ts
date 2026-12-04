/**
 * What is known about a command or tool call before it runs. The answer is a question for the
 * user at most: nothing here runs, allows or blocks anything by itself.
 */
import os from "node:os";
import { operands, readCommand, type Segment } from "../actions/command.js";
import { rankCommand, rankTool, segmentDanger } from "../actions/tiers.js";
import type { ActionCheck, RuleMatch } from "../domain/action.js";
import { asks, matchingRules, recordConstraintEvent } from "../memory/constraints.js";
import { isClean, scan } from "../safety/redact.js";
import { plain } from "../safety/text.js";
import { inline } from "../render/pack-text.js";
import type { BrainDb } from "../storage/db.js";
import { projectForPath } from "../storage/store.js";
import { adoptedSession, ownSessionId, type SessionWhere } from "./session-ops.js";

export interface ActionRequest extends SessionWhere {
  /** The host's name for the tool: Bash, PowerShell or a full MCP tool name. */
  readonly tool: string;
  readonly input: unknown;
}

export interface ActionOps {
  checkAction(request: ActionRequest): ActionCheck;
}

export interface ActionOpsContext {
  requireEnabled(): void;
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
  return {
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
