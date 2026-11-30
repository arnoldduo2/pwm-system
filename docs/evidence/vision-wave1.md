# Vision wave 1: close the open faults (evidence)

Date: 2026-11-30. Branch `wave1/faults`, base `c0c0563`. Not merged and not pushed when this was written.
Plan: `docs/superpowers/plans/2026-11-30-vision-wave1-faults.md`. Built by one agent, reviewed by another.

## What changed

- Critical rules: the hardcoded "available to customers" phrase rule is gone (stored triggers cover it), and every
  matching critical rule is scored; the 2,048 cap is gone.
- Continuation: reusable handles, one record per result (at most 64), results report `changed`, and a different
  project or area is refused with an error. The service and the command line list every omitted id; MCP output
  lists 20 plus the count.
- A late session close no longer revives notes; the variant warning shows only when a relationship exists;
  session listings report availability; tests that could not fail now can; the synonym "semantic" experiment is
  removed.
- No schema migration and no new dependency.

## Checks

Run in the worktree after the last source change, as separate agentrun runs:

| Check | Result | Run |
| --- | --- | --- |
| build | passed | 20261130-201024-67a916 |
| typecheck | passed | 20261130-201026-72fdae |
| lint | passed | 20261130-201043-ad92ae |
| test | 65 files, 1119 passed, 2 skipped | 20261130-201149-475a01 |

## Review

The first review (of `74fc7d2`) found two critical faults (omitted critical ids lost on the command line; a
continuation from another folder dropping area rules and reporting success), four important and several minor
ones. `37ab692` fixed them; a re-check by the same reviewer confirmed C1, C2, I1 to I4, M1, M4 and M5 fixed and
found no new critical or important fault.

The commit after `37ab692` changes two instruction texts (handle lifetime; when to call `continue_context`) and
gives one slow test a longer timeout. That commit was **not** independently reviewed.

## Where this differs from the plan

- Task 5: the 20-id limit applies to MCP output (and rendered text), not to service output.
- All pages of one result expire ten minutes after the result was made; a later page does not restart the clock.
- No separate `build: wave 1 bundle` commit: the commit gate requires the bundle with each source commit.

## Limitations

- Very large rule sets: one `getContext` took about 1.1 s at 2,100 matching critical rules, 4.6 to 4.9 s at
  6,000 and about 10 s at 12,000 (reviewer's measurements at service level). The prompt hook has a 10 s limit,
  so near 12,000 it would likely be cut off with no notice. The hook itself was not run at that size.
- No shipped host advertisement can produce the `unavailable` session state, and the command-line session list
  does not show availability.
- A project-root result redeemed from a sub-folder with its own area rules is refused, even though nothing would
  be lost.
- A long drain must finish within ten minutes; after that a new `get_context` is needed.
- Tests are load-sensitive. One full run under load failed three tests (two 15 s timeouts, one memory-files
  refresh that has a 300 ms budget) and passed on rerun; one earlier run failed once with "database is locked"
  in the OpenCode installed test. No comparison was run at the base commit.
- `format:check` fails on this branch (11 files) and already failed on the base (12 files).

## Not verified

- No live host session or running-plugin check.
- No test with concurrent processes.
- The superseded-entry continuation test was not mutation-checked.
