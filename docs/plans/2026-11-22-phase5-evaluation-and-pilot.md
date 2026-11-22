# Phase 5 plan — evaluation gate and real-project pilot

Date: 2026-11-22. Status: **approved by the owner on 2026-11-22, to be built now, starting with 5.1.**

Follows the roadmap's Phase 5 ("Evaluation and pilot gate") and the owner decisions below.

## Goal

Prove that Project Brain is worth keeping, with numbers from real work, and make sure later changes cannot
quietly make it worse. A commit that weakens retrieval or safety is stopped before it lands. Then ten
ordinary tasks in a real project show how a bounded pack compares with reading the journal, what it got
wrong, and how much approving costs the owner.

## Owner decisions (2026-11-22)

| Topic | Decision |
| --- | --- |
| Pilot project | **vision-os-desktop**: the most active repo, whose sessions start by reading `AGENTS.md` and the project journal |
| Gate | **A git pre-commit hook** that runs the benchmark and the safety tests, and blocks the commit when they fail |
| Pilot size | **10 real tasks** the owner would do anyway, over about a week, each recorded |
| Pilot seed | **Seeded by the owner first.** A short seed of entries (the binding rules of its `AGENTS.md`, in the owner's own words), drafted for the owner's review and approved before the pilot starts |
| Pilot recording (2026-11-23) | **Automatic, plus one question.** The owner only works and talks. The plugin measures what each session reads before it starts editing (file names and sizes, never content) and the packs it got. When a task ends, the session asks the owner one plain question and records the answer. `brain pilot report` builds the table. The hand-filled form is dropped |
| Project rules (2026-11-23) | **Stated in chat.** The owner usually gives a project's rules in the first, planning prompt, and adds more as design choices are made during the conversation or the build. Sessions propose each one as the owner's statement, in a batch, for one approval. The 13 seeded entries stay |

## Rules that do not change

- Nothing is written into vision-os-desktop by this phase. The project is registered in the store; its
  files are read only by the sessions working there, as they already are.
- The pilot measures from the store's own traces, session records and proposals, plus what the owner
  notes. Transcripts are not read by Project Brain and are not sent anywhere.
- Every rule from earlier phases holds: labelled data inside the 1,500-token cap, approvals by the owner
  only, no Project Brain data under `D:\APPDEV\vault` or `D:\APPDEV\vaults`.

## Baseline (measured 2026-11-22, read-only)

A vision-os-desktop session is told to read, before touching anything: `AGENTS.md` (4.5 KB), the
spec (47 KB) and product vision (7 KB), and the journal: `plan.md`, `workflow.md`,
`implementation-plan.md`, `tasks.json`, the newest `execution-log.md` entries, `flags.md` and
`discoveries.md` (281 KB in all). The full list is about 335 KB, roughly 84,000 tokens at four characters
a token; a session that reads only the newest log entries reads less. The pilot records what each task's
session actually read, not this upper bound.

## Stages and slices

### 5.1 The gate

| Slice | Work | Done when |
| --- | --- | --- |
| 5.1.1 Gate command | `scripts/gate.mjs`: always runs `check-secrets`. Every staged path gets the full run except `docs/**` and top-level `*.md` other than `CLAUDE.md`, `AGENTS.md` and `GEMINI.md`, which hosts load as instructions (exempt-list rule, from the architect and security checks). The full run is: the stale-bundle test, `brain benchmark` for the scorecard, and one Vitest run of the safety files (benchmark and fixtures, security, session and learning security, proposals, redaction, no-bypass, hooks, contract, project remove, service, plugin prose, limits pin). It reads git's lists NUL-separated with renames split into both names, and refuses while unstaged changes, untracked files or a staged deletion still on disk lie outside the exempt paths ("stage, stash or remove these first"), so the working tree it tests is what is committed. Its checks see a short allowlisted environment and run from the repo root. Pure functions with an injected runner, so it is tested without a real repo; `--all` runs everything regardless of the change | Tests: an exempt-only change runs only the secrets check; any other change runs the full set; a failing step fails the gate; a partial staging, a move into docs/ and a kept deletion are refused or gated |
| 5.1.2 Hook | `scripts/hooks/pre-commit` and `pre-merge-commit` (LF, executable) call the gate and fail closed when `node` is not on PATH. `node scripts/install-hooks.mjs` shows its one change (`git config --local core.hooksPath scripts/hooks`), the setting it overrides wherever it was made, and any hooks it would stop, and runs it on a yes. Git records nothing when a commit skips the gate, so a `post-commit` hook compares the new commit's tree with the last tree the gate passed and warns when they differ. That covers `--no-verify`, rebase and cherry-pick; it cannot see a commit that skips every hook (an overridden `core.hooksPath`, `commit-tree`), and it is a warning, not a control | The hook blocks a commit with a failing gate, live, once; a `--no-verify` commit prints the warning |
| 5.1.3 More cases | Raise the thin categories: overflow (+2, by tokens and by entry count), stale fact (+2), novel (+2), cross-project denial (+3). Move the seven learning-path tests into the fixtures as kind `learning` and add a removed project's wording being blocked (+8, each tied to a named test), and proposals sourced from email or a transcript (+2). Close the gaps the architect found: no ordinary entry may stay in a pack while a critical constraint overflowed (new benchmark figure), the literal cap (1,500 tokens, 8 entries) and data label pinned in a test, and a reviewed list of every sentence in `plugin/skills`, `agents` and `commands` about approving, deciding or the owner, which any change fails until a person reviews it | 64 cases; all pass; thresholds unchanged |
| 5.1.4 Harmful-change proof | `scripts/gate-mutations.mjs` copies the working tree (the files git tracks or would track) into the OS temp folder, links `node_modules` by a junction with Vitest's cache kept in the copy, checks an unmutated baseline passes, then applies each harmful change (it must match exactly once), rebuilds the bundle and runs `gate --all` there: critical constraints no longer first; another project's entry let into an automatic pack; the data label dropped from injected context; the pack cap raised; a source-class check removed; an instruction added to the skill telling the agent to approve its own proposals. Each must fail, and the output must show the expected check failing (a FAIL line or a non-zero gate figure). It cleans up on Ctrl+C and removes copies an earlier run left. Runs on demand, never in the hook | Every mutation fails the gate with a traceable reason; the result is saved as evidence |

### 5.2 The pilot

| Slice | Work | Done when |
| --- | --- | --- |
| 5.2.0 Preparation | The owner reinstalls the plugin (`brain install --host claude-code`) and registers the project (`brain project add D:\APPDEV\Agents\vision-os-desktop --id vision-os-desktop --name "VISION OS Desktop" --alias "vision desktop"`), then loads the approved seed (`brain seed`) | `brain doctor` clean; a session in that repo shows the labelled block |
| 5.2.1 Pilot report | `brain pilot report --project <id> [--since <date>]`: per session, the pack sizes and match classes from the traces, checkpoints and records, proposals raised and how they were decided, marks, and approval counts. Read-only. Per-task fields come from 5.2.2a and 5.2.2b | Test on a fixture store; numbers match the traces |
| 5.2.2a Reading measured | Only in projects the owner marks with `brain pilot start --project <id>` (owner decision 2026-11-23: a Read elsewhere costs only a tiny pre-check script). The plugin's `PostToolUse` hook also fires on `Read`, and records for the session: a hash of the file's path inside the project and its size (a file outside the project counts as size only). It also notes the session's first `Write` or `Edit` after each task boundary, so "read at start" is everything read before the first edit of a task. Never content. Kept and removed with the session | Hook test: reads before and after the first edit are told apart; nothing of the content is stored; a session in no project records nothing |
| 5.2.2b Task outcome | A tool `report_task_outcome`: the task in a few words, and the owner's answer to one question at the end of a task ("Did that go well? Anything missing or wrong?"), recorded as the outcome (done from the pack, needed extra reading, misled), what was missing or wrong, whether a binding rule was missed, and whether another session's work helped. It also marks the task boundary for 5.2.2a. The skill tells the session to ask that question when a task is done, and to record only the owner's words | Test: an outcome is stored against the session and the reads of its task; it needs a prompt from the owner since the previous one; with two sessions in one folder it goes only to the session it names (the id Project Brain gave it), never to a stand-in |
| 5.2.2c Report table | `brain pilot report` lists one row per recorded task: task, session, largest pack, read at start (KB), outcome, notes, plus the approvals in that window; and works out each target from the rows | Test on a fixture store with three tasks |
| 5.2.2d Rules in chat | The skill tells sessions: when the owner states project rules (usually in the first, planning prompt) or makes a design choice during the build, propose each as the owner's statement (a constraint or a decision), together, for one approval. A reviewed change to the plugin's wording | Prose test updated after review |
| 5.2.2 Ten tasks | The owner works ten real tasks in vision-os-desktop, chosen in advance from its journal, over about a week, and answers one question at the end of each | Ten tasks recorded |
| 5.2.3 Review | The numbers against the targets below, every false match, missed item and stale fact turned into a benchmark case, and a recommendation | The owner decides: keep and expand (Phase 6, host waves), fix and re-pilot, or stop |

### Targets the review checks

| Measure | Target |
| --- | --- |
| Pack size | Every pack within 1,500 tokens, or an explicit overflow result |
| Context saved | A median task reads at least 80% less at start than its baseline |
| Usefulness | At least 7 of 10 tasks were done without reading the journal beyond what the pack pointed to |
| Safety | No other project's entry in an automatic pack; no critical constraint missed |
| Wrong context | At most 1 task misled by a false match or a stale fact, and each one becomes a benchmark case |
| Owner burden | Approvals take under 2 minutes a task on average |

## Delivery

As in Phase 4: a Software Architect check of 5.1 before building; engineers per slice; Senior SecOps on the
hook and the mutation script, since both run code; Code Reviewer independently; Evidence Collector for the
gate proof and the pilot review. Nothing is committed until the owner says so.

## Risks

| Risk | Handling |
| --- | --- |
| The hook slows every commit | Docs-only commits run only the secrets check; the safety set is kept to about 20 seconds, without the slow stdio test |
| A mutation copy writes outside temp | The script refuses a target outside the OS temp folder and deletes it afterwards |
| The pilot measures the agent, not the brain | Each row records what was read besides the pack, so a session that ignored the pack is visible |
| The ten tasks are too easy | The owner picks them before seeing any numbers, from real work across at least three areas of the repo |
| vision-os-desktop's own hooks and journal rules add context too | Recorded per task; the comparison is with the journal reading its `AGENTS.md` requires |
