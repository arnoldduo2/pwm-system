# Phase 5, stage 5.4 — Project Brain records what sessions did, from their transcripts

Date: 2026-11-23. Status: **asked for by the owner on 2026-11-23 ("finish the build first"; "finish all p5 tasks then we do tests after"), built; evidence in `docs/evidence/phase-5-session-watching.md`.**

The design deferred "automated transcript observation" until the pilot gate (revised design, section 15).
The pilot passed, and it showed why this matters: across 9 sessions in vision-os-desktop, agents called none
of the recording tools (0 checkpoints, 0 session records), so Project Brain learned nothing from the work.
Next, the build session stops writing its journal in the repo; something has to record progress.

## Owner decisions (2026-11-23)

| Topic | Decision |
| --- | --- |
| How | **Plain extraction, no AI** (the recommended option, taken as the default: the owner asked to finish the build). Nothing leaves this PC |
| Order | **Watching first, then the hand-over**: copy the journal to `Desktop\vision-journal`, then message the build session to work from Project Brain |
| Task list | Stays in `tasks.json` (moved with the journal), read as a memory file |
| Keeping observed records (2026-11-23) | **Until deleted**, like records sessions write: once the journal moves out they are the project's history; the Desktop journal remains the full backup |

## What is recorded

From the part of the session's own transcript not read before, an **observed session record** (unverified,
like every session record; the owner can read it with `brain session <rec-id>` and delete it):

- what the owner asked (the first line of each prompt, redacted; hook and system text left out);
- decisions taken in dialogs: each question, its options and the owner's answer, word for word;
- files changed (Write, Edit, MultiEdit, NotebookEdit; paths inside the project only);
- commits made (hash and message);
- tests and other commands run, with pass or fail;
- task ids mentioned (such as P4.3).

## How

- A hook reads the session's transcript **only from where it stopped last time** (its offset is kept), at
  most 4 MB a time, complete lines only. Triggers: every 10 prompts, before a compaction (new `PreCompact`
  hook) and at session end. Only for sessions in a registered project. Never from a store that is not
  current.
- The transcript path comes from the host's hook input and must be a `.jsonl` file inside Claude Code's own
  `~/.claude/projects` folder; anything else is not read.
- Everything stored passes the same checks as other writes: plain text, secret check, redaction, size
  limits. A command or prompt that looks like it holds a secret is left out entirely.
- A question about the project's status also gets the most recent session records, so "where are we" includes
  what sessions actually did, not only the journal.
- Schema v10: the session's transcript offset; session records gain the trigger `observed`.

## Done when

- Tests over a synthetic transcript: each kind of fact extracted; system text, secrets and files outside the
  project left out; reading resumes from the offset; a path outside Claude Code's folder is refused.
- Live: this session's own transcript (read locally) yields a sensible record; a vision-os-desktop session
  leaves an observed record without calling any tool.
- Security and code reviews; full checks; evidence in `docs/evidence/phase-5-session-watching.md`.
