# Phase 5 — live tests from the resume plan

Plan: `docs/plans/2026-11-23-resume-plan.md`, section 4. Run: 2026-11-29, on commit `44af1e7`, real store at
schema 15. Store queries were read-only.

| # | Test | Result |
| --- | --- | --- |
| 1a | Live store migration and memory files (stage 5.3) | PASS — store at schema 15; 107 vision-os-desktop and 60 pwm-system memory files, none missing |
| 1b | Pilot question 1 in a fresh vision-os-desktop session | First run FAIL — two statements disagree with the journal. Rerun on the fix: the statements checked agree with the journal, with one omission; the owner has not judged it |
| 2 | Observed record with no tool call (stage 5.4) | PASS — `rec-e353fd341db2-1` and `-2`, made by the plugin, no checkpoint in that session. Content is thin (prompt and command counts) |
| 3 | Successful chat approval (owner) | NOT RUN — needs an interactive session outside auto mode and an open proposal that is not a decision |
| 4 | Grant pickup by a plugin-started server (owner) | NOT RUN — needs `brain grant` at the owner's terminal |
| 5 | Labelled context, no cross-project entry | PASS — since 2026-11-27, automatic selections hold only the session's project or instance entries; labelled blocks present in vision-os-desktop and pwm-system transcripts. Counted from traces, not read block by block |
| 6 | Hand-over to Project Brain | NOT RUN: waits for the owner's judgement of the 1b rerun |

## 1b detail — first run

One headless run (`claude -p`, haiku, edit and shell tools disallowed, USD 0.012, 4 turns, no denial; the
project's `git status` line count was the same before and after). Session `ses-2f6a60d25465`.

- The answer called P4.4 and P4.5 "in progress". `tasks.json` says `not-started`.
- The answer called P5 model-auth slice 2 "done". The execution log says it is open: Linux build not run,
  nothing committed.
- `tasks.json` (role tasks) and `execution-log.md` (role status) are both `pointer-only`, so `get_artifact`
  returns no text. The code does this when a file contains secret-like text. Whether these two matches are
  real secrets or false positives is NOT VERIFIED.
- The context pack for the question named the execution log but not the task list; its two document pointers
  from `get_context` were flags and discoveries. The task-list summary (28 of 73 open, 5 in progress) never
  reached the session.
- The session ended with the pilot question "Did that go well?"; no outcome was recorded.

## 1b detail — rerun on the status fix

Run on 2026-11-29 against the rebuilt, uncommitted bundle described in `phase-5-status-fix.md`, after both
registered projects were refreshed in the real store. One headless run (`claude -p`, haiku, edit, shell and
agent tools disallowed, USD 0.0147, 7 turns, about 11 s). Session `ses-1017551ebf31`. The project's
`git status` output was identical before and after (37 lines).

Two tool calls were denied because the headless run was not granted them: `get_artifact` and
`list_sessions`. The answer said it could not open the execution log or list sessions. The first run had no
denial.

The session's transcript shows that the task-list position reached it: 73 items with a status, 45 done,
5 in progress, 23 not started.

| Statement in the answer | Checked against the journal, read only |
| --- | --- |
| 73 tracked items: 45 done, 5 in progress, 23 not started | Agrees with `tasks.json` |
| P5 model auth is in progress | Agrees: `P5MA.1` is `in-progress` in `tasks.json` |
| Slice 2b spike, reviews and part of slice 3 | Agrees with `execution-log.md` |
| P4.3 done, P4.4 and P4.5 planned, taken from the repository's `AGENTS.md` | Agrees with `tasks.json` (`done`, `not-started`, `not-started`) |

- Omitted: the answer does not say that slice 2 is still open (Linux build not run).
- The answer repeats a handoff note of 2026-11-28 (diagnosis done, no code changed). Later slice 2b and 3
  work suggests that note is superseded. This is an inference; the note was not checked.
- Not checked: the answer's policy-gate constraint against `AGENTS.md`, and its session-record statements
  against the store.
- `tasks.json` and `execution-log.md` stay `pointer-only`; neither shows a summary in the memory file list.
- The execution log says on 2026-11-28 that task status lines were updated to `in-progress`, while
  `tasks.json` says `not-started` for those items. This may be where the first run's wrong statement came
  from; not verified.
- The session ended with "Did that go well? Anything missing or wrong?"; no outcome was recorded.

## Also seen

- `rec-7b24279d9ab6-4` records a dialog the owner did not answer, with the host's "User did not answer this
  question" notice stored as the chosen option.
- Proposals 29 and 30 are open (both decisions, so `brain review` at a terminal).
