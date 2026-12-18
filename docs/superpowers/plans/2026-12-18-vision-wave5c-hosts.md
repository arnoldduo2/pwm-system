# Vision Wave 5c: Hosts — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Do not build until the owner has answered the questions at the end.** The plan is written for the recommended answers.

**Goal:** Codex and Antigravity get hooks of their own, stated at the level a live check shows. The desktop chat and
Hermes are checked, not rebuilt. The public-answer cache, identity pass-through and oc8 are not built in this wave.

**Architecture:** One adapter per host over the existing contract (`src/plugins/contract/host-adapter.ts`), the same
`brain.mjs hook <name>` entry the Claude Code plugin uses, and installers that print or show a plan. No new table, no
migration (store stays 20), no new dependency, no network listener.

**Tech Stack:** TypeScript 6, Node 24, Vitest 5.

**Spec:** `docs/superpowers/specs/2026-11-30-original-vision-completion-design.md` (wave 5, owner decision 4: "all
hosts, including Hermes and oc8"), `Implementation plan.md` slices 6.3 to 6.7, `Tab 1.md` section 4 (Hermes: "a
pre-task tool the orchestrator calls").

## What each item really needs

All seven are in the original (`Implementation plan.md` phase 6); none is outside the vision. They differ in whether
they are worth doing now. Facts below come from read-only looks at this machine's host config files (no secrets file
opened) and the code; the live behaviour of every host is **unverified**.

| Item | Original | Today | What it really needs | Verdict |
| --- | --- | --- | --- | --- |
| Codex (6.5) | slice 6.5 | Level A: MCP by `codex mcp add`, no adapter. But `~/.codex/config.toml` holds trust entries for `project-brain@project-brain` hooks (session start and end, prompt, pre and post tool, pre-compact) and `~/.codex/plugins/cache/project-brain/` holds a copy of our Claude plugin: Codex seems to have imported it | Own adapter and host id; a hooks snippet the owner pastes; a check of what already runs. The copy's `.mcp.json` sets `PROJECT_BRAIN_HOST=claude-code` and `PROJECT_BRAIN_CHAT_APPROVAL=claude-code-hook`, so in Codex it may call itself Claude Code and register the chat approval tools with no hook that prompts first (policy 3.7) | Do first. It is also a safety question |
| Antigravity (6.5) | slice 6.5 | Level A: plugin with skill and MCP; agent must call `register_session` and `get_context` itself. `~/.gemini/config/hooks.json` shows it has hook events (SessionStart, PreInvocation, PostInvocation, Stop, PreToolUse on `run_command`, PostToolUse); another tool's gate already uses it | Adapter; hooks delivered by the plugin if `agy` supports that, else a printed snippet. Never rewrite its shared `hooks.json`. Payload shapes are not live-verified (the installer says so) | Do second |
| Desktop cross-session (6.6) | slice 6.6 | Claude Code (CLI and Code tab) already registers sessions and shows other sessions. Desktop chat is MCP-only. `session-ops.ts` adopts sessions only from hook hosts | A check, and probably an instruction line: does an MCP-only host's `register_session` appear in `brain sessions`? | A test and a live check, small |
| Hermes (6.5) | slice 6.5, `Tab 1.md` | Level A. The installer says `~/.hermes/config.yaml`; that file is not on this machine. Hermes data is in `%LOCALAPPDATA%\hermes` (an empty `hooks` folder, `skills`, `SOUL.md`) | The MCP tool is the pre-task call the original asks for, so no adapter. Fix the config path in the printed steps once the owner says where Hermes reads it | Documentation and a live check only |
| oc8 (6.7) | slice 6.7 | Not started. Found at `D:\APPDEV\Agents\bi\engine\oc8-src`. oc8 dials MCP servers itself over the network, through its own guards; the brain's server is stdio | An HTTP transport (a listener, with authentication), a store that is not this one (its users are a business's, not the owner), the approval and audit mapping, an external-model disclosure (policy 7). A security surface larger than all the rest together | Cut from 5c; own plan |
| Public-answer cache (6.3) | slice 6.3 | None | Nothing is public: every answer comes from a local store in about 100 ms, and its content is private project knowledge. A cache adds staleness and a place a private answer could leak, and saves nothing measurable. The idea came from a business assistant calling paid APIs | Cut, with a reason |
| Identity pass-through (6.4) | slice 6.4 | None; the store has one owner | A person to pass: only oc8 has one | Cut with oc8 |

## Scope

**In:** Codex adapter, installer plan and doctor check; Antigravity adapter and hooks; MCP-only session check; Hermes
steps; recorded live-check procedure; honest levels.

**Out:** the cache, identity, oc8 (a one-page requirements note only if question 1 asks); running anything in a host;
any change to ranking, the router, the pack or `check_action` answers (recall is parked, the router only records
lanes, both unchanged); writing any host's config file without the owner's yes.

## Global constraints

- Worktree `D:\APPDEV\Agents\pwm-system-wave5c`, branch `wave5c/hosts`, from the tip of `phase/P0-discovery`. Never
  build in the main checkout (it goes live at once and can migrate the real store). Never push.
- Nothing from this branch touches `C:\Users\user\.project-brain`. Tests use temp stores and a temp home; anything
  run by hand sets `PROJECT_BRAIN_HOME`, `USERPROFILE`, `HOME`, `XDG_CONFIG_HOME` and `LOCALAPPDATA` to a fresh temp
  folder. Tests never read `~/.codex`, `~/.gemini` or Hermes's folder.
- The repo is public. Fixtures are made up. A captured host payload is reduced to its key names and made-up values
  before it is committed; no real project name, path, prompt or note enters a fixture, a doc or an evidence file.
  Nothing is sent to another service: no host check uses a network call of ours, and no pack text goes to a host
  outside the owner's own session (policy 7 already says a cloud host's model sees the pack).
- Every build, typecheck, lint and test runs through `C:/Users/user/.agentrun/agentrun run -- <command>`.
- Each task: one implementer, then `Code Reviewer` on that task's diff; findings fixed before the next.
- Existing eval, benchmark and route baselines do not change. If one fails, stop and report.
- Host docs change; look them up at build time (Context7 or the host's docs), do not trust this plan's event names.

## Safety: what stops a new hook running unasked

A hook runs code in another tool, so the plan relies on four things, each with a test or a live step:

1. **The owner installs it.** Installers print the exact change and write nothing without a yes (policy 10). For
   Codex the plan is print-only: a snippet for `~/.codex/hooks.json` and the `codex mcp add` line. We never write
   `config.toml` or a hook trust entry. Antigravity's shared `hooks.json` is never rewritten.
2. **The host asks first.** Codex records a trusted hash per hook (seen in `config.toml`); the live check must
   show a new or changed hook is refused until the owner trusts it. If it is not, the installer stays print-only
   and the plan stops there for that host.
3. **A hook can only print or ask.** It runs one fixed command: the recorded Node and an installed `brain.mjs` by
   absolute path, no shell, nothing resolved from the project folder (policy 8g, the 2026-12 `git.exe` constraint).
   It adds context text and, for the command check, an ask. It never runs or approves anything. Until a live check
   shows a host's decision format, the command check there only adds context and never blocks.
4. **Memory never grants permission.** A host's own prompts stay; in `auto` and `bypassPermissions` the check never
   asks (owner, 2026-12-07). The kill switch (`PROJECT_BRAIN_DISABLED=1`) stops every hook.

Also: the doctor warns when the installed `brain.mjs` differs from the running one, as for OpenCode.

---

### Task 0: Worktree and baseline

- [ ] Create the worktree; `pnpm install --frozen-lockfile`; `core.hooksPath` is `scripts/hooks`.
- [ ] Typecheck, lint, test as separate agentrun runs; record run ids. Commit this plan.

### Task 1: Host payload fixtures (no behaviour change)

**Files:** Create `tests/fixtures/hosts/` (`codex-*.json`, `antigravity-*.json`, `README.md` saying what is made up
and where the shape came from). Test: `tests/host-fixtures.test.ts`. Modify `src/plugins/contract/hook-input.ts` only
if a shape differs.

- Shapes come from the hosts' current docs and, if the owner agrees (question 5), one throwaway capture, reduced as
  above. Record which fields a payload has that say which host sent it.
- [ ] Failing test: each fixture parses to the same internal input; an unknown field is ignored; a missing `cwd` gives
  null, not a throw. Verify: the test, and `README.md` lists what is documented against what was observed.

### Task 2: Codex adapter and its own id

**Files:** Create `src/plugins/codex/adapter.ts`. Modify `src/install/hosts.ts`, `src/mcp/server.ts` (host list),
`src/cli/main.ts` (hook host argument). Test: extend `tests/contract.test.ts`.

- Host id `codex`, events from Task 1; the advertisement says `hook` only where a fixture and the docs agree.
  `today` stays `A` until Task 9.
- A `--host` argument on `brain hook <name>` lets one `brain.mjs` serve several hosts. `PROJECT_BRAIN_HOST` stays for
  the MCP server.
- [ ] Failing tests through `tests/contract/harness.ts`: the same task gives the same pack as on Claude Code; a
  missing event is reported by `missingCapabilities`; the kill switch; a locked store prints nothing and exits 0.
- [ ] Commit `feat: a Codex adapter, not yet advertised`.

### Task 3: Codex install plan (print-only) and doctor

**Files:** Modify `src/install/hosts.ts`, `src/install/doctor.ts`. Test: `src/install/doctor.test.ts`, a new
`tests/install/codex-plan.test.ts`.

- `brain install --host codex` prints the hooks snippet (fixed Node and `brain.mjs` paths, `--host codex`) and the
  `codex mcp add` line with `PROJECT_BRAIN_HOST=codex`. It writes nothing.
- `brain doctor` reads (never writes) the Codex plugin cache and hook list in a given home and says: an imported copy
  of the Claude plugin exists; its host would be named `claude-code`; the chat approval tools would be registered.
  It does not read `auth.json`.
- [ ] Failing tests on a temp home: nothing is written (directory listing and file hashes before and after); the
  snippet is valid JSON and merges without changing another entry; the doctor finds a planted copy and is silent when
  none exists.
- [ ] Commit `feat: say what Codex already runs`.

### Task 4: Antigravity hooks

**Files:** Create `src/plugins/antigravity/adapter.ts`. Modify `src/install/antigravity.ts`,
`plugin/antigravity/plugin.json`. Test: `tests/contract.test.ts`, `src/install/*.test.ts`.

- First find out, from the docs and the installed `agy`, whether a plugin can carry hooks. If it can, they travel in
  the plugin we already install (staged, `agy plugin install`, our `install.json`). If not, print a snippet for the
  owner and write nothing. Do not edit `~/.gemini/config/hooks.json` either way (another tool's entry lives there).
- Events to use: SessionStart, PreInvocation (task start, if its payload carries the prompt), PreToolUse on
  `run_command` (command check). Everything else stays on the agent calling tools.
- The `GEMINI.md` block changes only between its markers, after a backup (owner, 2026-12-04): done at the live step,
  not in tests.
- [ ] Failing tests: staged plugin holds the hooks and the files we list; uninstall removes only our files; a
  foreign file in the plugin folder stops both; the snippet merges without touching another entry.
- [ ] Commit `feat: Antigravity hooks, not yet advertised`.

### Task 5: MCP-only hosts and cross-session awareness

**Files:** Modify `src/service/session-ops.ts` only if the test fails. Test: `tests/mcp-only-sessions.test.ts`.

- Question to the code: with `PROJECT_BRAIN_HOST` set to `claude-desktop` or `hermes`, does `register_session` make
  the session appear in `brain sessions` and `list_sessions`, and are its findings on the notice board?
- [ ] Failing test through the MCP server in process. If it already passes, the task is the test and one added line
  in the instructions snippet for MCP-only hosts. If not, the smallest change that adopts a session registered by
  an explicit tool call, never by an environment variable alone (the claim is unauthenticated, policy 3.6).

### Task 6: Hermes steps

**Files:** Modify `src/install/hosts.ts` (Hermes `manualSteps` and notes). Test: extend the hosts test.

- Replace the `~/.hermes/config.yaml` line with the path the owner confirms (question 3); keep "YAML is not edited".
  No adapter, no hook: Hermes calls `get_context` as its pre-task tool.
- [ ] Failing test on the printed steps. Commit `docs: where Hermes reads its MCP list`.

### Task 7: Honest levels

**Files:** Modify `src/install/hosts.ts`, `src/plugins/contract/host-adapter.ts` only if needed. Test: the hosts test.

- A host's `today` level is set from a recorded live check (Task 9 and the evidence note), in its own commit, never
  in the same commit as the adapter. A test fails if a host's advertisement says `hook` for an event with no fixture
  and no recorded check.
- [ ] Failing test; commit `test: a hook is advertised only with a fixture`.

### Task 8: Policy and evidence

- [ ] `docs/operating-policy.md` section 8l (hosts, wave 5c): per host what runs, what is print-only, what stays
  missing; the four safety points above; that no cache or identity exists and why.
- [ ] `docs/evidence/vision-wave5c.md`: results, run ids, what was not verified. No host session ran in tests.
- [ ] Build, typecheck, lint, test; mutation run of the gate; `Code Reviewer` over the branch. Existing figures unchanged.

### Task 9: Live checks, then levels (owner's session, after the merge go)

No test can start Codex or Antigravity. The check, for each host:

1. In a shell, set `PROJECT_BRAIN_HOME` to an empty temp folder and `PROJECT_BRAIN_DISABLED` unset; make a throwaway
   project folder with one made-up decision. Start the host from that shell, so hooks and the MCP server inherit it.
   The real store is not named anywhere in the session.
2. Install the print-only snippet by hand. Expect the host to ask you to trust the hook (Codex). Record whether it did.
   If it ran silently, stop and report: that host stays print-only and the safety point 2 is not met.
3. Send a prompt that matches the made-up decision. Run `brain trace show` and `brain sessions` against the temp
   store: expect one session whose host is the right one, a retrieval event, and (after a shell command) a tool event.
4. Run a command the made-up store holds a rule for. Record exactly what the host did (nothing, context, ask).
5. Set `PROJECT_BRAIN_DISABLED=1` and repeat step 3: expect nothing recorded.
6. Write the outcome per event (delivered, not delivered, unknown) in the evidence note, without paths or prompts.
   Only then a separate commit raises `today` to what was seen. Hermes and the desktop chat: steps 1, 3 and a
   `register_session` call only; no hooks.

- [ ] A host that fails a step keeps its old level and the note says which step.

## Owner questions

**1. What is in 5c?**

| Option | Meaning |
| --- | --- |
| A (recommended) | Codex, Antigravity, the MCP-only check and Hermes steps. The cache, identity and oc8 are cut: nothing public to cache, no second person to identify, and oc8 needs its own plan |
| B | A, plus a one-page oc8 requirements note (transport, separate store, approval and audit mapping) and no code |
| C | Everything in the original, oc8 included. Needs an HTTP listener and a decision on whose store it serves; not recommended before recall is taken up |

**2. Codex has seemingly imported our Claude plugin.** Is that on purpose?

| Option | Meaning |
| --- | --- |
| A (recommended) | Task 3 reports it; you decide from the report whether to remove the imported copy in Codex. Our own adapter and host id then replace it |
| B | You remove the imported copy before anything is built |
| C | Leave it and accept that Codex may call itself Claude Code |

**3. Where does Hermes read its MCP servers?** `~/.hermes/config.yaml` is not on this machine; its data is in
`%LOCALAPPDATA%\hermes`. A (recommended): you tell me the path or run `hermes mcp --help` and paste the line. B: keep
the current wording and mark it unverified.

**4. Command check on Codex and Antigravity.**

| Option | Meaning |
| --- | --- |
| A (recommended) | Context only until Task 9 shows each host's decision format; then ask on Tier 2 as on Claude Code |
| B | Ask from the start, on the documented format |
| C | No command check there; the agent calls `check_action` as today |

**5. Live checks.** A (recommended): I write the checklist (Task 9) and you run it with a throwaway store and
project; one reduced payload capture per host feeds Task 1. B: no capture, fixtures from docs only, levels stay A
until you have run the checks.

**6. oc8, for later.** Confirm `D:\APPDEV\Agents\bi\engine\oc8-src` is the project, and that its memory must be a
separate store from this one. A (recommended): yes to both. B: it may read the owner's store read-only (not
recommended: it would hold the owner's private notes next to business users).

## Owner answers (2026-12-18)

1. Scope: hosts only (Codex, Antigravity hooks, MCP-only session check, Hermes steps). Public cache, identity pass-through and oc8 are cut.
2. Imported Codex plugin: the doctor reports it; the owner decides whether to remove it.
3. Hermes config path: not answered yet; write the steps with the path as an open item for the owner.
4. Codex and Antigravity hooks add context only until a live check shows each host's decision format.
5. Live checks: the owner runs the checklist (Task 9 is the owner's, not the builder's).
6. oc8: not in this wave.
