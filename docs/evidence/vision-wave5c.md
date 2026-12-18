# Vision wave 5c: hosts

Built 2026-12-18 on branch `wave5c/hosts`. Plan: `docs/superpowers/plans/2026-12-18-vision-wave5c-hosts.md`.
Not merged, not pushed, not live. No migration (store stays 20), no new dependency, no network listener.
No host session was run: every hook shape below comes from the host's documentation and a made-up fixture.

## What was built

| Task | Commit | Result |
| --- | --- | --- |
| 1 Fixtures | `19f04e1` | Made-up Codex and Antigravity hook payloads (key names only) and their parsers |
| 2 Codex adapter | `0a9be0d` | `brain hook <event> --host codex`: context only, not advertised |
| 3 Codex install and doctor | `a1ecd10` | Print-only `hooks.json` snippet; `brain doctor` reports the imported plugin copy and the hooks that already run |
| 4 Antigravity hooks | `ea4096d` | Adapter and a printed `hooks.json` (SessionStart, PreInvocation, PostToolUse on `run_command`); after review the installer installs none of it; not advertised |
| 5 MCP-only hosts | `0180d4b` | Test only: no code change was needed |
| 6 Hermes steps | `966c012` | Config path printed as an open item |
| 7 Honest levels | `9b3ad7f` | Test: a hook is advertised only with a fixture, and in the registry only with a recorded "delivered" |
| 8 Policy and evidence | this commit | Policy 8l and this note |

## Checks

All through agentrun. Baseline before any change: typecheck `20261218-104847-69f94a`, lint `20261218-104857-6db1d7`,
full suite `20261218-105222-86b15f` (132 files, 2483 passed, 3 expected failures, 3 skipped).

After Task 7: typecheck `20261218-112435-1fbbb2`, lint `20261218-112406-0194b8`, build `20261218-112243-3cdba8`,
full suite `20261218-112632-64c386` (138 files, 2557 passed, 3 expected failures, 3 skipped). After the review fixes:
typecheck `20261218-115733-9bbda3`, lint `20261218-115657-441735`, build `20261218-115743-b79ba9`, full suite
`20261218-115751-20cc24` (139 files, 2562 passed, 3 expected failures, 3 skipped). Each commit passed
the commit gate (secrets, bundle, benchmark, eval, safety). Gate mutations: all 9 caught (`a` to `i`), run
`20261218-112838-e6612e`. The eval, benchmark and route baselines were not changed.

## Differences from the plan

- After review (fixes after `9b3ad7f` and `64f5dc5`): the Antigravity installer is print-only for hooks (owner decision) and a rerun adds no `hooks.json`; the Codex install no longer echoes the owner's `hooks.json`; the Codex advertisement keeps the pre-tool check at "tool" and a "delivered" row cannot raise it (only "ask observed" can); no hook prints anything for empty text; Codex's folder is only the payload's `cwd` and Antigravity's only `workspacePaths[0]`; doctor counts trust headers in bounded chunks and says so.
- Antigravity: no pre-tool hook is wired. A PreToolUse reply must carry a `decision`, and the only way to add words
  is `allow` with a reason, which may remove the host's own prompt. Nothing is wired until a live check shows it.
- Neither host has a stop or session-end hook wired, and neither passes a transcript path (formats differ from
  Claude's).
- Each new adapter has its own advertisement; the registry (`advertisementOf`) still reports MCP-only for Codex and
  Antigravity and `today` stays A, so packs on those hosts still say "Reduced capability". Raising a level is the
  owner's live check, in its own commit.
- Antigravity's project folder is `workspacePaths[0]` only; neither `cwd` nor the hook process's folder is a
  fallback until the live check (hooks run in the plugin folder). Its PreInvocation injects only when `invocationNum` is 0.
- Antigravity's hook for PostToolUse prints nothing rather than `{}`.
- Codex's "ask" is folded into the context text as the reason; never allow, deny or ask (Codex rejects `ask`).
- The Hermes config path is printed as an open item with the command to find it (`hermes mcp --help`).
- Task 5 changed no agent-facing text: the instructions snippet already told the agent to register.
- `NO_OWNER_WORDS` was not changed: whether a Codex or Antigravity prompt proves owner words is unverified.

## Not verified

- Every payload field and reply format of both hosts (documented, not observed).
- Whether Codex asks to trust a hook, and what it does with an untrusted one.
- Which shell runs a hook command on Windows for each host, and whether the quoting in the printed commands starts.
- Whether an empty reply is accepted by Antigravity's PostToolUse and PreInvocation hooks.
- Whether Antigravity's `invocationNum` restarts each turn.
- Antigravity's `hooks.json`: the unit of `timeout` (seconds assumed), whether a plugin's hooks need a trust step, and
  the per-plugin key shape (a group named after the plugin, with `enabled`).
- Whether a plugin's `hooks.json` is picked up after `agy plugin install`, and without a trust step.
- Where Hermes reads its MCP servers from (open owner item).
- Cost of a hook through a spawned process (not measured).

## Known limit (not fixed)

The printed Codex hook commands start the `brain.mjs` you ran the installer from, by absolute path. Rebuilding that
file (or running the installer from a checkout) changes what Codex runs, and a copy placed in a fixed folder was not
made. The install output says so; the owner should run the installer from a stable copy of the bundle.

## Live check for the owner (Task 9)

Nothing here was run. Do it with a throwaway project and an empty temp store; do not name the real store.

1. In a shell set `PROJECT_BRAIN_HOME` (and `USERPROFILE`/`HOME`/`XDG_CONFIG_HOME` if you can) to an empty temp
   folder; leave `PROJECT_BRAIN_DISABLED` unset. Make a throwaway project folder with one made-up decision.
   Start the host from that shell so its hooks and MCP server inherit these.
2. Codex: run `brain install --host codex` and paste the printed `hooks.json` snippet by hand. Expect Codex to ask
   to trust the hooks; record whether it did. If a hook ran silently, stop: Codex stays print-only.
   Run `brain doctor` and note what it says about the imported plugin copy; decide whether to remove it.
3. Antigravity: `brain install --host antigravity --yes` prints the `hooks.json` text and installs none. Save it as
   `hooks.json` in the installed plugin folder by hand, then start a session in the throwaway folder. Record
   whether it asked for anything. Record whether the hook command started (quoting, shell) and which folder
   Antigravity put in `cwd` versus `workspacePaths`.
4. Send a prompt matching the made-up decision. Run `brain trace show` and `brain sessions` against the temp store:
   expect one session whose host is the right one, a retrieval, and after a shell command a tool event.
5. Run a command the made-up store holds a rule for. Record exactly what the host did: nothing, context, or ask.
   Also note whether the prompt of the second turn adds context again (Antigravity `invocationNum`).
6. Set `PROJECT_BRAIN_DISABLED=1` and repeat step 4: expect nothing recorded.
7. Hermes and Claude Desktop (chat): steps 1 and 4 plus one `register_session` call; no hooks. Hermes: find the
   config path with `hermes mcp --help` and record it here as the answer to the open item.
8. Fill the table (delivered, not delivered, or unknown), with no paths or prompts. A level is raised only by a
   separate commit that changes `today` to what was seen; `tests/host-levels.test.ts` then requires every hook
   event of that host to read "delivered" here.

| host | event | outcome |
| --- | --- | --- |
| codex | session-start | unknown |
| codex | task-start | unknown |
| codex | tool-check | unknown |
| codex | tool-result | unknown |
| antigravity | session-start | unknown |
| antigravity | task-start | unknown |
| antigravity | tool-result | unknown |

For `codex | tool-check` write `ask observed` only if an ask reached you; `delivered` means context only and does not
raise the advertisement.
