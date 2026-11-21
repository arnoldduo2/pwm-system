# Phase 4 plan — plugin contract, setup and real install

Date: 2026-11-21. Status: **approved by the owner on 2026-11-21, to be built now.**

Follows the roadmap's Phase 4 ("Plugin contract and reference integration") and the owner decisions below.

## Goal

Project Brain stops being something loaded from this folder for the build, and becomes something installed
and used for real. A setup command creates the real store wherever the owner chooses; Claude Code installs
the plugin from a local marketplace; every other host gets a tested MCP-only connection that says plainly
that it is reduced. The phase ends with a dry run from an empty store: two real sessions, no prior knowledge,
to see how the system behaves when it starts from nothing.

## Owner decisions (2026-11-21)

| Topic | Decision |
| --- | --- |
| Store location | Setup offers `%USERPROFILE%\.project-brain` as the default and accepts any other folder the owner types |
| Existing dev store | The real store starts **fresh and empty**. The dev store (18 entries, 6 projects, 7 tracked plans, 2 session records) is backed up and kept for comparison only, never loaded. The acceptance run starts from a fresh dry run with no prior knowledge |
| Claude Code install | Local marketplace: this folder is registered as a plugin marketplace on this PC and the plugin is installed from it. Nothing leaves the PC |
| Scope | Claude Code is finished as the reference host. Other hosts get a tested MCP-only install marked reduced capability; their hooks come later in host waves |

## Already in place from earlier phases

Most of the roadmap's Stage 4.1 tool list exists: the read tools, the session and learning write tools, the
approval operations and their CLI equivalents, the plugin, its hooks and the host registry with dry-run
installs. Phase 4 adds what is missing around them, not a second copy.

## What the owner will be able to do when it is done

- Run `brain setup`, accept or change the store folder, and have Project Brain work in every session on this
  PC without the `--plugin-dir` flag.
- Run `brain doctor` and see in one screen where the store is, whether it is healthy, which hosts are
  connected and at what level, and what to do about anything wrong.
- Connect another host with `brain install --host <name>`, see the exact change first, and be told what that
  host can and cannot do.
- Run `brain benchmark` against the benchmark fixtures and read the result.
- Remove it again: uninstall from a host restores that host's config; the store is never deleted by uninstall.

## Rules that do not change

- Nothing is written outside this repo unless the owner has seen the exact change and said yes. Setup,
  install and the shim are the only things in this phase that write outside it.
- Never write Project Brain data under `D:\APPDEV\vault` or `D:\APPDEV\vaults`. Setup refuses those folders.
- Context reaches the model only as labelled data inside the pack cap, never as instructions.
- MCP and CLI are thin: every rule lives in the service layer.

## Stages and slices

### 4.1 Lifecycle contract

| Slice | Work | Done when |
| --- | --- | --- |
| 4.1.1 Contract | Extend `src/plugins/contract/host-adapter.ts` with the lifecycle events (session start, task start, context refresh, checkpoint, session close, commands) and a capability advertisement each adapter declares | Types and a short contract doc in the file header |
| 4.1.2 Contract tests | A table-driven harness any adapter runs: events in order, events missing, events repeated, bad input, slow store. A missing capability must produce the reduced-capability notice, never a silent gap | Claude Code adapter passes in full; an MCP-only adapter passes the fallback part |
| 4.1.3 `register_session` | MCP tool for hosts with no session-start hook, so MCP-only sessions appear in the session ledger and get session awareness. Same validation and caps as the hook path | Test: an MCP-only session registers, checkpoints, and is seen by a second session |
| 4.1.4 No bypass | A test that walks every registered MCP tool and every CLI command and proves each goes through the service and its validation (no direct store access in transport code) | Fails if a transport file imports storage directly |

### 4.2 CLI equivalents and diagnostics

| Slice | Work | Done when |
| --- | --- | --- |
| 4.2.1 `brain doctor` | Store path and where it came from, schema version, `integrity_check`, FTS integrity, backups present, kill switch, bundle version, each host's registration and level, the user config file. Read-only. Each problem comes with the command that fixes it | Tests on a healthy, a missing, a corrupt and a newer-schema store |
| 4.2.2 `brain benchmark` | Runs the benchmark fixtures against a temp store and prints the same report the test prints | Output matches the test's numbers |
| 4.2.3 Equivalence | The MCP and CLI equivalence test is extended from `get_context` to every read operation | One table-driven test |

### 4.3 Setup

| Slice | Work | Done when |
| --- | --- | --- |
| 4.3.1 `brain setup` | Interactive at a terminal: offers `%USERPROFILE%\.project-brain`, accepts any absolute path, refuses relative paths, the vault folders, a folder inside a host's plugin cache, and an existing non-empty folder that is not a Project Brain store. Creates the store empty, writes `~/.config/project-brain/config.json`, shows both before writing. Non-interactive form: `brain setup --store <path> --yes` | Tests against temp homes: each refusal, idempotent rerun, existing store reused, config written once |
| 4.3.2 Dev store backup | Setup offers to make a dated backup of the dev store (`brain backup`), kept beside it in this repo for comparison. It is not copied into or loaded by the real store | Backup opens, and the real store holds zero entries afterwards |
| 4.3.3 `brain` command | Setup offers to put a `brain` command on PATH (a small shim calling the installed bundle), after showing where it goes | `brain doctor` works from any folder |
| 4.3.4 Not set up | When the plugin runs with no store configured, session start shows one short labelled line ("Project Brain is not set up: run brain setup") and the tools return the same notice. No guessing a location | Hook and MCP tests with an empty home |

### 4.4 Claude Code, the reference host

| Slice | Work | Done when |
| --- | --- | --- |
| 4.4.1 Local marketplace | `brain install --host claude-code` shows and, on yes, runs `claude plugin marketplace add <this repo>` and `claude plugin install project-brain@<marketplace>`. Uninstall reverses both | Dry-run test prints the exact commands; live install checked once |
| 4.4.2 Installed copy | The installed plugin runs from the host's plugin cache and finds the store only through the user config, never the dev fallback | Test with a fake plugin-cache path; live check |
| 4.4.3 Commands | `/project-brain:status`, `search` and `review` work from the installed plugin (owner decision Q7: `search` added, no `expand`) | Live check |
| 4.4.4 Labelled and capped | The installed plugin's injected context is labelled data and within the 1,500-token cap | Live check plus existing tests |

### 4.5 Other hosts, MCP only

| Slice | Work | Done when |
| --- | --- | --- |
| 4.5.1 Reduced notice | A pack served to a host without hooks carries `capability: "reduced"` and a one-line notice of what that host misses (no automatic context, no automatic artifact capture) | Test per level |
| 4.5.2 Snippet | The instructions snippet each host gets tells the agent to call `register_session` and `get_context` at the start of a task | Snapshot test |
| 4.5.3 Host installs | Every host in the registry: install and uninstall tested against temp copies of its config format; `brain hosts` shows level A or B. No real config of another host is edited in this phase | Existing installer tests extended |

### 4.6 Acceptance: the fresh dry run

Run after setup, on the real store, empty.

1. Setup creates the store at the chosen folder; `brain doctor` is clean; the dev store backup exists.
2. The plugin is installed from the local marketplace; a new Claude Code session (no `--plugin-dir`) shows
   the labelled block, with a novel class and nothing known, because the store is empty.
3. Session 1, in a registered project, works on a small task, saves a checkpoint and proposes a fact.
4. The owner approves it at the terminal.
5. Session 2 on the same project receives the approved fact in its pack and sees session 1 in its session
   delta, without reading any journal.
6. The two checks still owed from Phase 3, with the owner at the keyboard: approving a proposal through
   Claude Code's own prompt in an interactive session, and a reviewer grant picked up by a reviewer server.
7. Uninstall from Claude Code, then reinstall: the store and its contents are untouched.

Headless sessions use `--model haiku` to keep cost down (the Phase 3 check cost $0.69 for six). Steps 4 and
6 need the owner. Results go to `docs/evidence/phase-4-install.md`.

## Delivery

Same as Phase 3: a Software Architect check of 4.1 and 4.3 before building; engineers per stage; Senior
SecOps (setup paths, install commands, shim, not-set-up behaviour) and Code Reviewer independently; Evidence
Collector for the live run. Nothing is committed until the owner says so.

## Risks and flags

- This is the first phase that writes outside the repo: the store folder, the user config file, the `brain`
  shim and Claude Code's plugin settings. Each is shown and confirmed, and uninstall reverses all but the
  store.
- After setup, sessions in this repo also use the real store, because the user config outranks the dev
  fallback. Tests are unaffected; they always use temp stores.
- Whether a plugin installed from a local marketplace updates itself when this checkout changes is to be
  checked live, not assumed. If it does not, `brain install --host claude-code` will also offer an update.
