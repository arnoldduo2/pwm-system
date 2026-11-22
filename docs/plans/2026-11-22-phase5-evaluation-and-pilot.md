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
| 5.2.1 Pilot report | `brain pilot report --project <id> [--since <date>]`: per session, the pack sizes and match classes from the traces, checkpoints and records, proposals raised and how they were decided, marks, and approval counts. Read-only. Owner-noted fields come from a short per-task form in the evidence file | Test on a fixture store; numbers match the traces |
| 5.2.2 Ten tasks | The owner works ten ordinary tasks there over about a week. After each, one line in `docs/evidence/phase-5-pilot.md`: the task, what the session read besides the pack, pack tokens, outcome (done from the pack, needed extra reading, misled), anything missing, wrong or stale, whether another session's activity helped, and approvals given with rough time spent | Ten rows filled |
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
