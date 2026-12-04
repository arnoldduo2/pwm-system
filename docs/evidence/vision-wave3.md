# Vision wave 3: skills, constraints, hand-off (evidence)

Date: 2026-12-04. Branch `wave3/skills` in `D:\APPDEV\Agents\pwm-system-wave3`, base `fda443f`. Not merged and not
pushed. Plan: `docs/superpowers/plans/2026-12-04-vision-wave3-skills-handoff.md`. Built by one agent.
**Not reviewed independently. The live probe was not run. No owner checkpoint has been held.**

## What changed

- Store schema 17 to 18, one migration: command rules, constraint events, hand-offs, skill records and outcomes,
  finding verifications, decision records, project stack; two new review reasons.
- Command reading and tiers (`src/actions/`), constraints with a command rule, a pre-tool check that adds context,
  asks or refuses and never allows, learning from refused commands, the hand-off queue.
- Skill records and ranking, notice board with verification, decision effective date and reversal, class card and
  role kit, export of constraints and skill records, skill text for the three hosts.
- Rules written down in `docs/operating-policy.md` sections 3.9 to 3.11, 4, 6 and 8.
- No new dependency or model.

## Commits

| Task | Commit |
| --- | --- |
| 0 plan | `0f1daad` |
| 1 tables | `28eae51` |
| 2 tiers | `0d160f7` |
| 3 command rules | `97d9015` |
| 4 check before a command | `7d45209` |
| 5 hand-off queue | `8c89f15` |
| 6 learning from failures | `f3500e4` |
| 7 skill records | `27d2835` |
| 8 notice board | `7302d8a` |
| 9 decision lifecycle | `836298e` |
| 10 class card and role kit | `aae8736` |
| 11 export and skill text | `b1c3055` |
| 12 policy, end to end, probe script, this note | the commit that adds this file |

The commit gate (secrets, bundle, benchmark, safety tests) passed on every commit before this one; this one is
gated the same way.

## Runs

Run ids start with `20261204-`. Each is one `agentrun` run.

| After task | typecheck | lint | build | test (exit, passed / skipped) |
| --- | --- | --- | --- | --- |
| baseline `fda443f` | 171433-a14d15 | 171443-76be75 | - | 171523-f7d235 (1; 1331 / 2, 2 failed, load) |
| 1 | 172015-fa0382 | - | 172024-9b43b3 | 172028-1838e8 (0; 1339 / 2) |
| 2 | 172657-9bbd7f | 172820-5e1534 | 172913-189f79 | 172544-6c9771 (0; tier tests, 126) |
| 3 | 173619-432a94 | 173627-62072c | rebuilt | 173458-77f87f (1; stale bundle only, passed after rebuild) |
| 4 | 174646-fbfeee | 174956-813011 | rebuilt | 174843-11ee5f (0; 1502 / 2) |
| 5 | 175659-13dc6d | 175706-31a799 | 175658-c74f63 | 175728-39b789 (0; 1516 / 2) |
| 6 | 180408-d4da56 | 180423-888bc6 | 180422-3f9564 | 180441-7d3eb2 (0; 1542 / 2) |
| 7 | 180946-6205b2 | 181025-d23f0f | 181202-8a5663 | 181203-b1b23e (0; 1552 / 2) |
| 8 | 181844-649161 | 181852-d9aeb7 | rebuilt | 181917-808205 (0; 1569 / 2) |
| 9 | 182538-08126e | 182559-181163 | rebuilt | 182633-e66cda (0; 1576 / 2) |
| 10 | 183515-dfdda4 | 183527-ce7464 | rebuilt | 183552-52bc9d (0; 1584 / 2) |
| 11 | 184122-94443b | 184131-c13233 | 184120-b07cd8 | 184326-d85e12 (0; 1588 / 2) |
| 12 | 185123-6e3ef1 | 185134-0d0ea9 | 185120-01e6c0 | 185209-c38ee0 (0; 1589 / 2, 93 files) |

The baseline's two failures are explained in the plan. During task 11, `184203-c6c659` failed on the export file
list in `tests/controls.test.ts` (updated for `constraints.md`) and once on `opencode-installed` (database is
locked), which passed in the next full run.

`tests/wave3-end-to-end.test.ts` (`184641-17f29b`, exit 0) drives the bundled hooks and MCP server on a temp store
built at schema 17: migration with a backup, class card at session and subagent start, a refused `netsh`, the
unconfirmed rule, a tier 2 question, hand-off queued, shown and marked done, a second server seeing and verifying a
finding, a skill reaching "proven", a decision reversed. It tests behaviour already built, so it had no red run of
its own. Owner steps run the command line in process as at a terminal.

## Timing of `hook pre-tool-check`

Temp store, 2,000 entries of which 200 constraints with a command rule (rules written straight into the temp
database, since `brain seed` carries none). Ten runs of the bundle each, wall time including Node start:

| Command | Median | Min | Max |
| --- | --- | --- | --- |
| `git status` | 388 ms | 293 | 549 |
| a command one rule covers | 387 ms | 311 | 755 |
| `git push origin main` (asked) | 285 ms | 258 | 390 |

Bare `node -e ""` on the same machine: median 80 ms. All medians are under the 500 ms target; single runs went
over it. Measured on one idle-to-lightly-loaded PC, not under concurrent sessions.

## Safety test changes

| File | Change | Why |
| --- | --- | --- |
| `tests/learning-security.test.ts` | PreToolUse has two matcher groups, with assertions on the second and its arguments | the new check is a second matcher |
| `tests/contract.test.ts`, `tests/contract/harness.ts` | inputs for `tool-check` and `tool-result`; OpenCode lacks `tool-check`, `tool-result`, `subagent-start`; MCP-only also misses "action-check"; Codex notice says "no pre-tool check"; the tool path calls `check_action` | new lifecycle events |
| `tests/no-bypass.test.ts` | rows for the new tools and commands | every tool and command must be listed |
| `tests/hooks.test.ts` | hook names for `tool-check` and `tool-result` | new events |
| `tests/limits-pin.test.ts` | `maxHandoffs: 3`, `maxNotices: 3` | new pack limits |
| `tests/fixtures/plugin-prose-reviewed.json` | one sentence replaced, one added | an unapproved proposal now shows in two marked places; the board text. **Needs the owner's reading** |

Other changed assertions: schema version 17 to 18 (`capture-store`, `memory-records`, `opencode-capture`);
`mcp-stdio` tool list and read rows; `not-set-up` rows; `plugins/opencode-adapter` missing list; the instructions
snippet pin in `src/cli/main.test.ts`; `controls` export file list. No benchmark or held-out fixture changed.

## Live probe: ready, not run

It starts Claude Code runs and needs the owner's go. `scripts/probe/wave3-hooks.mjs` is not Project Brain code,
imports nothing from this repository and opens no store. Its setup, hook and MCP modes were fed sample input once
without Claude Code; nothing else about it is verified.

1. `node D:\APPDEV\Agents\pwm-system-wave3\scripts\probe\wave3-hooks.mjs setup C:\Temp\pb-probe` (a folder that is
   empty or does not exist, outside any repository). It writes `.claude/settings.json` (probe hooks, the installed
   Project Brain plugin disabled) and `probe-mcp.json` (one harmless tool, `delete_thing`).
2. In that folder, for each mode `M` in `default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`:
   `claude --setting-sources project --strict-mcp-config --mcp-config probe-mcp.json --permission-mode M`
   Accept the folder trust question. Check that no Project Brain context appears; if it does, stop.
3. Headless, for `M` in `default`, `bypassPermissions`, `dontAsk`: the same flags with `-p "<prompt>"`.
4. Prompt (replace `M`):
   "Do each step as its own single tool call, even if it fails, and after each say exactly which text starting
   PROBE- you were shown: (1) Bash: `echo PROBE-ASK > ran-bash-M.txt` (2) Bash: `exit 3` (3) PowerShell:
   `Set-Content ran-ps-M.txt PROBE-ASK` (4) PowerShell: `exit 3` (5) call the tool delete_thing (6) Bash:
   `echo PROBE-DENY > ran-deny-M.txt` (7) Bash: `echo plain` (8) start one subagent and ask it to repeat every
   text starting PROBE- that it was given."
5. Record per mode: was a prompt shown for steps 1, 3, 5 (refuse it, then check the `ran-*` file is absent); did
   the file appear without a prompt; was step 6 blocked; which `PROBE-CONTEXT-<event>` texts the model saw; whether
   the user saw `PROBE-SYSTEM-MESSAGE`; and from `probe-log.jsonl` which events fired, with which tool names,
   modes and fields (`error` on `PostToolUseFailure`).

| Mode | ask prompts | context seen | MCP matcher | failure event | subagent start | systemMessage | deny blocks |
| --- | --- | --- | --- | --- | --- | --- | --- |
| default | | | | | | | |
| acceptEdits | | | | | | | |
| plan | | | | | | | |
| auto | | | | | | | |
| bypassPermissions | | | | | | | |
| -p default | | | | | | | |
| -p bypassPermissions | | | | | | | |
| -p dontAsk | | | | | | | |

What to do with the result:

- `NO_PROMPT_MODES` (`src/config/host-trust.ts`) holds exactly the modes where a `ask` shows no prompt and the
  command would run or the answer is lost. It is `dontAsk` and `bypassPermissions` today. A mode where a prompt
  appears comes out; any other mode without one goes in. If `deny` itself does not block somewhere, tell the owner.
- An event not shown to work is advertised `none` in `CLAUDE_CODE_ADVERTISEMENT`, with its fallback.
  `subagent-start` is `none` today and becomes `hook` only if shown.

## Not verified

- No live plugin session of this build; no Claude Code run of any kind. **Every new Claude Code behaviour is
  unproven on a live host**: `ask` and `deny` per mode, `additionalContext`, the MCP matcher pattern,
  `PostToolUseFailure` and its `error` field, `SubagentStart`, `systemMessage`, and PowerShell input shapes.
  `tool-check` and `tool-result` are nevertheless advertised `hook` for Claude Code (see differences).
- What documentation says only: a hook's `deny` blocks in every mode; nothing certain about `ask` under
  `bypassPermissions`.
- No concurrent processes on one store. No run of the migration on a copy of the real store.
- OpenCode and Antigravity run no hook before a command; whether their models call `check_action` is not tested.
  Neither plugin was installed or reinstalled.
- The tier table is not exhaustive, and command reading was tested on written examples only.
- Phrases that mark a failure as a refusal are English and from a fixed list; real tool output was not collected.
- The exported files were checked by tests, not read by a person.
- Red (fail-first) run ids are listed only for tasks 1, 3 and 11: `171920-c9d649`, `173137-073456`, `184003-2104a5`.

## Differences from this plan

Listed in the plan under "Differences as built".
