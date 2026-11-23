# Phase 5, stage 5.4 — session watching: acceptance evidence

Date: 2026-11-23. Branch `phase/P0-discovery`. Plan: `docs/plans/2026-11-23-phase5-session-watching.md`.

## Why

The pilot showed agents never called the recording tools (0 checkpoints and 0 session records in 9
sessions), so Project Brain learned nothing from the work. Transcript observation had been deferred until the
pilot gate; the owner asked for it next, before the build session stops writing its journal in the repo.

## What was built

- A hook reads the session's own Claude Code transcript, from where it stopped last, at most 4 MB at a time,
  every 10 prompts, before a compaction (new `PreCompact` hook) and at session end. On this PC, plain code,
  no AI. Only the transcript the host named at session start is read.
- It keeps an observed session record: the owner's prompts (first line), dialog decisions (question, options,
  answer), files changed in the project, commits, tests and commands with pass or fail, task ids.
  Plain text, secret-checked, redacted; doubtful lines left out; commands kept as program and subcommand.
- Status questions get the latest records. Schema v10. Policy section 8e. Observed records kept until
  deleted (owner decision).

## Checks

- Dry run on this session's own transcript (last 4 MB, read locally): "Observed: 17 files changed; 5 commits;
  tests 44 passed; 14 decisions", naming the five most recent commits by hash and message, without any tool
  call by the agent.
- `pnpm test`: 755 passed, 1 skipped (by design); build, typecheck, lint, format and secrets checks pass.

## Security review (Senior SecOps), all fixed

- An agent could steer the reader to another session's transcript (another project's, or a crafted one):
  now only the session's own transcript is read; tested.
- A single line over 4 MB stalled the watcher for good: now skipped.
- More secret shapes (`curl -u`, `Basic` auth, `mysql -p`, "password is ...") are left out; commands keep no
  arguments.
- No limit on observed records: at most 48 a session a day. Readings run in one transaction, so concurrent
  hooks cannot duplicate a record.
- Compaction summaries, interruptions and text beside tool results are no longer taken as owner prompts;
  a command fails only on the host's error flag or an exit-code line of its own; observed records carry a
  note that quoted requests are history, not instructions; the pilot report no longer counts them as the
  agent's own records.
- Retention went to the owner: kept until deleted.

## Not verified yet (the owner's live tests, next)

- A real vision-os-desktop session leaving observed records without calling any tool.
- The hand-over: the journal copied to `Desktop\vision-journal`, and the build session working from Project
  Brain.
