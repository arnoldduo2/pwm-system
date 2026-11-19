/**
 * Schema migrations. Entry i takes the schema from version i to version i + 1.
 * Never edit a shipped entry: append a new one.
 */
export const MIGRATIONS: readonly string[] = [
  // v1: projects, entries with immutable revisions, search index, audit, traces.
  `
  CREATE TABLE project (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL CHECK (visibility IN ('shared-on-request', 'private')),
    created_at TEXT NOT NULL
  );
  CREATE TABLE project_root (
    root TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project(id)
  );
  CREATE TABLE project_alias (
    project_id TEXT NOT NULL REFERENCES project(id),
    alias TEXT NOT NULL,
    PRIMARY KEY (project_id, alias)
  );
  CREATE TABLE project_domain (
    project_id TEXT NOT NULL REFERENCES project(id),
    domain TEXT NOT NULL,
    PRIMARY KEY (project_id, domain)
  );

  CREATE TABLE entry (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('fact', 'decision', 'procedure', 'constraint', 'skill')),
    scope TEXT NOT NULL CHECK (scope IN ('instance', 'domain', 'project', 'area')),
    scope_key TEXT NOT NULL DEFAULT '',
    project_id TEXT REFERENCES project(id),
    state TEXT NOT NULL CHECK (state IN ('active', 'superseded', 'archived', 'deleted')),
    superseded_by TEXT REFERENCES entry(id),
    variant_of TEXT REFERENCES entry(id),
    current_revision INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX entry_scope ON entry (scope, scope_key, state);

  CREATE TABLE entry_revision (
    entry_id TEXT NOT NULL REFERENCES entry(id),
    revision INTEGER NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'rejected')),
    source TEXT NOT NULL CHECK (source IN ('stated', 'observed', 'inferred')),
    confidence INTEGER NOT NULL CHECK (confidence BETWEEN 1 AND 5),
    stability TEXT NOT NULL CHECK (stability IN ('bedrock', 'decision', 'drift')),
    critical INTEGER NOT NULL CHECK (critical IN (0, 1)),
    sensitive INTEGER NOT NULL CHECK (sensitive IN (0, 1)),
    verify TEXT,
    fits TEXT,
    reason TEXT,
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_confirmed TEXT NOT NULL,
    PRIMARY KEY (entry_id, revision)
  );
  CREATE TABLE entry_phrase (
    entry_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('trigger', 'example')),
    phrase TEXT NOT NULL,
    FOREIGN KEY (entry_id, revision) REFERENCES entry_revision(entry_id, revision)
  );
  CREATE INDEX entry_phrase_entry ON entry_phrase (entry_id, revision);

  CREATE VIRTUAL TABLE entry_fts USING fts5 (
    entry_id UNINDEXED, phrases, text, tokenize = 'porter unicode61'
  );

  CREATE TABLE proposal (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT REFERENCES project(id),
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    source_class TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'approved', 'rejected')),
    created_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE TABLE evidence_reference (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    proposal_id INTEGER REFERENCES proposal(id),
    entry_id TEXT REFERENCES entry(id),
    kind TEXT NOT NULL,
    pointer TEXT NOT NULL,
    digest TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE tombstone (
    entry_id TEXT PRIMARY KEY,
    deleted_at TEXT NOT NULL,
    actor_type TEXT NOT NULL,
    category TEXT NOT NULL
  );
  CREATE TABLE audit_event (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    kind TEXT NOT NULL,
    subject TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}'
  );
  CREATE TABLE retrieval_trace (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    project_id TEXT,
    lookup_project_id TEXT,
    frame_digest TEXT NOT NULL,
    match_class TEXT NOT NULL,
    selected TEXT NOT NULL,
    rejected TEXT NOT NULL,
    tokens INTEGER NOT NULL,
    overflow INTEGER NOT NULL
  );
  `,
  // v2: tracked plans and other artifacts, with versions kept as archived copies.
  `
  CREATE TABLE artifact (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project(id),
    kind TEXT NOT NULL CHECK (kind IN ('plan', 'workflow', 'spec', 'report', 'other')),
    title TEXT NOT NULL,
    phase TEXT,
    origin_host TEXT NOT NULL DEFAULT '',
    origin_path TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('live', 'archived', 'source-missing', 'pointer-only')),
    session_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, origin_path)
  );
  CREATE TABLE artifact_version (
    artifact_id TEXT NOT NULL REFERENCES artifact(id),
    version INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    snapshot_path TEXT NOT NULL,
    size INTEGER NOT NULL,
    captured_at TEXT NOT NULL,
    PRIMARY KEY (artifact_id, version)
  );
  CREATE VIRTUAL TABLE artifact_fts USING fts5 (
    artifact_id UNINDEXED, title, headings, extract, tokenize = 'porter unicode61'
  );
  `,
  // v3: removed text is wiped from the search indexes, not just unlinked.
  `
  INSERT INTO entry_fts (entry_fts, rank) VALUES ('secure-delete', 1);
  INSERT INTO artifact_fts (artifact_fts, rank) VALUES ('secure-delete', 1);
  `,
  // v4: sessions, their checkpoints and records, and short-lived activity notes.
  `
  CREATE TABLE session (
    id TEXT PRIMARY KEY,
    host TEXT NOT NULL,
    host_session_id TEXT NOT NULL,
    project_id TEXT REFERENCES project(id),
    role TEXT NOT NULL DEFAULT '',
    cwd TEXT NOT NULL,
    started_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    ended_at TEXT,
    prompts_since_record INTEGER NOT NULL DEFAULT 0,
    transcript_pointer TEXT,
    UNIQUE (host, host_session_id)
  );
  CREATE INDEX session_project ON session (project_id, last_seen_at);

  CREATE TABLE checkpoint (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES session(id),
    kind TEXT NOT NULL CHECK (kind IN ('start', 'progress', 'blocker', 'completion', 'handoff')),
    area TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX checkpoint_session ON checkpoint (session_id, id);

  CREATE TABLE session_record (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES session(id),
    seq INTEGER NOT NULL,
    project_id TEXT REFERENCES project(id),
    trigger TEXT NOT NULL CHECK (trigger IN ('compaction', 'stopping-point', 'manual')),
    status TEXT NOT NULL CHECK (status IN ('in-progress', 'completed', 'blocked', 'abandoned')),
    title TEXT NOT NULL,
    span TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    transcript_pointer TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (session_id, seq)
  );
  CREATE INDEX session_record_project ON session_record (project_id, created_at);
  CREATE VIRTUAL TABLE session_record_fts USING fts5 (
    record_id UNINDEXED, title, text, tokenize = 'porter unicode61'
  );
  INSERT INTO session_record_fts (session_record_fts, rank) VALUES ('secure-delete', 1);

  CREATE TABLE activity_note (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES session(id),
    project_id TEXT REFERENCES project(id),
    topic TEXT NOT NULL,
    asked TEXT NOT NULL,
    result_pointer TEXT NOT NULL DEFAULT '',
    host TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX activity_note_time ON activity_note (created_at);

  ALTER TABLE retrieval_trace ADD COLUMN session_id TEXT;
  `,
];
