import * as z from "zod/v4";
import { isClean, mergeReports, scan, type RedactionReport } from "../safety/redact.js";
import { PayloadRefusedError, plain } from "../safety/text.js";

export { PayloadRefusedError, plain };

/**
 * What a session may write about itself. Everything here is working memory: small, structured
 * and checked. A payload that is too long, looks like a pasted transcript or contains
 * secret-like text is refused outright. Nothing is trimmed to fit, because a silently shortened
 * record would look complete when it is not.
 */

export const CHECKPOINT_KINDS = ["start", "progress", "blocker", "completion", "handoff"] as const;
export type CheckpointKind = (typeof CHECKPOINT_KINDS)[number];

export const RECORD_TRIGGERS = ["compaction", "stopping-point", "manual"] as const;
export type RecordTrigger = (typeof RECORD_TRIGGERS)[number];

export const RECORD_STATUSES = ["in-progress", "completed", "blocked", "abandoned"] as const;
export type RecordStatus = (typeof RECORD_STATUSES)[number];

/** The owner's verdict at the end of a task (Phase 5 pilot). */
export const TASK_OUTCOMES = ["done-from-pack", "needed-extra-reading", "misled"] as const;
export type TaskOutcomeKind = (typeof TASK_OUTCOMES)[number];

export const LIMITS = {
  summary: 400,
  area: 120,
  title: 120,
  span: 80,
  item: 300,
  shortItem: 160,
  itemsPerList: 12,
  options: 6,
  references: 20,
  topic: 120,
  asked: 300,
  pointer: 300,
} as const;

const ASKER_LINE = /^\s*(?:user|human)\s*[:>]/i;
const ANSWERER_LINE = /^\s*(?:assistant|ai|claude|agent)\s*[:>]/i;

/**
 * True for text that is a conversation pasted in, not a summary of one: turns from both sides,
 * or the raw message format hosts write to their transcript files.
 */
export function looksLikeTranscript(text: string): boolean {
  const lines = text.split(/\r?\n/);
  if (lines.some((l) => ASKER_LINE.test(l)) && lines.some((l) => ANSWERER_LINE.test(l))) {
    return true;
  }
  if (/"role"\s*:\s*"(?:user|assistant|system|tool)"/.test(text)) return true;
  if (/"type"\s*:\s*"(?:tool_use|tool_result|message)"/.test(text)) return true;
  return false;
}

export function line(max: number, what: string) {
  return z
    .string()
    .trim()
    .min(1, `${what} is empty`)
    .max(max, `${what} is longer than ${String(max)} characters; summarise it`)
    .refine((v) => !/[\r\n]/.test(v), `${what} must be one line with no line breaks`);
}

export function list<T extends z.ZodType>(item: T, what: string) {
  return z
    .array(item)
    .max(LIMITS.itemsPerList, `${what} has more than ${String(LIMITS.itemsPerList)} items`)
    .default([]);
}

const Id = z.string().trim().min(1).max(80);

export const CheckpointInput = z.object({
  kind: z.enum(CHECKPOINT_KINDS),
  area: z.string().trim().max(LIMITS.area).default(""),
  summary: line(LIMITS.summary, "The summary"),
});
export type CheckpointInput = z.input<typeof CheckpointInput>;

export const SessionRecordInput = z.object({
  trigger: z.enum(RECORD_TRIGGERS).default("manual"),
  status: z.enum(RECORD_STATUSES).default("in-progress"),
  title: line(LIMITS.title, "The title"),
  /** Which phases or stages the stretch covered, for example "P0 to P1". */
  span: z.string().trim().max(LIMITS.span).default(""),
  achieved: list(line(LIMITS.item, "An achieved item"), "achieved"),
  decisions: list(
    z.object({
      decision: line(LIMITS.item, "A decision"),
      why: z.string().trim().max(LIMITS.item).default(""),
    }),
    "decisions",
  ),
  questions: list(
    z.object({
      question: line(LIMITS.item, "A question"),
      answer: line(LIMITS.item, "An answer"),
    }),
    "questions",
  ),
  choices: list(
    z.object({
      question: line(LIMITS.item, "A choice question"),
      options: z.array(line(LIMITS.shortItem, "An option")).max(LIMITS.options).default([]),
      chosen: line(LIMITS.shortItem, "The chosen option"),
    }),
    "choices",
  ),
  openItems: list(line(LIMITS.item, "An open item"), "openItems"),
  /** Ids of tracked plans and documents this stretch produced or used. */
  artifacts: z.array(Id).max(LIMITS.references).default([]),
  /** Ids of knowledge entries this stretch relied on or touched. */
  entries: z.array(Id).max(LIMITS.references).default([]),
});
export type SessionRecordInput = z.input<typeof SessionRecordInput>;
export type ParsedSessionRecord = z.output<typeof SessionRecordInput>;

export const ActivityNoteInput = z.object({
  topic: line(LIMITS.topic, "The topic"),
  asked: line(LIMITS.asked, "What was asked"),
  /** Where the result lives: a file path, a URL, or a tracked document id. */
  resultPointer: z.string().trim().max(LIMITS.pointer).default(""),
});
export type ActivityNoteInput = z.input<typeof ActivityNoteInput>;

const MAX_DEPTH = 6;
const MAX_NODES = 2000;

/** A copy of the payload with every string in its plain form. Oversized payloads are refused. */
function plainCopy(value: unknown, budget: { nodes: number }, depth = 0): unknown {
  budget.nodes += 1;
  if (budget.nodes > MAX_NODES || depth > MAX_DEPTH) {
    throw new PayloadRefusedError("it is far larger than a summary should be.");
  }
  if (typeof value === "string") {
    if (value.length > 20_000) throw new PayloadRefusedError("a field is far too long.");
    return plain(value);
  }
  if (Array.isArray(value)) return value.map((v) => plainCopy(v, budget, depth + 1));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, plainCopy(v, budget, depth + 1)]),
    );
  }
  return value;
}

function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (typeof value === "object" && value !== null) {
    for (const v of Object.values(value)) strings(v, out);
  }
  return out;
}

export type Examined<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly why: "invalid" | "secret" | "transcript";
      readonly reason: string;
      /** Counts of what looked secret, when that is why. Never the values. */
      readonly report: RedactionReport | null;
    };

/**
 * Parse a payload with `schema` and check every text in it. Says why a payload is unacceptable
 * instead of throwing, for callers that report a refusal as an outcome.
 */
export function examine<S extends z.ZodType>(schema: S, payload: unknown): Examined<z.output<S>> {
  let copy: unknown;
  try {
    copy = plainCopy(payload, { nodes: 0 });
  } catch (err) {
    const reason = err instanceof Error ? err.message.replace(/^Not saved: /, "") : "invalid.";
    return { ok: false, why: "invalid", reason, report: null };
  }
  const result = schema.safeParse(copy);
  if (!result.success) {
    const first = result.error.issues[0];
    const where = first?.path.join(".") ?? "";
    return {
      ok: false,
      why: "invalid",
      reason: `${where === "" ? "" : `${where}: `}${first?.message ?? "invalid"}.`,
      report: null,
    };
  }
  const texts = strings(result.data);
  const report = texts.map(scan).reduce(mergeReports, { total: 0, counts: {}, uncertain: 0 });
  if (!isClean(report)) {
    return {
      ok: false,
      why: "secret",
      reason:
        "it contains text that looks like a secret or credential. Describe what was done without the value.",
      report,
    };
  }
  if (looksLikeTranscript(texts.join("\n"))) {
    return {
      ok: false,
      why: "transcript",
      reason:
        "it looks like a pasted conversation. Save a short summary of what was achieved and decided instead.",
      report: null,
    };
  }
  return { ok: true, data: result.data };
}

/**
 * Parse a payload with `schema`, then refuse it if any text in it looks like a secret or a
 * pasted conversation. Returns the parsed value only when every check passes.
 */
export function accept<S extends z.ZodType>(schema: S, payload: unknown): z.output<S> {
  const result = examine(schema, payload);
  if (!result.ok) throw new PayloadRefusedError(result.reason);
  return result.data;
}

export const TaskOutcomeInput = z.object({
  task: line(LIMITS.title, "The task"),
  outcome: z.enum(TASK_OUTCOMES),
  // One line, so it cannot pass for lines of the printed report.
  missing: z
    .string()
    .trim()
    .max(LIMITS.item, `What was missing is longer than ${String(LIMITS.item)} characters`)
    .refine((v) => !/[\r\n]/.test(v), "What was missing must be one line with no line breaks")
    .default(""),
  ruleMissed: z.boolean().default(false),
  otherSessionHelped: z.boolean().default(false),
});
export type TaskOutcomeInput = z.input<typeof TaskOutcomeInput>;
export type ParsedTaskOutcome = z.output<typeof TaskOutcomeInput>;
