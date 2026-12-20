import crypto from "node:crypto";
import { z, ZodError } from "zod";
import { AlreadyMarkedError } from "../learning/feedback.js";
import type { DecisionResult, MarkResult, SignalResult } from "../domain/learning.js";
import { getItemRow } from "../learning/review.js";
import { getProposal } from "../learning/proposals.js";
import { linkWarning, type LinkChange } from "../memory/link-warnings.js";
import { PayloadRefusedError, plain } from "../safety/text.js";
import type { BrainService } from "../service/brain-service.js";
import { MARK_OUTCOMES, describeProposalOn } from "../service/learning-ops.js";
import type { BrainDb } from "../storage/db.js";
import {
  NotFoundError,
  StaleWriteError,
  getEntry,
  isForgotten,
  type OwnerCall,
} from "../storage/store.js";
import { labelledProposal, proposalSensitive } from "./queries/review.js";
import { BadRequest, Refused, Revoked, ShownMismatch } from "./types.js";
import type { ChangeReply, PreviewReply, Route } from "./types.js";
import {
  SENSITIVE_LABEL,
  maskedEntryRule,
  pairIsTerminalOnly,
  shownHash,
  viewOf,
} from "./visible.js";

/**
 * Every change the web UI can make: the owner actions the command line already has. Forgetting an
 * entry and deleting a session are not here, and nothing else can be named.
 */
export const CHANGE_ACTIONS = [
  "approve",
  "reject",
  "undo",
  "mark",
  "confirm",
  "contradict",
  "archive",
  "dispute",
  "settle",
  "reinstate",
  "close",
  "verify",
] as const;
export type ChangeAction = (typeof CHANGE_ACTIONS)[number];

type Register = (method: "GET" | "POST", pattern: string, route: Route) => void;

const Reason = z.string().max(600);
const Id = z.string().min(1).max(200);

const ARGS = {
  approve: z.strictObject({
    reason: Reason.optional(),
    confidence: z.number().int().min(1).max(5).optional(),
    entryId: Id.optional(),
    onConflict: z.enum(["supersede", "keep-both", "dispute"]).optional(),
    block: z.boolean().optional(),
  }),
  reject: z.strictObject({ reason: Reason.optional(), block: z.boolean().optional() }),
  undo: z.strictObject({}),
  mark: z.strictObject({
    kind: z.enum(["helpful", "harmful"]),
    severity: z.number().int().min(1).max(5).optional(),
    reason: Reason.optional(),
  }),
  confirm: z.strictObject({}),
  contradict: z.strictObject({}),
  archive: z.strictObject({ block: z.boolean().optional() }),
  dispute: z.strictObject({ other: Id }),
  settle: z.strictObject({ loser: Id }),
  reinstate: z.strictObject({}),
  close: z.strictObject({
    // What `ownerCloseItem` takes for an item a mark or a failed check raised, and no more.
    outcome: z.enum(MARK_OUTCOMES),
    reason: Reason.optional(),
  }),
  verify: z.strictObject({
    evidence: z.strictObject({
      kind: z.string().min(1).max(40),
      pointer: z.string().min(1).max(300),
    }),
  }),
} as const;

type Args<A extends ChangeAction> = z.output<(typeof ARGS)[A]>;

function parseArgs<A extends ChangeAction>(action: A, raw: unknown): Args<A> {
  const parsed = ARGS[action].safeParse(raw ?? {});
  if (!parsed.success) throw new BadRequest("bad args");
  return parsed.data as Args<A>;
}

/** What a preview works out: the confirm text, and the hash a change must carry to match it. */
interface Preview {
  readonly shown: string;
  /** The hash the owner's confirmation must carry; null when no confirmation can match. */
  readonly expected: string | null;
  readonly sensitive: boolean;
  readonly warning: string | null;
  /**
   * A sensitive proposal is decided blind, as at the terminal: no reveal exists for it, so the
   * hash over the blanked text is given though `sensitive` is true.
   */
  readonly blind?: boolean;
}

/**
 * The hash a confirmation must carry. An ordinary change: the hash of the shown text. A change
 * to a sensitive entry: the hash of the shown text, a line break and the hash of the entry's
 * words as the reveal route returned it, so a reveal alone authorises nothing and a hash made
 * for one confirm text fits no other. The page makes the second kind itself, with this formula:
 * `sha256(shown + "\n" + revealShownHash)`.
 */
export function boundHash(shown: string, revealed: string | null): string {
  return shownHash(revealed === null ? shown : `${shown}\n${shownHash(revealed)}`);
}

/**
 * The confirm text with the link warning in it, so the hash covers the warning too: one that
 * appears between the preview and the change is a mismatch, never a surprise.
 */
export function withWarning(shown: string, warning: string | null): string {
  if (warning === null) return shown;
  // The link-warning texts already begin with the word: one prefix, not two.
  return `${shown}\n\n${warning.startsWith("Warning:") ? warning : `Warning: ${warning}`}`;
}

/** The proposal's state, said in the confirm text so a decision made meanwhile changes the hash. */
function statusLine(db: BrainDb, id: number): string {
  const found = db.sqlite.prepare("SELECT status FROM proposal WHERE id = ?").get(id);
  if (found === undefined) throw new NotFoundError(`Proposal ${String(id)}`);
  return `\nStatus: ${String(found["status"])}.`;
}

const proposalNumber = (target: string): number => {
  if (!/^[1-9][0-9]{0,8}$/.test(target)) throw new BadRequest("bad target");
  return Number(target);
};

/** An entry id as the rest of the store holds it; anything else is a bad request. */
function entryTarget(value: string): string {
  if (!Id.safeParse(value).success) throw new BadRequest("bad target");
  return value;
}

/**
 * The confirm text of a proposal, and whether it is sensitive. A sensitive proposal's words,
 * triggers, reason and evidence are each the sensitive label here.
 */
function proposalPrompt(
  db: BrainDb,
  id: number,
  action: "approve" | "reject",
): { text: string; sensitive: boolean } {
  const view = getProposal(db, id);
  if (view === null) throw new NotFoundError(`Proposal ${String(id)}`);
  const sensitive = proposalSensitive(db, view);
  return {
    text: describeProposalOn(
      db,
      id,
      action,
      sensitive
        ? { view, proposal: labelledProposal, entry: maskedEntryRule }
        : { view, entry: maskedEntryRule },
    ),
    sensitive,
  };
}

/** The args that will be stored, said in the confirm text so they enter the hash. */
function said(args: Record<string, unknown>, ...keys: string[]): string {
  return saidWith(args, false, keys);
}

/** As `said`, for the actions whose service trims the reason as well as folding it. */
function saidTrimmed(args: Record<string, unknown>, ...keys: string[]): string {
  return saidWith(args, true, keys);
}

function saidWith(args: Record<string, unknown>, trim: boolean, keys: readonly string[]): string {
  const labels: Record<string, string> = {
    reason: "Reason",
    confidence: "Confidence",
    entryId: "Entry id",
  };
  return keys
    .filter((key) => args[key] !== undefined)
    .map((key) => {
      const value = args[key];
      // The service stores a reason in its plain form: show that form, so what the owner
      // confirmed is what is stored.
      const folded = key === "reason" && typeof value === "string" ? plain(value) : value;
      const shown = trim && typeof folded === "string" ? folded.trim() : folded;
      return `\n${labels[key] ?? key}: ${JSON.stringify(shown)}`;
    })
    .join("");
}

/** A single entry's text as the confirm shows it, or its label when sensitive. */
function entryText(
  db: BrainDb,
  id: string,
): { text: string; sensitive: boolean; revealed: string } {
  entryTarget(id);
  const entry = getEntry(db, id);
  if (entry === null || isForgotten(db, id, entry)) throw new NotFoundError(`Entry ${id}`);
  return entry.sensitive
    ? { text: SENSITIVE_LABEL, sensitive: true, revealed: entry.text }
    : { text: entry.text, sensitive: false, revealed: entry.text };
}

function single(db: BrainDb, sentence: string, entryId: string, warning: string | null): Preview {
  const entry = entryText(db, entryId);
  const shown = withWarning(`${sentence}\n\n${entry.text}`, warning);
  return {
    shown,
    // A sensitive entry: the hash binds what the reveal returned to this very confirm text, so a
    // reveal alone authorises nothing and a hash for one action fits no other.
    expected: boundHash(shown, entry.sensitive ? entry.revealed : null),
    sensitive: entry.sensitive,
    warning,
  };
}

function ordinary(preview: Omit<Preview, "expected">): Preview {
  const shown = withWarning(preview.shown, preview.warning);
  return { ...preview, shown, expected: shownHash(shown) };
}

/** Everything is read on `db`: the read-only handle for a preview, the write handle for a change. */
function preview(db: BrainDb, action: ChangeAction, target: string, rawArgs: unknown): Preview {
  switch (action) {
    case "approve":
    case "reject": {
      const args = parseArgs(action, rawArgs);
      const id = proposalNumber(target);
      const prompt = proposalPrompt(db, id, action);
      let shown = prompt.text + statusLine(db, id);
      const onConflict = "onConflict" in args ? args.onConflict : undefined;
      if (onConflict !== undefined) shown += `\nIf it conflicts: ${onConflict}.`;
      if (args.block === false) shown += "\nThe text is not added to the block list.";
      shown += said(args, "reason", "confidence", "entryId");
      const change: LinkChange | null =
        action === "approve"
          ? {
              action: "approve",
              proposalId: id,
              ...(onConflict === undefined ? {} : { onConflict }),
            }
          : null;
      return ordinary({
        shown,
        sensitive: prompt.sensitive,
        blind: prompt.sensitive,
        warning: change === null ? null : linkWarning(db, change),
      });
    }
    case "undo": {
      parseArgs(action, rawArgs);
      const id = proposalNumber(target);
      const prompt = proposalPrompt(db, id, "approve");
      const shown = `Undo the decision on proposal ${String(id)}.\n\n${prompt.text}${statusLine(db, id)}`;
      return ordinary({
        shown,
        sensitive: prompt.sensitive,
        blind: prompt.sensitive,
        warning: linkWarning(db, { action: "undo", proposalId: id }),
      });
    }
    case "verify": {
      const args = parseArgs(action, rawArgs);
      const id = proposalNumber(target);
      const prompt = proposalPrompt(db, id, "approve");
      const shown = `Record that you checked proposal ${String(id)} against ${args.evidence.kind}: ${args.evidence.pointer}\n\n${prompt.text}${statusLine(db, id)}`;
      return ordinary({
        shown,
        sensitive: prompt.sensitive,
        blind: prompt.sensitive,
        warning: null,
      });
    }
    case "mark": {
      const args = parseArgs(action, rawArgs);
      const severity = args.severity === undefined ? "" : `, severity ${String(args.severity)}`;
      return single(
        db,
        `Mark ${target} as ${args.kind}${severity}.${saidTrimmed(args, "reason")}`,
        target,
        null,
      );
    }
    case "confirm":
      parseArgs(action, rawArgs);
      return single(db, `Confirm ${target}: you restate it as still true.`, target, null);
    case "contradict":
      parseArgs(action, rawArgs);
      return single(db, `Contradict ${target}: you say it is no longer true.`, target, null);
    case "archive": {
      const args = parseArgs(action, rawArgs);
      const block =
        args.block === true ? " Its text is also blocked from being proposed again." : "";
      return single(
        db,
        `Archive ${target}. It leaves use; reinstating brings it back.${block}`,
        target,
        linkWarning(db, { action: "archive", entryId: entryTarget(target) }),
      );
    }
    case "reinstate":
      parseArgs(action, rawArgs);
      return single(
        db,
        `Reinstate ${target}: it comes back into use.`,
        target,
        linkWarning(db, { action: "reinstate", entryId: entryTarget(target) }),
      );
    case "dispute":
    case "settle": {
      const args = parseArgs(action, rawArgs);
      const other = "other" in args ? args.other : args.loser;
      const first = entryText(db, target);
      const second = entryText(db, other);
      const sentence =
        action === "dispute"
          ? `Record that ${target} and ${other} disagree. Both stay in use, marked as disputed.`
          : `Settle for ${target}: it replaces ${other}, which is kept as history.`;
      const either = pairIsTerminalOnly(first.sensitive, second.sensitive);
      const warning =
        action === "settle"
          ? linkWarning(db, { action: "settle", winner: target, loser: other })
          : null;
      const shown = withWarning(
        `${sentence}\n\n${target}: ${first.text}\n${other}: ${second.text}`,
        warning,
      );
      return {
        shown,
        // No reveal covers two entries, so a pair holding a sensitive one cannot be confirmed here.
        expected: either ? null : shownHash(shown),
        sensitive: either,
        warning,
      };
    }
    case "close": {
      const args = parseArgs(action, rawArgs);
      const id = proposalNumber(target);
      const item = getItemRow(db, id);
      if (item === null) throw new NotFoundError(`Review item ${String(id)}`);
      // The item's state is said, as a proposal's is: an item closed since the preview is a mismatch.
      const sentence = `Close review item ${String(id)} as ${args.outcome}.${saidTrimmed(args, "reason")}\nStatus: ${item.state}.`;
      if (item.entryId === null)
        return ordinary({ shown: sentence, sensitive: false, warning: null });
      return single(db, sentence, item.entryId, null);
    }
  }
}

const asText = (value: unknown): string => (typeof value === "string" ? value : "");

/** The args a GET preview carries in its query string, in the shapes POST takes them. */
const BOOLEAN_ARGS: readonly string[] = ["block"];
const NUMBER_ARGS: readonly string[] = ["severity", "confidence"];

function queryArgs(url: URL): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const [key, value] of url.searchParams) {
    if (["action", "target", "evidenceKind", "evidencePointer"].includes(key)) continue;
    // Only the keys that are not text are coerced: a reason typed as "true" stays a reason.
    if (BOOLEAN_ARGS.includes(key) && (value === "true" || value === "false")) {
      args[key] = value === "true";
    } else if (NUMBER_ARGS.includes(key) && /^[0-9]+$/.test(value)) {
      args[key] = Number(value);
    } else args[key] = value;
  }
  const kind = url.searchParams.get("evidenceKind");
  const pointer = url.searchParams.get("evidencePointer");
  if (kind !== null || pointer !== null) {
    args["evidence"] = { kind: kind ?? "", pointer: pointer ?? "" };
  }
  return args;
}

function actionOf(value: unknown): ChangeAction {
  const found = CHANGE_ACTIONS.find((a) => a === value);
  if (found === undefined) throw new BadRequest("unknown action");
  return found;
}

function same(a: string, b: string): boolean {
  const left = crypto.createHash("sha256").update(a).digest();
  const right = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(left, right);
}

/** The owner methods' own refusals, which say "no" with a plain Error. Nothing else is one. */
const KNOWN_REFUSALS: readonly RegExp[] = [
  /^Entry .+ is \w+\. Only an active entry can be archived\.$/,
  /^Entry .+ is \w+\. Only an archived or replaced one comes back\.$/,
  /^Review item \d+ waits on a proposal\./,
  /^An item a mark raised closes as one of:/,
  /^Entry .+ is \w+; only an active entry can be used here\.$/,
  /^An entry cannot be linked to itself\.$/,
  /belong to different projects\. Knowledge is never linked across projects\.$/,
  /^Entry .+ is .+; only an active entry can win\.$/,
  /^.+ is not a side of dispute \d+\.$/,
  /^Entry .+ is \w+, not (active|superseded)\.$/,
];

function isKnownRefusal(err: unknown): err is Error {
  if (err instanceof StaleWriteError || err instanceof AlreadyMarkedError) return true;
  if (err instanceof PayloadRefusedError) return true;
  return (
    err instanceof Error &&
    err.constructor === Error &&
    KNOWN_REFUSALS.some((known) => known.test(err.message))
  );
}

/** A known refusal becomes 422; bad input 400; anything else is rethrown and answered 500. */
function refusal(err: unknown): never {
  if (err instanceof ZodError) throw new BadRequest("bad args");
  if (isKnownRefusal(err)) throw new Refused(err.message);
  throw err;
}

/**
 * A refused result that came back as HTTP 200 always says why: an owner method's result with
 * `outcome: "refused"` and no note gets a plain one. Anything else is returned as it is.
 */
export function withRefusalNote<T extends object>(reply: T): T {
  const found = reply as { outcome?: unknown; note?: unknown; why?: unknown };
  if (found.outcome !== "refused") return reply;
  if (typeof found.note === "string" && found.note.trim() !== "") return reply;
  const why = typeof found.why === "string" && found.why !== "" ? ` (${found.why})` : "";
  return { ...reply, note: `The change was refused${why}.` };
}

export function registerChangeRoutes(add: Register): void {
  add("GET", "/api/changes/preview", ({ db, url }): PreviewReply => {
    const action = actionOf(url.searchParams.get("action"));
    const target = (url.searchParams.get("target") ?? "").trim();
    if (target === "") throw new BadRequest("no target");
    const result = preview(viewOf(db), action, target, queryArgs(url));
    return {
      shown: result.shown,
      shownHash: result.sensitive && result.blind !== true ? "" : (result.expected ?? ""),
      warning: result.warning,
      sensitive: result.sensitive,
    };
  });

  add("POST", "/api/changes", ({ service, body, authorised }): ChangeReply => {
    if (typeof body !== "object" || body === null) throw new BadRequest("no body");
    const input = body as Record<string, unknown>;
    const action = actionOf(input["action"]);
    const target = asText(input["target"]).trim();
    const given = asText(input["shownHash"]);
    if (target === "") throw new BadRequest("no target");
    const sent: unknown = input["args"];
    const rawArgs: unknown = sent === undefined ? {} : sent;
    if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs)) {
      throw new BadRequest("bad args");
    }
    // Shape first, so a malformed request is 400 before any write lock is taken.
    parseArgs(action, rawArgs);
    if (["approve", "reject", "undo", "verify", "close"].includes(action)) proposalNumber(target);
    else entryTarget(target);
    // The confirm text is recomputed again on the write handle, inside the write transaction.
    const call: OwnerCall = {
      via: "owner-ui",
      guard: (wdb) => {
        // Inside the write, beside the hash: a revoke since the request began is caught here.
        if (!authorised()) throw new Revoked();
        const current = preview(wdb, action, target, rawArgs);
        if (current.expected === null || given === "" || !same(given, current.expected)) {
          throw new ShownMismatch("shown text changed");
        }
        // The text matched, so the item was already closed when it was shown: closing it again
        // would change nothing, and the route does not call that success.
        if (action === "close") {
          const item = getItemRow(wdb, proposalNumber(target));
          if (item?.state === "closed") {
            throw new Refused(`Review item ${target} is already closed.`);
          }
        }
      },
    };
    try {
      return withRefusalNote(apply(service, action, target, rawArgs, call));
    } catch (err) {
      return refusal(err);
    }
  });
}

/** A decision's reply. The stored entry (its words, commands, examples) never leaves here. */
function decisionReply(done: DecisionResult): ChangeReply {
  switch (done.outcome) {
    case "approved":
      return {
        outcome: "approved",
        proposalId: done.proposalId,
        entryId: done.entry.id,
        revision: done.entry.revision,
        note: `Approved as ${done.entry.id}, revision ${String(done.entry.revision)}.`,
      };
    case "refused":
      return { outcome: "refused", why: done.why, note: done.note };
    default:
      return { outcome: done.outcome, proposalId: done.proposalId, note: done.note };
  }
}

function markReply(done: MarkResult): ChangeReply {
  if (done.outcome === "refused") return { outcome: "refused", why: done.why, note: done.note };
  return {
    outcome: done.outcome,
    feedbackId: done.feedbackId,
    reviewItemId: done.reviewItemId,
    standing: done.standing,
    note: done.note,
  };
}

function signalReply(done: SignalResult): ChangeReply {
  if (done.outcome === "refused") {
    return { outcome: "refused", note: done.note, confidence: done.confidence };
  }
  return { outcome: "recorded", confidence: done.confidence, note: done.note };
}

function apply(
  service: BrainService,
  action: ChangeAction,
  target: string,
  rawArgs: unknown,
  via: OwnerCall,
): ChangeReply {
  switch (action) {
    case "approve": {
      const args = parseArgs(action, rawArgs);
      return decisionReply(
        service.ownerDecide({ id: proposalNumber(target), action: "approve", ...args }, via),
      );
    }
    case "reject": {
      const args = parseArgs(action, rawArgs);
      return decisionReply(
        service.ownerDecide({ id: proposalNumber(target), action: "reject", ...args }, via),
      );
    }
    case "undo":
      return decisionReply(service.ownerUndo(proposalNumber(target), via));
    case "mark": {
      const args = parseArgs(action, rawArgs);
      return markReply(service.ownerMark({ entryId: target, ...args, sourceClass: "stated" }, via));
    }
    case "confirm":
      return signalReply(
        service.ownerSignal({ entryId: target, signal: "approved-at-review" }, via),
      );
    case "contradict":
      return signalReply(service.ownerSignal({ entryId: target, signal: "overridden" }, via));
    case "archive": {
      const args = parseArgs(action, rawArgs);
      const done = service.archiveEntry({ id: target, ...args }, via);
      return { entryId: done.entryId, closedItems: done.closedItems, blocked: done.blocked };
    }
    case "dispute":
      return {
        disputed: service.openDispute(
          { first: target, second: parseArgs(action, rawArgs).other },
          via,
        ).disputed,
      };
    case "settle": {
      const done = service.settleDispute(
        { winner: target, loser: parseArgs(action, rawArgs).loser },
        via,
      );
      return { winner: done.winner, replaced: done.replaced };
    }
    case "reinstate": {
      const done = service.reinstate({ id: target }, via);
      return {
        entryId: done.entryId,
        state: done.state,
        ...(done.note === undefined ? {} : { note: done.note }),
      };
    }
    case "close": {
      const args = parseArgs(action, rawArgs);
      service.ownerCloseItem({ id: proposalNumber(target), ...args }, via);
      return { closed: proposalNumber(target), outcome: args.outcome };
    }
    case "verify": {
      const done = service.ownerVerifyFinding(
        { proposalId: proposalNumber(target), evidence: parseArgs(action, rawArgs).evidence },
        via,
      );
      return { outcome: done.outcome, note: done.note };
    }
  }
}
