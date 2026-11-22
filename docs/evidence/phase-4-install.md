# Phase 4 — plugin contract, setup and real install: acceptance evidence

Dates: 2026-11-21 to 2026-11-22. Branch `phase/P0-discovery`. Plan: `docs/plans/2026-11-21-phase4-plugin-and-install.md`.
Design: `docs/design-notes/2026-11-21-phase4-interfaces.md`. Phase 4 build committed as `fb2c46c`; the dry-run
fixes below are not yet committed.

## Cost

| Item | Spend |
| --- | --- |
| Headless sessions (`claude -p --model haiku`) | 3 sessions, about $0.02 in total |
| Interactive sessions (owner at the keyboard, `--model haiku`) | 4 short sessions, not measured |

## Automated checks

`pnpm build`, `typecheck`, `lint`, `format:check` and `check-secrets` (128 files clean) pass. `pnpm test`:
600 passed, 1 skipped, in 30 files. The skip is by design: the contract harness's "in order" row runs only for
hosts whose events arrive by hook.

One full run (after the dry-run fixes) failed `tests/no-bypass.test.ts` "every CLI command has a row…"
once. It passed alone and in two further full runs, so it is recorded as a timing flake under load, not a
defect. Watch it.

## Reviews

- Senior SecOps and Code Reviewer reviewed the build independently. Findings and fixes were applied in two
  rounds before the commit. The main ones:
  - a deleted config file letting a non-interactive setup move every session to a new store;
  - the location rules applying only to setup;
  - a forged shim receipt deleting files;
  - a `claude.cmd` in the current folder being run;
  - uninstall removing a plugin it said it kept;
  - the update path not comparing versions.
- Each of these fixes has a regression test.
- Residual limits are recorded in `docs/operating-policy.md`:
  - a same-user process can still edit the config and the record, which makes a store change visible, not
    impossible;
  - `PROJECT_BRAIN_HOST` is an unauthenticated claim.

## Live dry run, from an empty store

Claude Code 2.1.330 on Windows 11. The owner ran every step that needs a terminal in PowerShell.

| # | Step | Result |
| --- | --- | --- |
| 1 | `brain setup`: fresh store at `C:\Users\user\.project-brain`, dev store backed up beside it, `brain` command in `%APPDATA%\npm` | PASS. `brain doctor`: no problems, 0 entries, 0 projects |
| 2 | `brain install --host claude-code` | PASS through the fallback. Claude Code refused the `file:///` git URL ("Invalid marketplace source format"), and the folder was registered in place on a second yes |
| 3 | Session 1 (headless) in `pwm-system`: labelled block at start (0 entries, 1 project), checkpoint, proposal of "pins Node 24.22.1" | PASS: checkpoint 1, proposal 1 queued |
| 4 | Owner approves at the terminal (`brain approve 1`) | PASS on the second try. The first run stopped at the confirmation because no yes was typed, which is correct |
| 5 | Session 2 (headless) asks the Node version without reading files | PASS. It got entry `pwm-system-project-pin-node-24` and session 1's checkpoint as unverified notes (match `known-with-delta`) |
| 6a | Chat approval in an interactive session in **auto** mode | Refused by the hook (correct: auto mode may not ask the person) |
| 6b | Chat approval in **default** mode with four Claude Code sessions live on the project | Prompt shown, then the server refused with `no-host-confirmation` (correct: the session cannot be identified) |
| 6c | Chat approval in default mode, alone, in a scratch project `dry-run` | PASS. The owner saw Claude Code's prompt with the proposal and approved. `brain why` records "approved by a person answering the host's prompt in chat (unverified…)" with the host session |
| 7 | Reviewer grant (`brain grant reviewer brain-reviewer --project pwm-system`) in a private `--mcp-config` server; `/project-brain:review` in a fresh session | PASS. The reviewer agent loaded the review tools from its own server, Claude Code asked before `assess_item`, and it escalated proposal 2 (advice only); the proposal stayed open |
| 8 | `brain uninstall --host claude-code`, then `brain install --host claude-code` | Store PASS: still 2 entries and 2 projects. Uninstall FAIL, fixed below: the marketplace remove reported success and removed nothing |

## Defects found by the dry run, and their fixes (uncommitted)

| # | Defect | Fix | Test |
| --- | --- | --- | --- |
| D1 | `claude plugin marketplace remove project-brain --scope user` exits 0 but leaves a directory marketplace, which lives in `known_marketplaces.json`, not settings. The installer printed "Removed" | Remove without `--scope`, and verify every step by re-reading the lists. "Done" or "Removed" is printed only when the state really changed; a failure is reported and the receipt stays accurate | `claude-code.test.ts` "D1: …" (5 tests) |
| D2 | The dev store backup migrated the dev store from v5 to v6 | `backupStore()` opens read-only, never migrates, and copies with `VACUUM INTO`. This covers `brain backup`, setup's dev backup and doctor's fix | `controls.test.ts` "D2: never migrates or writes…" |
| D3 | Refusals gave a bare code (`no-host-confirmation`) or a generic command-line pointer | The texts now name the case: how many sessions are open, auto, bypass, dontAsk, an unknown mode, or a subagent. Policy and skill updated | `learning-security.test.ts`, `phase3-fixes.test.ts` "D3: …" |
| D4 | Install and doctor said both "read in place" and "runs from the cache" | They now say only what `plugin list` reports (`readFromFolder` and `installPath`). Doctor checks both exist | `claude-code.test.ts`, `doctor.test.ts` |
| D5 | The git-URL attempt can only fail on 2.1.330 | Install goes straight to the folder-in-place form with one yes, and says why | `claude-code.test.ts` "D5: …" |

## Consequences of the owner's decisions meeting the host

- **Install mode (Q1, "clone committed work") is not possible on Claude Code 2.1.330.** A local git URL is
  refused, and a directory marketplace is read from the folder. Edits in this repo therefore reach new
  sessions without a commit.
- **Chat approval works only in default, accept-edits or plan mode, and only when one Claude Code session is
  live on the project.** Otherwise it fails safe and points to `brain approve`.

## State left on this PC

- **Store:** `C:\Users\user\.project-brain`, configured in `~/.config/project-brain/config.json`.
  - Projects `pwm-system` and `dry-run`; the latter is a scratch folder in temp.
  - 2 entries.
  - Proposal 2 is open and escalated by the reviewer.
- **Claude Code:** plugin `project-brain@project-brain` installed, user scope, with marketplace `project-brain`
  registered from this repo. The receipt records `addedByUs: false`, because of D1, before the fix.
- **`brain` command:** `brain.cmd` and `brain` in `%APPDATA%\npm`.
- **Reviewer grant `brain-reviewer`:** active. Its token is in the owner's private
  `~/.config/project-brain/review-mcp.json`.
- **Dev store:** still in this repo, now at schema v6 because of D2 before the fix, with its backups beside it.

## Not verified

- A live uninstall after the D1 fix, which is whether `marketplace remove` without `--scope` really clears
  `known_marketplaces.json`.
- A real `claude` hang stopped by the tree-kill timeout.
- Whether the MCP process session ends when Claude Code kills the server instead of closing stdin.
- Hosts other than Claude Code, live. Their installs are tested against temp config copies only.
