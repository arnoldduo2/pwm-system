# OpenCode host, rebuilt: acceptance evidence

Date: 2026-11-29. Branch `phase/P0-discovery`, on top of `a1cd3b4` (not committed when this was written).
Design: `docs/design-notes/2026-11-28-opencode-rebuild.md`, with the owner's decisions at its end. It
replaces the 2026-11-27 spec and plan, whose plugin API did not match OpenCode 2.3.2.

## What was built

- `src/plugins/opencode/`: the plugin (`index.ts`, `plugin.ts`, `translate.ts`, `events.ts`, types, skill),
  built to `plugin/opencode/` (`index.js`, `package.json`, `skills/`), which imports only
  `@opencode/plugin` and `node:` modules and bundles no brain code. `adapter.ts` is the brain's side.
- `brain hook <event> --host opencode`; capture from reported lines and a stored mark (migration v15 adds
  `session.observe_mark`).
- `brain install|uninstall --host opencode` (`src/install/plugin.ts`) and its `brain doctor` line.
- `scripts/opencode-live-check.mjs`.

## Review defects

| Defect | Result | Proof |
| --- | --- | --- |
| Installed plugin imports `../../src` and cannot load | PASS | `tests/bundle.test.ts` "plugin/opencode is a fresh, self-contained build"; `tests/install/opencode-installed.test.ts`; live check |
| `brain.json` / `SKILL.md` read from the project folder | PASS | `tests/plugins/opencode-plugin.test.ts` "takes the skill from its own folder"; live check |
| Install deletes unmarked folders, copies from the current folder | PASS | `tests/install/opencode.test.ts` "refuses ...", "takes nothing from the current folder ..." |
| Install / uninstall write without `--yes` | PASS | same file, "shows the plan and writes nothing without --yes", "needs --yes" |
| CLI ignores `--host opencode` | PASS | `tests/plugins/opencode-adapter.test.ts` "is what `brain hook <event> --host opencode` runs" |
| MCP command lacks `mcp` | PASS | plugin test "registers the MCP server ... running `mcp`"; installed test; live check |
| Wrong hooks, events and payloads | PASS | live check on 2.3.2 |
| Hook output discarded | PASS | pack, session note and reminder seen in the model's requests (live check) |
| Lines and mark never passed, no serializer | PASS | `tests/opencode-capture.test.ts`, `tests/plugins/opencode-translate.test.ts` |
| False level B advertisement | PASS | approval prompt and session close advertised `none`; adapter test "claims no approval prompt and no session close" |
| Spawn: absolute Node, no shell, stdin errors, time limits, never throw | PASS | plugin tests "spawns without a shell ...", "returns within its budget ...", "never throws ...", "reports a spawn error event ..." |
| Child sessions captured | PASS | plugin test "skips child sessions ..."; live check "subagent session not registered" |
| Synthetic, attachment, compaction, subagent text captured | PASS | translate test "sends no typed text ..."; installed test; live check "no typed, subagent or agent text stored" |
| Duplicate `OPENCODE_EVENTS` | PASS | one list in `events.ts` |
| ESLint / tsconfig not covering the plugin source | PASS | source is under `src/`; `pnpm typecheck` and `pnpm lint` pass |

## Trust

Nothing an agent submits from OpenCode is stored as `stated`. The one exception is the owner's own act:
`brain promote` at a terminal stores a decision as `stated`, even one an OpenCode session recorded.
In detail: the plugin sends no message text; the service also drops typed
text from OpenCode lines; the ask requests `observed`; a proposal an OpenCode-launched server calls `stated`
(including `propose_decision`'s default) is stored as `observed` with a note. Tests: "trust: nothing from
OpenCode becomes stated" and "never takes typed words" in `tests/opencode-capture.test.ts`; the installed
test and the live check read the store. Claude Code keeps `stated` (test) and its ask text is unchanged.

## Capabilities advertised

| Event | Delivery | Live on 2.3.2 |
| --- | --- | --- |
| Session start (first prompt) | hook | PASS |
| Context per task | hook | PASS |
| Compaction | hook | PARTLY: the session carried on and kept its mark; the compaction reading itself was not isolated (unit tests only) |
| Artifact written (`write`, `edit`) | hook | PASS for `write`; `edit` unit tests only; `patch` and code-mode writes NOT VERIFIED and not captured |
| End-of-task ask, as a reminder on the next prompt | hook (`experimental.idle`) | PASS |
| Approval in chat | none | not offered |
| Session close | none | a deleted session is closed (PASS); quitting is not signalled |
| Checkpoint, command | tool | MCP tools listed to the model (PASS) |

`brain hosts` shows OpenCode at level B (context arrives by itself) with "no session tracking" said in
packs.

## Checks

Before the review, `agentrun` run `20261129-002924-e48d42`: `pnpm build`, `typecheck`, `lint`,
`format:check`, `check-secrets`, `test` (53 files; 966 passed, 2 skipped by design) and
`node scripts/gate.mjs --all`: exit 0.

An earlier full run failed twice under load (exit 1): the installed-plugin test got no context pack because
the two-second prompt budget ran out, and an existing slow-store contract test took 7067 ms against a
7000 ms bound. The first test now offers the prompt again, as a next prompt would; the second is unchanged
and passed on the next run.

## Live check

`node scripts/opencode-live-check.mjs --opencode <resources>/opencode-cli.exe --root <new folder> --keep`,
OpenCode 2.3.2, throwaway HOME, APPDATA and XDG folders (confirmed with `debug paths` before anything was
loaded), an environment built from nothing, a dead proxy, a scripted model on 127.0.0.1: **25 PASS, 0 FAIL**.
The last run was made before one import line was moved in `learning-ops.ts`. No paid call. The real OpenCode folders, the running app and the real store were not used. Only the server
the script started was stopped.

Seen there and settling the design note's open points: `context()` keeps the shell's `metadata.exit`; the
prompt stamp survives in the context; a session entry put during the idle hook reaches the next prompt (as
a `<system-update>` message) without continuing the agent; `instructions.entry.remove` works; the host
package exports `Skill`; dialog answers arrive in `metadata.answers`. The prompt was admitted in 0.6 to
1.2 s.

The first two runs failed 4 checks each because the script read the wrong model request (OpenCode's title
request) and looked only at system messages. The script was corrected; the plugin was not changed for it.

## The owner's real store was upgraded by this work

Claude Code runs `plugin/server/brain.mjs` from this working tree, so building the uncommitted bundle put
schema 15 into use at once: the owner's real store was upgraded to schema 15, leaving a backup
`brain.db.v14-*.bak` beside it. This was reported by the independent review; it was not re-checked here,
because the real store is not to be touched. Dropping the change does not undo it: a schema 14 bundle
refuses a schema 15 store, and going back to the backup loses what was written since. The checks and the live
check themselves used temporary stores only. Every later `pnpm build` in this tree goes live the same way.

## Independent review findings, fixed

The new behaviour tests below were run and failed before their fix (`agentrun` runs `20261129-004329-4332f7` and
`20261129-004350-a3b547`; `tests/executables.test.ts` could not load, its module not yet existing). Control
cases pass before and after.

| Finding | Fix | Test |
| --- | --- | --- |
| A `git.exe` planted in a project root was run by a hook | `src/config/executables.ts`: full paths from `PATH`; `NoDefaultCurrentDirectoryInExePath` set at startup | `tests/planted-program.test.ts` (function and built bundle), `tests/executables.test.ts` |
| Doctor missed a stale installed copy | compares `brain.mjs` hashes and the recorded schema with the store's; says to install again | `tests/install/opencode.test.ts` "brain doctor on a stale OpenCode copy" |
| "Hooks never migrate" was false | documents corrected; behaviour unchanged | read of `brain-service.ts` |
| An OpenCode record could be promoted to `stated`; pilot "in their words" | record's host and a record audit mark gate it; pilot line omitted; outcome refused | `tests/opencode-review.test.ts` |
| One unfinished call stalled capture | skipped once a later user message follows | translate test "skips a call that never finished ..." |
| A first failed turn was lost | earliest stamped message unless a fork | "where a span starts without a stored mark" |
| Artifacts recorded as Claude Code's | host recorded; Claude's plans folder not used for others | "a document written by an OpenCode session" |
| `NODE_OPTIONS` / `NODE_PATH` passed on | removed (hooks), emptied (MCP) | plugin tests |
| Reminder stayed an extra turn | counted at the turn end; shown to fail with the old counting | plugin test "drops the reminder after one turn ..." |
| Failed restore named no folder | install and uninstall errors name what is left | "a half-finished install or uninstall names what is left" |

The platform fact behind the first fix, probed with a planted copy of Node named `git.exe` (libuv 1.52.1):
with nothing set it ran; with the variable only in the child's `env` it ran; with it in the starting process's
own environment the real git ran, whether or not the child's `env` held it. Claude Code's shell already sets
the variable, so the tests remove it first.

After these fixes: full checks `agentrun` run `20261129-005051-5132d6`, exit 0 (56 test files; 988 passed,
2 skipped), and the live check again, 25 PASS, 0 FAIL (`D:\pb-oc-live-review`, kept). The live check does not
exercise a fork, an unfinished call, the pilot or doctor.

A re-check then found two faults in that program lookup, each shown by a failing test first (`agentrun`
run `20261129-010151-fe9528`): a folder inside the root named `..something` counted as outside it, so a
planted program there was taken; and the CLI's runner refused everything under the folder it runs in, so off
Windows a `claude` under the home's `.local/bin` was "not found". The lookup now treats only `..` as leading
out, and for the runner excludes the files lying directly in its folder, not those in folders under it. Both
program test files are in the commit gate's safety list. Off Windows this is NOT VERIFIED on a real system.

## NOT VERIFIED

- The desktop app with this folder (same binary; not touched), and `brain install --host opencode` against
  the real home (not run). The owner's one real task, design note section 8, is still to do.
- Reinstall while OpenCode has the plugin loaded (Windows may hold the folder).
- Automatic compaction, an interrupted turn, forks and slash commands on the real host (unit tests only
  where the design says how to treat them).
- The live check's own removal of its throwaway folder: every run here used `--keep`.
- Linux and macOS.

## Differences from the design note, and limits

- An observed record is also made at the end of each task, not only at compaction: with no session close
  signal, short sessions would otherwise leave no record.
- A proposal from OpenCode called `stated` is stored as `observed` (the note covered capture only).
- `brain doctor` checks the install record, hashes, changed or unknown files, the recorded Node, whether the
  installed `brain.mjs` is the one running, and whether its recorded schema can read the store. It does not
  run the installed copy, start the MCP server or check the OpenCode version.
- On a slow or loaded machine the brain may miss the two-second prompt budget: that prompt gets no pack.
- A proposal made while answering the reminder counts as saved for the task of that same turn.
- Migration v15: hooks do migrate an older store (session registration, touch and close, document tracking,
  context packs and status). Only observation, the end-of-task ask, the memory-file refresh from a hook and
  the pilot measurement wait for a current store. An earlier version of this file said the opposite.
  Restart open sessions after updating.
- The OpenCode skill text is not yet in `tests/fixtures/plugin-prose-reviewed.json`; it needs the owner's
  reading.
