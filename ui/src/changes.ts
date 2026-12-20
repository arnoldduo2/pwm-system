import {
  MARK_OUTCOMES,
  type ChangeAction,
  type ChangeOutcome,
  type ChangeReply,
  type EntryChangeAction,
  type MarkOutcome,
  type PreviewReply,
} from "../../src/ui/types";
import { ApiError, get, post } from "./api";

/**
 * The owner changes the server takes, and nothing else: forgetting an entry and deleting a
 * session are not here and are never offered. Every one of them goes through the confirm dialog.
 * The list is the server's own.
 */
export type { ChangeAction };

export type ChangeArgs = Readonly<
  Record<string, string | number | boolean | { readonly kind: string; readonly pointer: string }>
>;

export interface ChangeRequest {
  readonly action: ChangeAction;
  /** A proposal number, a review item number or an entry id, as the action takes it. */
  readonly target: string;
  readonly args: ChangeArgs;
}

/**
 * What the server will do, in its own words, and the hash a confirmation must carry. The hash is
 * empty when the target is a sensitive entry: it is then bound to its revealed text.
 */
export type Preview = PreviewReply;

/** Asks the server for the exact text of a change. Nothing is written. */
export function previewChange(change: ChangeRequest): Promise<Preview> {
  const params = new URLSearchParams({ action: change.action, target: change.target });
  for (const [key, value] of Object.entries(change.args)) {
    if (typeof value === "object") {
      params.set(`${key}Kind`, value.kind);
      params.set(`${key}Pointer`, value.pointer);
    } else params.set(key, String(value));
  }
  return get<Preview>(`/api/changes/preview?${params.toString()}`);
}

/**
 * Makes the change: the same action, target and args that were previewed, plus the hash. A
 * refusal the server answers with 422 comes back as a value, beside one said inside a 200:
 * `refusalNote` reads either. Every other failure is thrown.
 */
export async function applyChange(
  change: ChangeRequest,
  shownHash: string,
): Promise<ChangeOutcome> {
  try {
    return await post<ChangeReply>("/api/changes", {
      action: change.action,
      target: change.target,
      args: change.args,
      shownHash,
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === "refused" && error.note !== null) {
      return { error: "refused", note: error.note };
    }
    throw error;
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The hash for a change to a sensitive entry: the confirm text bound to the hash the reveal
 * returned. It fits this action, these args and this text only.
 */
export function boundHash(shown: string, revealHash: string): Promise<string> {
  return sha256Hex(`${shown}\n${revealHash}`);
}

/** Shows a sensitive entry's text to the owner (the server writes an audit row for it). */
export function revealEntry(id: string): Promise<{ text: string; shownHash: string }> {
  return post<{ text: string; shownHash: string }>(`/api/entries/${encodeURIComponent(id)}/reveal`);
}

/**
 * Why a change was declined, in the server's words, or null when it was made. An owner method can
 * answer 200 and still decline (`outcome: "refused"`), or the route answers 422: both carry a note.
 */
export function refusalNote(result: ChangeOutcome): string | null {
  if ("error" in result) return result.note;
  return "outcome" in result && result.outcome === "refused" ? result.note : null;
}

// ---------- what each change asks for, and how its dialog is worded ----------

export type Values = Readonly<Record<string, string | boolean>>;

interface FieldBase {
  readonly name: string;
  readonly label: string;
  /** Must be filled before a preview is asked for; may depend on the other values. */
  readonly required?: boolean | ((values: Values) => boolean);
}

export type Field =
  | (FieldBase & { readonly type: "text"; readonly maxLength: number })
  | (FieldBase & {
      readonly type: "select";
      readonly options: readonly (readonly [value: string, label: string])[];
      /** Sent as a number (severity). */
      readonly numeric?: boolean;
    })
  | (FieldBase & {
      readonly type: "checkbox";
      /** What the arg is when the box is ticked; it is left out otherwise. */
      readonly sends: boolean;
    });

export interface ChangeSpec {
  readonly action: ChangeAction;
  readonly target: string;
  /** Args that are not asked for: they are part of what was chosen. */
  readonly fixed: ChangeArgs;
  readonly fields: readonly Field[];
  /** The dialog's heading, as a question. */
  readonly title: string;
  /** The confirm button: it names the action and its target. */
  readonly confirmLabel: string;
  /** Announced when the change has been made. */
  readonly done: string;
  /** Reject, archive, contradict: drawn in the "bad" tone, and said in words. */
  readonly destructive: boolean;
  /**
   * The entry whose text the confirm text stands for, when it may be sensitive. `revealHash` is
   * the hash of its text as the page already revealed it, or null when it has not.
   */
  readonly entry: { readonly id: string; readonly revealHash: string | null } | null;
}

const REASON: Field = { name: "reason", label: "Reason (optional)", type: "text", maxLength: 600 };

export function proposalChange(action: "approve" | "reject" | "undo", id: number): ChangeSpec {
  const name = `proposal p${String(id)}`;
  const base = { target: String(id), fixed: {}, entry: null };
  if (action === "approve") {
    return {
      ...base,
      action,
      fields: [
        {
          name: "onConflict",
          label: "If it conflicts with an entry",
          type: "select",
          options: [
            ["", "No choice"],
            ["supersede", "Replace the entry"],
            ["keep-both", "Keep both"],
            ["dispute", "Record a dispute"],
          ],
        },
        REASON,
      ],
      title: `Approve ${name}?`,
      confirmLabel: `Approve ${name}`,
      done: `Approved ${name}.`,
      destructive: false,
    };
  }
  if (action === "reject") {
    return {
      ...base,
      action,
      fields: [
        REASON,
        {
          name: "block",
          label: "Do not add its text to the block list",
          type: "checkbox",
          sends: false,
        },
      ],
      title: `Reject ${name}?`,
      confirmLabel: `Reject ${name}`,
      done: `Rejected ${name}.`,
      destructive: true,
    };
  }
  return {
    ...base,
    action,
    fields: [],
    title: `Undo the decision on ${name}?`,
    confirmLabel: `Undo the decision on ${name}`,
    done: `Undid the decision on ${name}.`,
    destructive: false,
  };
}

/**
 * The entry changes a page can ask for by itself. Settling needs the other entry of the dispute,
 * so it is offered where both are known: the Disputes tab.
 */
export type EntryAction = Exclude<EntryChangeAction, "settle">;

const ENTRY_WORDS: Readonly<Record<EntryAction, readonly [verb: string, done: string]>> = {
  confirm: ["Confirm", "Confirmed"],
  contradict: ["Contradict", "Contradicted"],
  archive: ["Archive", "Archived"],
  mark: ["Mark", "Marked"],
  dispute: ["Record a dispute on", "Recorded a dispute on"],
  reinstate: ["Reinstate", "Reinstated"],
};

const ENTRY_FIELDS: Readonly<Record<EntryAction, readonly Field[]>> = {
  confirm: [],
  contradict: [],
  reinstate: [],
  archive: [
    {
      name: "block",
      label: "Also block its text from being proposed again",
      type: "checkbox",
      sends: true,
    },
  ],
  mark: [
    {
      name: "kind",
      label: "Mark it as",
      type: "select",
      required: true,
      options: [
        ["", "Choose…"],
        ["helpful", "Helpful"],
        ["harmful", "Harmful"],
      ],
    },
    {
      name: "severity",
      label: "Severity (needed for harmful)",
      type: "select",
      numeric: true,
      required: (values) => values["kind"] === "harmful",
      options: [
        ["", "None"],
        ["1", "1"],
        ["2", "2"],
        ["3", "3"],
        ["4", "4"],
        ["5", "5"],
      ],
    },
    {
      name: "reason",
      label: "Reason (needed for harmful)",
      type: "text",
      maxLength: 600,
      required: (values) => values["kind"] === "harmful",
    },
  ],
  dispute: [
    {
      name: "other",
      label: "Id of the entry it disagrees with",
      type: "text",
      maxLength: 200,
      required: true,
    },
  ],
};

export function entryChange(
  action: EntryAction,
  id: string,
  revealHash: string | null,
): ChangeSpec {
  const [verb, done] = ENTRY_WORDS[action];
  return {
    action,
    target: id,
    fixed: {},
    fields: ENTRY_FIELDS[action],
    title: `${verb} entry ${id}?`,
    confirmLabel: `${verb} entry ${id}`,
    done: `${done} entry ${id}.`,
    destructive: action === "archive" || action === "contradict",
    entry: { id, revealHash },
  };
}

export function settleChange(winner: string, loser: string): ChangeSpec {
  return {
    action: "settle",
    target: winner,
    fixed: { loser },
    fields: [],
    title: `Settle for entry ${winner}?`,
    confirmLabel: `Settle for ${winner}, replacing ${loser}`,
    done: `Settled for entry ${winner}.`,
    destructive: false,
    entry: null,
  };
}

/** The words for each outcome the server's `close` takes. */
const OUTCOME_WORDS: Readonly<Record<MarkOutcome, string>> = {
  confirmed: "Confirmed",
  rejected: "Rejected",
  restored: "Restored",
  retired: "Retired",
};

/** Closing a review item a mark or a failed check raised. `entryId` is the entry it is about. */
export function closeChange(itemId: number, entryId: string | null): ChangeSpec {
  const name = `review item ${String(itemId)}`;
  return {
    action: "close",
    target: String(itemId),
    fixed: {},
    fields: [
      {
        name: "outcome",
        label: "Close it as",
        type: "select",
        required: true,
        options: [
          ["", "Choose…"],
          ...MARK_OUTCOMES.map((outcome) => [outcome, OUTCOME_WORDS[outcome]] as const),
        ],
      },
      REASON,
    ],
    title: `Close ${name}?`,
    confirmLabel: `Close ${name}`,
    done: `Closed ${name}.`,
    destructive: false,
    entry: entryId === null ? null : { id: entryId, revealHash: null },
  };
}

export function verifyChange(proposalId: number): ChangeSpec {
  const name = `proposal p${String(proposalId)}`;
  return {
    action: "verify",
    target: String(proposalId),
    fixed: {},
    fields: [
      {
        name: "evidenceKind",
        label: "Checked against",
        type: "select",
        required: true,
        options: [
          ["", "Choose…"],
          ["file", "A file"],
          ["tool", "A tool's output"],
        ],
      },
      {
        name: "evidencePointer",
        label: "Where (a path, or the tool and what it showed)",
        type: "text",
        maxLength: 300,
        required: true,
      },
    ],
    title: `Record that you checked ${name}?`,
    confirmLabel: `Record the check of ${name}`,
    done: `Recorded the check of ${name}.`,
    destructive: false,
    entry: null,
  };
}

const isRequired = (field: Field, values: Values): boolean =>
  typeof field.required === "function" ? field.required(values) : field.required === true;

/** The args of a change from what was filled in, or null while something needed is missing. */
export function argsOf(spec: ChangeSpec, values: Values): ChangeArgs | null {
  const args: Record<string, ChangeArgs[string]> = { ...spec.fixed };
  for (const field of spec.fields) {
    const value = values[field.name];
    if (field.type === "checkbox") {
      if (value === true) args[field.name] = field.sends;
      continue;
    }
    const text = typeof value === "string" ? value.trim() : "";
    if (text === "") {
      if (isRequired(field, values)) return null;
      continue;
    }
    args[field.name] = field.type === "select" && field.numeric === true ? Number(text) : text;
  }
  const kind = args["evidenceKind"];
  const pointer = args["evidencePointer"];
  if (typeof kind === "string" && typeof pointer === "string") {
    delete args["evidenceKind"];
    delete args["evidencePointer"];
    args["evidence"] = { kind, pointer };
  }
  return args;
}
