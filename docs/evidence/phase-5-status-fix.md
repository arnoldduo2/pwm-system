# Phase 5 — status answers: acceptance evidence

Date: 2026-11-29. Branch `phase/P0-discovery`, change on top of `44af1e7`. Answers the failure in
`phase-5-live-tests.md` (1b). A fourth security review found this version safe to commit, and safe to
rebuild with the owner's go-ahead. On that go-ahead it was rebuilt, tested, gated and put live; see
"Going live".

## History

| Step | What was built | Outcome |
| --- | --- | --- |
| 1 | Lines matching a password rule withheld, the rest of the document readable; a narrower rule for test-verdict wording; a status position with log and task text | First independent security review: not safe to commit |
| 2 | The findings fixed, plus hiding of values that carry on over following lines | Second security re-review: failed the filter for regressions against `44af1e7` |
| 3 | The filter removed; the position reduced to counts; a cleanup of left-overs of the unreviewed build added | Third security review: the counts-only change safe to commit, with findings |
| 4 | This version: the cleanup removed, no summary for a pointer-only memory file, a narrower unanswered-dialog rule | Owner decisions of 2026-11-29. Fourth security review: safe to commit and rebuild; no Critical, High or Medium finding introduced; low findings only |

Owner decision before step 3, in the owner's words: "Files with a suspected secret stay pointer-only, as
committed. Status answers add only task counts and fixed status words from tasks.json, with no free text."

Results recorded for steps 1 and 2 (tests, over-blocking counts, harmful-change gate, sample project
readings) do not apply to this version and were removed from this file.

## The live bundle held an unreviewed build for about ten minutes

During step 1 the implementing agent ran `pnpm build`, although the host runs `plugin/server/brain.mjs`
straight from this working tree.

| Time on 2026-11-29 (UTC) | Event |
| --- | --- |
| 06:09:40 | Build with the first version of the filter |
| 06:11:42 | `node scripts/gate.mjs --all` run |
| 06:20:05 | `plugin/server/brain.mjs` restored to the committed file |

Hooks run in that window could have written to the real store. Server processes started in it keep that
code until they are restarted.

### Check of the real store

Done by the main session, read only; reported to the implementing agent, which did not read the store.

- Rows marked `r2:` or `r3:` (the unreviewed build's mark on a memory-file row): 0.
- Stored copies carrying that build's notice or failing the secret check: 0 of 132.

On the owner's decision the left-over cleanup of step 3 was then removed: this check found nothing for it
to act on, and the third review found that it slows every prompt (up to seconds) and can delete a clean
copy.

Not covered by this check: other rows written in or after the window (session records, entries, audit
rows), text captured under the narrower test-verdict rule, earlier export files, and anything written
after the check.

## What this version does

| Area | Behaviour |
| --- | --- |
| Secret check | `src/safety/secrets.ts` and `src/safety/redact.ts` are identical to `44af1e7`. A document that matches is a pointer only and nothing of it is copied |
| Position | A status or progress question gets the number of items with a status in `tasks.json`, split into done, in progress, blocked, not started, cancelled and other, and a fixed sentence pointing to the logs. No string from any file. Also given when the task list is itself pointer-only. Every item with a status is counted, phases too (owner confirmed) |
| Position input | Over 1 MB, nested deeper than 32 levels, over 100,000 values or invalid JSON: "the task list could not be counted". No task list with statuses: a fixed sentence saying so |
| Summary of a pointer-only memory file | None stored, none served. One stored earlier is not served and is blanked at the next refresh, even if the file has not changed or the project folder is gone. Also for an archived or lost document when the summarised content is no kept version |
| Other document pointers in packs | Titles and summaries as at `44af1e7` |
| Unanswered dialog | An answer that is, in full, one of two notice texts is not recorded as a choice. Everything else is recorded as the owner's answer |

The rules are in `docs/operating-policy.md`, sections 6, 8d and 8e.

## The pointer-only summary

A defect already present at `44af1e7`: the summary line was checked on its own, so a task id or a log
heading from a file that the document check had refused was stored and shown.

The summary reaches a reader through the memory file list (service and `brain files`) and through the
document pointers of a pack. Both now withhold it. `tests/pointer-summary.test.ts`, with fake values,
covers the task id and log heading cases and looks for them in packs, pack text, the memory file list,
the document list, the session list, the export and the raw store. Reading the code, the export, document
reads, the search index and session records do not carry memory summaries.

## Unanswered dialog notice

The Claude Code transcripts on this PC (144 top-level files) were searched, read only, for dialog answers
starting with the notice's wording. One form was found, 28 times: the bracketed text ending "do not
re-ask.". The second accepted form, without brackets and without that ending, comes from a test written
earlier in this uncommitted work and was not found there. A notice with other wording would be recorded as a choice. An answer typed word
for word as a notice cannot be told apart from it and is dropped.

## Removed or reverted

- The document filter, its test file and every use of it.
- The left-over cleanup, its test file and every use of it: the read guards, the removal at scan and
  refresh, the blanking of left-over summaries and the hiding in exports.
- The test-verdict exception, and the skipping of empty lines in the secret scan.
- Moving the extra capture rules into the secret check, and the extra card and ID number check in the
  redactor. Both tightened the check; both belonged to the filter work, so they went with it.
- Judging a line whole before it is cut to length, and reading folded character forms. Both were tied to
  the filter; summaries and document pointers cut and check as at `44af1e7`.
- Log and status-entry text in the position, and with it the older-log fallback.
- The changes to two existing secret tests: both are as at `44af1e7`.

One existing test in `tests/memory-files.test.ts` expected a summary for a pointer-only file. It now
expects none, following the owner's decision.

## Secret check: what is rejected, and a limit of the committed code

`tests/secret-verdict.test.ts` holds the six strings the reviews found leaking (fake values). On this
version, which has the committed secret code, all six:

- count as secret for documents, so a document holding one is a pointer only;
- are refused where input is refused;
- are reported as a hit where input is redacted.

Limit, unchanged from `44af1e7`: where the committed redactor replaces rather than refuses, it removes
only the first word after the name. For these strings the rest, including the fake value, remains. Session
capture and memory summaries run the document check first and drop such a line. The export, the audit
detail and learning evidence use replacement. No new rule was added; the owner left this for a separate
change.

## Checks before the rebuild

| Check | Result |
| --- | --- |
| `tests/pointer-summary.test.ts` before the fix | 7 failed, 1 passed |
| `tests/session-watching.test.ts` before the narrower rule (agentrun `20261129-130556-d9777f`) | 8 failed, 20 passed |
| `tests/secret-verdict.test.ts` | These tests guard committed behaviour and were not shown failing against the filter versions |
| `pnpm typecheck` (agentrun `20261129-130810-c407f9`) | Exit 0 |
| `pnpm lint` (agentrun `20261129-130820-c7c985`) | Exit 0 |
| `pnpm format:check` (agentrun `20261129-130859-18799f`) | Exit 0 |
| `pnpm test` (agentrun `20261129-130910-2a6c1a`) | Exit 1: 1052 passed, 2 skipped, 1 failed. The failure is the bundle freshness test, expected because the bundle was not rebuilt |
| Sample project `vision-os-desktop`, task list counted read only, during step 3 | 45 done, 23 not started, 5 in progress. Counting function only; no pack or store was built from it |

## Fourth security review

The reviewer reproduced the test result (1052 passed, 2 skipped, 1 expected failure), the six targeted
files (168 passed), typecheck, lint and format check. No new exposure of secrets was found, and the
pointer-only summary was not served on any route probed. Clean summaries are still shown.

Low findings; all open at review time, the third closed since (see "Going live"):

- A project whose folder is gone is blanked only by an explicit refresh of that project; until then the
  text stays in the store and in backups made from it, and is not shown.
- Processes still on the old bundle keep serving and storing old summaries until restarted.
- `tests/pointer-summary.test.ts` and the other new test files are not in the safety list of
  `scripts/gate.mjs`.
- The position costs up to about 338 ms per 1 MiB task list, up to three lists, on status prompts only.

The unanswered-notice rule was checked with constructed cases only. The reviewer saw one scan-only probe
where `tasks.json` stayed pointer-only after the log had become live; this fails closed and was not
investigated.

## Going live

Owner decisions of 2026-11-29: rebuild, run all tests and the commit gate, refresh both registered projects
in the real store, ask the status question again; commit if the checks pass; add the new test files to the
gate's safety list, with the owner reviewing that diff before the commit.

`scripts/gate.mjs`: `tests/pointer-summary.test.ts`, `tests/position.test.ts` and
`tests/secret-verdict.test.ts` were added to `SAFETY_FILES`. This closes the review's finding about them.

| Check | Result |
| --- | --- |
| `build`, `typecheck`, `lint`, `format:check`, `test` chained (agentrun `20261129-133246-9cc546`) | The script exited 0; agentrun recorded the run as failed because a process it had started was still running 5 s later and was killed. Where that process came from was not investigated |
| `pnpm test` alone (agentrun `20261129-133441-f58272`) | Exit 0: 59 files, 1053 passed, 2 skipped |
| `node scripts/gate.mjs --all` (agentrun `20261129-133559-3a77df`) | Exit 0: secrets, bundle, benchmark and safety, including the three added files. Benchmark: 0 critical constraints missed, 0 wrong-project knowledge, 100% right knowledge; three limitations already recorded (`delta-04`, `related-01`, `related-02`) |
| Rebuilt `plugin/server/brain.mjs` | SHA-256 `a30b86f13eed5620e347e635aaca92825a7a4f5d6f0322f6f8777f8e73d59280`. No new migration |
| `brain files --refresh`, `pwm-system` | Exit 0: 47 memory files, 18 skipped; 2 new or changed read, 0 with new content, 0 gone |
| `brain files --refresh`, `vision-os-desktop` | Exit 0: 59 memory files, 48 skipped; 1 new or changed read, 1 with new content, 0 gone |
| Status question in a fresh `vision-os-desktop` session | The position reached the session and its counts agree with `tasks.json`; details in `phase-5-live-tests.md` |

`tasks.json` and `execution-log.md` show no summary in the `vision-os-desktop` memory file list. No
database query confirmed that every pointer-only row in the store is blank.

Server processes started before the rebuild keep the old code until restarted.

## Not verified

- The owner's judgement of the new status answer.
- The OpenCode form of an unanswered question: no real case has been observed.
- Time cost of the summary rule: not measured. It reads no file; it adds two keyed lookups to the memory
  file queries and one query to each refresh.
- Whether a blanked summary remains in the database's write-ahead log or in copies of the database.

On 2026-11-30, `node scripts/gate-mutations.mjs` passed (agentrun
`20261130-132033-228016`): the unchanged copy passed and all six deliberately harmful changes were blocked.

## Open

- The original problem is only partly answered: a document with a matching line is still unreadable. A
  status question gets counts, not task names or log text from the position.
- Pointers of documents that pass the secret check still carry titles and summaries made from file text,
  cut to length before the check, as committed. A pack can show them next to the position.
- The older-archived-copy and cut-before-check findings of low severity are not changed.
- A server process still running the unreviewed build keeps its behaviour until restarted. Nothing in this
  version removes or hides what it might write.
- Records already holding the unanswered notice are not rewritten.
- The position is asked for by wording (status, progress, pending, remaining, how far, next steps and the
  like).
- Schema: no migration.
