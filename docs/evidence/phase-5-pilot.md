# Phase 5, stage 5.2 — the vision-os-desktop pilot: acceptance evidence

Plan: `docs/plans/2026-11-22-phase5-evaluation-and-pilot.md`, stage 5.2. Project: `vision-os-desktop`.
Started: _not yet_.

## Before the first task

- [x] Plugin installed (`brain install --host claude-code`, 2026-11-22).
- [x] Project registered and the 13-entry seed loaded (checked 2026-11-23: a pack for "add a new npm
      package" returned `vod-free-dependencies`).
- [ ] Restart any open Claude Code sessions (the store moved to schema 8).
- [ ] Measuring switched on: `brain pilot start --project vision-os-desktop`.
- [ ] Ten tasks chosen from the candidate list, before any numbers are seen.

## How it records itself (owner decision 2026-11-23)

The owner only works and answers one question per task. The plugin measures what each session reads
before its first edit (hashed names, sizes only) and the packs it got; when a task is done the session
asks "Did that go well? Anything missing or wrong?" and records the answer; the report builds the table
and judges the targets once ten tasks are in:

```
brain pilot report --project vision-os-desktop --since <start date> --baseline-kb 335
```

Baseline: what a session there is told to read before touching anything (`AGENTS.md`, "Read before you
touch anything"), measured 2026-11-22: about 335 KB, roughly 84,000 tokens.

## The ten tasks

_Chosen by the owner before starting; one line each, in the owner's words._

1.
2.
3.
4.
5.
6.
7.
8.
9.
10.

## Pilot report at the end

_Paste the output of `brain pilot report --project vision-os-desktop --since <start date>` here._

## Review and decision

_Every false match, missed item and stale fact, the benchmark case it became, and the owner's decision:
keep and expand, fix and re-pilot, or stop._
