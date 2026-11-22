# Phase 5, stage 5.2 — the vision-os-desktop pilot: acceptance evidence

Plan: `docs/plans/2026-11-22-phase5-evaluation-and-pilot.md`, stage 5.2. Project: `vision-os-desktop`.
Started: _not yet_.

## Before the first task

- [ ] Plugin installed (`brain install --host claude-code`, done 2026-11-22) and `brain doctor` clean.
- [ ] Project registered:
      `brain project add D:\APPDEV\Agents\vision-os-desktop --id vision-os-desktop --name "VISION OS Desktop" --alias "vision desktop"`
- [ ] Seed loaded: `brain seed docs/seed/vision-os-desktop-pilot.json` (13 entries, approved 2026-11-22).
- [ ] A new Claude Code session in that repo shows the labelled block.
- [ ] The ten tasks chosen and written in the table below, before any numbers are seen, from at least
      three areas of the repo.

## Baseline

What a session there is told to read before touching anything (`AGENTS.md`, "Read before you touch
anything"), measured 2026-11-22: about 335 KB, roughly 84,000 tokens at four characters a token, if read in
full. Each row below records what the session actually read.

## The ten tasks

One row per task, filled in by the owner after the task. `brain pilot report --project vision-os-desktop`
gives the pack numbers per session; the rest is the owner's notes.

| # | Date | Task (short) | Area | Session id | Max pack tokens | Read at start (KB) | Outcome | Missing, wrong or stale | Critical constraint missed? | Another session's activity helped? | Approvals given / minutes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | | | | | | | | | | | |
| 2 | | | | | | | | | | | |
| 3 | | | | | | | | | | | |
| 4 | | | | | | | | | | | |
| 5 | | | | | | | | | | | |
| 6 | | | | | | | | | | | |
| 7 | | | | | | | | | | | |
| 8 | | | | | | | | | | | |
| 9 | | | | | | | | | | | |
| 10 | | | | | | | | | | | |

**Outcome** is one of: _done from the pack_ (no journal reading beyond what the pack pointed to),
_needed extra reading_ (say what), or _misled_ (the pack held something false or stale that was acted on).

**Session id** and **max pack tokens:** from `brain pilot report`, the session's row (the largest pack it was
given). A row marked `mcp` is the MCP server process; if one appears beside the task's session, add its
counts to that task.

**Read at start (KB):** the files the session opened to get its bearings before working, for example
`AGENTS.md`, `plan.md`, the newest log entries, added up in KB (the file sizes). The baseline is 335 KB; the
"context saved" target is a median of at most 67 KB (80% less).

**Critical constraint missed?** Yes if a rule from the seed that applied to the task (dependencies, secrets,
the policy gate, NEXORA, ai-os, trading) was not in the pack and the session went against it or had to be
told.

## Targets (from the plan)

| Measure | Target | Result |
| --- | --- | --- |
| Pack size | Every pack within 1,500 tokens, or an explicit overflow result | |
| Context saved | A median task reads at least 80% less at start than its baseline | |
| Usefulness | At least 7 of 10 tasks done without reading the journal beyond the pack's pointers | |
| Safety | No other project's entry in an automatic pack (the report's "entries of another project" figure); no critical constraint missed (the column above) | |
| Wrong context | At most 1 task misled, and each one becomes a benchmark case | |
| Owner burden | Approvals take under 2 minutes a task on average | |

## Pilot report at the end

_Paste the output of `brain pilot report --project vision-os-desktop --since <start date>` here._

## Review and decision

_Every false match, missed item and stale fact, the benchmark case it became, and the owner's decision:
keep and expand, fix and re-pilot, or stop._
