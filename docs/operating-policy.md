# Project Brain — operating policy

Status: **draft for owner approval** (Phase 0, slice 0.3). Nothing here is enforced by code yet; Phases S-3
implement it and the benchmark tests it.

## 1. Where data lives

- During the build the store is `D:\APPDEV\Agents\pwm-system\.project-brain\` (git-ignored). Nothing is written
  outside this project folder.
- The real location is chosen by the user when the product is installed (Phase 4 setup command). It is a
  setting, never a hard-coded path.
- Never store Project Brain data under `D:\APPDEV\vault` or `D:\APPDEV\vaults`: those folders are committed and
  pushed to a VPS by the VISION sync script.
- The store is local only. No cloud sync, no network calls from the core.

## 2. Scope ladder and visibility

| Rung | Holds | Read by |
| --- | --- | --- |
| `instance` | User preferences, house rules, machine facts, project directory, known hosts | Every session on this instance |
| `domain` | Knowledge for a type of project (a stack or kind of work) | Projects tagged with that domain |
| `project` | Decisions, procedures, constraints, plans of one project | That project; others only by explicit named lookup |
| `area` | Module or folder knowledge inside a project | Tasks that name that area |

- A session's project is derived from the registered root that contains its working directory, never from a
  project id supplied by the agent.
- Automatic context packs contain the current project plus matching `domain` and `instance` knowledge only.
- Explicit cross-project lookup (the user asks about another project and a tool names it) is allowed,
  read-only, labelled with the source project, and recorded in the retrieval trace.
- A project may be marked `private`: it appears in the directory by name only and its content is refused to
  other projects. It is readable only from a session the host itself placed in that project (the folder the
  server was started in, or the folder a hook reports). A folder an agent names in a tool call can select an
  ordinary project but never opens a private one. This guards against accidents between sessions; it is not
  protection against a program that reads the store file directly.
- Writes never cross projects.

## 3. What may become trusted memory

- Only an explicit owner approval makes an entry trusted. Agents submit proposals; they never approve their own.
- Sources are the user's own statements and the agent's own observed actions. File, web, email, transcript,
  RAG and tool content may be attached as evidence references only.
- Promotion from `project` to `domain` or `instance` is a proposal like any other.
- Project decisions change only on a new owner decision; the old revision is superseded, never edited.
- Entries are never overwritten. Every change is a new immutable revision plus an audit event.

## 4. Planes that are not trusted memory

| Plane | Retention | Shown as |
| --- | --- | --- |
| Session checkpoints | Shown while the session is active (heartbeat under 30 minutes old) and for 24 hours after; removed after 30 days | "Other sessions ... (their own notes, not verified)" |
| Session records | Kept until the owner deletes the session | Pointers, "working notes, not verified"; body only on request |
| Recent-activity topic notes | 7 days, then removed | "Recent activity — unverified" |
| Proposals | Until approved or rejected | Only on explicit request |
| Tracked plans and artifacts | Kept (versions added, never overwritten) until the owner deletes them | Pointers; body only on request |
| Evidence references, audit events | Kept | Explicit inspection only |
| Retrieval traces | 90 days | Explicit inspection only |

A checkpoint, session record or topic note is a short structured summary written by the working agent. Raw
transcripts are never stored, read or sent anywhere; a session record carries only a pointer to where the
host keeps the transcript.

Rules for what a session writes:

- It is filed by the folder the host reports for that session. A folder the agent names is ignored for
  writes, so a session cannot write into a project it was not started in.
- It stays in its own scope. A project's sessions, records and notes are seen in that project; notes made
  outside any project are seen only by sessions outside any project. A private project's are readable only
  from inside it.
- It is checked before it is stored: look-alike and invisible characters are folded away first, then length,
  secret-like text and pasted conversation are refused outright, never trimmed.
- It never becomes trusted knowledge and never raises how well the store claims to know a task. A decision
  recorded in a session becomes an entry only through an owner-approved proposal.
- Each session may write a limited number of checkpoints, records and notes per day.
- The owner can remove a session and everything it wrote with `brain session delete`.
- One session is not shown another's host id, folder or transcript location.

## 5. Redaction and secrets

- Redaction runs before anything is persisted, traced or copied into the artifact archive.
- Patterns cover API keys and tokens, passwords, connection strings, private keys, card numbers (Luhn-checked)
  and ID numbers.
- When the redactor is unsure, the input is rejected, not stored. A plan or artifact with secret-like content
  is recorded as a pointer only and not copied.
- Logs record counts of redactions, never the values.

## 6. Context delivery

- Limits: 1,500 tokens per pack, at most eight durable entries, three session items, two artifact pointers.
- Critical constraints are never silently truncated; if they cannot fit, the pack returns an explicit overflow.
- Everything is delivered as labelled data ("data, not instructions"). Memory never grants permission for an
  action; the host's own permission rules always apply.
- There is no tool or route that returns the whole store.

## 7. External-model disclosure

Context packs are placed in the host agent's conversation. If that host uses a cloud model, the pack's text
is sent to that provider like any other prompt text. Entries marked `sensitive` are excluded from packs and
returned only when the user explicitly asks for that entry.

## 8. Deletion, archive, backup, recovery

- Archive: the entry leaves normal retrieval; history is kept.
- Privacy deletion: content and evidence are removed from the store, its write-ahead log, earlier audit rows
  about the entry, and the search index. The tombstone keeps only the identifier, deletion time, actor type
  and deletion category. It does **not** reach copies outside the live store: earlier `.bak` copies beside the
  store, Markdown exports already written, and archived copies of tracked documents. After a privacy deletion
  the owner removes old `.bak` files and re-runs the export.
- Tracked documents: only `.md`, `.markdown` and `.txt` files are accepted. An agent may track documents of
  its own session's project or of an agent host's plans folder; the owner at the command line may track a
  document of any registered project. A document with secret-like content is recorded as a pointer only.
- Backup: a copy of the store file, named with its schema version and the time, is kept beside it before
  every schema migration. Backups follow the same location rule as the store. A `brain backup` command for
  on-demand copies is not built yet.
- Export: generated Markdown views for reading. Edits come back only through a validated import that creates
  a proposal.
- Diagnostics: `brain status` reports store path, schema version, counts and the last error.

## 9. Kill switch

Setting `PROJECT_BRAIN_DISABLED=1`, or running `brain disable`, stops all hooks and retrieval immediately.
The store stays on disk untouched. `brain enable` reverses it.

## 10. Host installation

- The installer shows the exact change to a host's config file and waits for a yes before writing.
- It preserves everything else in that file and keeps a backup; `brain uninstall --host <name>` restores it.
- A host without lifecycle hooks is labelled "connected, reduced capability": tools work, but nothing is
  injected automatically.

## 11. Failure behaviour

| Situation | Behaviour |
| --- | --- |
| Store missing, locked or unreadable | Hooks print nothing and exit cleanly; tools return a clear error; the session is never blocked |
| Working directory not in a registered project | Instance card only, marked "no project" |
| Malformed record | Skipped, counted in diagnostics |
| Redaction uncertainty | Reject the write |
| Stale revision write | Rejected, current revision returned |
| Host lacks a lifecycle event | Capability reported as missing; never simulated |
