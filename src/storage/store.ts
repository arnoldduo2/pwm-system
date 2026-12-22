import path from "node:path";
import {
  EntryInput,
  ProjectInput,
  canonicalJson,
  projectOfScope,
  type ArtifactKind,
  type ArtifactRecord,
  type EntryRecord,
  type EntryState,
  type EntryType,
  type ParsedEntryInput,
  type ProjectRecord,
  type RevisionRecord,
  type Scope,
  type Source,
  type Stability,
  type Visibility,
} from "../domain/entry.js";
import { RULE_ACTIONS, type CommandRule, type RuleAction } from "../domain/action.js";
import {
  dependentsOf,
  forgetMemoryRecords,
  recordCheck,
  retireDisputes,
} from "../memory/records.js";
import { closeCheckFlags, retireItemsOfEntry } from "../learning/review.js";
import { sha256 } from "../safety/hash.js";
import { persistable } from "../safety/redact.js";
import { isStopword, tokenize, words } from "../text/tokens.js";
import {
  checkpoint,
  hasTable,
  int,
  text,
  textOrNull,
  withTransaction,
  type BrainDb,
  type Row,
} from "./db.js";
import { criticalRelatives, type VariantLinks } from "./links.js";
import { briefly, forgetWriteEvents, noteWrite } from "./trace.js";

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} was not found.`);
    this.name = "NotFoundError";
  }
}

/** Someone else changed the entry first. The write was refused; nothing was merged. */
export class StaleWriteError extends Error {
  constructor(
    readonly entryId: string,
    readonly expected: number,
    readonly current: number,
  ) {
    super(
      `Entry ${entryId} is at revision ${String(current)}, not ${String(expected)}. Read it again and redo the change.`,
    );
    this.name = "StaleWriteError";
  }
}

function rows(db: BrainDb, sql: string, ...params: (string | number | null)[]): Row[] {
  return db.sqlite.prepare(sql).all(...params);
}

function row(db: BrainDb, sql: string, ...params: (string | number | null)[]): Row | undefined {
  return db.sqlite.prepare(sql).get(...params);
}

function run(db: BrainDb, sql: string, ...params: (string | number | null)[]): void {
  db.sqlite.prepare(sql).run(...params);
}

function iso(db: BrainDb): string {
  return db.now().toISOString();
}

function hashOf(value: unknown): string {
  return sha256(canonicalJson(value));
}

/** One spelling per folder: forward slashes, no trailing slash, drive paths in lower case. */
export function normalisePath(input: string): string {
  let p = input.replaceAll("\\", "/");
  const absolute = /^[a-zA-Z]:\//.test(p) || p.startsWith("/");
  if (!absolute) p = path.resolve(p).replaceAll("\\", "/");
  // Collapse "." and ".." so a path cannot step out of a folder it appears to be inside.
  p = path.posix.normalize(p);
  if (p.length > 1 && p.endsWith("/") && !/^[a-zA-Z]:\/$/.test(p)) p = p.slice(0, -1);
  return /^[a-zA-Z]:\//.test(p) ? p.toLowerCase() : p;
}

export function isInside(child: string, parent: string): boolean {
  const c = normalisePath(child);
  const p = normalisePath(parent);
  return c === p || c.startsWith(p.endsWith("/") ? p : `${p}/`);
}

// ---------------------------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------------------------

export function audit(
  db: BrainDb,
  actor: string,
  kind: string,
  subject: string,
  detail: Record<string, unknown> = {},
): void {
  // Log detail is a persistence boundary too: anything secret-like in it is replaced, and
  // detail the scanner cannot vouch for is dropped. A log line never stops the write it records.
  let safe: Record<string, unknown>;
  try {
    safe = persistable(detail, "replace").value;
  } catch {
    safe = { withheld: "detail looked like it could hold a credential" };
  }
  const added = db.sqlite
    .prepare("INSERT INTO audit_event (at, actor, kind, subject, detail) VALUES (?, ?, ?, ?, ?)")
    .run(iso(db), actor, kind, subject, JSON.stringify(safe));
  noteWrite(db, added.lastInsertRowid);
}

/** The area keys ("<project id>:<path>") that a project's entries use. */
export function areaKeys(db: BrainDb, projectId: string): string[] {
  const sql =
    "SELECT DISTINCT scope_key FROM entry WHERE scope = 'area' AND project_id = ? ORDER BY scope_key";
  return rows(db, sql, projectId).map((r) => text(r, "scope_key"));
}

/** Grows with every write. A context pack carries it so a later pack can be told apart. */
export function watermark(db: BrainDb): number {
  return int(row(db, "SELECT COALESCE(MAX(id), 0) AS n FROM audit_event") ?? {}, "n");
}

/** Where an owner action came from. Only the audit log tells the two apart. */
export type OwnerVia = "owner-cli" | "owner-ui";

/**
 * An owner action from the web UI that must still be what the owner confirmed once the write
 * lock is held: `guard` runs first inside the write transaction and throws to stop the change.
 */
export interface OwnerCall {
  readonly via: "owner-ui";
  readonly guard: (db: BrainDb) => void;
}

export type OwnerAs = OwnerVia | OwnerCall;

/**
 * Runs an owner action. From the UI, the audit rows the action wrote under an owner actor are
 * relabelled `owner-ui`; no other column (decided_by, settled_by) changes, and no branch that
 * tests for `owner-cli` sees a different value. A UI guard runs inside the same transaction,
 * before anything is written.
 */
export function viaOwner<T>(db: BrainDb, via: OwnerAs | undefined, work: () => T): T {
  if (via === undefined || via === "owner-cli") return work();
  const guard = typeof via === "object" ? via.guard : undefined;
  return withTransaction(db, () => {
    guard?.(db);
    const before = watermark(db);
    const result = work();
    db.sqlite
      .prepare(
        "UPDATE audit_event SET actor = 'owner-ui' WHERE id > ? AND actor IN ('owner-cli', 'owner')",
      )
      .run(before);
    return result;
  });
}

// ---------------------------------------------------------------------------------------------
// Projects and the directory
// ---------------------------------------------------------------------------------------------

function projectFromRow(db: BrainDb, r: Row): ProjectRecord {
  const id = text(r, "id");
  const list = (sql: string, key: string) => rows(db, sql, id).map((x) => text(x, key));
  return {
    id,
    name: text(r, "name"),
    purpose: text(r, "purpose"),
    visibility: text(r, "visibility") as Visibility,
    roots: list("SELECT root FROM project_root WHERE project_id = ? ORDER BY root", "root"),
    aliases: list("SELECT alias FROM project_alias WHERE project_id = ? ORDER BY alias", "alias"),
    domains: list(
      "SELECT domain FROM project_domain WHERE project_id = ? ORDER BY domain",
      "domain",
    ),
  };
}

/** Register a project, or update one that is already registered under the same id. */
export function saveProject(db: BrainDb, input: ProjectInput, actor = "owner"): ProjectRecord {
  const p = ProjectInput.parse(input);
  const root = normalisePath(p.root);
  return withTransaction(db, () => {
    const taken = row(db, "SELECT project_id FROM project_root WHERE root = ?", root);
    if (taken !== undefined && text(taken, "project_id") !== p.id) {
      throw new Error(
        `The folder ${root} is already registered to project ${text(taken, "project_id")}.`,
      );
    }
    run(
      db,
      `INSERT INTO project (id, name, purpose, visibility, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, purpose = excluded.purpose,
         visibility = excluded.visibility`,
      p.id,
      p.name,
      p.purpose,
      p.visibility,
      iso(db),
    );
    run(db, "INSERT OR IGNORE INTO project_root (root, project_id) VALUES (?, ?)", root, p.id);
    run(db, "DELETE FROM project_alias WHERE project_id = ?", p.id);
    for (const alias of new Set(p.aliases.map((a) => a.toLowerCase()))) {
      run(db, "INSERT INTO project_alias (project_id, alias) VALUES (?, ?)", p.id, alias);
    }
    run(db, "DELETE FROM project_domain WHERE project_id = ?", p.id);
    for (const domain of new Set(p.domains)) {
      run(db, "INSERT INTO project_domain (project_id, domain) VALUES (?, ?)", p.id, domain);
    }
    audit(db, actor, "project.saved", p.id, { root });
    return getProject(db, p.id) as ProjectRecord;
  });
}

export function getProject(db: BrainDb, id: string): ProjectRecord | null {
  const r = row(db, "SELECT * FROM project WHERE id = ?", id);
  return r === undefined ? null : projectFromRow(db, r);
}

export function listProjects(db: BrainDb): ProjectRecord[] {
  return rows(db, "SELECT * FROM project ORDER BY id").map((r) => projectFromRow(db, r));
}

/** The registered project whose folder contains `cwd`; the deepest folder wins. */
export function projectForPath(db: BrainDb, cwd: string): ProjectRecord | null {
  const here = normalisePath(cwd);
  let best: { root: string; id: string } | null = null;
  for (const r of rows(db, "SELECT root, project_id FROM project_root")) {
    const root = text(r, "root");
    if (isInside(here, root) && (best === null || root.length > best.root.length)) {
      best = { root, id: text(r, "project_id") };
    }
  }
  return best === null ? null : getProject(db, best.id);
}

export interface ProjectMatch {
  readonly project: ProjectRecord;
  /** 3: id or a full alias or name appears in the query. 2: all words of one do. 1: some words. */
  readonly strength: 1 | 2 | 3;
}

/** Find projects a piece of plain language refers to, by id, name or alias. */
export function findProjects(db: BrainDb, query: string): ProjectMatch[] {
  const raw = ` ${words(query).join(" ")} `;
  const queryTokens = new Set(tokenize(query));
  const matches: ProjectMatch[] = [];
  for (const project of listProjects(db)) {
    let strength = 0;
    for (const name of [project.id, project.name, ...project.aliases]) {
      const phrase = words(name).join(" ");
      if (phrase === "") continue;
      if (raw.includes(` ${phrase} `)) {
        strength = 3;
        break;
      }
      const tokens = tokenize(name);
      const hit = tokens.filter((t) => queryTokens.has(t)).length;
      if (tokens.length > 0 && hit === tokens.length) strength = Math.max(strength, 2);
      else if (tokens.length > 1 && hit >= 1 && hit / tokens.length >= 0.5) {
        strength = Math.max(strength, 1);
      }
    }
    if (strength > 0) matches.push({ project, strength: strength as 1 | 2 | 3 });
  }
  return matches.sort(
    (a, b) => b.strength - a.strength || a.project.id.localeCompare(b.project.id),
  );
}

// ---------------------------------------------------------------------------------------------
// Entries and their immutable revisions
// ---------------------------------------------------------------------------------------------

const ENTRY_SELECT = `
  SELECT e.id, e.type, e.scope, e.scope_key, e.project_id, e.state, e.superseded_by, e.variant_of,
         e.current_revision, e.created_at, r.text, r.source, r.confidence, r.stability, r.critical,
         r.sensitive, r.verify, r.fits, r.reason, r.last_confirmed
  FROM entry e
  JOIN entry_revision r ON r.entry_id = e.id AND r.revision = e.current_revision`;

function phrases(db: BrainDb, id: string, revision: number, kind: string): string[] {
  return rows(
    db,
    "SELECT phrase FROM entry_phrase WHERE entry_id = ? AND revision = ? AND kind = ? ORDER BY rowid",
    id,
    revision,
    kind,
  ).map((r) => text(r, "phrase"));
}

/** The command rule of one revision, if it has one. */
export function ruleOf(db: BrainDb, id: string, revision: number): CommandRule | null {
  if (!hasTable(db, "entry_action")) return null;
  const r = row(db, "SELECT * FROM entry_action WHERE entry_id = ? AND revision = ?", id, revision);
  if (r === undefined) return null;
  const action = text(r, "action") as RuleAction;
  const instead = textOrNull(r, "instead");
  const commands: unknown = JSON.parse(text(r, "commands"));
  if (!RULE_ACTIONS.includes(action) || !Array.isArray(commands)) return null;
  return {
    action,
    commands: commands.filter((c): c is string => typeof c === "string"),
    ...(instead === null ? {} : { instead }),
  };
}

function entryFromRow(db: BrainDb, r: Row): EntryRecord {
  const id = text(r, "id");
  const revision = int(r, "current_revision");
  return {
    id,
    type: text(r, "type") as EntryType,
    scope: text(r, "scope") as Scope,
    scopeKey: text(r, "scope_key"),
    projectId: textOrNull(r, "project_id"),
    state: text(r, "state") as EntryState,
    supersededBy: textOrNull(r, "superseded_by"),
    variantOf: textOrNull(r, "variant_of"),
    revision,
    text: text(r, "text"),
    triggers: phrases(db, id, revision, "trigger"),
    examples: phrases(db, id, revision, "example"),
    stability: text(r, "stability") as Stability,
    source: text(r, "source") as Source,
    confidence: int(r, "confidence"),
    critical: int(r, "critical") === 1,
    sensitive: int(r, "sensitive") === 1,
    verify: textOrNull(r, "verify"),
    fits: textOrNull(r, "fits"),
    reason: textOrNull(r, "reason"),
    createdAt: text(r, "created_at"),
    lastConfirmed: text(r, "last_confirmed"),
    action: ruleOf(db, id, revision),
  };
}

export function getEntry(db: BrainDb, id: string): EntryRecord | null {
  const r = row(db, `${ENTRY_SELECT} WHERE e.id = ?`, id);
  return r === undefined ? null : entryFromRow(db, r);
}

/**
 * The rule for an entry that is gone as far as the owner is concerned: the row is missing,
 * deleted, or only the shell a privacy deletion left (a tombstone). One place for the rule, in
 * its two forms: this function, and the SQL fragment below for a query.
 */
export function isForgotten(
  db: BrainDb,
  id: string,
  entry: EntryRecord | null = getEntry(db, id),
): boolean {
  return (
    entry === null ||
    entry.state === "deleted" ||
    row(db, "SELECT 1 AS x FROM tombstone WHERE entry_id = ?", id) !== undefined
  );
}

/** The same rule as `isForgotten`, as a condition on `entry` aliased `e`: true for a live entry. */
export const NOT_FORGOTTEN_SQL = `e.state <> 'deleted'
  AND NOT EXISTS (SELECT 1 FROM tombstone t WHERE t.entry_id = e.id)`;

/**
 * Active approved entries linked to this one as parent or variant, links taken over from what
 * was replaced included. Callers enforce scope and sensitivity.
 */
export function* relatedEntries(
  db: BrainDb,
  id: string,
  links: VariantLinks,
  eligible: (scope: string, scopeKey: string, projectId: string | null, type: string) => boolean,
): Generator<EntryRecord> {
  const near = [...links.neighbours(id)];
  if (near.length === 0) return;
  db.sqlite.function("variant_eligible", (scope, scopeKey, projectId, type) =>
    typeof scope === "string" &&
    typeof scopeKey === "string" &&
    (typeof projectId === "string" || projectId === null) &&
    typeof type === "string" &&
    eligible(scope, scopeKey, projectId, type)
      ? 1
      : 0,
  );
  const statement = db.sqlite.prepare(`${ENTRY_SELECT}
    WHERE e.state = 'active' AND r.status = 'approved' AND r.sensitive = 0
      AND e.id IN (SELECT value FROM json_each(?))
      AND variant_eligible(e.scope, e.scope_key, e.project_id, e.type) = 1
    ORDER BY e.id LIMIT 129`);
  for (const r of statement.iterate(JSON.stringify(near))) yield entryFromRow(db, r);
}

function mustGet(db: BrainDb, id: string): EntryRecord {
  const entry = getEntry(db, id);
  if (entry === null) throw new NotFoundError(`Entry ${id}`);
  return entry;
}

/**
 * True when an active critical entry can be reached from this one through variant links, in
 * either direction and over any number of steps. Retiring such an entry could cut the way to the
 * rule, so only the owner does it. A family too large to walk counts as holding one.
 */
export function leadsToCritical(db: BrainDb, id: string, links?: VariantLinks): boolean {
  const found = criticalRelatives(db, id, links);
  return found.tooLarge || found.ids.length > 0;
}

/** Keep the search index equal to "current approved text of active entries" and nothing else. */
function reindex(db: BrainDb, id: string): void {
  run(db, "DELETE FROM entry_fts WHERE entry_id = ?", id);
  const entry = getEntry(db, id);
  if (entry === null || entry.state !== "active") return;
  run(
    db,
    "INSERT INTO entry_fts (entry_id, phrases, text) VALUES (?, ?, ?)",
    id,
    [...entry.triggers, ...entry.examples].join(" | "),
    entry.text,
  );
}

export interface RevisionFields {
  readonly text: string;
  readonly triggers: readonly string[];
  readonly examples: readonly string[];
  readonly stability: Stability;
  readonly source: Source;
  readonly confidence: number;
  readonly critical: boolean;
  readonly sensitive: boolean;
  readonly verify: string | null;
  readonly fits: string | null;
  readonly action?: CommandRule | null | undefined;
}

function insertRevision(
  db: BrainDb,
  id: string,
  revision: number,
  f: RevisionFields,
  reason: string | null,
  lastConfirmed: string,
): void {
  // An entry without a rule hashes as it did before rules existed.
  const { action, ...rest } = f;
  const hashed = {
    ...rest,
    ...(action ? { action } : {}),
    triggers: [...f.triggers],
    examples: [...f.examples],
  };
  run(
    db,
    `INSERT INTO entry_revision (entry_id, revision, text, status, source, confidence, stability,
       critical, sensitive, verify, fits, reason, content_hash, created_at, last_confirmed)
     VALUES (?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    revision,
    f.text,
    f.source,
    f.confidence,
    f.stability,
    f.critical ? 1 : 0,
    f.sensitive ? 1 : 0,
    f.verify,
    f.fits,
    reason,
    hashOf(hashed),
    iso(db),
    lastConfirmed,
  );
  if (action) {
    run(
      db,
      "INSERT INTO entry_action (entry_id, revision, action, commands, instead) VALUES (?, ?, ?, ?, ?)",
      id,
      revision,
      action.action,
      JSON.stringify(action.commands),
      action.instead ?? null,
    );
  }
  for (const [kind, list] of [
    ["trigger", f.triggers],
    ["example", f.examples],
  ] as const) {
    for (const phrase of list) {
      run(
        db,
        "INSERT INTO entry_phrase (entry_id, revision, kind, phrase) VALUES (?, ?, ?, ?)",
        id,
        revision,
        kind,
        phrase,
      );
    }
  }
}

export interface CreateOptions {
  readonly actor?: string;
  /** Only for seeding fixtures and imports: when the fact was last confirmed. */
  readonly lastConfirmed?: string;
  /** Why the first version exists: said of an entry that replaces another. */
  readonly reason?: string;
}

function insertEntry(db: BrainDb, e: ParsedEntryInput, options: CreateOptions): void {
  const projectId = projectOfScope(e.scope, e.scopeKey);
  if (projectId !== null && getProject(db, projectId) === null) {
    throw new NotFoundError(`Project ${projectId}`);
  }
  if (e.variantOf !== null) mustGet(db, e.variantOf);
  if (row(db, "SELECT 1 AS x FROM tombstone WHERE entry_id = ?", e.id) !== undefined) {
    throw new Error(`The id ${e.id} belonged to a deleted entry and cannot be reused.`);
  }
  if (row(db, "SELECT 1 AS x FROM entry WHERE id = ?", e.id) !== undefined) {
    throw new Error(`An entry with id ${e.id} already exists. Revise or supersede it instead.`);
  }
  run(
    db,
    `INSERT INTO entry (id, type, scope, scope_key, project_id, state, variant_of, current_revision, created_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, 1, ?)`,
    e.id,
    e.type,
    e.scope,
    e.scopeKey,
    projectId,
    e.variantOf,
    iso(db),
  );
  insertRevision(db, e.id, 1, e, options.reason ?? null, options.lastConfirmed ?? iso(db));
  reindex(db, e.id);
  audit(db, options.actor ?? "owner", "entry.created", e.id, { scope: e.scope, type: e.type });
}

/** Add a new approved entry. A variant (`variantOf`) lives beside the entry it is a variant of. */
export function createEntry(
  db: BrainDb,
  input: EntryInput,
  options: CreateOptions = {},
): EntryRecord {
  const e = EntryInput.parse(input);
  return withTransaction(db, () => {
    insertEntry(db, e, options);
    return mustGet(db, e.id);
  });
}

export type EntryPatch = Partial<RevisionFields>;

/**
 * Change an entry by adding a revision. The earlier revision stays as history.
 * `expectedRevision` must be the revision the caller read; otherwise the write is refused.
 */
export function reviseEntry(
  db: BrainDb,
  id: string,
  expectedRevision: number,
  patch: EntryPatch,
  reason: string,
  actor = "owner",
): EntryRecord {
  return withTransaction(db, () => {
    const current = mustGet(db, id);
    if (current.revision !== expectedRevision) {
      throw new StaleWriteError(id, expectedRevision, current.revision);
    }
    if (current.state !== "active") {
      throw new Error(`Entry ${id} is ${current.state} and cannot be revised.`);
    }
    const next = current.revision + 1;
    const fields: RevisionFields = { ...current, ...patch };
    if (fields.text.trim() === "" || fields.triggers.length === 0) {
      throw new Error("An entry needs text and at least one trigger.");
    }
    if (fields.action && current.type !== "constraint") {
      throw new Error("Only a constraint carries a command rule.");
    }
    if (fields.source === "inferred" && fields.confidence > 3) {
      throw new Error("An inferred entry cannot exceed confidence 3.");
    }
    insertRevision(db, id, next, fields, reason, iso(db));
    run(db, "UPDATE entry SET current_revision = ? WHERE id = ?", next, id);
    reindex(db, id);
    audit(db, actor, "entry.revised", id, { revision: next, reason });
    closeCheckFlags(db, id, "system");
    if (current.stability === "bedrock") recheckDependents(db, id);
    return mustGet(db, id);
  });
}

/** Replace `oldId` with a new entry. The old one is kept, marked superseded, and points forward. */
export function supersedeEntry(
  db: BrainDb,
  oldId: string,
  replacement: EntryInput,
  reason: string,
  actor = "owner",
): EntryRecord {
  const e = EntryInput.parse(replacement);
  return withTransaction(db, () => {
    const old = mustGet(db, oldId);
    if (old.state !== "active") throw new Error(`Entry ${oldId} is ${old.state}, not active.`);
    insertEntry(db, e, { actor, reason });
    run(db, "UPDATE entry SET state = 'superseded', superseded_by = ? WHERE id = ?", e.id, oldId);
    reindex(db, oldId);
    audit(db, actor, "entry.superseded", oldId, { by: e.id, reason });
    closeCheckFlags(db, oldId, "system");
    retireDisputes(db, oldId);
    if (old.stability === "bedrock") {
      recheckDependents(db, oldId);
      moveDependencies(db, oldId, e.id);
    }
    return mustGet(db, e.id);
  });
}

/** A bedrock fact changed: the drifting facts declared to rest on it need checking again. */
function recheckDependents(db: BrainDb, id: string): void {
  for (const dependent of dependentsOf(db, id)) {
    const found = getEntry(db, dependent);
    if (found === null || found.state !== "active" || found.stability !== "drift") continue;
    recordCheck(db, found.id, found.revision, "recheck");
  }
}

/** What rested on a replaced entry now rests on its replacement. */
function moveDependencies(db: BrainDb, from: string, to: string): void {
  run(db, "UPDATE OR IGNORE entry_depends SET on_entry_id = ? WHERE on_entry_id = ?", to, from);
  run(db, "DELETE FROM entry_depends WHERE on_entry_id = ?", from);
}

/** Take an entry out of normal retrieval. Its history stays. */
export function archiveEntry(db: BrainDb, id: string, actor = "owner"): void {
  withTransaction(db, () => {
    mustGet(db, id);
    run(db, "UPDATE entry SET state = 'archived' WHERE id = ?", id);
    reindex(db, id);
    audit(db, actor, "entry.archived", id);
    closeCheckFlags(db, id, "system");
    retireDisputes(db, id);
  });
}

/**
 * Privacy deletion: the content of every revision is removed. What remains is the tombstone
 * (id, time, actor type, category) and an entry shell so links to it do not dangle.
 *
 * The text also lives in what led to the entry and what was said about it, so those are emptied
 * too: the payload, decision reason and evidence of every proposal that made, changed or
 * targeted the entry (and of any proposal in `alsoProposals`, which the caller found to carry
 * the same text), the reasons of the marks on it, and the reasoning of assessments about it.
 * The rows themselves stay, so the history of who decided what is not lost.
 */
export function privacyDelete(
  db: BrainDb,
  id: string,
  actorType: string,
  category: string,
  alsoProposals: readonly number[] = [],
): void {
  withTransaction(db, () => {
    mustGet(db, id);
    const proposals = new Set<number>([
      ...rows(
        db,
        "SELECT id FROM proposal WHERE target_entry_id = ? OR result_entry_id = ?",
        id,
        id,
      ).map((r) => int(r, "id")),
      ...alsoProposals,
    ]);
    for (const proposal of proposals) {
      run(db, "UPDATE proposal SET payload = '{}', decision_reason = NULL WHERE id = ?", proposal);
      run(db, "DELETE FROM evidence_reference WHERE proposal_id = ?", proposal);
      run(db, "DELETE FROM finding_verification WHERE proposal_id = ?", proposal);
      run(
        db,
        `UPDATE review_assessment SET reasoning = ''
         WHERE item_id IN (SELECT id FROM review_item WHERE proposal_id = ?)`,
        proposal,
      );
      run(db, "UPDATE audit_event SET detail = '{}' WHERE subject = ?", `p${String(proposal)}`);
    }
    run(db, "UPDATE feedback_event SET reason = '' WHERE entry_id = ?", id);
    run(
      db,
      `UPDATE review_assessment SET reasoning = ''
       WHERE item_id IN (SELECT id FROM review_item WHERE entry_id = ?)`,
      id,
    );
    run(db, "DELETE FROM entry_fts WHERE entry_id = ?", id);
    run(db, "DELETE FROM entry_phrase WHERE entry_id = ?", id);
    run(
      db,
      `UPDATE entry_revision SET text = '', verify = NULL, fits = NULL, reason = NULL,
         content_hash = '' WHERE entry_id = ?`,
      id,
    );
    run(db, "DELETE FROM evidence_reference WHERE entry_id = ?", id);
    forgetMemoryRecords(db, [id]);
    // Why a replacement was made may quote either side of it: the first version of whatever
    // replaced this entry, and the log of whatever this entry replaced.
    run(
      db,
      `UPDATE entry_revision SET reason = NULL WHERE revision = 1 AND entry_id IN (
         SELECT superseded_by FROM entry WHERE id = ?1
         UNION SELECT json_extract(detail, '$.by') FROM audit_event
           WHERE subject = ?1 AND kind = 'entry.superseded')`,
      id,
    );
    run(
      db,
      `UPDATE audit_event SET detail = json_remove(detail, '$.reason')
         WHERE kind = 'entry.superseded' AND json_extract(detail, '$.by') = ?`,
      id,
    );
    run(db, "UPDATE entry SET state = 'deleted' WHERE id = ?", id);
    // No trace keeps a write about what was forgotten. The audit rows stay, emptied; a past
    // retrieval keeps the id (never the text), and a trace says the entry is deleted.
    forgetWriteEvents(db, [id, ...[...proposals].map((p) => `p${String(p)}`)]);
    run(
      db,
      "INSERT OR REPLACE INTO tombstone (entry_id, deleted_at, actor_type, category) VALUES (?, ?, ?, ?)",
      id,
      iso(db),
      actorType,
      category,
    );
    // Earlier audit rows about this entry may quote its content (a change reason, say).
    run(db, "UPDATE audit_event SET detail = '{}' WHERE subject = ?", id);
    audit(db, actorType, "entry.deleted", id, { category });
  });
  // Outside the transaction: empty the write-ahead log, which still holds the old pages.
  checkpoint(db);
}

/** Undo of a supersede: the replaced entry is active again and no longer points forward. */
export function restoreSuperseded(db: BrainDb, oldId: string, actor = "owner"): void {
  withTransaction(db, () => {
    const old = mustGet(db, oldId);
    if (old.state !== "superseded") {
      throw new Error(`Entry ${oldId} is ${old.state}, not superseded.`);
    }
    run(db, "UPDATE entry SET state = 'active', superseded_by = NULL WHERE id = ?", oldId);
    reindex(db, oldId);
    audit(db, actor, "entry.restored", oldId);
    // What rested on the replacement rests on this fact again.
    if (old.stability === "bedrock" && old.supersededBy !== null) {
      recheckDependents(db, old.supersededBy);
      moveDependencies(db, old.supersededBy, oldId);
    }
  });
}

/** Whether this entry was replaced because it lost a dispute to what replaced it. */
function lostDispute(db: BrainDb, entry: EntryRecord): boolean {
  return (
    entry.supersededBy !== null &&
    row(
      db,
      `SELECT 1 AS x FROM dispute WHERE winner_id = ? AND (a_id = ? OR b_id = ?)`,
      entry.supersededBy,
      entry.id,
      entry.id,
    ) !== undefined
  );
}

/**
 * The newest version in the chain of replacements that starts after `entry`. The chain stops
 * at a lost dispute: what won it is another statement, not a later version of this one.
 */
function chainHead(db: BrainDb, entry: EntryRecord): EntryRecord {
  const seen = new Set([entry.id]);
  let head = entry;
  while (head.state === "superseded" && head.supersededBy !== null && !lostDispute(db, head)) {
    if (seen.has(head.supersededBy)) break;
    seen.add(head.supersededBy);
    head = mustGet(db, head.supersededBy);
  }
  return head;
}

/**
 * The newest version that reinstating this replaced entry would retire, or null when it would
 * retire none: it is not replaced, or nothing active stands in its chain.
 */
export function retiredByReinstating(db: BrainDb, id: string): EntryRecord | null {
  const entry = getEntry(db, id);
  if (entry === null || entry.state !== "superseded") return null;
  const head = chainHead(db, entry);
  return head.id !== id && head.state === "active" ? head : null;
}

/**
 * Bring an archived or replaced entry back into use, on the owner's word that it holds. An
 * archived one is made active again. A replaced one takes the place of whatever now heads its
 * chain, so there is one active version and no circle. One that lost a dispute, to a check or
 * to the owner's answer, comes back beside the winner and retires nothing. Either way it counts
 * as checked.
 */
export function reinstateEntry(db: BrainDb, id: string, actor = "owner"): EntryRecord {
  return withTransaction(db, () => {
    const entry = mustGet(db, id);
    if (entry.state !== "archived" && entry.state !== "superseded") {
      throw new Error(
        `Entry ${id} is ${entry.state}. Only an archived or replaced one comes back.`,
      );
    }
    const head = chainHead(db, entry);
    run(db, "UPDATE entry SET state = 'active', superseded_by = NULL WHERE id = ?", id);
    reindex(db, id);
    // Bringing a reversed decision back takes the reversal back with it.
    run(
      db,
      "UPDATE decision_record SET reversed_at = NULL, reversal_reason = NULL WHERE entry_id = ?",
      id,
    );
    audit(db, actor, "entry.reinstated", id, { was: entry.state });
    if (entry.state === "superseded" && head.id !== id && head.state === "active") {
      const reason = "an earlier version was reinstated";
      run(db, "UPDATE entry SET state = 'superseded', superseded_by = ? WHERE id = ?", id, head.id);
      reindex(db, head.id);
      audit(db, actor, "entry.superseded", head.id, { by: id, reason });
      retireItemsOfEntry(db, head.id, "system");
      retireDisputes(db, head.id);
      if (head.stability === "bedrock") {
        recheckDependents(db, head.id);
        moveDependencies(db, head.id, id);
      }
    }
    recordCheck(db, id, entry.revision, "passed");
    return mustGet(db, id);
  });
}

/**
 * The entry that reinstating this one would put it beside: the version now in use of whatever
 * won a dispute against it or against a later version of it. Null when there is none.
 */
export function winnerBeside(db: BrainDb, id: string): string | null {
  const entry = getEntry(db, id);
  if (entry?.state !== "superseded") return null;
  const loser = chainHead(db, entry);
  if (loser.supersededBy === null || !lostDispute(db, loser)) return null;
  const winner = chainHead(db, mustGet(db, loser.supersededBy));
  return winner.state === "active" ? winner.id : null;
}

/** The fields an entry had at one of its revisions, for restoring them as a new revision. */
export function entryAtRevision(db: BrainDb, id: string, revision: number): RevisionFields | null {
  const r = row(
    db,
    "SELECT * FROM entry_revision WHERE entry_id = ? AND revision = ?",
    id,
    revision,
  );
  if (r === undefined) return null;
  return {
    text: text(r, "text"),
    triggers: phrases(db, id, revision, "trigger"),
    examples: phrases(db, id, revision, "example"),
    stability: text(r, "stability") as Stability,
    source: text(r, "source") as Source,
    confidence: int(r, "confidence"),
    critical: int(r, "critical") === 1,
    sensitive: int(r, "sensitive") === 1,
    verify: textOrNull(r, "verify"),
    fits: textOrNull(r, "fits"),
    action: ruleOf(db, id, revision),
  };
}

export function revisionHistory(db: BrainDb, id: string): RevisionRecord[] {
  return rows(
    db,
    `SELECT entry_id, revision, text, status, reason, content_hash, created_at
     FROM entry_revision WHERE entry_id = ? ORDER BY revision`,
    id,
  ).map((r) => ({
    entryId: text(r, "entry_id"),
    revision: int(r, "revision"),
    text: text(r, "text"),
    status: text(r, "status"),
    reason: textOrNull(r, "reason"),
    contentHash: text(r, "content_hash"),
    createdAt: text(r, "created_at"),
  }));
}

/**
 * The `entry_fts` MATCH string for a free-text query: its words, stopwords left out unless they
 * are all there is, each quoted and joined with OR. Null when the query has no word to match.
 * Words are letters and digits only, so no query can break the match syntax.
 */
export function ftsMatch(query: string): string | null {
  const all = [...new Set(words(query))].filter((w) => w.length > 1 || /\d/.test(w));
  // Stopwords match nearly every entry and crowd real matches out of the candidate limit.
  const content = all.filter((w) => !isStopword(w));
  const terms = content.length > 0 ? content : all;
  return terms.length === 0 ? null : terms.map((t) => `"${t}"`).join(" OR ");
}

export interface ScopeFilter {
  /** The project whose knowledge may be read; null means instance knowledge only. */
  readonly project: ProjectRecord | null;
}

/**
 * Active entries that share at least one word with the query and that this scope may read:
 * instance entries, entries of the project's domains, and the project's own entries.
 * Other projects' entries are never returned, whatever the query says.
 * A `limit` of -1 means no limit (SQLite reads a negative LIMIT that way).
 */
export function searchEntries(
  db: BrainDb,
  query: string,
  filter: ScopeFilter,
  limit = 60,
  criticalOnly = false,
  eligible?: (scope: string, scopeKey: string, projectId: string | null, type: string) => boolean,
): EntryRecord[] {
  const match = ftsMatch(query);
  if (match === null) return [];
  const project = filter.project;
  const domains = project?.domains ?? [];
  const domainClause =
    domains.length === 0 ? "0" : `e.scope_key IN (${domains.map(() => "?").join(", ")})`;
  if (eligible !== undefined) {
    db.sqlite.function("critical_eligible", (scope, scopeKey, projectId, type) =>
      typeof scope === "string" &&
      typeof scopeKey === "string" &&
      (typeof projectId === "string" || projectId === null) &&
      typeof type === "string" &&
      eligible(scope, scopeKey, projectId, type)
        ? 1
        : 0,
    );
  }
  const sql = `${ENTRY_SELECT}
    JOIN entry_fts f ON f.entry_id = e.id
    WHERE entry_fts MATCH ? AND e.state = 'active' AND r.status = 'approved'
      ${criticalOnly ? "AND r.critical = 1 AND r.sensitive = 0" : ""}
      ${eligible === undefined ? "" : "AND critical_eligible(e.scope, e.scope_key, e.project_id, e.type) = 1"}
      AND ( e.scope = 'instance'
         OR (e.scope = 'domain' AND ${domainClause})
         OR (e.scope IN ('project', 'area') AND e.project_id = ?) )
    ORDER BY bm25(entry_fts, 0.0, 3.0, 1.0), e.id
    LIMIT ?`;
  return rows(db, sql, match, ...domains, project?.id ?? null, limit).map((r) =>
    entryFromRow(db, r),
  );
}

/** Every approved critical entry in use that `eligible` lets through. None is sensitive. */
export function criticalEntries(
  db: BrainDb,
  eligible: (scope: string, scopeKey: string, projectId: string | null, type: string) => boolean,
): EntryRecord[] {
  return rows(
    db,
    `${ENTRY_SELECT}
     WHERE e.state = 'active' AND r.status = 'approved' AND r.critical = 1 AND r.sensitive = 0
     ORDER BY e.id`,
  )
    .filter((r) =>
      eligible(
        text(r, "scope"),
        text(r, "scope_key"),
        textOrNull(r, "project_id"),
        text(r, "type"),
      ),
    )
    .map((r) => entryFromRow(db, r));
}

export function countEntries(db: BrainDb): number {
  return int(row(db, "SELECT COUNT(*) AS n FROM entry WHERE state = 'active'") ?? {}, "n");
}

// ---------------------------------------------------------------------------------------------
// Retrieval traces
// ---------------------------------------------------------------------------------------------

export interface TraceInput {
  readonly projectId: string | null;
  readonly lookupProjectId: string | null;
  /** The session that asked, when known, so an outcome can later be tied to what it was shown. */
  readonly sessionId?: string | null | undefined;
  /** The task text is never stored, only its digest. */
  readonly taskText: string;
  readonly matchClass: string;
  readonly selected: readonly string[];
  readonly rejected: readonly string[];
  readonly tokens: number;
  readonly overflow: boolean;
}

export function addTrace(db: BrainDb, t: TraceInput): number {
  const insert = db.sqlite.prepare(
    `INSERT INTO retrieval_trace (at, project_id, lookup_project_id, frame_digest, match_class,
       selected, rejected, tokens, overflow, session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const added = insert.run(
    iso(db),
    t.projectId,
    t.lookupProjectId,
    sha256(t.taskText),
    t.matchClass,
    JSON.stringify(t.selected),
    JSON.stringify(t.rejected),
    t.tokens,
    t.overflow ? 1 : 0,
    t.sessionId ?? null,
  );
  return Number(added.lastInsertRowid);
}

// ---------------------------------------------------------------------------------------------
// Artifacts (tracked plans and documents)
// ---------------------------------------------------------------------------------------------

function artifactFromRow(db: BrainDb, r: Row): ArtifactRecord {
  const id = text(r, "id");
  const latest = row(
    db,
    "SELECT version, snapshot_path FROM artifact_version WHERE artifact_id = ? ORDER BY version DESC LIMIT 1",
    id,
  );
  return {
    id,
    projectId: text(r, "project_id"),
    kind: text(r, "kind") as ArtifactKind,
    title: text(r, "title"),
    phase: textOrNull(r, "phase"),
    originHost: text(r, "origin_host"),
    originPath: text(r, "origin_path"),
    status: text(r, "status") as ArtifactRecord["status"],
    versions: latest === undefined ? 0 : int(latest, "version"),
    latestSnapshot: latest === undefined ? null : text(latest, "snapshot_path"),
    updatedAt: text(r, "updated_at"),
  };
}

export interface ArtifactInput {
  readonly id: string;
  readonly projectId: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly phase: string | null;
  readonly originHost: string;
  readonly originPath: string;
  readonly status: ArtifactRecord["status"];
  readonly sessionId: string | null;
  readonly headings: string;
  readonly extract: string;
}

/** Record an artifact, or update the one already tracked for the same project and path. */
export function saveArtifact(db: BrainDb, a: ArtifactInput, actor = "owner"): ArtifactRecord {
  return withTransaction(db, () => {
    if (getProject(db, a.projectId) === null) throw new NotFoundError(`Project ${a.projectId}`);
    const existing = row(
      db,
      "SELECT id FROM artifact WHERE project_id = ? AND origin_path = ?",
      a.projectId,
      a.originPath,
    );
    const id = existing === undefined ? a.id : text(existing, "id");
    const now = iso(db);
    run(
      db,
      `INSERT INTO artifact (id, project_id, kind, title, phase, origin_host, origin_path, status,
         session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, title = excluded.title,
         phase = excluded.phase, status = excluded.status, updated_at = excluded.updated_at`,
      id,
      a.projectId,
      a.kind,
      a.title,
      a.phase,
      a.originHost,
      a.originPath,
      a.status,
      a.sessionId,
      now,
      now,
    );
    run(db, "DELETE FROM artifact_fts WHERE artifact_id = ?", id);
    run(
      db,
      "INSERT INTO artifact_fts (artifact_id, title, headings, extract) VALUES (?, ?, ?, ?)",
      id,
      [a.title, a.kind, a.phase ?? ""].join(" "),
      a.headings,
      a.extract,
    );
    audit(db, actor, "artifact.saved", id, { status: a.status });
    return getArtifact(db, id) as ArtifactRecord;
  });
}

/** Add an archived copy as a new version, unless the latest version already has this content. */
export function addArtifactVersion(
  db: BrainDb,
  artifactId: string,
  contentHash: string,
  snapshotPath: string,
  size: number,
): boolean {
  return withTransaction(db, () => {
    const latest = row(
      db,
      "SELECT version, content_hash FROM artifact_version WHERE artifact_id = ? ORDER BY version DESC LIMIT 1",
      artifactId,
    );
    if (latest !== undefined && text(latest, "content_hash") === contentHash) return false;
    const version = latest === undefined ? 1 : int(latest, "version") + 1;
    run(
      db,
      `INSERT INTO artifact_version (artifact_id, version, content_hash, snapshot_path, size, captured_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      artifactId,
      version,
      contentHash,
      snapshotPath,
      size,
      iso(db),
    );
    audit(db, "system", "artifact.version", artifactId, { version });
    return true;
  });
}

export function setArtifactStatus(db: BrainDb, id: string, status: ArtifactRecord["status"]): void {
  run(db, "UPDATE artifact SET status = ?, updated_at = ? WHERE id = ?", status, iso(db), id);
}

export function getArtifact(db: BrainDb, id: string): ArtifactRecord | null {
  const r = row(db, "SELECT * FROM artifact WHERE id = ?", id);
  return r === undefined ? null : artifactFromRow(db, r);
}

export function listArtifacts(db: BrainDb, projectId: string): ArtifactRecord[] {
  return rows(
    db,
    "SELECT * FROM artifact WHERE project_id = ? ORDER BY updated_at DESC, id",
    projectId,
  ).map((r) => artifactFromRow(db, r));
}

export interface ArtifactVersionRecord {
  readonly version: number;
  readonly contentHash: string;
  readonly snapshotPath: string;
  readonly size: number;
  readonly capturedAt: string;
}

export function artifactVersions(db: BrainDb, id: string): ArtifactVersionRecord[] {
  return rows(db, "SELECT * FROM artifact_version WHERE artifact_id = ? ORDER BY version", id).map(
    (r) => ({
      version: int(r, "version"),
      contentHash: text(r, "content_hash"),
      snapshotPath: text(r, "snapshot_path"),
      size: int(r, "size"),
      capturedAt: text(r, "captured_at"),
    }),
  );
}

/** The words an artifact can be found by: title, kind, phase and headings. */
export function artifactSearchText(db: BrainDb, id: string): { title: string; headings: string } {
  const r = row(db, "SELECT title, headings FROM artifact_fts WHERE artifact_id = ?", id);
  return {
    title: r === undefined ? "" : text(r, "title"),
    headings: r === undefined ? "" : text(r, "headings"),
  };
}

export function countArtifacts(db: BrainDb): number {
  return int(row(db, "SELECT COUNT(*) AS n FROM artifact") ?? {}, "n");
}

/** Seeding only: record that `oldId` was replaced by `byId`, both already present. */
export function markSuperseded(db: BrainDb, oldId: string, byId: string, actor = "owner"): void {
  withTransaction(db, () => {
    mustGet(db, oldId);
    mustGet(db, byId);
    run(db, "UPDATE entry SET state = 'superseded', superseded_by = ? WHERE id = ?", byId, oldId);
    reindex(db, oldId);
    audit(db, actor, "entry.superseded", oldId, { by: byId });
    retireDisputes(db, oldId);
  });
}

/**
 * Replace an entry with one that is already there: how a dispute is settled. The loser's open
 * review items and other disputes have nothing left to decide.
 */
export function supersedeByExisting(
  db: BrainDb,
  oldId: string,
  byId: string,
  reason: string,
  actor = "owner",
): void {
  withTransaction(db, () => {
    const old = mustGet(db, oldId);
    if (old.state !== "active") throw new Error(`Entry ${oldId} is ${old.state}, not active.`);
    if (oldId === byId || mustGet(db, byId).state !== "active") {
      throw new Error(`Entry ${byId} cannot replace ${oldId}.`);
    }
    run(db, "UPDATE entry SET state = 'superseded', superseded_by = ? WHERE id = ?", byId, oldId);
    reindex(db, oldId);
    audit(db, actor, "entry.superseded", oldId, { by: byId, reason });
    retireItemsOfEntry(db, oldId, "system");
    retireDisputes(db, oldId);
    if (old.stability === "bedrock") {
      recheckDependents(db, oldId);
      moveDependencies(db, oldId, byId);
    }
  });
}

/** Every active entry whose current version says it drifts: the ones that can age out. */
export function activeEntries(db: BrainDb): EntryRecord[] {
  return rows(db, ENTRY_SELECT + " WHERE e.state = 'active' ORDER BY e.id").map((r) =>
    entryFromRow(db, r),
  );
}

export function activeDriftingEntries(db: BrainDb): EntryRecord[] {
  return rows(
    db,
    ENTRY_SELECT + " WHERE e.state = 'active' AND r.stability = 'drift' ORDER BY e.id",
  ).map((r) => entryFromRow(db, r));
}

/**
 * Every entry on one rung, for inspection and export. Not a retrieval path.
 * Project and area entries are selected by exact project id, never by a text pattern.
 */
export function entriesOfScope(db: BrainDb, scope: Scope, projectId?: string): EntryRecord[] {
  const found =
    projectId === undefined
      ? rows(db, ENTRY_SELECT + " WHERE e.scope = ? ORDER BY e.state, e.id", scope)
      : rows(
          db,
          ENTRY_SELECT + " WHERE e.scope = ? AND e.project_id = ? ORDER BY e.state, e.id",
          scope,
          projectId,
        );
  return found.map((r) => entryFromRow(db, r));
}

/**
 * Record a trace without ever getting in the way of the read it describes: it waits only briefly
 * for another writer and gives up silently if the store is locked or read-only. Returns the row
 * it added, or null.
 */
export function addTraceBestEffort(db: BrainDb, t: TraceInput): number | null {
  return briefly(db, () => addTrace(db, t));
}
