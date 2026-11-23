# Phase 5, stage 5.2 — the vision-os-desktop pilot: acceptance evidence

Plan: `docs/plans/2026-11-22-phase5-evaluation-and-pilot.md`, stage 5.2. Project: `vision-os-desktop`.
Run: 2026-11-22 to 2026-11-23. **Closed by the owner on 2026-11-23** (see the decision below).

## Setup

- Plugin installed (`brain install --host claude-code`), project registered, 13-entry seed loaded (approved
  by the owner), measuring switched on (`brain pilot start --project vision-os-desktop`).
- The store found the project's memory files itself (stage 5.3): 55 memory files, 48 skipped. Its position
  as Project Brain sees it on 2026-11-23:
  - **tasks:** `.claude/project-journal/tasks.json`, 28 of 72 open, 5 in progress (P0.1, P0.2, P4.3, P7.1,
    P7.2).
  - **status:** `execution-log.md`, latest entry 2026-11-22 12:00 (A2UI added to the plan as P7.5); the P4.3
    fix round since then is not yet logged.
  - **flags:** `flags.md` (34 entries), `discoveries.md` (18).
  - **decisions:** the journal's `plan.md` (owner Q&A), the P3-B and P4 base rulings.
  - **rules:** `AGENTS.md`, `CLAUDE.md`.

## What was recorded

Baseline: what a session there is told to read before touching anything, about 335 KB.

| # | Task (recorded by the session) | Largest pack | Read at start | Owner's verdict |
| --- | --- | --- | --- | --- |
| 1 | Project status summary from Project Brain | 397 tokens | 162 KB, 2 files | done from the pack |
| 2 | What is the current plan | 172 tokens | 50 KB, 2 files | done from the pack |
| 3 | List the open flags | 140 tokens | 29 KB, 1 file | done from the pack |
| 4 | Fix the status bar colour | 0 tokens | 39 KB, 4 files | done from the pack |

Earlier, before stage 5.3, the same status question was answered from `AGENTS.md` (out of date) and four
journal files read in full (about 230 KB); the session had to say Project Brain held "very little on current
status".

## Against the targets (judged on four tasks, by the owner's decision)

| Measure | Target | Result |
| --- | --- | --- |
| Pack size | Every pack within 1,500 tokens or an explicit overflow | Met: 16 packs, largest 397 tokens, none over |
| Context saved | Median read at start at least 80% below the baseline | Met: median 45 KB, 87% below 335 KB |
| Usefulness | At least 7 of 10 done from the pack | Met in proportion: 4 of 4 |
| Safety | No other project's entry; no rule missed | Met: 0 and 0 |
| Wrong context | At most one task misled | Met: none |
| Owner burden | Approvals under 2 minutes a task | Met: no approvals were needed; one question per task |

## Findings

- **What worked:** once Project Brain knew where status, tasks, flags and plans live, sessions went straight
  to the right file with its current summary in hand; questions that are really pieces of work got no
  status pointers; nothing leaked between projects.
- **What did not happen:** across the 9 sessions in the project, Project Brain received **no checkpoints, no
  session records, no proposals and no marks**. Everything it knew came from the seed and the project's own
  files, not from the work. Sessions did not write to it unprompted.
- **Fixed during the pilot:** sessions did not ask the end-of-task question from the skill alone (now part of
  every prompt's context in a piloted project); the report's wording; the "missing" field filled with the
  owner's "yes" (now left empty).

## Owner decision (2026-11-23)

The four recorded tasks are enough to close the pilot; the ten-question list is withdrawn. Memory is meant to
grow from everyday work, with the owner only confirming that what is recorded matches the instructions and
rules given. The next step is the real test: the main vision-os-desktop build session stops writing its
journal in the repo and works from Project Brain, with the journal kept up to date outside the repo as a
backup in case it does not work out.

That step depends on the finding above: if sessions do not write to Project Brain, nothing records the
project's progress once the journal moves out.
