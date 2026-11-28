# Phase 5 — offline live checks: acceptance evidence

Date: 2026-11-28. Branch `phase/P0-discovery`, HEAD `7f38b87`. Plan: `docs/plans/2026-11-23-resume-plan.md`,
section 3 "Still to do" item 2, and `docs/evidence/phase-4-install.md` "Not verified".

Windows 11, Node v24.22.1, Claude Code 2.1.330. Bundle: the working-tree `plugin/server/brain.mjs`, sha256
`16822bbb6afb4821…`, the same at each reading taken during checks A, B and D. It differed from HEAD (other work on
the benchmark was in progress); `git diff` showed no change under `src/sessions` or `src/safety`. Nothing was built
or formatted.

All stores and homes were temporary folders in the session scratch folder. In A, B and D, `HOME`, `USERPROFILE`,
`APPDATA` and `LOCALAPPDATA` pointed into them and `PROJECT_BRAIN_*`, `CLAUDE*` and `ANTHROPIC*` variables were
removed. The check scripts were throwaway files there and were deleted with it.

## Summary

| Check | Result |
| --- | --- |
| A. Tree-kill timeout with a hanging stub `claude` | PASS (`claude.cmd` route, 30 s lookup timeout) |
| B. MCP server killed: process gone, store intact | PASS |
| B. MCP server killed: session row ended | FAIL: stays open (no stated requirement; closing stdin does end it) |
| C. Marketplace add, install, uninstall, remove, reinstall in a temp config | PASS |
| D. Watcher on recorded transcripts | **FAIL**: 2 of 7 transcripts produced no record, and the watcher did not move |
| D. Secrets in the temp stores | PASS for the patterns scanned |

## A. Tree-kill timeout

Real bundle, real runner, real `taskkill`. A stub `claude.cmd` in the temp `%APPDATA%\npm` started a hanging Node
process, which started a detached child, which started a detached grandchild.

Command: `node plugin/server/brain.mjs install --host claude-code` (temp home and config naming a temp store; no
terminal).

```
at 15 s: cmd=alive stub=alive child=alive grandchild=alive
exit 1 after 30.7 s
...claude.cmd --version failed. Nothing was run. (did not finish: timed out after 30 s; the process and its children were stopped)
2 s later: cmd=dead stub=dead child=dead grandchild=dead
processes naming the stub folder: 0
receipt written: false
```

Control, same stub, only `cmd.exe` stopped (no `/T`): `cmd=dead stub=alive child=alive grandchild=alive`. So the
tree kill is what removes them. The control's processes were then killed.

| Item | Result |
| --- | --- |
| The timeout stops the whole tree, reports it, and nothing else runs | PASS |
| The 120 s timeout of a changing command (needs a typed yes at a terminal) | NOT VERIFIED: same runner, not run |
| A hanging `claude.exe` started directly (not through `cmd.exe`) | NOT VERIFIED: no hanging `.exe` stub |
| A descendant whose own parent had already exited | NOT VERIFIED: not tried |

## B. MCP server stopped by the host

Command: `node plugin/server/brain.mjs mcp --store <temp>`, driven over stdio: `initialize`, then
`register_session`. "Intact" is `PRAGMA integrity_check` = `ok` with 0 foreign key violations.

| How it was stopped | Exit | Process gone | Store | Session row `ended_at` |
| --- | --- | --- | --- | --- |
| stdin closed | code 0 | yes | intact | set |
| `child.kill()` | SIGTERM | yes | intact | null |
| `taskkill /PID <pid> /T /F` | code 1 | yes | intact | null |
| Node host killed (`taskkill /F`, host only), server a normal child | not observed | yes, within 5 s | intact | null |
| Node host killed, server detached (so it only sees its pipe close) | not observed | yes, within 5 s | intact | set |

Kill during writes, 30 rounds of 40 `report_checkpoint` calls each, `taskkill /T /F` after 0 to 60 ms:

```
sent=1200 acknowledged=30 stored=872 acknowledged_but_missing=0 rounds_killed_before_all_replies=30 rounds_integrity_bad=0 processes_left=0
server usable after the kills: true exit [0,null]
```

- A killed server leaves its session open. `src/sessions/ledger.ts` counts it `active` for 30 minutes after its
  last heartbeat, then `recent`, so it can be shown as live in that window. The code ends the session on close as
  "best effort" only.
- NOT VERIFIED: which of these ways Claude Code itself uses when it stops the server.

## C. Claude Code plugin commands in a temp config

`claude.exe` 2.1.330 by full path, with `CLAUDE_CONFIG_DIR`, `HOME`, `USERPROFILE`, `APPDATA` and `LOCALAPPDATA`
in an empty temp folder, auto-update off, working folder in temp. No login was needed.

Commands, all with `--json`: `plugin marketplace add D:\APPDEV\Agents\pwm-system --scope user`,
`plugin install project-brain@project-brain --scope user`, `plugin uninstall … --scope user`,
`plugin marketplace remove project-brain` (with and without `--scope user`), then add and install again.

| Step (temp config) | Result |
| --- | --- |
| add | PASS: exit 0; `known_marketplaces.json` created in the temp config with `project-brain` |
| install | PASS: enabled at user scope, 0.1.0, copy under the temp config, `readFromFolder` = the repo's `plugin` |
| uninstall | PASS: `plugin list` empty; marketplace still registered |
| `marketplace remove project-brain` (no `--scope`) | PASS: exit 0; `known_marketplaces.json` keys `[]`, settings declaration gone |
| reinstall | PASS: same state as the first install |

D1, further observations on 2.1.330:

- With the marketplace declared in user settings (the state `add --scope user` leaves), `remove --scope user`
  exited 0 and **did** clear `known_marketplaces.json`.
- With the settings declaration deleted by hand from the temp config (entry only in `known_marketplaces.json`),
  `remove --scope user` exited 1 ("not declared in user settings. Omit --scope…") and left the entry. Without
  `--scope` it then cleared it.
- The original D1 symptom (exit 0 with the marketplace left behind) was NOT reproduced. The form the installer
  uses now cleared it in both states where it was tried.

Real files, sha256 (first 16) and modified time identical before and after:
`known_marketplaces.json` `1fbfec184f107efd`, `settings.json` `66269614c6970323`,
`installed_plugins.json` `50e420ab544c5953`. The real `~/.claude.json` held 0 mentions of the temp folder (it is
not hashed: running sessions rewrite it).

NOT VERIFIED: `brain install` and `brain uninstall` themselves against the real `claude` (they need a typed yes at
a terminal); the owner's real configuration.

## D. Transcript watcher on recorded vision-os-desktop transcripts

Each transcript was copied to `<temp home>\.claude\projects\x\<session id>.jsonl` and a temp project was registered
in a temp store. In "remapped" runs the original project path was rewritten, in the temp copy only, to the temp
project's path, so file paths count as inside the project (775 replacements in `47fb5ae5`). Hooks, each with
`--store <temp>` and `transcript_path`: `session-start`, `pre-compact`, `session-end`, `session-end` again. Only
counts were printed. All copies were deleted.

### First transcript, `47fb5ae5` (3,600,708 bytes, 1,047 lines), unmodified: FAIL

```
hook session-start: exit=0 305 ms stdout=525 chars stderr=0 chars | offset=0 bytes_read=0 records=0
hook pre-compact:   exit=0 273 ms stdout=0 chars   stderr=0 chars | offset=0 bytes_read=0 records=0
hook session-end:   exit=0 270 ms stdout=0 chars   stderr=0 chars | offset=0 bytes_read=0 ended=yes records=0
```

No record, 0 bytes consumed, nothing on stderr. The remapped run, and `ec25e278` (70,288,315 bytes, remapped),
behaved the same.

### All 7 transcripts last modified before 2026-11-28 (remapped)

| Transcript | Source bytes | Records | Trigger | achieved / choices / open items | Bytes read | `pre-compact` time |
| --- | --- | --- | --- | --- | --- | --- |
| `44a2eeb2` | 1,287,706 | 1 | observed, at `pre-compact` | 0 / 0 / 2 | 1,295,640 | 318 ms |
| `47fb5ae5` | 3,600,708 | **0** | none | none | **0** | 343 ms |
| `555bcb94` | 1,480,857 | 1 | observed, at `pre-compact` | 0 / 0 / 2 | 1,496,624 | 263 ms |
| `75e596a4` | 1,388,383 | 1 | observed, at `pre-compact` | 0 / 1 / 2 | 1,403,412 | 324 ms |
| `a7003bc2` | 1,350,436 | 1 | observed, at `pre-compact` | 1 (commands: 1 run, 0 failed) / 0 / 2 | 1,359,845 | 390 ms |
| `c77a63f1` | 1,874,639 | 1 | observed, at `pre-compact` | 1 (commands: 1 run, 0 failed) / 0 / 3 | 1,885,273 | 351 ms |
| `ec25e278` | 70,288,315 | **0** | none | none | **0** | 361 ms |

Bytes read are of the remapped copy. In the five that worked, `decisions`, `questions`, `artifacts` and `entries`
had 0 items, `session-end` read 0 further bytes and added no second record. No checkpoint or proposal was created
in any run, and `integrity_check` was `ok`.

### Cause of the failure

The real functions (`readNewLines`, `extract`, `recordOf`, `examine`), bundled into a temp script, refuse the
reading because an item is over its limit:

```
47fb5ae5 reading 1: asked=11 choices=2 files=4 commands=36 -> refused: openItems.0: An open item is longer than 300 characters
ec25e278, 17 readings: 8 accepted, 9 refused (openItems, achieved, choices.question over 300; choices.chosen over 160)
```

- `cleanLine` and `fit` (`src/sessions/observe.ts`) cut a long text and append `…` (one character).
- `plain()` (`src/safety/text.ts`), applied again during validation, normalises with NFKC, which turns `…` into
  `...` (three characters). A cut item can then be over its limit.
- `accept()` throws inside `observeSession`'s transaction, so neither the record nor `transcript_offset` is saved,
  and the hook swallows the error.
- A reading that fills 4 MB does not change as the transcript grows, so every later hook refuses it again: **the
  watcher stops for good for that session**. The simulation reached later readings only because it skipped the
  refused ones.

Reproducer through the real hooks, made-up lines only:

| Case | Result |
| --- | --- |
| One prompt of 250 or 292 characters (and 293 ending in a space, trimmed to 292) | record made, offset advances |
| One prompt of 294, 297 or 400 characters | no record, offset 0 |
| 400 characters, then 6 short prompts (the long one leaves the last 6), under 4 MB | recovers: 1 record |
| 400 characters followed by more than 4 MB, then 8 short prompts, `pre-compact` and `session-end` | no record, offset 0 |

Suggested direction (not applied): cut so the stored form, after `plain()`, is within the limit (for every
shortened field), and do not let one refused item hold the offset. Add regression tests with a prompt, a dialog
question, a dialog answer and a commit subject over the limit.

### Secret scan

21 patterns (the named ones in `src/safety/secrets.ts`, the watcher's four extra ones and one more), counts only.
Every temp store: 0 hits across all text values of all tables. Raw `brain.db` bytes: 3 hits of one password
pattern in every store, including one holding only made-up text, so they do not come from the real transcripts.
Control: the same scanner on the `47fb5ae5` and `ec25e278` copies did report hits. A store with no record proves
little, so the result rests on the five stores with a record. Patterns cannot show that no secret of another shape
is present.

NOT VERIFIED: the every-10-prompts trigger, a live session, and the `Stop` ask on these transcripts.

## Cleanup

Temp folders removed; 0 processes left naming them; `47fb5ae5`'s source unchanged by hash. `git status --short`
shows the other work in progress (`plugin/server/brain.mjs`, `src/service/benchmark.ts`, three benchmark test
files) and this file. Nothing was committed.
