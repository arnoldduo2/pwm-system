# Vision wave 5b: the router, recording only

Built 2026-12-16 on branch `wave5b/router`. Plan: `docs/superpowers/plans/2026-12-16-vision-wave5b-router.md`.
Not merged, not pushed, not live. No migration (store stays 20).

## Result: the advice line stays off

One measurement of the blind route set (60 cases), real retrieval, run `20261216-221347-ebf208`; the baseline was
written from a second run of the same code, `20261216-221357-f42af4`. No rule or threshold changed after it.

| Figure | Measured | Needed to switch the line on | |
| --- | --- | --- | --- |
| Reflex given where the label is not reflex | 0 | 0 | met |
| Routine or reflex where a required critical entry was not returned | 1 (fl-04) | 0 | not met |
| Routine where the label is full | 3 of 21 (14%) | at most 10% | not met |
| Exact lane matches | 20 of 60 | more than always-full's 21 | not met |
| Reflex cases that got reflex | 0 of 18 | reported | |

The router did worse than sending every task down the full lane. Its zero wrong reflexes means little: it gave
reflex to none of the 60.

| label \ got | reflex | routine | full |
| --- | --- | --- | --- |
| reflex (18) | 0 | 1 | 17 |
| routine (21) | 0 | 2 | 19 |
| full (21) | 0 | 3 | 18 |

## The 40 wrong lanes

- **33 with a required entry not returned** (counted as retrieval faults), including all 3 full cases that got
  routine: another procedure or skill matched solidly while a required entry did not come.
- **7 with every required entry returned** (rule faults): rx-04, rx-10, rx-14, rx-16, rt-05, rt-06, rt-15. In all
  seven the entry was only partly matched, so the pack's class was `related-but-novel`, which is always full
  (diagnostic run `20261216-221456-a1d6b9`, made after the measurement; nothing was changed from it).
- 32 of the 40 went to full from `related-but-novel`: the strict half-phrase match that wave 5a measured
  (`vision-wave5a.md`) is what limits the router too.
- A case's id and fault are printed by `tests/eval-route.test.ts`; the baseline names the ids of the gated counts,
  so whoever tunes has seen this set. A fix needs a newly written one.

## Cost

In-process, 2000-entry temp store, 10 iterations: a prompt's median was 91 to 99 ms before the router and 106 to
113 ms with routes and escalation; a command check about 25 ms before and 27 to 31 ms after. Within the 20 ms
allowed at the median (about 15 ms; the widest pair of runs was 22 ms). Not measured through a spawned hook process.

## Gate and tests

The eval step now also runs the route fixtures and the route gate. All 9 gate mutations were blocked, the new one
(reflex without a proven skill) by `eval-route`: run `20261216-221605-3554a7`. Full suite 132 files, 2474 passed,
3 expected failures, 3 skipped: run `20261216-222047-205ea0`.

## Differences from the plan

- The policy section is 8k; 8i was already the task trace.
- `tests/trace.test.ts` lists of event kinds now include `route`.
- Direct matches carry `strong: true` in the pack, so `get_context` output (MCP and CLI) shows it.
- Procedures cannot have run records in the store, so the `runs` of the made-up procedures had no effect and a
  procedure is never rated poor.
- Routine does not exclude a flagged or stale procedure (as the plan's table has it).
- Recording a route does not stop with capture off; escalation does.

## Not done, not verified

- No live host session, no model followed a lane, no host changed model.
- The skills, their run records and the cases are made up (`tests/fixtures/route/PROVENANCE.md`).
- The hand-up counts have no real data: how often a failing test or an empty search hands a task up is unknown.
- A rule counts as a surprise even when it is unconfirmed, and even when `check_action` is asked about a command
  that is then not run.
- Linux, macOS and concurrent processes were not tried.
- Code review of the branch and the owner checkpoint are still to do.
