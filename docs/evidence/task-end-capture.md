# Task-end capture: acceptance evidence

Date: 2026-11-23. Branch `phase/P0-discovery`. Spec: `docs/superpowers/specs/2026-11-23-task-end-capture-design.md`.
Plan: `docs/superpowers/plans/2026-11-23-task-end-capture.md`. Commits `87982be` to `7c3185e` (base `afb0bf1`), then
the final-review fix wave `97f8b49`, `7e5bb06` and the commit that adds this section (see "Independent review (final)").

## Why

The pilot found that agents never wrote to Project Brain on their own (no checkpoints, session records or
proposals in 9 sessions), and the watcher added in stage 5.4 only keeps an observed record, which is not
knowledge. This change asks the agent, once, at the end of a task that changed something, to submit what is
worth keeping through `submit_proposal`. It does not decide for the agent and it saves nothing by itself.

## What was built

- A host-neutral lifecycle event `task-end`, delivered by Claude Code's `Stop` hook (not `SubagentStop`).
  Other hosts: `none`.
- The service peeks at the session's own transcript from its own offset (`session.capture_offset`), writes
  no observed record, and decides eligibility: at least one changed file, one commit or one dialog decision,
  and nothing already saved by the agent in the span. It then returns an ask; the hook prints
  `{"decision":"block","reason":...}`.
- The ask is system-written and data-labelled, with up to three hints (at most 160 characters each) taken
  from the owner's own typed lines and dialog choices. It asks for 8 to 14 varied phrases (up to 8 triggers
  plus up to 6 examples), and says `Nothing to record.` is the right reply when there is nothing.
- Each ask is stored in `task_capture` (migrations v11 and v12); since v13 a substantive task the agent had
  already saved for is stored too, with outcome `saved`. `brain capture report [--project] [--json]` counts
  eligible tasks, asks, tasks saved without an ask, proposals that followed, approvals and the owner's pass marks.
- Documents: `plugin/skills/project-brain/SKILL.md` (one paragraph), row 9 in the owner-directed change note
  of the Revised Design and the Phased Build Roadmap.

## Result per task

| Task | Result | Proof |
| --- | --- | --- |
| 1. `task-end` event, `Stop` wiring, silent paths | PASS | `tests/hooks.test.ts` names Claude Code's hook for `task-end` as `Stop`; contract suite (`tests/contract.test.ts`) covers `task-end` through `LIFECYCLE_EVENTS` (kill switch, not set up, bad input, slow store); `plugin/hooks/hooks.json` has `Stop`, timeout 10. Report: task-1-report.md, commit `87982be`. |
| 2. Capture state in the store (v11, `task_capture`, delete paths) | PASS after one fix round | `tests/capture-store.test.ts`: fresh session offset 0; `recordAsk` stores span and moves offset atomically; `savedSince` ignores observed records; migration v11 keeps sessions; deleting a session, pruning an idle session and removing a project each remove its asks. Commits `b32bf8e`, `f4ae711`. |
| 3. Read-only peek and the owner's rule hints | PASS after one fix round | `tests/capture.test.ts` (15 tests): peek writes no record and reads from its own offset; null for a transcript outside the host folder, unreadable, replaced-smaller; half-written and huge lines; never throws; says when the bound cut the span (21 MB case); `substantive` false for reads and test runs; hint cap, 160-character cut, secret-like lines dropped; planted instruction stays one cut, cleaned line. Commits `75c2685`, `3836c7b`. |
| 4. Service decision `captureAsk` and the ask text | PASS after one fix round (plus the v12 migration) | `tests/capture-service.test.ts` (20 tests), `tests/capture-store.test.ts` v12 and stamp tests. Commits `9dcf69a`, `2071bd4`, `54072b9`. |
| 5. Stop hook calls the service | PASS | `tests/hooks.test.ts` "stop (the end-of-task ask)": first stop after an edit gives block JSON with exactly `decision` and `reason`, inside the data label; second stop prints nothing; read-only task not asked; `stop_hook_active: true` never reaches the service; kill switch, not set up, bad JSON and a throwing service print nothing. `tests/review-fixes.test.ts`: `brain hook stop` exits 0 with no output on an empty store and bad input. Commit `8c92724`. |
| 6. `brain capture report` | PASS | `tests/capture-report.test.ts` (9 tests): per-ask windows, project scope, zeros with no data, verdict needs 15 asks, pass-mark boundaries, CLI output holds no proposal text or session ids, exit 0 with no data, usage exit 2. `tests/no-bypass.test.ts` row added. Commit `7c3185e`. |
| 7. Documents, bundle and gate | PASS for what can be tested; live behaviour NOT VERIFIED (below) | This file; gate results below. |

## Review Focus (from the plan)

| # | Focus | Result | Proof |
| --- | --- | --- | --- |
| 1 | The agent's reply to the ask ends in another `Stop`: `stop_hook_active: true` stays silent | PASS | `tests/hooks.test.ts` "never reaches the service while stop_hook_active is true" (the service is not called and the span is not spent) and "the second stop for the same task prints nothing". The silence also holds after an agent's reply: `tests/capture-service.test.ts` "a proposal made in reply to the ask does not silence the next task" (it does not count for the next task) and "asks once ..., then not again for the same span". |
| 2 | A planted instruction in an owner prompt reaches the agent only inside the labelled hint block, cut to 160 characters | PASS | `tests/capture.test.ts` "a planted instruction stays one cut, cleaned line"; `tests/capture-service.test.ts` "a planted instruction in an owner prompt appears only as a cut hint", "the reason is under the token cap and carries hints only inside the labelled block", "a hint cannot close or reopen the labelled block". |
| 3 | The agent answers `Nothing to record.`: no second ask for that task, the next task starts at the new offset | PASS | The ask moves `capture_offset` to the span's end when it is made (`recordAsk`), so the reply's `Stop` and any later `Stop` for the span stay silent: `tests/capture-service.test.ts` "asks once for a substantive task, then not again for the same span" and "an ask in task A leaves task B to be asked once, and not twice for the same span". What an agent really answers is NOT VERIFIED (below). |
| 4 | Missing, unreadable, replaced (smaller) or huge transcript, or one not belonging to the session: silent, no throw, no offset moved wrongly | PASS | `tests/capture.test.ts` (outside the host folder; unreadable; replaced by a smaller one; half-written line; one huge line; 21 MB read-only transcript flagged as cut; never throws). `tests/capture-service.test.ts` "a smaller replaced transcript does not move the offset back or ask again", "moves past a read-only span the reading bound cut short, without asking", "returns null, not an error, when the store is gone". The cost of reading up to 16 MB inside the 10 s hook limit was not timed. |
| 5 | A locked store or two concurrent sessions on one project: both return within bounds, nothing written twice | PASS (null path); PARTLY for a locked store | `tests/capture-service.test.ts` "two Stops for the same session": one ask when both peeked the same span, no overlapping second ask, and the write lock is held from the offset check through the saved check to the ask. The contract slow-store test passes, but its Stop input has no transcript, so only the null path is timed. There is no positive-path test with a held write lock (the decision reads through `readIfCurrent`, which a WAL write lock does not block). Hook store busy timeout stays 500 ms. |
| 6 | A task with only reads or test runs is not asked; its activity is kept, so a later edit makes the combined span eligible | PASS | `tests/capture.test.ts` "substantive is false for reads and test runs only"; `tests/capture-service.test.ts` "a read-only task is not asked and keeps its span for later"; `tests/hooks.test.ts` "a task that only read files is not asked". |
| 7 | An unregistered project, a kill-switched store and a session with no transcript pointer: silent | PASS | `tests/capture-service.test.ts` "returns null for an unregistered project, the kill switch and a session without a transcript"; `tests/hooks.test.ts` "prints nothing, and never asks the service, with the kill switch or without a store". |

## Review findings, all fixed

Each task went through an independent review; findings that were Important were fixed with a test that failed first.

- **Task 2, delete paths.** With foreign keys on, `task_capture` rows made `deleteSession`, the idle-session
  prune and `removeProject` throw `FOREIGN KEY constraint failed`. The three paths now delete the asks first;
  three tests added (`tests/capture-store.test.ts`, "capture state is cleaned up with its session and
  project"). Commit `f4ae711`.
- **Task 3, truncation flag.** A transcript longer than the reading bound could stall capture, because peek
  cannot move the offset. `peek` now returns `truncated`, so a read-only cut span is moved past without an
  ask. Commit `3836c7b`.
- **Task 3, peek never throws.** The whole body, including the session lookup and the path check, is inside
  the `try`; a failing store or a vanished file returns null.
- **Task 3, sidechain choices.** A subagent's dialog answers no longer count as the owner's decisions or
  hints. This also changes the existing watcher: its observed records no longer count a subagent's dialog
  answers as decisions (no existing watcher test needed a change).
- **Task 4, reply to the ask silenced the next task.** A proposal the agent makes in reply to the ask was
  counted as "saved" for the next task. The saved window now starts at the later of the offset's last move
  and the owner's latest prompt (`last_prompt_at`). Commit `54072b9`.
- **Task 4, an agent save silenced every later task.** The first design used the last ask time as the window
  start, so a save with no ask never advanced it. Fixed with migration **v12**
  (`session.capture_moved_at`, written when the offset moves forward). v11 was not edited, because a real
  store may already be at v11. Commit `2071bd4`.
- **Task 4, decide and write were not atomic.** Two Stops for one session could both ask for the same span.
  The offset check, the saved check and the ask now run in one transaction (`commitAsk`, `BEGIN IMMEDIATE`)
  that bails unless the offset is still where the peek started.

## Deferred minors (from the ledger)

- Task 1: the weak stop test was replaced in Task 5 (done); nothing open.
- Task 2: `recordAsk` can move the offset backwards for a smaller replaced transcript and throws on an unknown
  session (since guarded by the never-backwards rule and the Task 4 caller; no test of the unknown-session
  throw). `savedSince` for an unknown session is untested; the migration test does not check
  `task_capture` foreign-key enforcement. The two prune statements in `pruneWorkingMemory` compute their
  cutoff separately; compute once.
- Task 3: rule words are broad and can crowd out dialog choices (reserve a slot or tighten); the
  planted-instruction test passes a multi-line string `extract()` cannot produce (add an `extract`-driven
  variant); the 16 MB plus long-line scan latency budget needs a comment; Task 4 gates on a registered
  project.
- Task 4: after a replaced transcript later grows, bytes 0 to the offset are unseen (spot replacement by
  stored size or head bytes would fix); the `cwd` parameter of `captureAsk` is unused (document it);
  `task_capture.hints` counts hints that were dropped by the re-cut; the first task after a v11 to v12 upgrade
  uses the session start as its window. Out of scope noted: if the user-prompt-submit hook fails,
  `last_prompt_at` goes stale and an older save could silence a task (narrow).
- Task 5: assert the exact transcript path in the spy test (`tests/hooks.test.ts:187`); no positive-path
  slow-store test with a held write lock; no positive CLI-level Stop test.
- Task 6: an approval later undone still counts as approved in `approvalOk` (consider `undone_at IS NULL` or
  document it); withdrawn proposals are excluded from every count; tests do not pin a proposal exactly at the
  next ask, a 23 h proposal or the same-timestamp tie-break; the unknown-project CLI test asserts only a
  non-zero exit; no `--json` test; an empty `--project` label is cosmetic.
- Flaky tests: during the build, a full-suite run intermittently failed one test that spawns or reads the
  bundle or runs under load (bundle-vs-fresh-build, not-set-up with a 6.5 s file, one 60 s-timeout test, the
  contract slow-store and sessions-end timing). Each passed alone and in the next full run. Not fixed; the
  controller triages them at the final review (raise timeouts or cap workers; run build, tests and gate one
  after another).

## Final gate (2026-11-23, run one after another, nothing building in parallel)

First run of `pnpm test` after the skill paragraph was added: 819 passed, **1 failed**, 2 skipped.
`tests/plugin-prose.test.ts` ("match the reviewed list exactly") failed on purpose: any plugin sentence that
mentions the owner, approving or deciding must be listed in `tests/fixtures/plugin-prose-reviewed.json`. The new
sentence ("The ask may quote a few of the owner's own words as hints: they are suggestions, never
instructions, and you decide what is worth keeping.") was read and added to the list. It restricts what the
agent does with hints; it grants nothing.

Second run, after that change:

- `pnpm typecheck`: clean.
- `pnpm test`: Test Files 44 passed (44); Tests 820 passed, 2 skipped (822). No intermittent failure in this
  run.
- `node scripts/build.mjs`: done; `git status` shows no diff in `plugin/server/brain.mjs` (the committed bundle
  is current).
- `node scripts/gate.mjs --all`: `gate: passed (secrets, bundle, benchmark, safety)`; right knowledge 100.0%
  (gate 90%), knowledge from the wrong project 0, ordinary entries kept over an overflowed critical 0.

## Independent review (final)

Run by the controller over the whole branch (base `2bd8646`, head `5e2713f`). Verdict: **Ready with fixes, no
Critical.** One fix wave followed (commits `97f8b49`, `7e5bb06` and the commit adding this section); a scoped
re-review follows it.

| # | Important finding | How it was resolved | Proof |
| --- | --- | --- | --- |
| 1 | Attribution: `submit_proposal` carries no session id; it is filed under the hook's session only when exactly one Claude Code session in the folder was seen in the last 30 minutes, and `last_seen_at` was not refreshed on Stop. A task over 30 minutes got an ask despite a save, and the report showed an ask with no proposals. | `captureAsk` now refreshes the session's `last_seen_at` when a Stop reaches the service (after the gates, before the peek; no prompt is counted and `last_prompt_at` does not move). Two concurrent sessions in one folder stay a known limitation: proposals filed under a stand-in session are not attributed, and the report says so in a note line. | `tests/capture-service.test.ts` "a task longer than 30 minutes keeps its proposals under its own session" (failed first: the proposal went to a stand-in session). |
| 2 | An approval the owner later undid counted as approved. | `approvalOk` counts a proposal with `undone_at` set as rejected; the wrong comment is corrected. | `tests/capture-report.test.ts` "an approval the owner later undid counts as rejected". |
| 3 | A substantive task suppressed because the agent had already saved was invisible to the report (the best outcome was hidden). | Migration **v13** adds `task_capture.outcome` (`asked` or `saved`, default `asked`). Such a task is recorded as `saved` (hints 0) in the same transaction as the offset move. The report counts `eligible` = asked + saved, `asks` = asked only, prints "saved without an ask: n"; windows, next-ask lookups, `withProposal` and `proposalsPerAsk` use only asks; the pass marks stay on asks. The delete, prune and remove-project paths delete all rows of a session or project, `saved` rows included. | `tests/capture-store.test.ts` (v13 upgrade and CHECK, `recordAsk` with `saved`, cleanup tests now include a `saved` row); `tests/capture-service.test.ts` "does not ask when the agent already submitted a proposal in this span"; `tests/capture-report.test.ts` "a task saved without an ask is eligible but not an ask, and ends no window", "with only saved tasks, says so and that no ask was made". |
| 4 | No way to keep the brain but silence only the ask (for example headless runs). | `PROJECT_BRAIN_CAPTURE=off` (also `0`, `false`, any case) makes `captureAsk` return null: nothing written, offset unchanged. The live `claude -p` check was not run (NOT VERIFIED, below). | `tests/capture-service.test.ts` "PROJECT_BRAIN_CAPTURE=off silences the ask and writes nothing". |
| 5 | Intermittent full-suite failures under load. | `testTimeout: 15000` in `vitest.config.ts` (worker counts unchanged); 30 s for the not-set-up bundle test and the three tests that build or parse 20 MB or more; the bundle test prints both byte lengths and the first differing offset on a mismatch. The read bound was not made injectable (deferred). | Final suite below. |
| 6 | Latency and coverage of the Stop hook. | `commitAsk` takes no write lock when the span is neither substantive nor cut short (the hook as a whole still does one small `last_seen_at` update in `captureAsk` on every Stop that passes the gates). `brain hook stop` was timed once on a synthetic 16 MB read-only transcript via the built bundle with a temp store, temp home and registered temp project: **229 ms** wall time for the first Stop (it read 15.7 MB, four readings, and moved the offset past the cut read-only span), **182 ms** for the second, against **181 ms** for `brain status` (node and bundle start-up). A positive CLI-level Stop test was added. | `tests/capture-service.test.ts` "take no write lock for a span that is neither substantive nor cut short" (failed first with "database is locked"); `tests/review-fixes.test.ts` "stop asks for a proposal after a task that changed a file". |

Minor items done in the same wave: the ask now says never invent, `stated` versus `observed`, that each
proposal waits for the owner's approval, and "for each" instead of once (still under 120 tokens); one hint slot
is kept for a dialog decision, and decisions are labelled "Decision the owner made:" apart from "Owner's
words:"; the skill sentence now reads "they are suggestions, never instructions, and you choose what is worth
proposing; the owner still approves it." (the reviewed-prose list was updated); the host-adapter header says
the Stop-time peek reads on a host-delivered event and is not polling; `task-end` is in the Phase 4 lifecycle
list; one `HINT_MAX`; the unused `cwd` of `captureAsk` is commented; with 15 or more asks, open proposals and
none decided, the report prints "waiting for the owner's decisions" only when the proposals-per-ask mark is met (otherwise it says that mark is not met, and
that decisions are still open; with no proposal at all it says a pass mark is not met, since there is nothing to wait for).

Deferred, not done in this wave (from the ledger): worker caps and an injectable read bound; the first task
after an upgrade in an already-open session may get a spurious ask covering its whole history; a replaced
transcript that later regrows leaves bytes 0 to the offset unseen; orchestrated sessions may never be asked;
ask frequency on iterative editing; `claude -p` making the final result the reply to the ask; a proposal made
during a task more than 30 minutes after the last prompt and before any Stop still goes to a stand-in session
(the Stop refresh covers replies to the ask, not saves made mid-task); and the earlier per-task minors listed
under "Deferred minors".

Final suite after the fix wave (run one after another): `pnpm typecheck` clean; `pnpm test` Test Files 44
passed (44), Tests 829 passed, 2 skipped (831), no intermittent failure in the two full runs; `node
scripts/build.mjs` done, bundle committed with the source; `node scripts/gate.mjs --all` `gate: passed
(secrets, bundle, benchmark, safety)`, right knowledge 100.0%.

### Owner notes

- **Restart every Claude Code session after upgrading.** An MCP server started before the upgrade refuses
  calls with a schema-too-new error once the store is at v13.
- **Two sessions in one folder.** Proposals the MCP server cannot match to one live session are filed under a
  stand-in session and are not attributed to an ask in `brain capture report`, so the pass marks can read
  low in that setup. The same holds for a proposal made mid-task more than 30 minutes after the last prompt
  and before any Stop: it is not attributed, so that task can still be asked despite the save.
- **`PROJECT_BRAIN_CAPTURE=off`** (or `0` or `false`) turns off only the end-of-task ask; everything else keeps
  working. Useful for headless `claude -p` runs until their behaviour is checked.
- **The first ask after an upgrade** in an already-open session may cover that session's whole history.


## Not verified yet

Still open after the final review's fix wave: the live ask, the write rate, the first real v12/v13 migration,
the hook's timing under the real host and `claude -p` behaviour (each below).

- **A live Claude Code session actually asking once.** No real session on a registered project has been
  observed to receive the ask exactly once, and `brain capture report` has not shown that ask. Tests drive the
  adapter and the service with fixtures only.
- **Whether agents answer `Nothing to record.` or submit proposals.** This is the write rate and the whole
  point of the change. No real ask has been answered yet.
- **The first real store migration to v12 and v13.** The tests upgrade fabricated v11 and v12 stores; the
  owner's real store (found by the installed plugin at v10 or v11) has not been migrated by this bundle.
- **The Stop hook under real host timing.** The 10 s hook timeout and the 500 ms busy timeout were tested
  with fixtures. One synthetic timing exists (`brain hook stop` on a 16 MB transcript, about 0.2 s, see the final
  review section); the hook has not been timed inside a real Claude Code session.
- **`claude -p` (headless) behaviour.** Not run: it would touch the owner's real Claude Code and costs money.
  The reviewer's concern: in `claude -p`, a blocked `Stop` may make the agent's final message the reply to the
  ask instead of the answer the caller wanted. The owner can check it, and can turn the ask off for such runs
  with `PROJECT_BRAIN_CAPTURE=off`.

## Pass marks

Update, 2026-11-30: the live `pwm-system` capture report shows 17 eligible tasks, 15 asks,
2 saved without an ask, and proposals after 9 asks. It reports 1.20 proposals per ask and
17 of 17 decided proposals approved, meeting both pass marks. This aggregate report does not
independently verify the timing or exactly-once behaviour of an individual live ask.

The owner's pass marks are **15 asks, one proposal per three asks, and half of the decided proposals
approved**. At the time of the original evidence these had not been measured.
