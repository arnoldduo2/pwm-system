import crypto from "node:crypto";
import type { GrantInfo, GrantRole } from "../domain/learning.js";
import { sha256 } from "../safety/hash.js";
import { text, textOrNull, withTransaction, type BrainDb, type Row } from "../storage/db.js";
import { NotFoundError, audit, getProject } from "../storage/store.js";

/**
 * Role grants. The owner gives a named agent the reviewer or approver role; the agent presents
 * the grant's token and the service looks it up on every call. Only the token's hash is stored.
 *
 * Honest limit: a grant keeps agents that were not given one from approving. It does not protect
 * against a hostile program running as the user, which could read the configuration that holds
 * the token.
 */

export const GRANT_ENV = "PROJECT_BRAIN_GRANT";

const NAME = /^[a-z0-9][a-z0-9._-]{0,59}$/;

function hash(token: string): string {
  return sha256(token);
}

function fromRow(r: Row): GrantInfo {
  return {
    name: text(r, "name"),
    role: text(r, "role") as GrantRole,
    projectId: textOrNull(r, "project_id"),
    createdAt: text(r, "created_at"),
    revokedAt: textOrNull(r, "revoked_at"),
  };
}

/** Create a grant. The token is returned once here and can never be read back. */
export function createGrant(
  db: BrainDb,
  input: { role: GrantRole; name: string; projectId: string | null },
): { grant: GrantInfo; token: string } {
  if (!NAME.test(input.name)) {
    throw new Error("A grant name is lowercase letters, digits, dot, dash or underscore.");
  }
  return withTransaction(db, () => {
    if (input.projectId !== null && getProject(db, input.projectId) === null) {
      throw new NotFoundError(`Project ${input.projectId}`);
    }
    if (db.sqlite.prepare("SELECT 1 AS x FROM role_grant WHERE name = ?").get(input.name)) {
      throw new Error(`A grant named ${input.name} already exists. Revoked names are not reused.`);
    }
    const token = `pbg_${crypto.randomBytes(32).toString("hex")}`;
    db.sqlite
      .prepare(
        "INSERT INTO role_grant (name, role, project_id, token_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(input.name, input.role, input.projectId, hash(token), db.now().toISOString());
    audit(db, "owner-cli", "grant.created", input.name, {
      role: input.role,
      project: input.projectId ?? "all non-private",
    });
    const grant = db.sqlite.prepare("SELECT * FROM role_grant WHERE name = ?").get(input.name);
    return { grant: fromRow(grant ?? {}), token };
  });
}

export function listGrants(db: BrainDb): GrantInfo[] {
  return db.sqlite.prepare("SELECT * FROM role_grant ORDER BY id").all().map(fromRow);
}

export function revokeGrant(db: BrainDb, name: string): GrantInfo {
  return withTransaction(db, () => {
    const found = db.sqlite.prepare("SELECT * FROM role_grant WHERE name = ?").get(name);
    if (found === undefined) throw new NotFoundError(`A grant named ${name}`);
    if (textOrNull(found, "revoked_at") === null) {
      db.sqlite
        .prepare("UPDATE role_grant SET revoked_at = ? WHERE name = ?")
        .run(db.now().toISOString(), name);
      audit(db, "owner-cli", "grant.revoked", name);
    }
    return fromRow(db.sqlite.prepare("SELECT * FROM role_grant WHERE name = ?").get(name) ?? {});
  });
}

/** The live grant a token stands for. Unknown, malformed and revoked tokens are no grant. */
export function resolveGrant(db: BrainDb, token: string | undefined): GrantInfo | null {
  const presented = token?.trim() ?? "";
  if (!/^pbg_[0-9a-f]{64}$/.test(presented)) return null;
  const found = db.sqlite
    .prepare("SELECT * FROM role_grant WHERE token_hash = ? AND revoked_at IS NULL")
    .get(hash(presented));
  return found === undefined ? null : fromRow(found);
}

/** Whether a grant reaches a project. A private project is covered only by a grant naming it. */
export function grantCovers(db: BrainDb, grant: GrantInfo, projectId: string): boolean {
  if (grant.projectId !== null) return grant.projectId === projectId;
  return getProject(db, projectId)?.visibility === "shared-on-request";
}
