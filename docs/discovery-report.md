# Project Brain — Phase 0 discovery report

Date: 2026-11-18. Status: **approved by the owner on 2026-11-23** (stage 0.1 sign-off). Everything here was gathered read-only; nothing was
installed or changed outside this folder.

## 1. Machine and runtime

| Item | Finding |
| --- | --- |
| OS / shell | Windows 11 Pro; Git Bash available (agents use it), PowerShell 5.1 |
| Node | 24.22.1, npm 11.19.1, pnpm 10.6.5 |
| SQLite | Built-in `node:sqlite` works: SQLite 3.53.4 with FTS5 (tested in memory). The `sqlite3` CLI on PATH is an old 32-bit 3.44.3 and is not used |
| Other | Python 3.14.7, git 2.47.1 |
| Agent hosts on PATH | Claude Code 2.1.317, Codex CLI 0.170.0. `hermes` is not on PATH. `~/.gemini` and `~/.codex` exist |

**Selected runtime:** TypeScript on Node 24.22.1 with `node:sqlite`. No native modules.

## 2. This project

- `D:\APPDEV\Agents\pwm-system` held four design documents and no code. It is not a git repository and has no
  `AGENTS.md` or `CLAUDE.md`.
- Authority: `Project Brain - Revised Design.md` and `Project Brain - Phased Build Roadmap.md`, as amended by
  the approved plan in `docs/plans/2026-11-18-phase0-skeleton-phase1.md`.
- `Tab 1.md` line 7 is corrupted and needs the owner to restore the sentence.

## 3. Existing memory setups this must not collide with

| Thing | Finding | Consequence |
| --- | --- | --- |
| VISION hooks (`C:\vision\pc\hooks\session-start.ps1`, `session-end.ps1`) | Registered globally for SessionStart and SessionEnd. They act only for projects listed in `C:\vision\pc\projects.json`; this folder is not listed | They do nothing here. Plugin hooks run beside them and outputs are joined |
| `D:\APPDEV\vault`, `D:\APPDEV\vaults\*` | Obsidian-style vaults, each a git repo that a sync script commits and pushes to a VPS with `git add -A` | Never write Project Brain data there |
| Claude Code auto-memory | Per-project `memory/` folders; for VISION projects they are linked into the vaults | Separate mechanism; left alone |
| Codex | Has its own `memories_1.sqlite` and `hooks.json` | Left alone; Project Brain is added through Codex's MCP config later |
| Vault content | Only the `ai-os` vault has real notes (about 8 to 10); no decision notes exist anywhere | Small seed and benchmark source, nothing to migrate |

## 4. Sibling projects (inspiration and test projects)

| Project | What it is | What we take |
| --- | --- | --- |
| `vision-os-desktop` | Electron app running an agent crew; its spec reserves one MCP slot for an external "memory layer" | `openDb` and migration pattern, audit log, `canonicalJson`, redaction, tooling conventions. A future consumer |
| `bi` | FastAPI plus Next.js business OS; `app\server\bizos\knowledge.py` is a Python prototype of this design | Revision model reference; a second future consumer. Its tool names follow the earlier plan (see section 9) |
| `ai-os` (and its two worktrees) | Python Hermes crew on a VPS, PC as executor | Approval and scrub patterns, bounded data-labelled SessionStart injection, many real owner-only constraints for the benchmark |
| `agents\forex-intel-agent` | Forex research agent with an MT5 bridge | Outcome-journal precedent; constraint scenarios |
| `Executive Assistant` | Three Markdown files, abandoned | Preference categories; used as the `private` project fixture |
| `claude-model-bridge` (outside `Agents`) | A working local Claude Code plugin with an MCP server | Packaging template: root marketplace file, `plugin/` folder, esbuild single committed bundle, stale-bundle test |

## 5. Claude Code capability check (slice 0.2)

Facts from the official docs at code.claude.com, fetched 2026-11-18. Wording was taken from fetch summaries;
each item is re-checked against the live host in slice S.7.

| Need | Finding |
| --- | --- |
| Plugin layout | `.claude-plugin/plugin.json` (only `name` required); `skills/`, `commands/`, `agents/`, `hooks/hooks.json`, `.mcp.json` at the plugin root |
| Hooks file | Must wrap the event map in a top-level `"hooks"` key or it fails to load |
| Path variables | `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_DATA}` (a per-plugin data folder under `~/.claude/plugins/data/` that survives updates) are substituted in hook commands and MCP `command`/`args`/`env` |
| Context injection | SessionStart and UserPromptSubmit: plain stdout is added as context; a JSON form with `hookSpecificOutput.additionalContext` also exists. Cap: 10,000 characters, beyond which the text is replaced by a file path and a 2,000-character preview |
| Exit codes | 0 success; 2 blocking error; anything else non-blocking |
| Hook input | `session_id`, `transcript_path`, `cwd`, `hook_event_name` on every event; `source` on SessionStart; `prompt` on UserPromptSubmit; `tool_name`, `tool_input`, `tool_response` on PostToolUse |
| Timeouts | Default 600 s, 30 s on UserPromptSubmit, and SessionEnd hooks share a 1.5 s budget (raisable to 60 s) |
| Several hooks on one event | All matching hooks run in parallel; plugin hooks merge with user and project hooks |
| Plan files | Default folder `~/.claude/plans/`; a `plansDirectory` setting can move it. PostToolUse for `ExitPlanMode` carries the plan text and its file path; `Write` carries `tool_input.file_path` |
| Local development | `claude --plugin-dir <path>` loads a plugin for one session; `/reload-plugins` picks up edits |
| Desktop app | The Code tab loads the same user-scope plugins as the CLI. Whether the Chat tab can use plugins is not documented |
| Windows | Shell-form hooks run under Git Bash. The exec form (`command` plus `args`) skips the shell and avoids quoting problems, so the plugin uses it |
| MCP tool names | `mcp__plugin_<plugin>_<server>__<tool>` |

Consequences for the design:

- Claude Code can do everything the reference adapter needs: task-start injection (UserPromptSubmit),
  session registration (SessionStart), and plan capture (PostToolUse on `ExitPlanMode` and `Write`).
- **SessionEnd is too short to do real work** (1.5 s shared with VISION's hook). The end-of-session
  checkpoint must be a tiny append, with anything heavier done at the next SessionStart or on `Stop`.
- The pack cap of 1,500 tokens (about 6,000 characters) sits under the 10,000-character injection limit.
- The dev store can be passed to the bundled server through the MCP `env` block; the installed product can
  default to `${CLAUDE_PLUGIN_DATA}` until the user picks a location at setup.

Not documented, to be settled by testing in S.7: the SessionEnd `reason` field name, the `Write`
`tool_response` shape, the `plansDirectory` default and file naming, and whether a skill may name MCP tools
directly.

## 6. Host capability matrix (slice 0.2b)

From each host's official docs, fetched 2026-11-18, plus names and key shapes seen on this machine (no
credential files opened). Level A = MCP plus instructions only; Level B = automatic context injection possible.
Nothing here has been tested against a live host yet; each row is re-verified when its adapter is built.

| Host | MCP config (local stdio server) | Instructions file | Hook that can add context | Plans and artifacts on disk | Level |
| --- | --- | --- | --- | --- | --- |
| Claude Code (CLI and desktop Code tab) | Plugin `.mcp.json` | `CLAUDE.md` | SessionStart, UserPromptSubmit (section 5) | `~/.claude/plans/` | B, reference adapter |
| Codex CLI | TOML, `~/.codex/config.toml`; `codex mcp add <name> -- <command>` | `AGENTS.md` (user and project) | SessionStart, UserPromptSubmit in `hooks.json`; new hooks are skipped until trusted with `/hooks` | Sessions under `~/.codex/sessions/` as zstd-compressed JSONL; plan location unknown | B |
| ChatGPT desktop | Shares Codex's `config.toml`, or Settings > MCP servers | Unknown | Unknown | Unknown | A |
| ChatGPT web | No local config; remote HTTPS servers only | Unknown | None documented | Server-side | A, **remote only: cannot reach a local server without a tunnel** |
| Claude Desktop chat | JSON, `%APPDATA%\Claude\claude_desktop_config.json`, read at startup; or a `.mcpb` extension | None as a file | None documented | Unknown | A |
| Gemini CLI | JSON, `~/.gemini/settings.json`; `gemini mcp add` | `GEMINI.md` | SessionStart, BeforeAgent | `~/.gemini/tmp/<project hash>/chats/`; plans unknown | B, **but its docs say it was replaced by Antigravity CLI in June 2026; not installed here** |
| Antigravity | JSON, `~/.gemini/config/mcp_config.json` or workspace `.agents/mcp_config.json` | `GEMINI.md`, `AGENTS.md`, `.agents/rules` | SessionStart, PreInvocation in `hooks.json` | Seen locally: `~/.gemini/antigravity/brain/<uuid>/implementation_plan.md`, `task.md`, `walkthrough.md` and custom names | B |
| Hermes | YAML, `~/.hermes/config.yaml` | `SOUL.md`; project `AGENTS.md` and others | `pre_llm_call` shell hook, per turn; needs first-use consent | `~/.hermes/state.db`, `memories/`; plans unknown | B, per turn only |
| OpenCode | JSON, `~/.config/opencode/opencode.json`; `opencode mcp add` | `AGENTS.md` | Through a JS/TS plugin, not a shell hook | `~/.local/share/opencode/opencode.db` | B, needs a plugin adapter |
| Cursor | JSON, `~/.cursor/mcp.json` | `.cursor/rules`, `AGENTS.md` | `sessionStart` only | Unknown | B, session start only |
| Windsurf (now "Devin Desktop") | JSON, `~/.config/devin/mcp_config.json`; entry shape not shown in docs | `AGENTS.md`, rules files | Hooks exist; output format unknown | Unknown | A until verified |

Consequences for the installer (slice S.6b):

- Prefer each host's own `mcp add` command where one exists (Codex, Gemini CLI, OpenCode). Their config files
  are rewritten by the app or hold secrets for other servers, so hand-editing is the fallback, with a backup
  and a merge by key.
- Claude Desktop reads its config only at startup: edit while the app is closed, or ship a `.mcpb` extension.
- Antigravity and Gemini CLI share `~/.gemini/GEMINI.md`; the snippet must be added once, not twice.
- Antigravity (checked live with agy 1.5.20, 2026-12-01): a plugin is a folder with `plugin.json`
  (`name`, `displayName`, `version`, `description`), `mcp_config.json` (`mcpServers`, where `${PLUGIN_ROOT}`
  and `${PLUGIN_DATA}` expand in `args`, `env` and `cwd` but not in `command`) and `skills/<name>/SKILL.md`.
  `agy plugin install <dir>` copies it to `~/.gemini/config/plugins/<name>/`; `agy plugin uninstall <name>`
  deletes that whole folder. `agy plugin validate <dir> --strict --json` accepted Project Brain's plugin with
  no errors or warnings (one note: no logo). Its renames often fail with "Access is denied" and pass on a
  retry. `brain install --host antigravity` now uses this, MCP server and skill only; hooks wait until their
  event contracts are verified, so the host stays level A.
- Codex already has `SessionStart` and `SessionEnd` hooks in `~/.codex/hooks.json` on this machine: merge,
  never overwrite. Codex and Hermes skip hooks the user has not approved, so the installer must say so.
- Artifact tracking: Antigravity's plan folder is the clearest second locator after Claude Code. Codex
  transcripts need zstd to read; plan locations for Codex, Hermes, OpenCode and Cursor are still unknown.
- ChatGPT web is the one listed host that cannot be served by a local server as designed.

## 7. Engineering role map

| Responsibility | Installed profile | Note |
| --- | --- | --- |
| Slice design and interfaces | Software Architect | |
| Implementation | Main session | **Gap:** no generic backend/core engineer profile; Senior Developer is Laravel-focused |
| Security review (scope, redaction, hooks, storage) | Senior SecOps Engineer | AI-Generated Code Security Auditor as a second opinion on redaction |
| Automated checks and adversarial fixtures | Test Automation Engineer | Profile is browser-test oriented; used for test design, not tooling |
| Maintainability review | Code Reviewer | |
| Acceptance evidence | Evidence Collector, Reality Checker | |

`friday` and `forex-intel-agent` are domain-specific and get no engineering role.

## 8. Phase 0 outputs

| Slice | Output | State |
| --- | --- | --- |
| 0.1 | This report | Draft |
| 0.2 | Section 5 | Done from docs; live confirmation in S.7 |
| 0.2b | Section 6 | Done from docs; several cells unknown, none tested live |
| 0.3 | `docs/operating-policy.md` | Draft for approval |
| 0.4 | `tests/fixtures/benchmark/seed.json` (34 entries, 6 projects, 3 artifacts) and `cases.json` (45 cases in 12 categories) | Written; references cross-checked by script. Schema test arrives in Phase S |

## 9. Open items for the owner

1. Approve this report and the operating policy.
2. `git init` for this folder (branch `phase/P0-discovery`), with commits only on your word.
3. Tool names: `bi` expects `get_constraints`, `submit_finding` and `propose_decision` from the earlier plan;
   the current roadmap uses `submit_proposal`, `register_session` and `report_checkpoint`. The read tools used
   through Phase 1 are the same in both, so this can wait until Phase 3.
4. Restore the corrupted sentence in `Tab 1.md` line 7.
5. The four design-doc deviations (multi-host install, artifact tracking, cross-project recall, scope ladder
   with recent activity) should be recorded as a dated change note in the design docs.
