/** The words around a tool call: what is asked, and what the agent is told. */
import { AUTO_MODES, NO_PROMPT_MODES } from "../config/host-trust.js";
import {
  ACTION_WORDS,
  asks,
  type ActionCheck,
  type Danger,
  type RuleMatch,
} from "../domain/action.js";
import { estimateTokens } from "../retrieval/tokens.js";
import { DATA_LABEL, END_LABEL, inline } from "./pack-text.js";

export interface Verdict {
  /** Never "allow": at most the user is asked, or the call is refused where no one can be. */
  readonly decision: "ask" | "deny" | null;
  readonly reason: string | null;
  readonly context: string | null;
}

const MAX_REASON_CHARS = 200;
const MAX_CONTEXT_TOKENS = 600;
const MAX_TEXT_CHARS = 300;
const MAX_INSTEAD_CHARS = 160;

const DANGER_WORDS: Readonly<Record<Danger, string>> = {
  delete: "delete things",
  publish: "publish or push",
  send: "send a message",
  pay: "spend money",
  "system-install": "change the system",
};

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

function why(check: ActionCheck): string {
  if (check.dangers.length > 0) {
    return `this may ${check.dangers.map((d) => DANGER_WORDS[d]).join(", ")}`;
  }
  if (check.tier === 2) return "this was not fully read";
  const rule = check.rules.find(asks);
  return rule === undefined ? "" : `constraint ${rule.ref} says ${ACTION_WORDS[rule.action]}`;
}

function ruleLine(rule: RuleMatch): string {
  const text = clip(inline(rule.text), MAX_TEXT_CHARS);
  const instead =
    rule.instead === null ? "" : ` Instead: ${clip(inline(rule.instead), MAX_INSTEAD_CHARS)}`;
  const review = rule.underReview === true ? " (under review)" : "";
  return rule.confirmed
    ? `- (${rule.ref}) ${ACTION_WORDS[rule.action]}${review}: ${text}${instead}`
    : `- (${rule.ref}) unconfirmed, seen to fail before: ${text}${instead}`;
}

/** The rules a command touches, as a labelled block. A rule that does not fit is still named. */
function rulesBlock(rules: readonly RuleMatch[]): string | null {
  if (rules.length === 0) return null;
  const head = [DATA_LABEL, "Constraints on this command:"];
  const lines: string[] = [];
  const left: string[] = [];
  const block = (extra: readonly string[]) => [...head, ...lines, ...extra, END_LABEL].join("\n");
  // Room kept for the line that names what did not fit.
  const naming = (refs: readonly string[]) =>
    refs.length === 0 ? [] : [`Also (read with get_entry): ${refs.join(", ")}`];
  const reserve = naming(rules.map((r) => r.ref));
  for (const rule of rules) {
    const line = ruleLine(rule);
    if (estimateTokens(block([line, ...reserve])) <= MAX_CONTEXT_TOKENS) lines.push(line);
    else left.push(rule.ref);
  }
  return block(naming(left));
}

export function verdictOf(check: ActionCheck, permissionMode: string | undefined): Verdict {
  const context = rulesBlock(check.rules);
  if (check.tier !== 2 && !check.rules.some(asks)) {
    return { decision: null, reason: null, context };
  }
  // The owner works unattended in these modes: no ask, the rules above still reach the agent.
  if (permissionMode !== undefined && AUTO_MODES.has(permissionMode)) {
    return { decision: null, reason: null, context };
  }
  const silent = permissionMode !== undefined && NO_PROMPT_MODES.has(permissionMode);
  // With the store missing nothing can be queued, so the hand-off is not pointed to.
  const refused =
    check.storeMissing === true
      ? "Project Brain: not run: no prompt in this mode and the store is missing. The owner can run it"
      : "Project Brain: not run, no prompt in this mode. Use request_handoff";
  const words = silent ? refused : `Project Brain: ${why(check)}`;
  return {
    decision: silent ? "deny" : "ask",
    reason: clip(`${words}: ${inline(check.subject)}`, MAX_REASON_CHARS),
    context,
  };
}

const NOTICE_CHARS = 300;

/** The one line the user is shown when a command is waiting for them. */
export function handoffNotice(h: { id: number; command: string }): string {
  const id = String(h.id);
  // What the user may copy and run is given exactly or not at all.
  let command = h.command;
  if (command.includes("\n")) command = "a command of several lines (see brain handoff)";
  else if (inline(command) !== command || command.length > NOTICE_CHARS) {
    command = "a command to copy exactly from brain handoff";
  }
  return `Hand-off ${id} waiting: ${command}. Run it, then: brain handoff done ${id}`;
}

/** What check_action tells an agent on a host without the pre-tool check. */
export function adviceOf(check: ActionCheck): { ask: boolean; advice: string } {
  const { decision, reason } = verdictOf(check, undefined);
  const unread = check.storeRead || check.subject === "" ? "" : " Stored rules were not read.";
  return decision === null
    ? { ask: false, advice: `Nothing known calls for a question. This is not permission.${unread}` }
    : { ask: true, advice: `Ask the user before doing this. ${reason ?? ""}${unread}` };
}
