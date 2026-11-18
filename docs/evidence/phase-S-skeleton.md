# Phase S — walking skeleton: acceptance evidence

Date: 2026-11-18. Branch `phase/P0-discovery`, nothing committed yet.

## What exists

| Slice | Delivered |
| --- | --- |
| S.1 Scaffold | `package.json` (exact versions, Node 24.22.1), `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`, Prettier, `scripts/build.mjs`, `scripts/check-secrets.mjs`, `docs/dependencies.md` |
| S.2 Config | `src/config/store-path.ts`, `src/config/limits.ts` |
| S.3 Service seam | `src/service/brain-service.ts`, `src/domain/pack.ts`, `src/retrieval/tokens.ts` |
| S.4 MCP server | `src/mcp/server.ts`: tools `get_context`, `brain_status` |
| S.5 CLI | `src/cli/main.ts`, `src/index.ts`: `status`, `context`, `hosts`, `install`, `uninstall`, `mcp`, `hook` |
| S.6 Plugin shell | `.claude-plugin/marketplace.json`, `plugin/` (manifest, `.mcp.json`, `hooks/hooks.json`, two commands, one skill, bundled `server/brain.mjs`), `src/plugins/claude-code/hooks.ts`, `src/plugins/contract/host-adapter.ts` |
| S.6b Host installer | `src/install/hosts.ts` (11 hosts), `src/install/write-config.ts` |

## Checks run

| Check | Command | Result |
| --- | --- | --- |
| Types | `pnpm typecheck` | Pass |
| Lint (strict type-checked) | `pnpm lint` | Pass |
| Tests | `pnpm test` | 69 passed in 9 files (50 in 8 before the review fixes) |
| Formatting | `pnpm format:check` | Pass |
| Secret scan | `pnpm check-secrets` | 51 files clean |
| Bundle freshness | `tests/bundle.test.ts` | Committed bundle equals a fresh build |
| MCP over real stdio | `tests/mcp-stdio.test.ts` | Tool list, both tools, CLI/MCP equality, kill switch |
| Manifests | `claude plugin validate .` and `./plugin` | Both pass (advisory only: no icon, no README) |

## Live check (S.7)

One headless Claude Code 2.1.317 session started with `claude --plugin-dir ./plugin` in this folder:

- The model called `brain_status` on the plugin's MCP server and got the store path
  `D:\APPDEV\Agents\pwm-system\.project-brain`.
- The session's context contained the SessionStart block: "The Project Brain memory layer is connected
  (version 0.1.0). It holds no knowledge yet."

## Not yet shown

- UserPromptSubmit injection in a live session. By design the hook prints nothing while the pack is empty,
  so this can only be seen live once Phase 1 stores knowledge. It is covered by unit tests with a filled pack.
- The desktop app's Code tab (only the CLI was exercised).
- Any host other than Claude Code. The installer was run in preview mode for Codex, Antigravity, Claude
  Desktop and Hermes and wrote nothing; no other host's real config has been changed.
- The `.project-brain` folder does not exist yet: the skeleton stores nothing, so nothing creates it.

## Deviations from the plan

- `hooks.json` registers SessionStart and UserPromptSubmit only. SessionEnd is left out until Phase 2: it has
  nothing to do yet and shares a 1.5 second budget with the VISION hook.
- Plugin commands are `status` and `context`. `search` and `expand` wait for the tools they need (Phase 1.3).
- The installer prints the instructions snippet and its target file; it does not write instruction files.

## Independent review

A separate Code Reviewer agent read the skeleton after the checks above were green. It reported four defects
to fix before use and seven worth fixing. All were addressed and are pinned by `tests/review-fixes.test.ts`
and the rewritten `src/install/write-config.test.ts`.

| Finding | Fix |
| --- | --- |
| The hook process never exited when the host kept stdin open (reproduced by the reviewer) | `src/index.ts` releases and destroys stdin after reading; a test spawns the bundle with stdin held open and requires a clean exit |
| A value option with no value was silently dropped, so `install --yes --config` could reach a real config | Option parsing is strict: a missing or empty value, an unknown option, or a value on a switch stops with exit 2 |
| An inline value containing `=` was cut short | Split on the first `=` only |
| Uninstall restored the original only when it could recompute the same entry, and deleted the backup regardless | Install writes a receipt (hash of what it wrote). Uninstall restores the original byte for byte when the file is untouched, deletes a file the install created, and otherwise removes only our entry and keeps the backup |
| A stale backup was never refreshed | The backup is rewritten whenever the file being installed into does not already have our entry |
| Rewrites dropped file mode, replaced symlinks, and could leave a temp file | Writes go to the symlink target, copy the mode, and remove the temp file on failure |
| The dev-store fallback matched on package name alone, so a marketplace clone would have used it | It now also requires the source entry point and refuses any path under a host's plugin folders |
| Relative or `~` store paths resolved against each session folder | Environment and config values must be absolute; a byte-order mark in the config file is tolerated |
| The store location was dropped for hosts the installer does not edit | Those hosts get an explicit line telling the user to set it |
| A task containing `--` was mangled | Text after a bare `--` is taken literally |
| Stored text could close the data block early | Stored text is put on one line and label look-alikes are defused |

Not changed, by decision: the rewritten JSON keeps every setting's value but not its exact formatting (the
message now says so); MCP tool results stay plain JSON, since a tool result is already data to the model.

Final state: type check, strict lint, formatting and secret scan pass; 69 tests pass in 9 files.
