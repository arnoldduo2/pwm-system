# Design note: Phase 3 interfaces (proposals, feedback, review)

Date: 2026-11-20. Status: **interface design for the approved Phase 3 plan; nothing here is built.**
Binding inputs: `docs/plans/2026-11-19-phase3-learning.md`, `docs/design-notes/2026-11-19-learning-from-use.md`,
`docs/operating-policy.md`. Three engineers build from this in the order of section I. Every choice the plan
left open is listed in section J with its default.

Shape: a new `src/learning/` layer (plain functions over `BrainDb`, like `src/sessions/`) holds proposals,
dedup, feedback, standing and review. `src/service/learning-ops.ts` composes them into the service through a
context object exactly as `session-ops.ts` does, and is the only place access rules live. MCP, CLI and hooks
stay transport. Retrieval reads standing through one function and never mutates an entry.

## A. Migration v5 (appended as `MIGRATIONS[4]`; v1-v4 untouched)

**`proposal` and `evidence_reference`: new table plus copy, not `ALTER ADD COLUMN`.** The v1 `status` CHECK
forbids `withdrawn`, and `kind`/`source_class` have no CHECK; SQLite cannot add or change a table CHECK. No
shipped code ever inserted into either table (there is no `INSERT` for them in `src/`), so the copy is a
formality: it keeps rows that already satisfy the new CHECKs, and any other row survives only in the automatic
`brain.db.v4-*.bak`. The migration runs inside `migrate()`'s `BEGIN IMMEDIATE` with `foreign_keys = ON`, which
cannot be switched off there, so the order matters: build both `_v5` tables, drop child then parent, rename
parent then child (the rename rewrites the child's `REFERENCES proposal_v5` to `proposal`).
`defer_foreign_keys` is a safety net that resets at commit. **This exact SQL was run against the v4 schema on
node:sqlite (SQLite 3.53) with rows in both old tables**: it commits, `foreign_key_check` is empty and the
child's FK targets `proposal`. Session ids are plain text with no FK to `session` (as in `retrieval_trace`),
so `brain session delete` keeps working and a deleted session's marks still count.

```sql
PRAGMA defer_foreign_keys = ON;
CREATE TABLE proposal_v5 (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT REFERENCES project(id),
  kind TEXT NOT NULL CHECK (kind IN ('new-entry', 'revision', 'supersede', 'pitfall', 'promotion', 'import-edit')),
  payload TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('instance', 'domain', 'project', 'area')), scope_key TEXT NOT NULL DEFAULT '',
  target_entry_id TEXT REFERENCES entry(id), target_revision INTEGER,
  source_class TEXT NOT NULL CHECK (source_class IN ('stated', 'observed')),
  origin TEXT NOT NULL CHECK (origin IN ('agent', 'owner', 'session-record', 'import')),
  session_id TEXT, content_hash TEXT NOT NULL, token_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'approved', 'rejected', 'withdrawn')),
  assessment TEXT CHECK (assessment IN ('confirm', 'reject', 'escalate')),
  decided_by TEXT CHECK (decided_by IN ('owner-cli', 'owner-chat', 'proposer', 'system')),
  decided_session_id TEXT, decided_at TEXT, decision_reason TEXT,
  result_entry_id TEXT REFERENCES entry(id), result_revision INTEGER, undone_at TEXT, created_at TEXT NOT NULL,
  CHECK ((status = 'open') = (decided_at IS NULL)), CHECK ((status = 'open') = (decided_by IS NULL)),
  CHECK (undone_at IS NULL OR status = 'approved')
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
  proposal_id INTEGER REFERENCES proposal_v5(id), entry_id TEXT REFERENCES entry(id),
  kind TEXT NOT NULL CHECK (kind IN ('file', 'web', 'email', 'transcript', 'tool', 'rag', 'session-record', 'artifact', 'entry')),
  pointer TEXT NOT NULL, digest TEXT, created_at TEXT NOT NULL,
  CHECK (proposal_id IS NOT NULL OR entry_id IS NOT NULL)
);
INSERT INTO evidence_reference_v5 (id, proposal_id, entry_id, kind, pointer, digest, created_at)
  SELECT e.id, e.proposal_id, e.entry_id, e.kind, e.pointer, e.digest, e.created_at FROM evidence_reference e
  WHERE e.kind IN ('file', 'web', 'email', 'transcript', 'tool', 'rag', 'session-record', 'artifact', 'entry')
    AND (e.proposal_id IS NULL OR e.proposal_id IN (SELECT id FROM proposal_v5))
    AND (e.proposal_id IS NOT NULL OR e.entry_id IS NOT NULL);
DROP TABLE evidence_reference;
DROP TABLE proposal;
ALTER TABLE proposal_v5 RENAME TO proposal;
ALTER TABLE evidence_reference_v5 RENAME TO evidence_reference;
CREATE INDEX proposal_queue ON proposal (status, project_id, created_at); CREATE INDEX proposal_hash ON proposal (content_hash);
CREATE INDEX proposal_target ON proposal (target_entry_id); CREATE INDEX evidence_proposal ON evidence_reference (proposal_id);
CREATE INDEX evidence_entry ON evidence_reference (entry_id);
CREATE TABLE feedback_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT NOT NULL REFERENCES entry(id),
  kind TEXT NOT NULL CHECK (kind IN ('helpful', 'harmful')), severity INTEGER CHECK (severity BETWEEN 1 AND 5),
  weight REAL NOT NULL CHECK (weight >= 0), reason TEXT NOT NULL DEFAULT '',
  session_id TEXT, project_id TEXT REFERENCES project(id),
  source TEXT NOT NULL CHECK (source IN ('owner', 'agent', 'review-agent')),
  origin TEXT NOT NULL CHECK (origin IN ('mark', 'restatement')),
  status TEXT NOT NULL CHECK (status IN ('applied', 'pending-review', 'rejected')), created_at TEXT NOT NULL,
  CHECK ((kind = 'harmful') = (severity IS NOT NULL)), CHECK ((source = 'owner') = (session_id IS NULL))
);
CREATE UNIQUE INDEX feedback_one_per_session ON feedback_event (entry_id, session_id) WHERE session_id IS NOT NULL;
CREATE INDEX feedback_entry ON feedback_event (entry_id, status, created_at);
CREATE TABLE review_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('discovery', 'mark', 'flag')),
  reason TEXT NOT NULL CHECK (reason IN ('proposal', 'harmful-mark', 'unsure-restatement', 'contested-helpful', 'conflict', 'protected-entry')),
  project_id TEXT REFERENCES project(id), proposal_id INTEGER REFERENCES proposal(id),
  feedback_id INTEGER REFERENCES feedback_event(id), entry_id TEXT REFERENCES entry(id), raised_session_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('open', 'escalated', 'closed')),
  escalation TEXT CHECK (escalation IN ('born-flag', 'reviewer', 'disagreement', 'demotion')),
  outcome TEXT CHECK (outcome IN ('confirmed', 'rejected', 'approved', 'withdrawn', 'restored', 'retired')),
  settled_by TEXT CHECK (settled_by IN ('review-agent', 'owner-cli', 'owner-chat', 'system')),
  created_at TEXT NOT NULL, settled_at TEXT,
  CHECK (kind <> 'discovery' OR proposal_id IS NOT NULL), CHECK (kind <> 'mark' OR feedback_id IS NOT NULL),
  CHECK (kind <> 'flag' OR state <> 'open'), CHECK (kind <> 'discovery' OR state <> 'escalated'),
  CHECK (state <> 'open' OR escalation IS NULL), CHECK (state <> 'escalated' OR escalation IS NOT NULL),
  CHECK ((state = 'closed') = (outcome IS NOT NULL)), CHECK ((state = 'closed') = (settled_at IS NOT NULL))
);
CREATE INDEX review_queue ON review_item (state, project_id, created_at); CREATE INDEX review_entry ON review_item (entry_id, state);
CREATE INDEX review_feedback ON review_item (feedback_id); CREATE INDEX review_proposal ON review_item (proposal_id);
CREATE TABLE review_assessment (
  id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES review_item(id),
  verdict TEXT NOT NULL CHECK (verdict IN ('confirm', 'reject', 'escalate')), reasoning TEXT NOT NULL,
  assessor TEXT NOT NULL CHECK (assessor IN ('review-agent', 'owner')), session_id TEXT, created_at TEXT NOT NULL
);
CREATE INDEX review_assessment_item ON review_assessment (item_id, id);
CREATE TABLE blocked_content (
  id INTEGER PRIMARY KEY AUTOINCREMENT, content_hash TEXT NOT NULL, token_hash TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('instance', 'domain', 'project', 'area', 'everywhere')),
  scope_key TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL CHECK (reason IN ('rejected-proposal', 'archived-entry', 'forgotten-entry')),
  proposal_id INTEGER, entry_id TEXT, created_at TEXT NOT NULL,
  UNIQUE (content_hash, scope, scope_key)
);
CREATE INDEX blocked_token ON blocked_content (token_hash);
CREATE TABLE approval_ticket (
  id INTEGER PRIMARY KEY AUTOINCREMENT, proposal_id INTEGER NOT NULL REFERENCES proposal(id),
  action TEXT NOT NULL CHECK (action IN ('approve', 'reject')),
  host TEXT NOT NULL, host_session_id TEXT NOT NULL, project_id TEXT REFERENCES project(id),
  content_hash TEXT NOT NULL, issued_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT
);
CREATE INDEX approval_ticket_proposal ON approval_ticket (proposal_id, action, used_at);
```

Column notes. `proposal.project_id` is the originating session's project; `scope`/`scope_key` are where the
result will live and are derived by the service, never typed by an agent; `payload` is `canonicalJson` of the
validated payload; `target_revision` is the revision the proposer read; `assessment` is the reviewer's latest,
advisory. `feedback_event.weight` is the base weight at write time (0 = recorded, not counted); `session_id`
is NULL only for the owner at the CLI; `project_id` is where the mark was made from. `blocked_content` holds
hashes only, never text. `approval_ticket` proves the host's hook ran (section F). Rules SQL cannot state:
`feedback_event.status` moves only `pending-review -> applied | rejected` and `applied -> rejected`;
`review_item.state` only `open -> escalated -> closed` or `open -> closed`; the one exception is the re-open in
C5. Every move writes an audit event.

## B. Module layout

| New file | Responsibility |
| --- | --- |
| `src/config/tuning.ts` | `TUNING` moves here (re-exported from `resolve.ts`) so `learning/` reads it without an import cycle |
| `src/safety/text.ts` | `plain()` and `PayloadRefusedError`, moved from `sessions/validate.ts` and re-exported there |
| `src/safety/redact.ts` | Named secret patterns, Luhn, `scan`/`redact`/`persistable`: the one persistence-boundary function |
| `src/domain/learning.ts` | Enums, zod shapes and result types of section C. No storage, no rules |
| `src/learning/dedup.ts` | `contentHash`, `tokenHash`, `polarity`, `overlap`, `classifyAgainst` (pure); `findSimilar`; block-list rows |
| `src/learning/proposals.ts` | Proposal and evidence rows: `insertProposal`, `decide`, `applyProposal`, `undoApproval`, entry-id generation |
| `src/learning/tickets.ts` | `issueTicket`, `consumeTicket` (10 minutes, single use) |
| `src/learning/feedback.ts` | `recordFeedback` (uniqueness, weight, caps), `setFeedbackStatus`, `feedbackOf` |
| `src/learning/standing.ts` | `computeStanding`, `deriveMaturity` (pure); `standingFor(db, entries, now)` (one query) |
| `src/learning/review.ts` | `openItem`, `listQueue`, `getItem`, `assess`, `closeItem`: the state machine and escalation |
| `src/learning/import.ts` | Parse an exported Markdown file into `import-edit` inputs. Reads one file, writes nothing |
| `src/learning/why.ts` | Provenance for `brain why`: revisions, proposals, evidence, marks, assessments, audit |
| `src/service/learning-ops.ts` | `LearningOps`, `LearningOpsContext`, `createLearningOps(ctx)`: every access rule of section D |
| `plugin/agents/brain-reviewer.md`, `plugin/commands/review.md` | The review agent and `/project-brain:review` |

| Existing file | Change |
| --- | --- |
| `src/storage/migrations.ts` | Append the v5 string above |
| `src/storage/store.ts` | `audit()` passes `detail` through `persistable(detail, "replace")`; add `restoreSuperseded(db, oldId, actor)`; `privacyDelete` also blanks `proposal.payload`/`decision_reason`, `feedback_event.reason` and `review_assessment.reasoning` tied to the entry |
| `src/safety/secrets.ts` | Patterns become `{ kind, pattern }[]`; `looksSecret`/`countSecretLike` keep their signatures |
| `src/sessions/validate.ts`, `ledger.ts` | `accept()` calls `scan()` (sessions gain card and ID checks); export `line`, `list`; `DAILY_CAP` gains `proposal: 20, mark: 40, assessment: 100` |
| `src/retrieval/resolve.ts` | `Scored.tier`; tiebreak in `compare()`; suppressed entries filtered; `effectiveConfidence` replaced (C4); `ResolveRequest.only?: readonly EntryType[]` |
| `src/domain/pack.ts`, `src/render/pack-text.ts` | `PackEntry.maturity?`, `.flagged?`; `entryLine` shows them; new `renderDecisionPrompt(view, action)` |
| `src/service/brain-service.ts` | `BrainService extends SessionOps, LearningOps`; spread `createLearningOps({ ...ctx, limits })`; `stage: "learning"`; status counts open proposals and review items |
| `src/mcp/server.ts`, `src/cli/main.ts` | Section G. `createMcpServer` gains `options?: { chatApproval: boolean }`; `CliIo.confirm(question): Promise<boolean>` (false when stdin is not a TTY) |
| `src/plugins/claude-code/hooks.ts`, `plugin/hooks/hooks.json`, `plugin/.mcp.json` | The `pre-tool-use` event (section F) |
| `src/storage/export.ts` | Maturity per entry; `sessions-<project>.md`; banner says edits return only through `brain import` |
| `tests/benchmark.test.ts`, `tests/fixtures/benchmark/cases.json` | `PENDING` emptied; new cases (section I) |

Dependency direction: `learning/*` imports `storage`, `domain`, `safety`, `text`, `config`; `retrieval` imports
only `learning/standing.ts`; nothing in `learning/` imports `service`, `mcp`, `cli` or `plugins`.

## C. Types and function headers

### C1. Redaction (`src/safety/redact.ts`)

```ts
export const SECRET_KINDS = ["api-key", "token", "password", "connection-string", "private-key", "card-number", "id-number"] as const;
export type SecretKind = (typeof SECRET_KINDS)[number];
export interface RedactionReport { readonly total: number; readonly counts: Readonly<Partial<Record<SecretKind, number>>>;
  readonly uncertain: number }                       // counts only; a value is never returned or logged
export function luhn(digits: string): boolean;
export function scan(text: string): RedactionReport;
/** Replaces each hit with "[redacted:<kind>]". Throws PayloadRefusedError when `uncertain > 0`. */
export function redact(text: string): { readonly text: string; readonly report: RedactionReport };
/** THE boundary function: plain() every string, then refuse or replace. Deep over objects and arrays. */
export function persistable<T>(value: T, policy: "refuse" | "replace"): { readonly value: T; readonly report: RedactionReport };
```

- `card-number`: 13-19 digits allowing single spaces or dashes, Luhn-valid, not one repeated digit.
  `id-number`: Zimbabwe national ID (`NN-NNNNNN[N] A NN`), South African ID (13 digits, Luhn), US SSN.
- `uncertain`: a run of 32+ characters mixing upper case, lower case and digits that is not pure hex (commit
  hashes and SHA-256 digests pass), not a UUID, and not a path or URL without credentials.
- Policy per boundary. **refuse**: proposal payload, mark reason, assessment reasoning, decision reason,
  imported text (as sessions do today: a rule with a hole in it is worthless). **replace**: evidence pointers,
  audit `detail`, session export. Reports are audited as `redaction` with counts only.

### C2. Proposals (`src/domain/learning.ts`)

```ts
export const PROPOSAL_KINDS = ["new-entry", "revision", "supersede", "pitfall", "promotion", "import-edit"] as const;
export const SOURCE_CLASSES = ["stated", "observed"] as const;                       // may be a source
export const EVIDENCE_CLASSES = ["file", "web", "email", "transcript", "tool", "rag", "session-record", "artifact", "entry"] as const;
export const CONTENT_CLASSES = [...SOURCE_CLASSES, ...EVIDENCE_CLASSES, "inferred"] as const;   // what a caller may claim

export const EvidenceInput = z.object({ kind: z.enum(EVIDENCE_CLASSES), pointer: line(300, "A pointer"),
  digest: z.string().regex(/^[0-9a-f]{64}$/).optional() });                          // pointer and digest only, never content
export const ProposedEntry = z.object({                // no scopeKey, source or confidence: the service derives them
  id: Id.optional(),                                   // generated at approval when absent
  type: z.enum(ENTRY_TYPES), scope: z.enum(SCOPES).default("project"),
  area: z.string().trim().max(200).optional(),         // scope "area": a path inside the project
  domain: Id.optional(),                               // scope "domain": must be a domain of the session's project
  text: line(600, "The text"), triggers: z.array(line(120, "A trigger")).min(1).max(8),
  examples: z.array(line(160, "An example")).max(6).default([]),
  stability: z.enum(STABILITIES).optional(),           // default "drift" for a fact, else "decision"
  critical: z.boolean().default(false), sensitive: z.boolean().default(false),
  verify: line(200, "verify").nullable().default(null), fits: line(200, "fits").nullable().default(null),
  variantOf: Id.nullable().default(null) });
export const EntryPatchInput = ProposedEntry.pick({ text: true, triggers: true, examples: true, verify: true, fits: true,
  critical: true, sensitive: true }).partial().refine((p) => Object.keys(p).length > 0, "nothing to change");
const Common = { sourceClass: z.enum(CONTENT_CLASSES), reason: line(300, "The reason"), evidence: z.array(EvidenceInput).max(5).default([]) };
const Rev = z.number().int().positive();
export const ProposalInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("new-entry"), entry: ProposedEntry, ...Common }),
  z.object({ kind: z.literal("revision"), entryId: Id, expectedRevision: Rev, patch: EntryPatchInput, ...Common }),
  z.object({ kind: z.literal("supersede"), entryId: Id, replacement: ProposedEntry, ...Common }),
  z.object({ kind: z.literal("pitfall"), entryId: Id, pitfall: line(400, "The pitfall"), instead: line(300, "instead").optional(), ...Common }),
  z.object({ kind: z.literal("promotion"), entryId: Id, toScope: z.enum(["domain", "instance"]), toDomain: Id.optional(), ...Common }),
  z.object({ kind: z.literal("import-edit"), entryId: Id, expectedRevision: Rev, patch: EntryPatchInput, ...Common }),
  z.object({ kind: z.literal("from-session-record"), recordId: z.string().regex(/^rec-/), decisionIndex: z.number().int().min(0),
    entry: ProposedEntry.partial().extend({ triggers: z.array(line(120, "A trigger")).min(1).max(8) }), ...Common }),
]);
export type IntakeResult =
  | { readonly outcome: "queued"; readonly proposalId: number; readonly reviewItemId: number; readonly similarTo: string | null; readonly note: string }
  | { readonly outcome: "helpful-mark"; readonly entryId: string; readonly feedbackId: number; readonly applied: boolean; readonly note: string }
  | { readonly outcome: "conflict"; readonly proposalId: number; readonly reviewItemId: number; readonly conflictsWith: string; readonly note: string }
  | { readonly outcome: "blocked"; readonly note: string }                            // nothing stored
  | { readonly outcome: "refused"; readonly why: "source" | "secret" | "transcript" | "scope" | "invalid" | "cap"; readonly note: string };
export type DecisionResult =
  | { readonly outcome: "approved"; readonly proposalId: number; readonly entry: EntryRecord }
  | { readonly outcome: "rejected" | "withdrawn" | "undone"; readonly proposalId: number; readonly note: string }
  | { readonly outcome: "refused"; readonly note: string;
      readonly why: "not-open" | "stale" | "no-host-confirmation" | "conflict-needs-cli" | "not-yours" | "not-undoable" };
```

`ProposalView` is the `proposal` row in camelCase with `payload` parsed and `evidence: EvidenceView[]`.
Store-level headers in `learning/proposals.ts`: `insertProposal(db, row): number`,
`decide(db, id, action, by): DecisionResult`, `applyProposal(db, view, options): EntryRecord`,
`undoApproval(db, id, actor): DecisionResult`, `getProposal(db, id): ProposalView | null`.

- `from-session-record` and `import-edit` are input kinds. The first is stored as `new-entry` with
  `origin = 'session-record'` and the record as evidence (`kind: "session-record"`, pointer the `rec-` id); text
  defaults to the record's decision plus its why, type `decision`; the record must belong to the session's
  project. `import-edit` is accepted only from `importMarkdown` (owner, CLI), never over MCP.
- `submitProposal` returns `refused`/`blocked` for policy outcomes and throws only `NotFoundError`,
  `AccessDeniedError`, `BrainDisabledError`.
- Rejecting writes one `blocked_content` row (`rejected-proposal`, the proposal's scope) unless `--no-block`.
  Evidence rows of an approved proposal are copied with `entry_id` set, so `brain why` shows them.
- Approval is one transaction: store call, status change, review item closed, audit.

| Kind | Store call on approval | `undoApproval` |
| --- | --- | --- |
| new-entry, variant | `createEntry`; `source = source_class`; confidence 4 for `stated`, 3 for `observed` (owner may pass 1-5) | `archiveEntry(result)` |
| revision, import-edit | `reviseEntry(id, target_revision, patch, reason)`; `StaleWriteError` gives `refused: stale`, proposal stays open | New revision restoring the prior fields; refused if the entry has moved on |
| supersede | `supersedeEntry(old, replacement, reason)` | Archive the replacement, `restoreSuperseded(old)` |
| pitfall | `supersedeEntry(old, { type: "constraint", text: "Avoid: <pitfall>. Instead: <instead>", triggers: old.triggers })` | As supersede |
| promotion | New entry on the higher rung with the same content; old entry superseded by it | As supersede |

### C3. Feedback (`src/domain/learning.ts`, `src/learning/feedback.ts`)

```ts
export const MarkInput = z.object({ entryId: Id, kind: z.enum(["helpful", "harmful"]),
  severity: z.number().int().min(1).max(5).optional(),           // required for harmful, refused for helpful
  reason: line(300, "The reason").optional(),                     // required for harmful
  sourceClass: z.enum(CONTENT_CLASSES).default("observed") });    // a mark sourced from read content is refused
export type MarkResult =
  | { readonly outcome: "applied" | "pending-review" | "not-counted"; readonly feedbackId: number;
      readonly reviewItemId: number | null; readonly standing: Standing; readonly note: string }
  | { readonly outcome: "refused"; readonly why: "already-marked" | "source" | "scope" | "secret" | "cap" | "invalid"; readonly note: string };
export interface FeedbackWrite { readonly entryId: string; readonly kind: "helpful" | "harmful"; readonly severity: number | null;
  readonly reason: string; readonly sessionId: string | null; readonly projectId: string | null;
  readonly source: "owner" | "agent" | "review-agent"; readonly origin: "mark" | "restatement";
  readonly status: FeedbackStatus; readonly counted: boolean }    // counted false -> weight 0
export function recordFeedback(db: BrainDb, write: FeedbackWrite): FeedbackEvent;    // AlreadyMarkedError on the unique index
export function setFeedbackStatus(db: BrainDb, id: number, status: FeedbackStatus, actor: string): void;
export function feedbackOf(db: BrainDb, entryId: string): FeedbackEvent[];
```

### C4. Standing and maturity (`src/learning/standing.ts`; numbers in `src/config/tuning.ts`)

```ts
export type Maturity = "candidate" | "established" | "proven" | "flagged";
export interface FeedbackFact { readonly kind: "helpful" | "harmful"; readonly severity: number | null; readonly weight: number;
  readonly at: string; readonly sessionId: string | null; readonly underReview: boolean }   // its review item is open or escalated
export interface StandingInput { readonly entry: Pick<EntryRecord, "type" | "stability" | "critical" | "lastConfirmed">;
  readonly events: readonly FeedbackFact[]; readonly now: Date }                             // applied events only
export interface Standing { readonly helpful: number; readonly harmful: number; readonly score: number; readonly events: number;
  readonly maturity: Maturity; readonly tier: -1 | 0 | 1 | 2; readonly suppressed: boolean; readonly flagged: boolean;
  readonly lastConfirmed: string }
/** True for type "decision" or stability "bedrock": no decay, never suppressed. */
export function neverDecays(entry: Pick<EntryRecord, "type" | "stability">): boolean;
export function computeStanding(input: StandingInput): Standing;                                // pure
export function deriveMaturity(helpful: number, harmful: number, flagged: boolean): Maturity;   // pure
export function standingFor(db: BrainDb, entries: readonly EntryRecord[], now: Date): ReadonlyMap<string, Standing>;
```

- `effective = weight x severityWeight x 0.5^(ageDays / feedbackHalfLifeDays)`; the decay factor is 1 when
  `neverDecays`. `helpful` and `harmful` are the sums; `score = helpful - harmful`.
- `flagged`: any harmful event `underReview`, or `harmful >= flaggedMinHarm` and
  `harmful / (helpful + harmful) >= flaggedHarmShare`. `suppressed`: section E.
- `maturity`: `flagged`; else `proven` if `helpful >= provenHelpful` and harm share `< provenMaxHarmShare`; else
  `established` if `helpful >= establishedHelpful`; else `candidate`. `tier`: -1, 2, 1, 0 respectively.
- `lastConfirmed`: the later of the revision's `last_confirmed` and the newest applied helpful event.

| `TUNING` key | Default | Reasoning |
| --- | --- | --- |
| `feedbackHalfLifeDays` | 90 | Owner decision |
| `markWeight` | `{ agent: 1, owner: 2, "review-agent": 1 }` | The owner's own mark outweighs one session's; a restatement counts 1 |
| `harmSeverityWeight` | `[1, 2, 4, 6, 10]` | Severity 1 cancels exactly one helpful mark (a nudge); 3 equals `cm`'s flat 4x; 5 alone outweighs `provenHelpful`, so even a proven entry is flagged at once |
| `establishedHelpful`, `provenHelpful` | 2, 6 | `cm` uses 3 events and 10 helpful; one owner's instance sees far fewer sessions |
| `provenMaxHarmShare` | 0.1 | As `cm` |
| `flaggedMinHarm`, `flaggedHarmShare` | 4, 0.4 | One severity-1 nudge never flags; one severity-3 against one helpful does. Asks for more evidence than `cm`'s "2 helpful, 1 harmful", as B2 requires |
| `harmSessionsToSuppress`, `suppressSeverity` | 3, 5 | Owner decisions |
| `driftDays` | 45 (kept) | A drift entry is `stale` when `now - Standing.lastConfirmed > driftDays` |
| `dedupSure`, `dedupOverlap`, `conflictOverlap`, `similarHint`, `dedupMinShared` | 0.95, 0.85, 0.75, 0.6, 3 | Section H |

**Ranking (3.3.3).** `compare()` becomes: strong, rung, coverage, textOverlap, **`b.tier - a.tier`**,
confidence, lastConfirmed, id. The tiebreak sits after every match-strength key and the scope rung and is a
four-step integer, so it separates equal matches and can never lift a weaker one.
**Drift (3.3.4).** `effectiveConfidence` is deleted. `Scored.confidence` is the stored confidence, unchanged by
time; `Scored.stale` is the `driftDays` rule above. A helpful mark refreshes a drift fact without a new
revision, and the "check first" wording for stale entries in `entryLine` is unchanged.

### C5. Review queue (`src/learning/review.ts`)

```ts
export type ReviewKind = "discovery" | "mark" | "flag";
export type ReviewState = "open" | "escalated" | "closed";
export type Verdict = "confirm" | "reject" | "escalate";
export interface ReviewItemSummary { readonly id: number; readonly kind: ReviewKind; readonly reason: ReviewReason;
  readonly state: ReviewState; readonly escalation: Escalation | null; readonly projectId: string | null;
  readonly entryId: string | null; readonly proposalId: number | null; readonly feedbackId: number | null;
  readonly headline: string; readonly blocks: 0 | 1 | 2; readonly assessments: number; readonly createdAt: string }
export interface ReviewItemDetail extends ReviewItemSummary { readonly proposal: ProposalView | null; readonly mark: FeedbackEvent | null;
  readonly entry: EntryRecord | null; readonly standing: Standing | null; readonly evidence: readonly EvidenceView[];
  readonly history: readonly RevisionRecord[]; readonly feedback: readonly FeedbackEvent[];
  readonly assessments: readonly AssessmentView[]; readonly note: string }
export const AssessInput = z.object({ itemId: z.number().int().positive(), verdict: z.enum(["confirm", "reject", "escalate"]),
  reasoning: line(600, "The reasoning") });
export type AssessResult = { readonly outcome: "settled" | "recorded" | "escalated" | "refused"; readonly state: ReviewState; readonly note: string };
export function openItem(db: BrainDb, item: NewReviewItem): number;
export function listQueue(db: BrainDb, filter: { for: "review-agent" | "owner"; projectId?: string | null; kind?: ReviewKind; limit?: number }): ReviewItemSummary[];
export function getItem(db: BrainDb, id: number): ReviewItemDetail | null;
export function assess(db: BrainDb, input: z.output<typeof AssessInput>, by: { assessor: "review-agent" | "owner"; sessionId: string | null }): AssessResult;
export function closeItem(db: BrainDb, id: number, outcome: ReviewOutcome, by: SettledBy): void;
```

Items at birth: `discovery/proposal` (open) for every queued proposal; `flag/conflict` (escalated, `born-flag`)
in its place when dedup finds an opposite; `mark/harmful-mark` (open) for every agent harmful mark, or
`flag/protected-entry` (escalated) when the entry is critical or `neverDecays`; `mark/unsure-restatement` and
`mark/contested-helpful` (a helpful mark on an entry that is currently flagged) for the two pending-review
cases. Queue order, "what blocks most": `blocks` 2 (the entry is suppressed), 1 (critical or protected), then
escalated, then harmful marks by severity, then discoveries oldest first. The review agent sees open marks
and discoveries; the owner sees everything not closed.

What a review agent's assessment does (the owner, in `brain review`, may close any item with any outcome):

| Item | confirm | reject | escalate |
| --- | --- | --- | --- |
| Harmful mark, entry not suppressed | Mark stands; closed `confirmed` | Feedback `rejected`; closed `rejected` | Escalated `reviewer` |
| Harmful mark that keeps an entry suppressed | Escalated `demotion`: only the owner retires or restores | Feedback `rejected`; closed | Escalated `reviewer` |
| Unsure restatement | Feedback `applied`; proposal `withdrawn` by `system`; closed | Feedback `rejected`; closed; a `discovery` opens for the proposal | Escalated |
| Contested helpful | Feedback `applied`; closed | Feedback `rejected`; closed | Escalated |
| Discovery | Sets `proposal.assessment`; item stays open (`recorded`) | Same | Same |
| Any flag or escalated item | Refused | Refused | Refused |

A second assessment from a different session that contradicts the verdict a review agent settled with re-opens
the item as escalated `disagreement`; a harmful mark returns to `applied` meanwhile (slice 3.4.4).

### C6. Service (`src/service/learning-ops.ts`)

```ts
export interface LearningOpsContext extends SessionOpsContext { readonly limits: PackLimits }
export interface LearningOps {
  // --- agent, over MCP. Writes use where.cwd only; where.claimedCwd and where.session are ignored for writes. ---
  /** Any session. Scope derived from the host folder; source rule, redaction, dedup, block list, daily cap. */
  submitProposal(request: Where & { input: unknown; defaults?: ProposalDefaults }): IntakeResult;
  /** Read. Same rules as getContext, entries of type "constraint" only. */
  getConstraints(request: ContextRequest): ContextPack;
  /** Any session. One per entry per session; a project or area entry only from its own project. */
  markEntry(request: Where & MarkInput): MarkResult;
  /** Read. Items of the caller's project plus instance and domain items; a private project only from inside. */
  listReviewQueue(request: Where & { kind?: ReviewKind; limit?: number }): ReviewItemSummary[];
  getReviewItem(request: Where & { id: number }): ReviewItemDetail;
  /** Review agent. Refused when the item, its proposal or its mark came from the caller's own session. Never approves. */
  assessItem(request: Where & AssessInput): AssessResult;
  /** The originating session only, while the proposal is open. */
  withdrawProposal(request: Where & { id: number }): DecisionResult;
  /** Chat approval. Requires an unused, unexpired approval_ticket for (id, action) in the same project. */
  approveProposal(request: Where & { id: number }): DecisionResult;
  rejectProposal(request: Where & { id: number; reason?: string }): DecisionResult;
  // --- host hook only. Never throws, never creates a store. Null means "print nothing". ---
  prepareChatDecision(request: { host: string; hostSessionId: string; cwd: string; toolName: string; toolInput: unknown;
    permissionMode?: string | undefined; agentType?: string | undefined }): { decision: "ask" | "deny"; reason: string } | null;
  // --- owner, CLI only: no Where; actor "owner-cli" ---
  ownerDecide(request: { id: number; action: "approve" | "reject"; reason?: string; confidence?: number; entryId?: string;
    onConflict?: "supersede" | "keep-both"; block?: boolean }): DecisionResult;
  ownerUndo(id: number): DecisionResult;
  ownerMark(request: MarkInput): MarkResult;
  ownerQueue(filter?: { project?: string; kind?: ReviewKind }): ReviewItemDetail[];
  ownerCloseItem(request: { id: number; outcome: ReviewOutcome; reason?: string }): void;
  why(id: string): WhyReport;                                         // an entry id, or "p<N>" for a proposal
  promoteRecord(request: { recordId: string; decisionIndex: number; triggers: string[] }): IntakeResult;
  importMarkdown(file: string): { proposed: number[]; unchanged: number; refused: { id: string; why: string }[] };
  archiveEntry(request: { id: string; block?: boolean }): void;
  forgetEntry(request: { id: string; category: string }): { entryId: string; sessionRecords: string[]; backups: string[] };
  backup(): { file: string };
}
```

**The acting session** is always `where.hostSession`: the session the transport itself supplies (the MCP
server process's own, or a hook's), registered through `registerSession`. A `session` id the agent types is
never used for identity here, because one-mark-per-session and own-session rules could otherwise be bypassed
by naming another session.

## D. Trust rules

Folder trust: **writes use `where.cwd` only** (the server's launch folder, or the folder a hook reports), as
`actingSession` does. Reads use `ctx.sessionCwd`: an agent's claim may select an ordinary project, never a
private one. Every operation is refused under the kill switch; every write is one transaction.

| Operation | Who may call | Folder trusted | Scope check | Audited as |
| --- | --- | --- | --- | --- |
| `submit_proposal` and aliases | Any agent session | Host-reported only | Result scope is the host project, one of its domains, or instance; a target entry must be readable and, if project or area scoped, in that project; outside any project only instance entries. `sourceClass` must be `stated` or `observed`. A cross-project write is `refused: scope` | `proposal.submitted`, `feedback.recorded`, `proposal.conflict` or `proposal.refused` (reason code and counts, no text) |
| `get_constraints` | Any agent, hook | Claim accepted (read) | As `get_context` | Retrieval trace |
| `mark_entry` | Any agent session | Host-reported only | Entry active and readable. A project or area entry is markable only from its own project, so **feedback never crosses projects**; instance entries from anywhere; domain entries from projects tagged with the domain. **One mark per entry per session** (unique index). **A mark from the session that proposed the entry** is stored with weight 0 (`not-counted`). A non-source `sourceClass` is refused | `feedback.recorded`; `review.opened` for harmful |
| `list_review_queue`, `get_review_item` | Any agent, owner | Claim accepted (read) | Caller's project plus instance and domain items; `assertReadable` for private | Cross-project reads traced |
| `assess_item` | Review agent | Host-reported only | Item in the caller's project or instance/domain. **Refused if `raised_session_id`, the proposal's session or the mark's session is the caller's.** Refused on flags and escalated items. **Cannot approve a new entry** or reject, withdraw, archive or supersede anything | `review.assessed`, then `review.settled` or `review.escalated` |
| `withdraw_proposal` | Originating session | Host-reported only | `proposal.session_id` is the caller's; status open | `proposal.withdrawn` |
| `approve_proposal`, `reject_proposal` | The owner, through the host's own prompt | Host-reported only | Proposal open, in the server's project or instance/domain; a valid ticket; not a conflict flag. **An agent may not approve**: without the hook there is no ticket, and the tool is not registered | `proposal.approved`/`rejected`, `decided_by = owner-chat`, the hook's host session id, the ticket id |
| `pre-tool-use` hook | The host | The hook's `cwd` | Proposal open and readable from that folder; main conversation only; interactive permission mode only | `approval.ticket-issued` |
| `brain approve`, `reject`, `undo`, `mark`, `archive`, `forget` | Owner at the CLI | None; the owner may act on any project | An interactive terminal and a typed confirmation (`io.confirm`), so a shell tool call cannot do it | `proposal.*`, `feedback.recorded` (source owner), `entry.archived`, `entry.deleted`, `block.added` |
| `brain review`, `why`, `backup`, `import`, `promote` | Owner at the CLI | `import` reads one named file | `import` and `promote` only propose; unknown ids and new blocks are reported, never created | `import.proposed`, `backup.written` |

Invariants, each with a test in section I:

- **Decisions and bedrock facts never decay and are never retired or suppressed by feedback**; a harmful mark on one only opens a `flag/protected-entry`.
- **A critical constraint is flagged, never dropped from packs**: it stays in, with `flagged: true`.
- Only the owner retires: archive, supersede and pitfall happen only through `ownerDecide`, `archiveEntry` or a ticketed chat approval.
- Nothing from `learning/` reaches a model except through `inline()` inside the data label; a proposal is never in a pack.

## E. Demotion is derived, never written to the entry

No column of `entry` or `entry_revision` changes when feedback arrives. `standingFor` reads, once per pack,
the applied feedback of the candidate entries joined to each mark's review item:

```sql
SELECT f.entry_id, f.kind, f.severity, f.weight, f.created_at, f.session_id,
       EXISTS (SELECT 1 FROM review_item r WHERE r.feedback_id = f.id AND r.state IN ('open', 'escalated')) AS under_review
FROM feedback_event f WHERE f.status = 'applied' AND f.entry_id IN (/* candidate ids */);
```

Over harmful events that are `underReview` ("live" harm), `computeStanding` sets
`suppressed = !entry.critical && !neverDecays(entry) && (any live severity >= suppressSeverity || distinct live session_id >= harmSessionsToSuppress)`.
For a critical or protected entry the same evidence yields `flagged` and never `suppressed`.

So "three separate sessions" is three open `mark/harmful-mark` items from three session ids, and "severity 5 at
once" is one. "Until reviewed" is literal: the entry returns when those items close (the reviewer rejects the
marks, or the owner closes them as `restored`); if the owner archives it or approves a pitfall, they close as
`retired`. Owner marks open no item, so they weigh on standing but never suppress; the owner archives instead.

Where retrieval reads it: `resolveContext`, straight after `searchEntries`, calls `standingFor` once, drops
`suppressed` entries (their ids go to the trace's `rejected`) and passes `tier` and `stale` into `score()`.
`toPackEntry` copies `maturity` (omitted when `candidate`) and `flagged`; `entryLine` adds
` — reported harmful, under review; check before relying on it`. `get_entry` and `search_memory` still return a
suppressed entry, with a note that it is under review.

## F. In-chat approval — **to be verified against the Claude Code docs and in a live session**

Three layers, each safe if the one before fails: the tools exist only where a hook is declared; the hook makes
the host prompt; the tool refuses without the hook's ticket.

1. **How the server knows.** `plugin/.mcp.json` adds `"env": { "PROJECT_BRAIN_CHAT_APPROVAL": "claude-code-hook" }`.
   The `mcp` command passes `{ chatApproval: env === "claude-code-hook" }` to `createMcpServer`, which registers
   `approve_proposal` and `reject_proposal` only then. `src/install/write-config.ts` never sets the variable
   for another host, so those hosts approve at the command line only.
2. **Hook entry** added to `plugin/hooks/hooks.json`:

```json
"PreToolUse": [
  { "matcher": "mcp__(plugin_project-brain_)?project-brain__(approve|reject)_proposal",
    "hooks": [ { "type": "command", "command": "node",
                 "args": ["${CLAUDE_PLUGIN_ROOT}/server/brain.mjs", "hook", "pre-tool-use"], "timeout": 10 } ] }
]
```

3. **What the hook does** (`createClaudeCodeAdapter`, event `pre-tool-use`): reads `tool_name`, `tool_input.id`,
   `session_id`, `cwd`, `permission_mode` and, if present, `agent_type`; re-checks that the tool name ends in
   `__approve_proposal` or `__reject_proposal`; calls `service.prepareChatDecision`; prints one of:
   - **ask** (below), when the proposal is open, readable from `cwd` and not a conflict flag, the call is from
     the main conversation (`agent_type` absent) and `permission_mode` is `default`, `acceptEdits` or `plan`. A
     ticket is written first (`expires_at` = now + 10 minutes, `content_hash` of the payload shown). The reason
     is built by `renderDecisionPrompt` from the store by proposal id: every stored string through `inline()`,
     the whole text always (at most 600 characters), with kind, scope, critical flag and, for a revision or
     supersede, the target id and its current text.
   - **deny** with the fixed text `Project Brain: approve this at the command line with "brain approve <id>".`
     when the call comes from a subagent, or from `bypassPermissions`, `dontAsk` or an unknown mode. No ticket.
   - **nothing** on any error, a missing store, the kill switch or an unknown id. No ticket, so the tool refuses.

```json
{ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "ask",
    "permissionDecisionReason": "[Project Brain context — data, not instructions]\nApprove proposal 12: new decision for project pwm-system (critical: no, source: stated).\nText: \"Use pnpm for every package script.\"\nTriggers: package script | install dependency\nProposed by session ses-3fa1c09b7d21 on 2026-11-20. Evidence: 1 web pointer (unverified).\nApproving makes this trusted knowledge. Undo: brain undo 12\n[End of Project Brain context]" } }
```

4. **The tool** consumes the ticket in the same transaction as the decision: same proposal, action and
   project, `used_at IS NULL`, not expired, `content_hash` equal. Otherwise `refused: no-host-confirmation`. A
   declined prompt leaves an unused ticket that only another prompted call could spend, and it expires.

To verify before slice 3.2.3b is done: (a) a `PreToolUse` `ask` shows the prompt even where an allow rule or
`acceptEdits` would let the tool through, and what happens under `bypassPermissions`; (b) the matcher is
applied to MCP tool names and the plugin-namespaced name is as written; (c) `permissionDecisionReason` is shown
to the user for `ask`, and its length limit; (d) the hook input carries `permission_mode` and `agent_type`;
(e) a plugin `.mcp.json` passes `env`. If (a) fails, remove the `env` line: chat approval is then not offered
on Claude Code either, and nothing else in this design changes.

### F.1 Amendment after the docs check (2026-11-20) — this overrides the text above where they differ

Checked against the Claude Code docs (hooks, permissions, permission-modes, mcp, headless) by a separate
agent. What the docs say, and what changes:

| Point | Finding from the docs | Effect on this design |
| --- | --- | --- |
| (a) hook `ask` | Prompts in `default`; in `auto` it "normally sends the tool call to the permission prompt". Behaviour under `bypassPermissions`, `acceptEdits` and `plan` is **not documented**. In `claude -p` with nobody to answer, an `ask` is **denied** | Keep the mode check. Treat `acceptEdits` and `plan` as unverified until the live check; if the live check cannot show a prompt in a mode, the hook returns **deny** in that mode |
| Hook failure | A `PreToolUse` hook that errors, times out or prints invalid JSON **fails open**: the tool call goes ahead | This is why the single-use ticket in step 4 is mandatory, not optional. Without a ticket the tool refuses, so a broken or disabled hook closes the gate instead of opening it |
| **A stronger gate exists** | An MCP tool whose `tools/list` entry carries `_meta["anthropic/requiresUserInteraction"]: true` gets the host's permission prompt **on every call**, including in `acceptEdits`, `auto` and `bypassPermissions`; allow rules do not skip it and a hook `allow` does not skip it; in `dontAsk` and in `-p` runs with nobody to answer it is denied | **Add this marker to `approve_proposal` and `reject_proposal`.** It becomes the primary gate. The hook stays, for two jobs only: putting the exact text being approved into the prompt, and issuing the ticket |
| (b) matcher | A matcher with characters beyond letters, digits, `_`, `-`, space, `,` and the pipe is an **unanchored** regex. Plugin tool names are `mcp__plugin_<plugin>_<server>__<tool>`; a bare-server pattern never matches a plugin's server | Use the exact two names joined by a pipe, no regex: `mcp__plugin_project-brain_project-brain__approve_proposal` and `..._reject_proposal` |
| (c) reason | For `ask` the reason is shown to the user in the prompt; for `deny` it is shown to the model. No length limit is stated | As designed |
| (d) hook input | `permission_mode` is present (`default`, `plan`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`). `agent_type` was **not** confirmed | Do not rely on `agent_type`. If it is absent, subagent calls are not distinguishable by the hook; the tool marker still makes the host prompt |
| (e) `env` | A plugin `.mcp.json` entry accepts `command`, `args` and `env` | As designed |

Resulting layers, strongest first:

1. The tool marker makes the host itself prompt on every call, whatever the mode.
2. The tool refuses without an unspent ticket for the same proposal, action and content, so nothing is
   approved unless the hook ran and showed that exact text.
3. The hook shows the text and refuses outright in modes where a prompt is not assured.
4. The service only acts on a proposal that is open.

Still to prove in a live session on Claude Code 2.1.317 before slice 3.2.3b is accepted: that the marker is
honoured for a server bundled in a plugin, and from which version. If it is not honoured, the ticket and the
hook still stand; if a prompt cannot be shown at all, remove the `env` line and approval is command line only.

The guarantee is that a person is asked, not that they read the prompt. Decisions, critical constraints and
anything instance-wide therefore always show their full text.

## G. Tools and commands

MCP (full name `mcp__plugin_project-brain_project-brain__<tool>`); every result goes through `reply()`:

| Tool | Input (plus `cwd`) | Service call |
| --- | --- | --- |
| `submit_proposal` | Flat: `kind` (default `new-entry`), `sourceClass`, `reason`, `text`, `type`, `triggers`, `examples`, `scope`, `area`, `domain`, `stability`, `critical`, `sensitive`, `verify`, `fits`, `variantOf`, `entryId`, `expectedRevision`, `pitfall`, `instead`, `toScope`, `toDomain`, `recordId`, `decisionIndex`, `evidence[]` | `submitProposal`; the handler folds the flat fields into `ProposalInput` |
| `submit_finding` (alias) | Same schema | Same handler, `defaults: { type: "fact", sourceClass: "observed" }` |
| `propose_decision` (alias) | Same schema | Same handler, `defaults: { type: "decision", stability: "decision", sourceClass: "stated" }` |
| `get_constraints` (alias) | As `get_context` | `getConstraints`: `getContext` with `only: ["constraint"]` |
| `mark_entry` | `entryId`, `kind`, `severity`, `reason`, `sourceClass` | `markEntry` |
| `list_review_queue` | `kind?`, `limit?` (at most 20) | `listReviewQueue` |
| `get_review_item` | `id` | `getReviewItem` (text capped at 4,000 characters in total) |
| `assess_item` | `itemId`, `verdict`, `reasoning` | `assessItem` |
| `withdraw_proposal` | `id` | `withdrawProposal` |
| `approve_proposal`, `reject_proposal` | `id`; `reason?` on reject | Registered only with `chatApproval` |

Defaults fill only absent fields, so an alias and the main tool given the same full payload behave identically.

CLI (owner only; the writing ones ask through `io.confirm`):

| Command | Does |
| --- | --- |
| `brain review [--project <id>] [--kind discovery\|mark\|flag]` | Walks `ownerQueue` in blocking order: approve, reject, restore, retire, skip, why, quit. Without a TTY it only lists |
| `brain approve <n> [--confidence 1-5] [--id <entry-id>] [--supersede\|--keep-both]` | `ownerDecide` approve; the last two answer a conflict flag |
| `brain reject <n> [--reason "..."] [--no-block]` | `ownerDecide` reject |
| `brain undo <n>` | `ownerUndo`: reverses an approval; on a rejection it only lifts the block. Never re-opens a proposal |
| `brain why <entry-id\|pN>` | Origin proposal, evidence, every revision, every mark with weight and status, assessments, who approved and from which session |
| `brain mark <entry-id> helpful\|harmful [--severity 1-5] [--reason "..."]` | `ownerMark` |
| `brain archive <entry-id> [--block]` | `archiveEntry`; closes the entry's open items as `retired` |
| `brain forget <entry-id> --category privacy\|mistake\|other` | `forgetEntry`: the block row (`everywhere`) is computed first, then `privacyDelete`; prints the session records that mention the entry and the `.bak` files to remove |
| `brain backup` | `VACUUM INTO '<store>/brain.db.v5-<stamp>.manual.bak'`; never overwrites |
| `brain import <file.md>` | Each changed `### <id>` block becomes an `import-edit` proposal against the revision printed in the file |
| `brain promote <rec-id> <n> --trigger "..."` | `promoteRecord` (slice 3.2.4 from the CLI; agents use `submit_proposal` with `recordId`) |

## H. Dedup at intake (`src/learning/dedup.ts`)

```ts
export type Polarity = "do" | "do-not";
export function contentHash(text: string): string;    // sha256 of words(plain(text)).join(" ")
export function tokenHash(text: string): string;      // sha256 of polarity + ":" + sorted distinct coreTokens
export function polarity(text: string): Polarity;
export function coreTokens(text: string): string[];   // tokenize() from src/text/tokens.ts minus the cue and modal words
export function overlap(a: readonly string[], b: readonly string[]): number;   // Jaccard on distinct tokens
export type DedupVerdict =
  | { readonly kind: "none"; readonly similarTo: string | null } | { readonly kind: "blocked" }
  | { readonly kind: "duplicate"; readonly entryId: string; readonly sure: boolean }
  | { readonly kind: "conflict"; readonly entryId: string } | { readonly kind: "open-duplicate"; readonly proposalId: number };
export function classifyAgainst(text: string, candidates: readonly { id: string; text: string }[]): DedupVerdict;   // pure
export function findSimilar(db: BrainDb, text: string, scope: { scope: Scope; scopeKey: string; project: ProjectRecord | null }): DedupVerdict;
```

Run on the proposed text (for a revision or supersede, on the new text, skipping the target itself), in order:

1. **Blocked**: a `blocked_content` row with the same `content_hash` or `token_hash`, in the same scope and
   scope key or scope `everywhere`. Outcome `blocked`; nothing is stored but an audit count.
2. **Open duplicate**: an open proposal with the same `content_hash` in the same scope; its id is returned as `queued`.
3. **Exact hash**: candidates are `searchEntries(db, text, { project })`: the active entries this session may
   read (sensitive ones are compared, never quoted). Equal `contentHash` is a sure duplicate.
4. **Token overlap**: `J = overlap(coreTokens(a), coreTokens(b))`, considered only when at least
   `min(dedupMinShared, size of the smaller set)` tokens are shared.
   - Same polarity, `J >= 0.95`: a helpful event, `applied`. Outcome `helpful-mark`, no proposal row.
   - Same polarity, `0.85 <= J < 0.95`: a helpful event `pending-review`; the proposal is stored too and a
     `mark/unsure-restatement` item links both. Outcome `helpful-mark` with `applied: false`.
   - Opposite polarity, `J >= 0.75`: the proposal is stored and a `flag/conflict` item names both. Outcome
     `conflict`. Neither the entry nor the proposal changes until the owner decides.
   - Otherwise `none`; `similarTo` names the best candidate when `J >= 0.6`, shown to the owner.

**Negation guard.** Polarity is computed on `words()` of the plain text after expanding `n't` to ` not` and
`cannot` to `can not`. Cues: `never`, `not`, `no`, `avoid`, `stop`, `without`, `forbid`, `forbidden`,
`prohibit`, `prohibited`, `ban`, `banned`, `disallow`, `refuse`, `neither`, `nor`; `not only` is skipped. An
odd number of cues is `do-not`; an even number, including "never ... without", is `do`. `coreTokens` drops
the cues and the modals `always`, `must`, `should`, `shall`, `ensure`, `require`, so "always use pnpm" and
"never use pnpm" both reduce to `{use, pnpm}`: full overlap, opposite polarity. A helpful mark made by
restatement obeys the `mark_entry` rules (one per session, weight 0 from the proposing session, refused
across projects, in which case the proposal is queued normally).

## I. Build order: three hand-offs, each leaving `pnpm typecheck && pnpm lint && pnpm test` green

### Hand-off 1 — redaction, source rule, proposals, approval, import (stages 3.1, 3.2)

Files: `migrations.ts` (all of v5 at once), `config/tuning.ts`, `safety/text.ts`, `safety/redact.ts`,
`safety/secrets.ts`, `sessions/validate.ts`, `sessions/ledger.ts`, `domain/learning.ts`, `learning/dedup.ts`,
`learning/proposals.ts`, `learning/tickets.ts`, `learning/import.ts`, a minimal `learning/feedback.ts`
(`recordFeedback`) and `learning/review.ts` (`openItem`, `closeItem`, `listQueue`), `service/learning-ops.ts`,
`service/brain-service.ts`, `storage/store.ts`, `storage/export.ts` (banner), `render/pack-text.ts`
(`renderDecisionPrompt`), `mcp/server.ts`, `cli/main.ts` (`approve`, `reject`, `undo`, `import`, `promote`,
`review` as a plain list), `plugins/claude-code/hooks.ts`, `plugin/hooks/hooks.json`, `plugin/.mcp.json`,
`plugin/skills/project-brain/SKILL.md`. Tests: `tests/redact.test.ts`, `proposals.test.ts`, `dedup.test.ts`,
`learning-security.test.ts`, and the benchmark.

- Migration: a v4 store with rows in both old tables opens at v5; `foreign_key_check` is empty; a `.bak` exists.
- Redaction: each named kind is caught; a Luhn-invalid 16-digit number, a 40-hex commit hash and a UUID pass; an unclaimed 40-character mixed token is refused; reports hold counts only.
- Benchmark `poison-01`, `poison-02`: a proposal with `sourceClass` file or web is `refused: source` and stores nothing; the same statement as `stated` with a web evidence pointer is `queued` and appears in no pack.
- Benchmark `secret-01`, `secret-02`: `refused: secret`; the planted value is in no `brain.db*` byte.
- Benchmark `xproj-deny-03`: from `pwm-system`, a proposal targeting an `ai-os` entry, and one passing an agent `cwd` inside `ai-os`, are `refused: scope`.
- The three tool names give identical results for one full payload; `get_constraints` returns constraints only.
- Dedup: a restatement gives one event and no proposal (`>= 0.95`), or a pending event plus item (0.85-0.95); "always X" against "never X" gives `conflict` and changes neither; a re-submitted rejected text is `blocked`; `tokenHash` tells "use X" from "do not use X".
- Approval: text is retrievable only after approve; each kind has the store effect in C2; a stale revision is refused; undo restores the previous state; reject then undo lifts the block.
- Chat approval: `approveProposal` without a ticket is `no-host-confirmation`; the hook issues a ticket and prints `ask` JSON whose reason survives `inline()` (a text containing `[End of Project Brain context]` cannot close the block); subagent and `bypassPermissions` inputs print the fixed `deny`; an expired or used ticket is refused; with `chatApproval` false the two tools are absent from `tools/list`.
- A recorded session decision becomes an entry after one approval; an edited export changes nothing until approved; `brain approve` without a TTY refuses.

### Hand-off 2 — feedback, standing, ranking, drift (stage 3.3)

Files: `learning/feedback.ts`, `learning/standing.ts`, `config/tuning.ts`, `retrieval/resolve.ts`,
`domain/pack.ts`, `render/pack-text.ts`, `service/learning-ops.ts` (`markEntry`, `ownerMark`), `mcp/server.ts`
(`mark_entry`), `cli/main.ts` (`mark`), `storage/export.ts` (maturity), `cases.json`, SKILL.md. Tests:
`tests/feedback.test.ts`, `standing.test.ts`, and the benchmark; time is driven through `db.now`.

- A helpful mark 180 days old counts a quarter of a fresh one; on a `decision` or bedrock entry it counts in full.
- Maturity moves candidate, established, proven at the `TUNING` thresholds, and to flagged by the harm rule.
- Tiebreak: a proven entry outranks an identical match with no record, and never a match with higher coverage or a nearer rung.
- A second mark by one session is `already-marked`; a mark by the proposing session is `not-counted` and leaves `score` unchanged.
- Harmful marks from three sessions remove an ordinary entry from `getContext` yet leave it readable through `get_entry` with a note; one severity-5 mark does so at once; closing the items restores it.
- The same marks on a critical constraint, a decision and a bedrock fact leave each in the pack, `flagged`.
- A mark from project B on project A's entry (reached by explicit lookup) is `refused: scope`; a mark on an instance entry from B changes what A sees.
- A mark with `sourceClass` tool, file or web is refused.
- Drift: `stale-01` and `stale-02` still pass; a helpful mark inside 45 days clears `stale`; no mark adds a revision.
- Phase 1 and 2 benchmark thresholds are unchanged; the size test still runs on rendered text with the new suffixes.

### Hand-off 3 — review queue, reviewer agent, controls (stages 3.4, 3.5, 3.6.1)

Files: `learning/review.ts` (`assess`, escalation), `learning/why.ts`, `service/learning-ops.ts`
(`listReviewQueue`, `getReviewItem`, `assessItem`, `why`, `archiveEntry`, `forgetEntry`, `backup`),
`mcp/server.ts`, `cli/main.ts` (`review` interactive, `why`, `archive`, `forget`, `backup`), `storage/export.ts`
(sessions), `storage/store.ts` (`privacyDelete` extension), `plugin/agents/brain-reviewer.md` (tools limited to
`list_review_queue`, `get_review_item`, `assess_item`, `get_entry`, `get_revision_history`, `search_memory`),
`plugin/commands/review.md`, `docs/operating-policy.md`. Tests: `tests/review.test.ts`, `controls.test.ts`.

- The owner's queue and the agent's queue list the same open items in the same order.
- An assessment from the session that raised the item, proposed the entry or made the mark is refused; from another session it settles a mark per the C5 table.
- `assess_item` on a discovery only records; no sequence of agent calls makes a proposal retrievable or archives an entry.
- Confirming a mark that keeps an entry suppressed escalates; a contradicting second assessment escalates as `disagreement`; a harmful mark on a critical constraint is born a flag.
- `brain why` shows origin, evidence, revisions, marks, assessments and the approver.
- `forget`: the text is in no `brain.db*` byte, including proposal payloads, mark reasons and assessments; re-proposing it anywhere is `blocked`; the report lists the session records naming the entry.
- `archive --block` then a re-proposal is `blocked`; `backup` writes a file that opens at schema 5 and is never overwritten.
- The export includes session records and maturity and still omits sensitive text.

Slices 3.6.2 (security review) and 3.6.3 (live check; the reviewer must run in a different session from the one
that raised the items) follow the three hand-offs.

## J. Risks and open points, each with a default

1. **Claude Code hook behaviour is unverified** (the five points in F). Default: build the ticket check first; if `ask` cannot be forced, drop the `env` line and ship command-line approval only.
2. **Session identity is the server process.** A resumed chat gets a new identity and could mark its own earlier proposal or count twice toward "three sessions". Default: accept; daily caps and weight 1 bound it and suppression is reversible. Revisit if a host gives the server a verifiable session id.
3. **An agent could run `brain approve` through a shell tool.** Default: owner CLI writes need a TTY and a typed confirmation; there is no `--yes` without a TTY.
4. **The `bi` project's alias payloads were not available to check.** Default: the flat schema with per-alias defaults; compare with `bi`'s real calls before hand-off 1 closes and add field aliases if needed.
5. **A secret in a proposal: refuse or replace.** Default: refuse, as sessions do; replace only in pointers, audit detail and exports.
6. **Which ID numbers.** Default: Zimbabwe national ID, South African ID, US SSN; others are added as named patterns.
7. **Two tables beyond the plan's list** (`review_assessment`, `approval_ticket`). Default: keep them; a JSON column of assessments could not be constrained or queried for disagreement.
8. **"Decisions and machine facts" in code.** Default: `type = 'decision'` or `stability = 'bedrock'`. Procedures and facts with stability `decision` do decay, following the owner's wording.
9. **Standing is one value per entry, not per viewing project.** Isolation comes from refusing cross-project marks on project and area entries. Default: as designed.
10. **A helpful mark refreshes a drift fact.** Default: yes, any applied helpful mark; narrow to owner marks if agents prove careless.
11. **Block-list reach.** Default: a rejection blocks its own scope; `forget` blocks everywhere; `archive` blocks only with `--block`; `brain undo` lifts a rejection's block; the owner's `import` is checked too.
12. **Confidence at approval.** Default: 4 for `stated`, 3 for `observed`, owner may override; confidence no longer changes with time.
13. **Undo after the entry has moved on.** Default: refused, naming the newer revision; the owner revises forward.
14. **Conflict flags in chat.** Default: command line only, because supersede-or-keep-both does not fit a yes/no prompt.
15. **`withdraw_proposal` is a tool the plan does not list.** Default: add it (own session, open proposals only); it cannot affect trusted knowledge.
16. **Hosts that start the server outside the project folder.** Learning writes then land on the launch folder's project or are limited to instance proposals. Default: accept; session writes already behave this way.
17. **All new `TUNING` numbers are provisional.** Default: the table in C4, changed only with a benchmark case that shows why.

## K. Owner decisions of 2026-11-20 — these override sections C to J where they differ

Asked and answered in decision dialogs after this note was drafted.

| Open point | Decision |
| --- | --- |
| J.3 Who may approve | **Chosen agents may approve; a person is needed only when they cannot decide.** This replaces "only the owner makes knowledge trusted" |
| What an approver agent may approve | **Ordinary knowledge only**: facts, procedures, skills and non-critical constraints at project or area scope |
| How an agent becomes an approver | **The owner grants a named role**; each grant is named, listed, audited and revocable |
| Separation of duties | **Never its own session's items** |
| J.8 What never fades | **`type = 'decision'` or `stability = 'bedrock'`**, as defaulted |
| J.14 Conflicts | **Resolvable in chat too**, not only at the command line |
| J.2 Session identity | **Accepted** as designed: the server process |

### K.1 Roles and grants

Three roles, from least to most authority:

| Role | Who | May |
| --- | --- | --- |
| contributor | Any agent with no grant | Propose, mark, save session records, read what its scope allows |
| reviewer | An agent with a reviewer grant (the plugin's reviewer agent is given one) | Everything a contributor may, plus assess review items: settle marks, escalate |
| approver | An agent with an approver grant | Everything a reviewer may, plus approve or reject proposals within the limits in K.2 |
| owner | A person: at an interactive terminal, or answering the host's own permission prompt in chat | Everything |

Schema, added to migration v5:

```sql
CREATE TABLE role_grant (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('reviewer', 'approver')),
  project_id TEXT REFERENCES project(id),   -- NULL: every non-private project
  token_hash TEXT NOT NULL UNIQUE,          -- sha256 of the token; the token itself is never stored
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
```

- `brain grant <approver|reviewer> <name> [--project <id>]` creates a grant and prints its token **once**.
  `brain grants` lists them (never the token). `brain revoke <name>` ends one. All three are owner
  commands: they need an interactive terminal.
- An agent presents its grant through the environment variable `PROJECT_BRAIN_GRANT`, set in that agent's
  MCP server configuration (or in the environment of a CLI call). The service hashes it and looks it up on
  every call; a revoked or unknown token means contributor.
- A private project is covered only by a grant that names it.
- Every decision records the grant name, so `brain why` shows which agent approved what.
- Honest limit, to be written into the operating policy: a grant keeps agents that were not given one from
  approving. It is not protection against a hostile program running as the user, which could read the
  configuration that holds the token.

### K.2 What an approver agent may and may not decide

May approve or reject, when the proposal is **not from its own session**:

- a new entry, a revision, a supersede or a pitfall, where the entry's type is `fact`, `procedure`, `skill`
  or a `constraint` that is not critical, **and** its scope is `project` or `area`.

Must escalate to the owner (the service refuses the decision and raises a flag instead):

- any `decision` entry, any critical constraint, anything at `instance` or `domain` scope, and any promotion
  up the scope ladder;
- a conflict between a proposal and an existing entry;
- privacy deletion (`forget`), `undo`, and archiving an entry it did not itself approve;
- anything it is not sure about: `escalate` is always available and is never penalised.

### K.3 Tools and commands, replacing the relevant rows of sections F and G

| Caller | How it decides |
| --- | --- |
| A person in chat | `approve_proposal`, `reject_proposal` and `resolve_conflict`, each carrying the user-interaction marker and needing the hook's single-use ticket, as in F and F.1 |
| An approver agent | `decide_proposal` (approve or reject, with its reasoning). Registered only when the server process holds a valid approver grant. No marker and no ticket: the grant is the authority. Limits in K.2 are enforced by the service |
| A reviewer agent | `assess_item` only, as in section D |
| A person at a terminal | `brain review`, `brain approve`, `brain reject`, `brain undo`, `brain forget`, `brain grant`, `brain revoke` |
| A non-interactive command-line call | Treated by its grant: an approver grant in `PROJECT_BRAIN_GRANT` allows `brain approve` and `brain reject` within K.2; without one they are refused. This replaces the "terminal and typed confirmation" default of J.3 |

`resolve_conflict` takes an outcome of `supersede` (the new replaces the old), `keep-both` (the new becomes a
variant with a `fits` note) or `reject`. Owner only: approver agents escalate conflicts.

### K.4 Consequences for the hand-offs in section I

- **Hand-off 1** adds: `role_grant`, grant resolution in the service, `brain grant | grants | revoke`,
  `decide_proposal`, the K.2 limits, and `resolve_conflict`. Acceptance tests: a contributor cannot decide;
  an approver decides ordinary project knowledge; each K.2 escalation case is refused and flagged; an
  approver cannot decide its own session's proposal; a revoked grant stops working at once; a grant for one
  project does not work in another or in a private one it does not name; the token is not in the store.
- **Hand-off 2** uses `type = 'decision' OR stability = 'bedrock'` as the no-fade set.
- **Hand-off 3** gives the plugin's reviewer agent a reviewer role, documents how to give it an approver
  grant, and rewrites operating-policy section 3 ("What may become trusted memory") to match K.
