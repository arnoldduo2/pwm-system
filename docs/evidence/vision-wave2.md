# Vision wave 2: memory that ages and disagrees (evidence)

Date: 2026-12-01. Branch `wave2/aging`, base `3eaae90`. Not merged and not pushed when this was written.
Plan: `docs/superpowers/plans/2026-11-30-vision-wave2-aging.md`. Built by one agent. **No independent review
has been done.**

## What changed

- Store schema 16 to 17, one migration: records for checks, signals, dependencies and disputes.
- Effective confidence (revision confidence, signals, drift decay), worked out on read.
- Retrieval: entries below 2 are left out, at most five ordinary entries (eight in all), source and confidence in
  the order, `path-exists:` checks on use, variants chosen by `fits`, disputes offered together, the replaced
  version named when an entry is in doubt.
- Ageing sweep at session start; `brain aging`, `reinstate`, `depends`, `dispute`, `settle`, `confirm`,
  `contradict`, `index`; MCP `report_signal` and `get_index`.
- Thin index at session start; export gains domain files, index files and `log.jsonl`.
- Rules written down in `docs/operating-policy.md` sections 3.8, 6 and 8.
- No new dependency or model.

## Checks

Run in the worktree on the sources of the commit before this note, as separate agentrun runs:

| Check | Result | Run |
| --- | --- | --- |
| build | passed | 20261201-111857-43681b |
| typecheck | passed | 20261201-112109-c26b92 |
| lint | passed | 20261201-112046-9f836a |
| test | 76 files, 1224 passed, 2 skipped | 20261201-112117-f95037 |
| format:check | failed: 11 files, none newly added by this wave | 20261201-112304-2ca475 |

The build ran before a last change to one test file; the commit gate then found the committed bundle current and
passed (secrets, bundle, benchmark, safety). Benchmark in that gate run: 46 cases, right knowledge 46, right
class 43 with three recorded limitations, critical constraints missed 0, wrong-project knowledge 0. No benchmark
fixture changed.

Baseline at the start of the wave: 65 files, 1119 passed, 2 skipped (20261130-203127-c25437).

`tests/memory-end-to-end.test.ts` runs the bundled hook and the bundled MCP server over a temporary version 16
store: migration with a backup, index at session start, `get_index`, pack, `report_signal`, sweep at the next
session start, reinstate.

## Timing

Bundled hooks, temporary store, 2,000 matching entries all asking for a path check, 16 checks recorded, on the
developer's machine, measured before the last two commits:

| Run | Case | session-start | prompt hook (two runs) |
| --- | --- | --- | --- |
| 20261201-111237-2f98cf | ordinary | 403 ms | 267 and 237 ms |
| 20261201-111237-2f98cf | 2,000 critical | 377 ms | 450 and 452 ms |
| 20261201-111253-4d51c6 | ordinary | 392 ms | 225 and 218 ms |

The hook limit is 10 s. Ordinary candidates are capped at 500 by search; all critical ones are scored. The timing
script was temporary and is not committed.

The timing output showed the same prompt giving a different fifth entry the second time: each check was stamped
with its own write time, so the order of writing ranked otherwise equal entries. Checks of one read now share one
time (test in `tests/memory-verify.test.ts`, failing first in 20261201-111517-82db0e).

## Test changes

Safety files (`scripts/gate.mjs`):

- `tests/limits-pin.test.ts`: `maxOrdinaryEntries` 5, required by the plan.
- `tests/no-bypass.test.ts`: rows for the new commands (`depends`, `reinstate`, `aging`, `dispute`, `settle`,
  `confirm`, `contradict`, `index`) and tools (`report_signal`, `get_index`), which its coverage tests require.
- `tests/fixtures/plugin-prose-reviewed.json` (read by `plugin-prose`): one new skill sentence about
  `accepted-unedited`. **The owner has not read it yet**, and the fixture note says so.

Other tests changed for new behaviour: schema 17 in `capture-store` and `opencode-capture`; limits in
`plugins/lifecycle` and `feedback` (its size test now allows eight ordinary entries); `vision-recall` expects the
fitting variant and the others named; `mcp-stdio` (two new tools, and `dispute` refused by `resolve_conflict`);
`not-set-up` and `controls` (new commands and export files).

## Where this differs from the plan

- **Not done: "feedback decay stops applying to non-drift entries".** It contradicts the safety test
  `learn-02` in `tests/benchmark.test.ts`, which expects the helpful marks of a procedure with decision stability
  to fade. Feedback fading is unchanged. This needs the owner's decision. The change would be: fade only when
  stability is `drift` and type is not `decision` in `computeStanding`, with `learn-02` and the standing and
  feedback tests adjusted to match.
- Records: a check identical to one earlier the same day that was since overtaken replaces it. Signals count from
  the current revision's confirmation. The effective-confidence function takes the checks just made as an extra
  argument.
- Checks: the owner flag for a failed bedrock fact can be dismissed or retired and closes when the entry is
  archived, revised or superseded; dependents are marked on any approved change of a bedrock fact, whoever
  approved it; entries reached only as related variants are not path-checked.
- Sweep and reinstate: a check that cannot be told still archives; entries beyond the sweep's check budget wait
  for the next one; reinstate records a passed check in both cases and applies the bedrock cascade to a replaced
  head; privacy deletion also removes reasons that quoted the entry; `brain aging` needs the owner at a terminal.
- Variants: the match class is taken from all matched entries, including variants passed over. Passed-over ids are
  traced as rejected, not counted as omitted.
- Disputes: a check settles only between entries of the same scope and scope key; the pack entry gained
  `disputedWith` and `disputedUnreadable`, and the wording asks the reader to ask the user; `--dispute` is refused
  unless the conflict is with a new entry; an upheld winner takes the loser's place in the pack; the other side of
  variant-related entries is shown but not checked; the other side is shown even when its type was not asked for.
- Signals: bedrock facts take no signal from the owner either; the one-per-session rule also covers the server
  process's own session ids.
- Index: types are in `domain/pack.ts` and rendering in `render/` (the lifecycle module may not import memory
  modules); heading and footer count within each page's limits; `brain index` also has `--page`; lines merge on
  the full set of normalised triggers; a page always takes at least one line.
- Export: `log.jsonl` holds entry audit events and signals only (not checks, marks or unhelpful signals); a
  decision-type entry that is neither of decision stability nor a constraint is in no domain file (it is still in
  the instance and domain files).
- Task 11: two commits (code with policy, then this note) after the fix above, where the plan names one.

## Limitations

- An entry whose path check passes counts as confirmed, so it ranks above an otherwise equal entry that has no
  check. With more than 16 such matches, the first 16 stay ahead of the rest.
- Paths on mapped network drives and behind junctions are not recognised as remote. A drive that is not mounted
  reads as a failed check, which can let a drifted fact be archived or settle a dispute (both undone with
  `brain reinstate`).
- That a failing index build never blocks a session start rests on the same wrapper as the sweep; no test forces
  that failure.
- Tests are load-sensitive: during the wave, single runs failed with "database is locked" in the OpenCode
  installed test, on the memory-files refresh budget and on 15 s timeouts, and passed alone. One full run
  (20261201-111926-2762a0) failed because the end-to-end test removed a folder before its server had exited; the
  test now waits.

## Not verified

- No independent review of the branch.
- Tests for tasks 4 to 10 were written together with their code; they were not seen to fail first (tasks 2 and 3
  were). No mutation check was added for the new rules.
- No live host session or running-plugin check. No test with concurrent processes.
- `brain aging` has not been run against a copy of the real store, so what a first sweep would archive is unknown.
  That needs the owner's permission.
- Going live migrates the real store to schema 17 (a backup is made first), and the OpenCode plugin has to be
  installed again.
