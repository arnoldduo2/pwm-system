# Vision wave 2: memory that ages and disagrees (evidence)

Date: 2026-12-01. Branch `wave2/aging`, base `3eaae90`. Not merged and not pushed when this was written.
Plan: `docs/superpowers/plans/2026-11-30-vision-wave2-aging.md`. Built by one agent, then reviewed once by a
separate reviewer at `169cfcf`; the fixes are described under "Review and fixes". A re-check at `a0f35a2` led to
the changes under "Re-check and fixes", and two owner decisions after that to those under "Links move over, and
nothing is confirmed while disputed". **Neither of the last two sets of changes has been reviewed.**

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

## Review and fixes

| Finding | Change | Commit | Failing, then passing |
| --- | --- | --- | --- |
| C1 (critical) | Entries under the floor stay out of the pack and still seed and pass on variant traversal, so a critical relative is reached | `856d64a` | 114925-ce17e4, 114940-4c3c38 |
| I1 | A proposal that would supersede or retire a side of an open dispute is for the owner, on the approver and the chat route | `243fca6` | 115106-4d85ae, 115205-707eed |
| I2 | Behaviour kept (below); wording corrected and pinned by a test | `f12e855` | pin seen to fail by mutation, 121259-b7703d |
| I3 | A check never settles a dispute for a winner under the pack floor; the dispute is shown | `5c115d1` | 115406-5d9cd6, 115420-b46540 |
| I4 | A missing drive, volume root or project folder gives no check result, and one line says what is missing | `1d5f4ea` | 115546-d1357e, 115909-4d4c0e |
| I5 | `brain reinstate` brings every dispute loser back beside the winner | `1a2f309` | 120320-eb7837, 120338-543983 |
| Feedback fading | Done (below) | `e5c6991` | 120505-a0460f, 120826-5090c9 |
| I6 | Tests for the guards (below) | `de63a61` | mutation runs below |
| M1 | Undoing a bedrock replacement moves the dependencies back and marks them to be checked again | `6db4ae8` | 121419-194b6e, 121426-d8fb24 |
| M2 | Checks on use, the sweep and the session-start look for missing folders stop after one second; what is not reached gets no result | `571fd30` | 121530-ad9dba, 121549-ba5093 |
| M3 | `brain aging` also lists, as `belowFloor`, the other active non-critical entries with effective confidence under 2; still read-only | `341fcbe` | 121653-a3560a, 121707-534764 |
| M4 | No code change: for the owner at the checkpoint | none | |

Run ids all start with `20261201-`.

Owner decisions of 2026-12-01:

- **Reports and age add up.** An agent's report step stops at 2 (the owner's at 1); age is subtracted afterwards,
  so a report on an old fact can take it out of packs. No text claims otherwise.
- **Missing places say nothing about a fact.** No archive, flag or settlement, and a short notice.
- **A dispute loser comes back beside the winner**, whether a check or the owner closed the dispute.
- **Feedback fading follows the design.** Marks fade only when stability is `drift` and type is not `decision`.
  Who can be suppressed is unchanged.

Guard mutations (each guard removed for one run, then restored): critical loser 121206-dcebe1; sensitive loser
121211-91ba6f; same-scope settlement 121216-826e10; eligibility of a dispute's other side 121221-824654;
eligibility of the fallback version 121226-f2f58e; critical handling of a pair by its first member only
121245-149321; trimming by an entry's own critical mark 121249-f099b0; suppressed filter of the index
121254-30054d. Each run failed. The private-project refusal of `get_index` is made in two places, and the second
(in `getIndex` itself) cannot be reached alone: removing only it leaves the tests passing (121240-7a954f), and
removing both fails them (121315-8d2605).

## Re-check and fixes

| Finding | Change | Commit | Failing, then passing |
| --- | --- | --- | --- |
| C-A (critical) | The sweep and a check-settled dispute leave any entry from which an active critical entry is reachable through variant links (either direction, any number of steps; a family over 512 counts as reaching one). `brain aging` lists faded ones as `heldBack` with the reason; a blocked dispute is shown | `fd2639a` | 123308-2f24fb, 123345-43615c |
| I-A | On a side of an open dispute, a revision or import edit that changes more than text, triggers, examples or `fits`, or any revision of a side now under the floor, is for the owner | `573315c` | 123446-79185e, 123512-5507f9 |
| I-B | An absolute path under a registered project folder that is gone gives no result and the notice | `d7316b4` | 123603-ca3d6d, 123627-211968 |
| Minor 1 | The missing notice is dropped before any critical entry is trimmed | `c524420` | 123714-1fe4b8, 123738-94e424 |
| Minor 3 | `brain reinstate` of a dispute loser says both are active and names `brain dispute <a> <b>` | `c524420` | same runs |
| Ordering | Pinned (below) | `089e0cc` | passes 123828-f44547; seen to fail with the 45 days changed to 46, 123831-b3406d |

Choices made while fixing:

- I-A treats any revision of a side under the floor as owner-only because a revision confirms the entry afresh,
  which alone can let a check settle.
- I-B looks at every registered project's folders, for entries of any scope, not only the entry's own project.
- A held entry stays active and faded: it is out of packs, still leads to its relatives, and a failed check of it
  is still recorded by the sweep.

How age and a good record order two entries (pinned in `tests/memory-effective.test.ts`): a drifting entry with
three helpful marks ranks above an otherwise equal non-drifting entry until day 44 after its last confirmation,
and below it from day 45, because confidence is compared before the record is.

## Links move over, and nothing is confirmed while disputed

Two owner decisions of 2026-12-01, made after the re-check. The re-check had left open that a replacement did not
take over variant links.

| Decision | Change | Commit | Failing, then passing |
| --- | --- | --- | --- |
| Links move over | Variant links are followed through replacements, worked out on read (`src/storage/links.ts`); the owner is warned where a link cannot move (`src/memory/link-warnings.ts`) | `ec11a61` | 125542-30ded5, 125739-c51394 |
| Warning accuracy | Only rules that some reader can no longer be led to are named; an undone promotion names those cut off from other projects | `12db0d8` | 130124-adf494, 130115-1eb682 |
| Not while disputed | Agent signals and helpful marks made during a dispute of the entry are held, then and afterwards (`src/memory/held.ts`) | `60ae563`, `1024c44` | 125915-4056c6, 125938-252b44 |

Choices made:

- Links are derived, not rewritten, so there is no schema change, nothing to restore on undo, and no stored circle.
  An undone approval is recognised from the proposal and its audit event.
- A replacement that is archived later cuts the way, like any archived entry; the sweep and a check still hold back
  an entry that leads to a critical rule, inherited links included.
- Held reports stay held after the dispute closes: the simplest rule in which the order of closing and reporting
  does not matter. The report is kept, and a held helpful mark still counts as praise (it affects maturity and
  order among equals), because the decision names effective confidence and confirmation time only.
- The dispute lookup is made only when there is an agent report to ask about. Made on every read, it slowed the one
  test that builds many packs by about half again.

One earlier limit is gone with this: an agent's report no longer confirms a faded side of a dispute.

## Final check and fixes

A final check of `8759b2a` found the points below. Tests were written first and run against `8759b2a`
(20261201-135322-f8cbe6: 18 failed, for the missing behaviour; two guard tests passed there as expected, and one
test had a wrong expectation that was corrected before the fix).

| Finding | Change |
| --- | --- |
| An undone entry the owner had reinstated still counted as withdrawn once replaced, dropping its declared link and any rule behind it, unnamed | A reinstatement after the undo ends the withdrawal (`src/storage/links.ts`) |
| The undo warning and the link view could pick different restored entries | Both take the oldest entry the approval replaced (`heirOfUndo`) |
| Sweep, preview and reads took seconds to minutes with many audit rows, undone proposals or long chains | Links built once per sweep, preview or read and rebuilt only after a write; the log read in one pass; chain ends remembered; each variant family walked once; the sweep follows links before its write transaction and stops archiving after `sweepBudgetMs` (3000, new in `tuning.ts`) |
| No warning from `brain forget` or `brain project remove` | Both warn before confirmation; sensitive rules and rules of other private projects are counted, not named |
| The missing-folder notice could name another private project's folder | Filtered in packs and at session start (`mayNameFolder`) |
| Four guards had no test | Tests for the revision filter, the 512 family limit, the innermost folder and the supersede warning; each seen to fail with its guard removed |
| One slow test timed out under load | Its loop stops at the first size that holds both the rule and the notice, and asserts that size was reached; the earlier assertions are unchanged |

No new migration or index: the log is read by one scan, linear in its length.

Times in ms on temporary stores, one run each, before (20261201-134300-96dc5b) and after (20261201-140003-a28ca4).
The shapes are the reviewer's probe (six of them): faded / replaced / undone / audit rows; "chain" means one
chain of replacements with a variant link at each step. The probe was temporary and is not committed.

| Shape | link map | pack | preview | sweep |
| --- | --- | --- | --- | --- |
| 200 / 100 / 0 / 1k | 1.0 -> 1.4 | 41 -> 41 | 106 -> 32 | 172 -> 107 |
| 500 / 1000 / 0 / 1k | 1.7 -> 1.6 | 34 -> 25 | 1269 -> 107 | 1972 -> 412 |
| 200 / 100 / 50 / 20k | 35 -> 2.7 | 91 -> 36 | 7783 -> 25 | 8469 -> 86 |
| 200 / 100 / 200 / 50k | 757 -> 6.9 | 928 -> 45 | 190935 -> 35 | 226428 -> 98 |
| 20 / chain 500 | 16 -> 2.3 | 29 -> 15 | 342 -> 4 | 354 -> 14 |
| 20 / chain 2000 | 359 -> 2.9 | 330 -> 21 | 6088 -> 8 | 6474 -> 13 |

Every sweep after the fix archived all its faded entries in one call. In the probe the extra audit rows are of a
kind the link view does not read, and its undone proposals are copies of one: a log made mostly of replacement
and undo events costs more, still in proportion to its length. `tests/memory-links-cost.test.ts` counts the work
(maps built, statements, chain steps) rather than timing it.

## Checks

Run in the worktree on the sources of the final-check fix commit (this note is part of it), as separate agentrun
runs:

| Check | Result | Run |
| --- | --- | --- |
| build | passed | 20261201-140051-3ed62c |
| typecheck | passed | 20261201-140056-7d7eec |
| lint | passed | 20261201-140105-eee49e |
| test | 79 files, 1312 passed, 2 skipped | 20261201-140127-26fdfd |
| format:check | failed: 11 files, none newly added by this wave | 20261201-140240-3966c3 |

The test run passed first time, the slow test included. Earlier in the wave, for the link and dispute changes:
build 20261201-131231-ff7dd7, typecheck 20261201-130820-1098f0, lint 20261201-130829-56797e, test 20261201-131232-996b26
(78 files, 1289 passed, 2 skipped). Typecheck and lint ran on the working tree that became `1024c44`. Before the passing test run, full runs failed
on one test only, a 15 s timeout of "drops the notice before it drops a critical rule" in
`tests/memory-verify.test.ts`: 130403-79e26e, 130536-1a9e29, 130859-0ecfa3, and a run of the earlier commit
`e68ac44` (131105-278f56), which failed the same way although it had passed before. Alone it takes about 4 s. It
builds about 300 packs and is load-sensitive; the test was not changed.

A first typecheck after the re-check fixes failed on a test type in `tests/memory-aging.test.ts`
(20261201-123906-3b5c3b), fixed in `f8f3127`; the commit gate does not typecheck.

Every commit passed the commit gate (secrets, bundle, benchmark, safety). Benchmark in the gate runs: 46 cases, right knowledge 46, right
class 43 with three recorded limitations, critical constraints missed 0, wrong-project knowledge 0. No benchmark
fixture changed.

Baseline at the start of the wave: 65 files, 1119 passed, 2 skipped (20261130-203127-c25437).

`tests/memory-end-to-end.test.ts` runs the bundled hook and the bundled MCP server over a temporary version 16
store: migration with a backup, index at session start, `get_index`, pack, `report_signal`, sweep at the next
session start, reinstate.

## Timing

Bundled hooks, temporary store, 2,000 matching entries all asking for a path check, 16 checks recorded, on the
developer's machine, measured before the review (not measured again after the fixes):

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
- `tests/benchmark.test.ts` (owner decision on fading): `learn-02` makes the entry it reads the half-life on
  drift; `learn-01` does the same for the two entries it compares (both, so that age alone cannot separate them).
  No expected value and no fixture file changed.
- `tests/fixtures/plugin-prose-reviewed.json` (read by `plugin-prose`): one new skill sentence about
  `accepted-unedited`. **The owner has not read it yet**, and the fixture note says so.

Other tests changed for new behaviour: schema 17 in `capture-store` and `opencode-capture`; limits in
`plugins/lifecycle` and `feedback` (its size test now allows eight ordinary entries); `vision-recall` expects the
fitting variant and the others named; `mcp-stdio` (two new tools, and `dispute` refused by `resolve_conflict`);
`not-set-up` and `controls` (new commands and export files). For the fading decision: `standing` fades a drifting
subject and pins that nothing else fades; `feedback` makes the entry it reads fading on drift, through the new
`letDrift` helper in `learning-world`.

The link and dispute changes add `tests/memory-links.test.ts` and `tests/memory-held.test.ts`. No existing test
and no safety file changed for them.

The final-check fixes add `tests/memory-links-cost.test.ts`, extend `tests/memory-links.test.ts` and
`tests/memory-verify.test.ts`, and change the loop of one existing test there (above). No safety file changed.

## Where this differs from the plan

- "Feedback decay stops applying to non-drift entries" was first held back because it contradicted `learn-02`;
  it was done after the owner's decision.
- Records: a check identical to one earlier the same day that was since overtaken replaces it. Signals count from
  the current revision's confirmation. The effective-confidence function takes the checks just made as an extra
  argument.
- Checks: the owner flag for a failed bedrock fact can be dismissed or retired and closes when the entry is
  archived, revised or superseded; dependents are marked on any approved change of a bedrock fact, whoever
  approved it; entries reached only as related variants are not path-checked.
- Sweep and reinstate: a check that cannot be told still archives, unless the drive or project folder is missing; entries beyond the sweep's check budget wait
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
- Paths on mapped network drives and behind junctions are not recognised as remote.
- A missing place is noticed only at the drive or volume root, or the project folder. An unmounted POSIX mount
  point under `/` still reads as a failed check, and a drive with no media gives no result and no notice. The
  notice shows the project folder as stored (lower case on Windows).
- The time budget is looked at between looks: one look that hangs cannot be cut short. `brain aging` has no
  budget.
- Known and not fixed: variant traversal stops at a sensitive, suppressed or type-filtered intermediate, so a
  relative beyond it is not reached. The base `3eaae90` does the same.
- Known and not fixed: one stale second folder of a project means no relative-path check of that project can fail
  (each gives no result unless another folder passes), and the notice repeats.
- Known and not fixed: old harm marks on entries that do not drift count in full again after go-live.
- Forgetting one side of a dispute, or removing its project, removes the dispute record, so agent reports held
  against the other side count again.
- **A replacement or a settlement with different wording keeps the critical rule reachable from the
  replacement, not from the old task wording.** A task that matched only the old entry no longer leads to the
  rule, and nothing warns of that.
- The sweep's time limit bounds its archiving. Reading the faded entries and following the links come first and
  are not cut short; they grow in proportion to the store. `brain aging` has no limit.
- A private project's folder is withheld from the missing-folder notice, but an entry's own `verify` text is
  shown with the entry as its author wrote it.
- The link warnings are given by the command line only and are not recorded.
- Found and not fixed, outside this wave: a `pitfall` proposal without `instead` fails when the owner decides it
  (`pitfallText` in `src/learning/proposals.ts` receives null).
- That a failing index build never blocks a session start rests on the same wrapper as the sweep; no test forces
  that failure.
- Tests are load-sensitive: during the wave, single runs failed with "database is locked" in the OpenCode
  installed test, on the memory-files refresh budget and on 15 s timeouts, and passed alone. One full run
  (20261201-111926-2762a0) failed because the end-to-end test removed a folder before its server had exited; the
  test now waits.

## Not verified

- No review of the final-check fixes.
- A replacement approved in chat is not tested separately for its links; it is applied by the same code as the
  owner's and the approver's.
- Tests for tasks 4 to 10 were written together with their code; they were not seen to fail first (tasks 2 and 3
  were, and so were the review fixes). Mutation checks cover only the guards listed above.
- No live host session or running-plugin check. No test with concurrent processes.
- `brain aging` has not been run against a copy of the real store, so what a first sweep would archive is unknown.
  That needs the owner's permission.
- Going live migrates the real store to schema 17 (a backup is made first), and the OpenCode plugin has to be
  installed again.
