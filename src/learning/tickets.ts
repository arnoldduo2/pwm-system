import { storedHostSessionId } from "../sessions/ledger.js";
import { int, withTransaction, type BrainDb } from "../storage/db.js";
import { audit } from "../storage/store.js";

/**
 * Tickets prove that the host's own hook ran and showed a person exactly what is being decided.
 * A ticket is for one proposal, one action, one shown text and one host session; it lasts a
 * minute and is spent once. Without one the chat-approval tools refuse, so a hook that is
 * missing or broken closes the gate instead of opening it.
 *
 * What a ticket does not prove: that the hook input came from the host. An agent with a shell
 * can run the hook command itself. Chat approval is therefore limited to ordinary knowledge.
 */

/** Owner decision of 2026-11-20: long enough to answer one prompt, no longer. */
export const TICKET_MS = 60 * 1000;

export type TicketAction = "approve" | "reject" | "resolve";

export interface TicketRequest {
  readonly proposalId: number;
  readonly action: TicketAction;
  readonly projectId: string | null;
  /** Hash of the exact text shown to the person. */
  readonly contentHash: string;
}

export function issueTicket(
  db: BrainDb,
  ticket: TicketRequest & { host: string; hostSessionId: string },
): number {
  return withTransaction(db, () => {
    const now = db.now();
    const result = db.sqlite
      .prepare(
        `INSERT INTO approval_ticket (proposal_id, action, host, host_session_id, project_id,
           content_hash, issued_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ticket.proposalId,
        ticket.action,
        ticket.host.slice(0, 40),
        storedHostSessionId(ticket.hostSessionId),
        ticket.projectId,
        ticket.contentHash,
        now.toISOString(),
        new Date(now.getTime() + TICKET_MS).toISOString(),
      );
    const id = Number(result.lastInsertRowid);
    audit(db, "host", "approval.ticket-issued", `p${String(ticket.proposalId)}`, {
      ticket: id,
      action: ticket.action,
    });
    return id;
  });
}

/**
 * Spend the oldest matching ticket: same proposal, action, project, shown text and host
 * session, unused and unexpired. `host` and `hostSessionId` are the host session the spending
 * server adopted, as stored in the session ledger. Returns the ticket and the host session that
 * earned it, or null when there is none.
 */
export function consumeTicket(
  db: BrainDb,
  request: TicketRequest & { host: string; hostSessionId: string },
): { id: number; hostSessionId: string } | null {
  return withTransaction(db, () => {
    const now = db.now().toISOString();
    const found = db.sqlite
      .prepare(
        `SELECT id, host_session_id FROM approval_ticket
         WHERE proposal_id = ? AND action = ? AND content_hash = ? AND used_at IS NULL
           AND expires_at > ? AND project_id IS ? AND host = ? AND host_session_id = ?
         ORDER BY id LIMIT 1`,
      )
      .get(
        request.proposalId,
        request.action,
        request.contentHash,
        now,
        request.projectId,
        request.host.slice(0, 40),
        storedHostSessionId(request.hostSessionId),
      );
    if (found === undefined) return null;
    const id = int(found, "id");
    db.sqlite.prepare("UPDATE approval_ticket SET used_at = ? WHERE id = ?").run(now, id);
    const host = found["host_session_id"];
    return { id, hostSessionId: typeof host === "string" ? host : "" };
  });
}
