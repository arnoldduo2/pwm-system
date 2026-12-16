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
  // v5: learning. Proposals and evidence are rebuilt (SQLite cannot change a CHECK), then
  // feedback, the review queue, the block list, chat-approval tickets and role grants.
  // Order matters with foreign keys on: build both new tables, drop child then parent, rename
  // parent then child. Session ids are plain text with no foreign key, as in retrieval_trace.
  `
  PRAGMA defer_foreign_keys = ON;
  CREATE TABLE proposal_v5 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT REFERENCES project(id),
    kind TEXT NOT NULL CHECK (kind IN ('new-entry', 'revision', 'supersede', 'pitfall', 'promotion', 'import-edit')),
    payload TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('instance', 'domain', 'project', 'area')),
    scope_key TEXT NOT NULL DEFAULT '',
    target_entry_id TEXT REFERENCES entry(id),
    target_revision INTEGER,
    source_class TEXT NOT NULL CHECK (source_class IN ('stated', 'observed')),
    origin TEXT NOT NULL CHECK (origin IN ('agent', 'owner', 'session-record', 'import')),
    session_id TEXT,
    content_hash TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'approved', 'rejected', 'withdrawn')),
    assessment TEXT CHECK (assessment IN ('confirm', 'reject', 'escalate')),
    decided_by TEXT CHECK (decided_by IN ('owner-cli', 'owner-chat', 'approver-agent', 'proposer', 'system')),
    decided_grant TEXT,
    decided_session_id TEXT,
    decided_at TEXT,
    decision_reason TEXT,
    result_entry_id TEXT REFERENCES entry(id),
    result_revision INTEGER,
    undone_at TEXT,
    created_at TEXT NOT NULL,
    CHECK ((status = 'open') = (decided_at IS NULL)),
    CHECK ((status = 'open') = (decided_by IS NULL)),
    CHECK (undone_at IS NULL OR status = 'approved'),
    CHECK (decided_grant IS NULL OR decided_by = 'approver-agent')
  );
  INSERT INTO proposal_v5 (id, project_id, kind, payload, scope, scope_key, source_class, origin,
      content_hash, token_hash, status, decided_by, decided_at, created_at)
    SELECT id, project_id, kind, payload,
           CASE WHEN project_id IS NULL THEN 'instance' ELSE 'project' END, COALESCE(project_id, ''),
           source_class, 'owner', '', '', status, CASE WHEN status = 'open' THEN NULL ELSE 'owner-cli' END,
           CASE WHEN status = 'open' THEN NULL ELSE COALESCE(decided_at, created_at) END, created_at
    FROM proposal
    WHERE kind IN ('new-entry', 'revision', 'supersede', 'pitfall', 'promotion', 'import-edit')
      AND source_class IN ('stated', 'observed');
  CREATE TABLE evidence_reference_v5 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    proposal_id INTEGER REFERENCES proposal_v5(id),
    entry_id TEXT REFERENCES entry(id),
    kind TEXT NOT NULL CHECK (kind IN ('file', 'web', 'email', 'transcript', 'tool', 'rag', 'session-record', 'artifact', 'entry')),
    pointer TEXT NOT NULL,
    digest TEXT,
    created_at TEXT NOT NULL,
    CHECK (proposal_id IS NOT NULL OR entry_id IS NOT NULL)
  );
  INSERT INTO evidence_reference_v5 (id, proposal_id, entry_id, kind, pointer, digest, created_at)
    SELECT e.id, e.proposal_id, e.entry_id, e.kind, e.pointer, e.digest, e.created_at
    FROM evidence_reference e
    WHERE e.kind IN ('file', 'web', 'email', 'transcript', 'tool', 'rag', 'session-record', 'artifact', 'entry')
      AND (e.proposal_id IS NULL OR e.proposal_id IN (SELECT id FROM proposal_v5))
      AND (e.proposal_id IS NOT NULL OR e.entry_id IS NOT NULL);
  DROP TABLE evidence_reference;
  DROP TABLE proposal;
  ALTER TABLE proposal_v5 RENAME TO proposal;
  ALTER TABLE evidence_reference_v5 RENAME TO evidence_reference;
  CREATE INDEX proposal_queue ON proposal (status, project_id, created_at);
  CREATE INDEX proposal_hash ON proposal (content_hash);
  CREATE INDEX proposal_target ON proposal (target_entry_id);
  CREATE INDEX evidence_proposal ON evidence_reference (proposal_id);
  CREATE INDEX evidence_entry ON evidence_reference (entry_id);

  CREATE TABLE feedback_event (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id TEXT NOT NULL REFERENCES entry(id),
    kind TEXT NOT NULL CHECK (kind IN ('helpful', 'harmful')),
    severity INTEGER CHECK (severity BETWEEN 1 AND 5),
    weight REAL NOT NULL CHECK (weight >= 0),
    reason TEXT NOT NULL DEFAULT '',
    session_id TEXT,
    project_id TEXT REFERENCES project(id),
    source TEXT NOT NULL CHECK (source IN ('owner', 'agent', 'review-agent')),
    origin TEXT NOT NULL CHECK (origin IN ('mark', 'restatement')),
    status TEXT NOT NULL CHECK (status IN ('applied', 'pending-review', 'rejected')),
    created_at TEXT NOT NULL,
    CHECK ((kind = 'harmful') = (severity IS NOT NULL)),
    CHECK ((source = 'owner') = (session_id IS NULL))
  );
  CREATE UNIQUE INDEX feedback_one_per_session ON feedback_event (entry_id, session_id)
    WHERE session_id IS NOT NULL;
  CREATE INDEX feedback_entry ON feedback_event (entry_id, status, created_at);

  CREATE TABLE review_item (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('discovery', 'mark', 'flag')),
    reason TEXT NOT NULL CHECK (reason IN ('proposal', 'harmful-mark', 'unsure-restatement', 'contested-helpful', 'conflict', 'protected-entry', 'needs-owner')),
    project_id TEXT REFERENCES project(id),
    proposal_id INTEGER REFERENCES proposal(id),
    feedback_id INTEGER REFERENCES feedback_event(id),
    entry_id TEXT REFERENCES entry(id),
    raised_session_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('open', 'escalated', 'closed')),
    escalation TEXT CHECK (escalation IN ('born-flag', 'reviewer', 'disagreement', 'demotion', 'approver')),
    outcome TEXT CHECK (outcome IN ('confirmed', 'rejected', 'approved', 'withdrawn', 'restored', 'retired')),
    settled_by TEXT CHECK (settled_by IN ('review-agent', 'approver-agent', 'owner-cli', 'owner-chat', 'system')),
    created_at TEXT NOT NULL,
    settled_at TEXT,
    CHECK (kind <> 'discovery' OR proposal_id IS NOT NULL),
    CHECK (kind <> 'mark' OR feedback_id IS NOT NULL),
    CHECK (kind <> 'flag' OR state <> 'open'),
    CHECK (kind <> 'discovery' OR state <> 'escalated'),
    CHECK (state <> 'open' OR escalation IS NULL),
    CHECK (state <> 'escalated' OR escalation IS NOT NULL),
    CHECK ((state = 'closed') = (outcome IS NOT NULL)),
    CHECK ((state = 'closed') = (settled_at IS NOT NULL))
  );
  CREATE INDEX review_queue ON review_item (state, project_id, created_at);
  CREATE INDEX review_entry ON review_item (entry_id, state);
  CREATE INDEX review_feedback ON review_item (feedback_id);
  CREATE INDEX review_proposal ON review_item (proposal_id);

  CREATE TABLE review_assessment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES review_item(id),
    verdict TEXT NOT NULL CHECK (verdict IN ('confirm', 'reject', 'escalate')),
    reasoning TEXT NOT NULL,
    assessor TEXT NOT NULL CHECK (assessor IN ('review-agent', 'owner')),
    session_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX review_assessment_item ON review_assessment (item_id, id);

  CREATE TABLE blocked_content (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    content_hash TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('instance', 'domain', 'project', 'area', 'everywhere')),
    scope_key TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL CHECK (reason IN ('rejected-proposal', 'archived-entry', 'forgotten-entry')),
    proposal_id INTEGER,
    entry_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (content_hash, scope, scope_key)
  );
  CREATE INDEX blocked_token ON blocked_content (token_hash);

  CREATE TABLE approval_ticket (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    proposal_id INTEGER NOT NULL REFERENCES proposal(id),
    action TEXT NOT NULL CHECK (action IN ('approve', 'reject', 'resolve')),
    host TEXT NOT NULL,
    host_session_id TEXT NOT NULL,
    project_id TEXT REFERENCES project(id),
    content_hash TEXT NOT NULL,
    issued_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
  CREATE INDEX approval_ticket_proposal ON approval_ticket (proposal_id, action, used_at);

  CREATE TABLE role_grant (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('reviewer', 'approver')),
    project_id TEXT REFERENCES project(id),
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  );
  `,
  // v6: review fixes. A store that already ran v5 must not diverge, so these are a new step.
  // - `proposal` is rebuilt (SQLite cannot change a CHECK) to allow `owner-chat-unverified`,
  //   and gains `process_session_id`: the MCP server process that acted, kept beside the host
  //   session it adopted, so "your own session" holds even when adoption changes.
  // - Marks, review items and assessments gain the same process identity.
  // - A proposal carried over from schema 4 has no content hash and cannot be checked or
  //   applied; one still open is withdrawn by the system instead of waiting for ever.
  // Foreign keys are off during a migration and every reference is checked before commit, so
  // the children of `proposal` keep pointing at it by name.
  `
  CREATE TABLE proposal_v6 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT REFERENCES project(id),
    kind TEXT NOT NULL CHECK (kind IN ('new-entry', 'revision', 'supersede', 'pitfall', 'promotion', 'import-edit')),
    payload TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('instance', 'domain', 'project', 'area')),
    scope_key TEXT NOT NULL DEFAULT '',
    target_entry_id TEXT REFERENCES entry(id),
    target_revision INTEGER,
    source_class TEXT NOT NULL CHECK (source_class IN ('stated', 'observed')),
    origin TEXT NOT NULL CHECK (origin IN ('agent', 'owner', 'session-record', 'import')),
    session_id TEXT,
    process_session_id TEXT,
    content_hash TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'approved', 'rejected', 'withdrawn')),
    assessment TEXT CHECK (assessment IN ('confirm', 'reject', 'escalate')),
    decided_by TEXT CHECK (decided_by IN ('owner-cli', 'owner-chat', 'owner-chat-unverified', 'approver-agent', 'proposer', 'system')),
    decided_grant TEXT,
    decided_session_id TEXT,
    decided_at TEXT,
    decision_reason TEXT,
    result_entry_id TEXT REFERENCES entry(id),
    result_revision INTEGER,
    undone_at TEXT,
    created_at TEXT NOT NULL,
    CHECK ((status = 'open') = (decided_at IS NULL)),
    CHECK ((status = 'open') = (decided_by IS NULL)),
    CHECK (undone_at IS NULL OR status = 'approved'),
    CHECK (decided_grant IS NULL OR decided_by = 'approver-agent')
  );
  INSERT INTO proposal_v6 (id, project_id, kind, payload, scope, scope_key, target_entry_id,
      target_revision, source_class, origin, session_id, content_hash, token_hash, status,
      assessment, decided_by, decided_grant, decided_session_id, decided_at, decision_reason,
      result_entry_id, result_revision, undone_at, created_at)
    SELECT id, project_id, kind, payload, scope, scope_key, target_entry_id, target_revision,
      source_class, origin, session_id, content_hash, token_hash, status, assessment, decided_by,
      decided_grant, decided_session_id, decided_at, decision_reason, result_entry_id,
      result_revision, undone_at, created_at
    FROM proposal;
  DROP TABLE proposal;
  ALTER TABLE proposal_v6 RENAME TO proposal;
  CREATE INDEX proposal_queue ON proposal (status, project_id, created_at);
  CREATE INDEX proposal_hash ON proposal (content_hash);
  CREATE INDEX proposal_target ON proposal (target_entry_id);
  UPDATE proposal SET status = 'withdrawn', decided_by = 'system', decided_at = created_at,
      decision_reason = 'Carried over from schema 4 without the hashes a decision needs.'
    WHERE status = 'open' AND content_hash = '';
  ALTER TABLE feedback_event ADD COLUMN process_session_id TEXT;
  ALTER TABLE review_item ADD COLUMN raised_process_id TEXT;
  ALTER TABLE review_assessment ADD COLUMN process_session_id TEXT;
  `,
  // v7: the pilot records itself (Phase 5, slice 5.2.2).
  // - `session_file_event`: what a session read before its first edit of a task, and that edit.
  //   A path relative to the project root and a size; never content. A file outside the
  //   project has no path, only its size.
  // - `task_outcome`: the owner's answer, relayed by the session, to one question at the end of
  //   a task. It also marks where the session's next task starts.
  `
  CREATE TABLE session_file_event (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES session(id),
    project_id TEXT REFERENCES project(id),
    kind TEXT NOT NULL CHECK (kind IN ('read', 'edit')),
    path TEXT,
    bytes INTEGER NOT NULL CHECK (bytes >= 0),
    at TEXT NOT NULL
  );
  CREATE INDEX session_file_event_session ON session_file_event (session_id, at);
  CREATE TABLE task_outcome (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES session(id),
    project_id TEXT REFERENCES project(id),
    task TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('done-from-pack', 'needed-extra-reading', 'misled')),
    missing TEXT NOT NULL DEFAULT '',
    rule_missed INTEGER NOT NULL CHECK (rule_missed IN (0, 1)),
    other_session_helped INTEGER NOT NULL CHECK (other_session_helped IN (0, 1)),
    created_at TEXT NOT NULL
  );
  CREATE INDEX task_outcome_session ON task_outcome (session_id, created_at);
  CREATE INDEX task_outcome_project ON task_outcome (project_id, created_at);
  `,
  // v8: review fixes to the pilot's records. v7 already reached a live store, so these are a
  // new step.
  // - `session_file_event.after_outcome`: the id of the session's last task outcome when the event
  //   was recorded (0 before the first). It ties each read and edit to one task exactly, where
  //   times alone could tie in the same millisecond. Events from v7 count as before the first.
  // - `session_file_event.path` holds a hash of the path from now on, not the path itself: the
  //   report only needs to count a file once, and a name such as `.env` says something. Paths
  //   written under v7 are cleared here (such a read then counts as a file outside the project).
  // - `session.last_prompt_at`: when the owner last sent the session a prompt. A task outcome is
  //   accepted only after a prompt that came after the previous outcome.
  `
  ALTER TABLE session_file_event ADD COLUMN after_outcome INTEGER NOT NULL DEFAULT 0;
  UPDATE session_file_event SET path = NULL;
  ALTER TABLE session ADD COLUMN last_prompt_at TEXT;
  `,
  // v9: a project's memory files, found and kept current like git (Phase 5, stage 5.3).
  // One row per candidate file (relative to the project's first root): the role it was given and
  // why, the owner's override if any, the size and change time last seen (so an unchanged file is
  // never re-read), the content hash, a one-line summary, and the tracked document holding its
  // versions. A file with a secret-like name gets no row at all.
  `
  CREATE TABLE memory_file (
    project_id TEXT NOT NULL REFERENCES project(id),
    path TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('rules', 'status', 'tasks', 'plan', 'decisions', 'flags',
      'spec', 'reference', 'skipped')),
    reason TEXT NOT NULL,
    override TEXT CHECK (override IN ('include', 'exclude')),
    override_role TEXT,
    size INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    hash TEXT,
    summary TEXT NOT NULL DEFAULT '',
    artifact_id TEXT REFERENCES artifact(id),
    changed_at TEXT,
    checked_at TEXT NOT NULL,
    missing INTEGER NOT NULL DEFAULT 0 CHECK (missing IN (0, 1)),
    PRIMARY KEY (project_id, path)
  );
  CREATE INDEX memory_file_artifact ON memory_file (artifact_id);
  `,
  // v10: Project Brain records what sessions did, from their transcripts (Phase 5, stage 5.4).
  // - `session.transcript_offset`: how far into the session's transcript has been read, so each
  //   reading starts where the last one stopped.
  // - `session_record.trigger` gains `observed`: a record the plugin made from the transcript,
  //   not one the agent wrote. SQLite cannot change a CHECK, so the table is rebuilt; its search
  //   index refers to records by id and is unaffected.
  `
  ALTER TABLE session ADD COLUMN transcript_offset INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE session_record_v10 (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES session(id),
    seq INTEGER NOT NULL,
    project_id TEXT REFERENCES project(id),
    trigger TEXT NOT NULL CHECK (trigger IN ('compaction', 'stopping-point', 'manual', 'observed')),
    status TEXT NOT NULL CHECK (status IN ('in-progress', 'completed', 'blocked', 'abandoned')),
    title TEXT NOT NULL,
    span TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    transcript_pointer TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (session_id, seq)
  );
  INSERT INTO session_record_v10 SELECT id, session_id, seq, project_id, trigger, status, title,
    span, body, transcript_pointer, created_at FROM session_record;
  DROP TABLE session_record;
  ALTER TABLE session_record_v10 RENAME TO session_record;
  CREATE INDEX session_record_project ON session_record (project_id, created_at);
  `,
  // v11: the end-of-task capture ask (the Stop hook).
  // - `session.capture_offset`: how far into the transcript the last ask covered. It is the
  //   session's own place, apart from `transcript_offset`, so asking never changes what is
  //   observed and observing never changes what is asked.
  // - `task_capture`: one row per ask, so a report can count asks against the proposals and
  //   approvals that followed.
  `
  ALTER TABLE session ADD COLUMN capture_offset INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE task_capture (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES session(id),
    project_id TEXT REFERENCES project(id),
    asked_at TEXT NOT NULL,
    span_from INTEGER NOT NULL,
    span_to INTEGER NOT NULL,
    hints INTEGER NOT NULL CHECK (hints >= 0)
  );
  CREATE INDEX task_capture_session ON task_capture (session_id, asked_at);
  `,
  // v12: when the capture offset last moved forward. Whether the agent has already saved
  // something for a task is judged from this moment, so a save in one task (which moves the
  // offset without an ask) cannot silence the tasks after it. Null until the first move; the
  // session's start time stands in. Appended, not folded into v11: a store may already be at v11.
  `
  ALTER TABLE session ADD COLUMN capture_moved_at TEXT;
  `,
  // v13: a substantive task the agent had already saved for is not asked, but it is still a task
  // the ask was for. `task_capture.outcome` tells it ('saved') from an ask ('asked'), so the
  // report can count both; every earlier row was an ask.
  `
  ALTER TABLE task_capture ADD COLUMN outcome TEXT NOT NULL DEFAULT 'asked'
    CHECK (outcome IN ('asked', 'saved'));
  `,
  // v14: an opaque host-reported mark (e.g. the last message id) stored beside `capture_offset`,
  // so a host that reports lines instead of a transcript file can feed the same capture decision
  // core. Appended, not folded into v13: a store may already be at v13.
  `
  ALTER TABLE session ADD COLUMN capture_mark TEXT;
  `,
  // v15: how far a host-reported context has been observed, apart from `capture_mark` (the ask's
  // place), as `transcript_offset` is apart from `capture_offset`.
  `
  ALTER TABLE session ADD COLUMN observe_mark TEXT;
  `,
  // v16: variant-family expansion is keyed by the parent entry. Keep this separate so existing
  // stores receive the performance fix without rewriting their entry history.
  `
  CREATE INDEX entry_variant_of ON entry (variant_of, state);
  `,
  // v17: memory that ages and disagrees. Four tables of facts about entries, beside the
  // revisions: how much an entry is trusted is worked out from them when it is read, never
  // written into a revision. Nothing that exists is changed by this step.
  // - `entry_check`: the outcome of checking one revision's `verify` text, or "recheck".
  // - `entry_signal`: an explicit sign for or against an entry; one per entry per session.
  // - `entry_depends`: an owner-declared dependency, followed when a bedrock fact changes.
  // - `dispute`: two entries that disagree; one open row per unordered pair.
  `
  CREATE TABLE entry_check (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id TEXT NOT NULL REFERENCES entry(id),
    revision INTEGER NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('passed', 'failed', 'recheck')),
    at TEXT NOT NULL
  );
  CREATE INDEX entry_check_entry ON entry_check (entry_id, revision);
  CREATE TABLE entry_signal (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id TEXT NOT NULL REFERENCES entry(id),
    signal TEXT NOT NULL CHECK (signal IN ('accepted-unedited', 'approved-at-review', 'restated',
      'edited-back', 'overridden', 'rejected-proposal', 'unhelpful')),
    session_id TEXT,
    source TEXT NOT NULL CHECK (source IN ('owner', 'agent')),
    project_id TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX entry_signal_entry ON entry_signal (entry_id);
  CREATE UNIQUE INDEX entry_signal_once ON entry_signal (entry_id, session_id)
    WHERE session_id IS NOT NULL;
  CREATE TABLE entry_depends (
    entry_id TEXT NOT NULL REFERENCES entry(id),
    on_entry_id TEXT NOT NULL REFERENCES entry(id),
    PRIMARY KEY (entry_id, on_entry_id),
    CHECK (entry_id <> on_entry_id)
  );
  CREATE INDEX entry_depends_on ON entry_depends (on_entry_id);
  CREATE TABLE dispute (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    a_id TEXT NOT NULL REFERENCES entry(id),
    b_id TEXT NOT NULL REFERENCES entry(id),
    opened_at TEXT NOT NULL,
    closed_at TEXT,
    winner_id TEXT REFERENCES entry(id),
    closed_by TEXT CHECK (closed_by IN ('owner', 'check', 'retired')),
    CHECK (a_id <> b_id)
  );
  CREATE UNIQUE INDEX dispute_open_pair ON dispute (min(a_id, b_id), max(a_id, b_id))
    WHERE closed_at IS NULL;
  CREATE INDEX dispute_a ON dispute (a_id);
  CREATE INDEX dispute_b ON dispute (b_id);
  `,
  // v18: skills, constraints and the hand-off queue. Eight tables of facts beside the entries;
  // no revision is rewritten. `review_item` is rebuilt (SQLite cannot change a CHECK) to allow two
  // reasons, `poor-skill` and `constraint-passed`, keeping every row, id, index and the place its
  // id sequence had reached.
  // - `entry_action`: the command rule of one constraint revision.
  // - `constraint_event`: when a rule was shown, blocked a command, saw it pass, or was handed off.
  // - `handoff`: commands waiting for the owner to run.
  // - `skill_record`, `skill_outcome`: where a skill came from and how its uses went.
  // - `finding_verification`: evidence that someone else checked a waiting finding.
  // - `decision_record`: when a decision takes effect, and a reversal by the owner.
  // - `project_stack`: what the owner says a project is built with.
  `
  CREATE TABLE entry_action (
    entry_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('hand-off', 'ask-first', 'never')),
    commands TEXT NOT NULL,
    instead TEXT,
    PRIMARY KEY (entry_id, revision),
    FOREIGN KEY (entry_id, revision) REFERENCES entry_revision(entry_id, revision)
  );
  CREATE TABLE constraint_event (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id TEXT NOT NULL REFERENCES entry(id),
    kind TEXT NOT NULL CHECK (kind IN ('surfaced', 'blocked', 'passed', 'handoff-done')),
    session_id TEXT,
    project_id TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX constraint_event_entry ON constraint_event (entry_id, at);
  CREATE UNIQUE INDEX constraint_event_once ON constraint_event (entry_id, kind, session_id)
    WHERE session_id IS NOT NULL;
  CREATE TABLE handoff (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT REFERENCES project(id),
    session_id TEXT,
    host TEXT NOT NULL,
    command TEXT NOT NULL,
    reason TEXT NOT NULL,
    entry_id TEXT REFERENCES entry(id),
    state TEXT NOT NULL CHECK (state IN ('open', 'parked', 'done', 'cancelled')),
    worked INTEGER CHECK (worked IN (0, 1)),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    seen_at TEXT
  );
  CREATE INDEX handoff_project ON handoff (project_id, state);
  CREATE TABLE skill_record (
    entry_id TEXT PRIMARY KEY REFERENCES entry(id),
    origin TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE skill_outcome (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id TEXT NOT NULL REFERENCES entry(id),
    revision INTEGER NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failed')),
    note TEXT NOT NULL DEFAULT '',
    session_id TEXT,
    project_id TEXT,
    source TEXT NOT NULL CHECK (source IN ('owner', 'agent')),
    counted INTEGER NOT NULL DEFAULT 1 CHECK (counted IN (0, 1)),
    at TEXT NOT NULL
  );
  CREATE INDEX skill_outcome_entry ON skill_outcome (entry_id, at);
  CREATE TABLE finding_verification (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    proposal_id INTEGER NOT NULL REFERENCES proposal(id),
    session_id TEXT,
    source TEXT NOT NULL CHECK (source IN ('owner', 'agent')),
    kind TEXT NOT NULL,
    pointer TEXT NOT NULL,
    digest TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX finding_verification_proposal ON finding_verification (proposal_id);
  CREATE TABLE decision_record (
    entry_id TEXT PRIMARY KEY REFERENCES entry(id),
    effective_at TEXT,
    reversed_at TEXT,
    reversal_reason TEXT
  );
  CREATE TABLE project_stack (
    project_id TEXT NOT NULL REFERENCES project(id),
    item TEXT NOT NULL,
    PRIMARY KEY (project_id, item)
  );

  CREATE TABLE review_item_v18 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('discovery', 'mark', 'flag')),
    reason TEXT NOT NULL CHECK (reason IN ('proposal', 'harmful-mark', 'unsure-restatement', 'contested-helpful', 'conflict', 'protected-entry', 'needs-owner', 'poor-skill', 'constraint-passed')),
    project_id TEXT REFERENCES project(id),
    proposal_id INTEGER REFERENCES proposal(id),
    feedback_id INTEGER REFERENCES feedback_event(id),
    entry_id TEXT REFERENCES entry(id),
    raised_session_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('open', 'escalated', 'closed')),
    escalation TEXT CHECK (escalation IN ('born-flag', 'reviewer', 'disagreement', 'demotion', 'approver')),
    outcome TEXT CHECK (outcome IN ('confirmed', 'rejected', 'approved', 'withdrawn', 'restored', 'retired')),
    settled_by TEXT CHECK (settled_by IN ('review-agent', 'approver-agent', 'owner-cli', 'owner-chat', 'system')),
    created_at TEXT NOT NULL,
    settled_at TEXT,
    raised_process_id TEXT,
    CHECK (kind <> 'discovery' OR proposal_id IS NOT NULL),
    CHECK (kind <> 'mark' OR feedback_id IS NOT NULL),
    CHECK (kind <> 'flag' OR state <> 'open'),
    CHECK (kind <> 'discovery' OR state <> 'escalated'),
    CHECK (state <> 'open' OR escalation IS NULL),
    CHECK (state <> 'escalated' OR escalation IS NOT NULL),
    CHECK ((state = 'closed') = (outcome IS NOT NULL)),
    CHECK ((state = 'closed') = (settled_at IS NOT NULL))
  );
  INSERT INTO review_item_v18 (id, kind, reason, project_id, proposal_id, feedback_id, entry_id,
      raised_session_id, state, escalation, outcome, settled_by, created_at, settled_at,
      raised_process_id)
    SELECT id, kind, reason, project_id, proposal_id, feedback_id, entry_id, raised_session_id,
      state, escalation, outcome, settled_by, created_at, settled_at, raised_process_id
    FROM review_item;
  INSERT INTO sqlite_sequence (name, seq)
    SELECT 'review_item_v18', seq FROM sqlite_sequence WHERE name = 'review_item'
      AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'review_item_v18');
  UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE(
      (SELECT seq FROM sqlite_sequence WHERE name = 'review_item'), 0))
    WHERE name = 'review_item_v18';
  DROP TABLE review_item;
  ALTER TABLE review_item_v18 RENAME TO review_item;
  CREATE INDEX review_queue ON review_item (state, project_id, created_at);
  CREATE INDEX review_entry ON review_item (entry_id, state);
  CREATE INDEX review_feedback ON review_item (feedback_id);
  CREATE INDEX review_proposal ON review_item (proposal_id);
  `,
  // v19: learning from work. Five tables beside the entries; nothing that exists is rewritten.
  // - `shell_capture`: one reduced shell command (program and at most one subcommand word) in an
  //   allowlisted folder, with its exit code. No arguments, paths or values are ever kept.
  // - `learn_write`: one write by the session-end pass; "unconfirmed" is computed from it.
  // - `review_state`: small facts about the weekly review (when it last ran, the session nudged).
  // - `decision_batch`, `decision_batch_item`: decision proposals grouped for one approval.
  `
  CREATE TABLE shell_capture (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT REFERENCES project(id),
    root TEXT NOT NULL,
    folder TEXT NOT NULL,
    program TEXT NOT NULL,
    subcommand TEXT,
    exit_code INTEGER NOT NULL,
    shell TEXT NOT NULL CHECK (shell IN ('powershell', 'bash')),
    at TEXT NOT NULL
  );
  CREATE INDEX shell_capture_project ON shell_capture (project_id, at);
  CREATE TABLE learn_write (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id TEXT NOT NULL REFERENCES entry(id),
    kind TEXT NOT NULL CHECK (kind IN ('new', 'bump', 'conflict')),
    proposal_id INTEGER REFERENCES proposal(id),
    session_id TEXT,
    project_id TEXT,
    confirmed_at TEXT,
    undone_at TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX learn_write_session ON learn_write (session_id, at);
  CREATE INDEX learn_write_entry ON learn_write (entry_id);
  CREATE TABLE review_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE TABLE decision_batch (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project(id),
    session_id TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE decision_batch_item (
    batch_id TEXT NOT NULL REFERENCES decision_batch(id),
    proposal_id INTEGER NOT NULL REFERENCES proposal(id),
    PRIMARY KEY (batch_id, proposal_id)
  );
  CREATE INDEX decision_batch_item_proposal ON decision_batch_item (proposal_id);
  `,
  // v20: one trace per task (wave 5a). Two tables beside the others; nothing that exists is
  // rewritten. A trace holds ids, tool names and a command's first words: no prompt text,
  // arguments, paths or values. `route` is the router's slot (5b); nothing writes it yet.
  `
  CREATE TABLE task_trace (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    project_id TEXT,
    host TEXT NOT NULL,
    instructions TEXT NOT NULL,
    opened_at TEXT NOT NULL
  );
  CREATE INDEX task_trace_session ON task_trace (session_id, opened_at);
  CREATE TABLE trace_event (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trace_id TEXT NOT NULL REFERENCES task_trace(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('retrieval', 'route', 'tool', 'write')),
    ref TEXT,
    detail TEXT NOT NULL DEFAULT '{}',
    at TEXT NOT NULL
  );
  CREATE INDEX trace_event_trace ON trace_event (trace_id, id);
  `,
];
