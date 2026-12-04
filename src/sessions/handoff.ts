/**
 * The hand-off queue: commands an agent cannot or should not run itself, waiting for the owner.
 * Nothing here runs a command. A command is stored exactly as it will be shown, or not at all.
 */
import {
  MAX_HANDOFF_COMMAND,
  MAX_OPEN_HANDOFFS,
  type Handoff,
  type HandoffState,
} from "../domain/action.js";
import { recordConstraintEvent } from "../memory/constraints.js";
import { recordSignal } from "../memory/records.js";
import { isClean, scan } from "../safety/redact.js";
import { plain } from "../safety/text.js";
import { int, text, textOrNull, withTransaction, type BrainDb, type Row } from "../storage/db.js";
import { audit, getEntry, NotFoundError } from "../storage/store.js";

const MAX_REASON = 300;
const SECRET = "it looks like it holds a secret. Do not queue it: tell the user in chat instead.";

export type HandoffRequestResult =
  | { readonly outcome: "queued" | "already"; readonly id: number }
  | { readonly outcome: "refused"; readonly note: string };

const refused = (why: string): HandoffRequestResult => ({
  outcome: "refused",
  note: `Not queued: ${why}`,
});

/** One line of an agent's or the owner's own words, or null when it must not be stored. */
function sentence(value: string): string | null {
  const flat = plain(value).replace(/\s+/g, " ").trim();
  return flat.length <= MAX_REASON && isClean(scan(flat)) ? flat : null;
}

/**
 * A command in the one form it is stored and compared in: exactly as given, with Windows line
 * endings as line endings. What the owner is shown to run is what was asked for.
 */
export function asStored(command: string): string {
  return command.replace(/\r\n/g, "\n");
}

/**
 * What a command must not hold, as it would not be seen or would be taken for something else:
 * control characters other than a line break and a tab, characters that show as nothing, spaces
 * other than the ordinary one, and code points that stand for no agreed character.
 */
const UNSEEN =
  /[^\P{Cc}\n\t]|[^\P{Zs} ]|[\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u;

function fromRow(row: Row): Handoff {
  const worked = row["worked"];
  return {
    id: int(row, "id"),
    projectId: textOrNull(row, "project_id"),
    sessionId: textOrNull(row, "session_id"),
    host: text(row, "host"),
    command: text(row, "command"),
    reason: text(row, "reason"),
    entryId: textOrNull(row, "entry_id"),
    state: text(row, "state") as HandoffState,
    worked: typeof worked === "number" ? worked === 1 : null,
    note: text(row, "note"),
    createdAt: text(row, "created_at"),
    updatedAt: text(row, "updated_at"),
  };
}

/** A constraint of this project, or of every project, that is in force. */
function namedRule(db: BrainDb, id: string, projectId: string | null): boolean {
  const entry = getEntry(db, id);
  return (
    entry !== null &&
    entry.type === "constraint" &&
    entry.state === "active" &&
    !entry.sensitive &&
    (entry.projectId === null || entry.projectId === projectId)
  );
}

export function requestHandoff(
  db: BrainDb,
  w: {
    projectId: string | null;
    sessionId: string | null;
    host: string;
    command: string;
    reason: string;
    entryId: string | null;
  },
): HandoffRequestResult {
  const command = asStored(w.command);
  if (command.trim() === "") return refused("there is no command.");
  if (command.length > MAX_HANDOFF_COMMAND) {
    return refused(`the command is longer than ${String(MAX_HANDOFF_COMMAND)} characters.`);
  }
  // Refused, never redacted: the owner would run something other than what was meant.
  // The plain form is only searched, never stored: it brings out what spacing would hide.
  if (!isClean(scan(command)) || !isClean(scan(plain(command)))) return refused(SECRET);
  if (UNSEEN.test(command)) {
    return refused("the command holds a control or invisible character. Write it with plain ones.");
  }
  const reason = sentence(w.reason);
  if (reason === null) return refused("the reason must be one short line without secrets.");
  if (reason === "") return refused("say why the user has to run it.");
  return withTransaction(db, () => {
    if (w.entryId !== null && !namedRule(db, w.entryId, w.projectId)) {
      return refused("no constraint of that id applies here.");
    }
    const waiting = listHandoffs(db, { projectId: w.projectId, states: ["open", "parked"] });
    const same = waiting.find((h) => h.command === command);
    if (same !== undefined) return { outcome: "already" as const, id: same.id };
    if (waiting.length >= MAX_OPEN_HANDOFFS) {
      return refused(`${String(MAX_OPEN_HANDOFFS)} commands are already waiting here.`);
    }
    const at = db.now().toISOString();
    const added = db.sqlite
      .prepare(
        `INSERT INTO handoff
           (project_id, session_id, host, command, reason, entry_id, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      )
      .run(w.projectId, w.sessionId, w.host, command, reason, w.entryId, at, at);
    const id = Number(added.lastInsertRowid);
    audit(db, "agent", "handoff.requested", String(id));
    return { outcome: "queued" as const, id };
  });
}

/** Oldest first. `projectId` left out: every project. Null: those filed under no project. */
export function listHandoffs(
  db: BrainDb,
  filter: { projectId?: string | null; states?: readonly HandoffState[] },
): Handoff[] {
  const where: string[] = [];
  const values: (string | null)[] = [];
  if (filter.projectId !== undefined) {
    where.push("project_id IS ?");
    values.push(filter.projectId);
  }
  if (filter.states !== undefined) {
    where.push(`state IN (${filter.states.map(() => "?").join(", ")})`);
    values.push(...filter.states);
  }
  const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
  return db.sqlite
    .prepare(`SELECT * FROM handoff ${clause} ORDER BY id`)
    .all(...values)
    .map(fromRow);
}

export function getHandoff(db: BrainDb, id: number): Handoff | null {
  const row = db.sqlite.prepare("SELECT * FROM handoff WHERE id = ?").get(id);
  return row === undefined ? null : fromRow(row);
}

/**
 * What a project is shown: done ones it has not been shown yet, then what is still waiting, the
 * newest first.
 */
export function handoffsToShow(db: BrainDb, projectId: string, limit: number): Handoff[] {
  return db.sqlite
    .prepare(
      `SELECT * FROM handoff WHERE project_id = ?
         AND (state IN ('open', 'parked') OR (state = 'done' AND seen_at IS NULL))
       ORDER BY state = 'done' DESC, id DESC LIMIT ?`,
    )
    .all(projectId, limit)
    .map(fromRow);
}

/** The project has been told these are done. */
export function markSeen(db: BrainDb, shown: readonly Handoff[]): void {
  const done = shown.filter((h) => h.state === "done");
  if (done.length === 0) return;
  const mark = db.sqlite.prepare("UPDATE handoff SET seen_at = ? WHERE id = ? AND seen_at IS NULL");
  for (const h of done) mark.run(db.now().toISOString(), h.id);
}

/** An agent may only park, saying what it does meanwhile. The rest is the owner's. */
export function setHandoff(
  db: BrainDb,
  id: number,
  state: "done" | "parked" | "cancelled",
  w: { by: "owner" | "agent"; worked?: boolean; note?: string },
): Handoff {
  if (w.by === "agent" && state !== "parked") {
    throw new Error("Only the owner, at a terminal, marks a hand-off done or cancels it.");
  }
  const note = sentence(w.note ?? "");
  if (note === null) throw new Error("Not saved: the note must be one short line without secrets.");
  if (w.by === "agent" && note === "") throw new Error("Parking needs a note: what happens now?");
  return withTransaction(db, () => {
    const found = getHandoff(db, id);
    if (found === null) throw new NotFoundError(`Hand-off ${String(id)}`);
    if (found.state === "done" || found.state === "cancelled") {
      throw new Error(`Hand-off ${String(id)} is already ${found.state}.`);
    }
    const worked = state === "done" ? (w.worked ?? true) : null;
    db.sqlite
      .prepare(
        `UPDATE handoff SET state = ?, worked = ?, note = ?, updated_at = ?, seen_at = NULL
         WHERE id = ?`,
      )
      .run(
        state,
        worked === null ? null : worked ? 1 : 0,
        note === "" ? found.note : note,
        db.now().toISOString(),
        id,
      );
    audit(db, w.by, `handoff.${state}`, String(id));
    if (
      worked === true &&
      found.entryId !== null &&
      namedRule(db, found.entryId, found.projectId)
    ) {
      confirmRule(db, found.entryId, found.projectId);
    }
    const changed = getHandoff(db, id);
    if (changed === null) throw new NotFoundError(`Hand-off ${String(id)}`);
    return changed;
  });
}

/** The owner ran what the rule asked to be handed over, and it worked: the rule was right. */
function confirmRule(db: BrainDb, entryId: string, projectId: string | null): void {
  recordConstraintEvent(db, { entryId, kind: "handoff-done", sessionId: null, projectId });
  if (getEntry(db, entryId)?.stability !== "bedrock") {
    recordSignal(db, { entryId, signal: "restated", sessionId: null, projectId: null });
  }
}
