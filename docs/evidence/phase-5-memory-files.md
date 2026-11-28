# Phase 5, stage 5.3 — a project's memory files: acceptance evidence

Date: 2026-11-23. Branch `phase/P0-discovery`. Plan: `docs/plans/2026-11-23-phase5-memory-files.md`.

## Why

The first pilot question in vision-os-desktop ("tell me current project status") showed that Project Brain
held the project's rules but nothing about where its status lives: no document of the project was tracked.
The owner's intent: find a project's memory files and keep them current the way git notices changes;
`brain track` only for folders it does not know.

## What was built

- Discovery like git (`git ls-files` in a checkout, `.gitignore` honoured, the project's git config unable to
  run anything; otherwise a walk). Candidates: `.md`, `.markdown`, `.txt`, `.json`; at most 2,000, memory
  places first.
- Roles with reasons (rules, status, tasks, plan, decisions, flags, spec, reference, skipped), by place,
  whole-word names and JSON shape. Secret-like names, links out of the project and nested projects are never
  recorded.
- Refresh at `brain project add`, at every session start (about 0.3 s of reading, at least three files) and
  with `brain files --refresh`; only files whose size or change time differ are re-read; changes versioned,
  deletions archived and restored if the file returns. Store never created or migrated from the hook.
  (Correction, 2026-11-29: that holds for the refresh only. Other work of the same hook, such as registering
  the session, does upgrade an older store; see operating policy 8c.)
- One-line summaries (a log's latest dated entry, a task list's counts and in-progress names, a plan's
  current section, flags' entries), checked line by line and redacted.
- Packs: questions about the project get files by role (one per role first, one slot kept for the best title
  match); pieces of work get none. Owner corrections with `brain files include|exclude`, which stick and take
  an excluded file's document out of packs and lists.
- Schema v9 (`memory_file`). Policy section 8d.

## Live run on D:\APPDEV\Agents\vision-os-desktop (throwaway store, real store untouched)

`brain project add` found 55 memory files (decisions 3, flags 2, plan 14, reference 17, rules 2, spec 12,
status 4, tasks 1) and skipped 48, in 1.1 s; a rescan with nothing changed took 0.3 s including Node's start.

| Question | Pointers in the pack |
| --- | --- |
| tell me current project status | status: execution-log.md, "latest entry: 2026-11-22 12:00 — A2UI researched and added to the plan as P7.5"; tasks: tasks.json, "28 of 72 open, 5 in progress (P0.1, P0.2, P4.3, P7.1)" |
| what is the current plan? | implementation-plan.md (changed 2026-11-22); P4.3 App scanner plan (2026-11-21) |
| what are the open flags? | flags.md (34 entries); discoveries.md (18 entries) |
| fix the status bar color | none (a piece of work, not a question) |
| plan the refactor of the settings page | the P3-B settings plan by title; no role pointers |

The task counts match what the pilot session worked out by reading four journal files (about 230 KB).

## Reviews

- **Senior SecOps:** no high findings. Fixed: a link out of the project, or a nested project's files, could
  be read and summarised (now skipped by real path and owning project); summaries are now plain text,
  secret-checked and redacted; `brain files` prints only plain one-line text; more secret-like names; git
  run with `core.fsmonitor` off and a bounded timeout; the time budget also bounds listing and checking.
  The one trade-off (summaries of pointer-only files) went to the owner: shown, checked line by line.
- **Code Reviewer:** fixed the three must-fix items: change dates now come from the file, not the scan (the
  wrong plan was being chosen); roles only for questions, with a slot kept for the best title match; an
  excluded or skipped file's document leaves packs and lists. Also fixed: includes the scan can never find
  are refused; Windows case matches existing rows; a hand-tracked title and phase survive; the cap ranks
  memory places first; the budget starts after listing and always reads a few files; classification rules
  from the real files (rulings as decisions, research as reference, dated handoffs as status, CHANGELOG as
  reference, whole-word matching, pip requirements skipped, source folders skipped for JSON, third-party
  `reference/` skipped).
- Recorded rather than fixed: only a project's first root is scanned; `brain scan` does not re-read `.json`
  memory files (the refresh does); a change that keeps both size and change time is missed, as with git;
  `list_artifacts` now lists a project's memory files.

## Automated checks

`build`, `typecheck`, `lint`, `format:check`, `check-secrets` (158 files clean); `pnpm test` 740 passed,
1 skipped (by design), in 38 files.

## Not verified yet

- Your real store: the next session in a registered project moves it to schema 9 and finds the memory files.
  Restart open sessions afterwards. Then rerun pilot question 1 in a fresh vision-os-desktop session.
