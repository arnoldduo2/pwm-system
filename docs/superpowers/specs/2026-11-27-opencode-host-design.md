# OpenCode as a real host: the second host, and the first that is not Claude

> Superseded for the OpenCode interface by `docs/design-notes/2026-11-28-opencode-rebuild.md`; what
> was built and checked is in `docs/evidence/phase-opencode-host.md`.

Status: awaiting owner approval. Date: 2026-11-27. Branch `phase/P0-discovery`.
Context: `docs/superpowers/specs/2026-11-23-task-end-capture-design.md`,
`docs/reviews/2026-11-23-strategic-review.md`, `src/plugins/contract/host-adapter.ts`.

## Intent and why

The brain has a host-neutral contract and exactly one host that delivers it. Every other host —
OpenCode, Codex, Cursor, Antigravity, Gemini CLI, Hermes — is advertised Level A: the agent must
remember, unprompted, to call `register_session`, `get_context`, `report_checkpoint` and
`save_session_record`. The pilot measured what that produces: nine sessions, no checkpoints, no
records, no proposals, no marks. Everything the brain knew came from a hand-written seed.

OpenCode is the next test case because it is the first host that can deliver every event the
contract names, and because it does so through a plugin API that looks nothing like Claude Code's
hooks. If the brain works on OpenCode without a Claude-shaped file or a Claude-shaped event, the
contract is real. If it needs either, the contract was Claude's shape wearing a neutral name.

The owner chose: full host (Level B, no gaps), the end-of-task ask delivered as a next-step
reminder rather than a synthetic turn, and one install step that puts everything in place.

## Goals

1. OpenCode is advertised Level B with no missing capabilities: session start, context per task,
   compaction notice, artifact capture, session tracking, the approval gate, and the end-of-task ask.
2. The capture path stops depending on a Claude-shaped JSONL file. A host may hand the brain the
   turn's lines and a mark directly; the file stays as Claude Code's way of doing the same thing.
3. One install step. `brain install --host opencode` copies the built plugin into
   `~/.config/opencode/plugins/project-brain/`, which OpenCode discovers on its own. The plugin
   registers the MCP server and the skill itself. No config file is edited, because OpenCode's
   config can hold provider API keys.
4. The recipe for the next host is written down: an adapter, an advertisement, an install entry, a
   test harness. The next host should be a known amount of work, not a research project.
5. Measured per host. `brain capture report` and `brain pilot report` show OpenCode's ask, save and
   approval rates beside Claude Code's, from real work.

## Non-goals and anti-goals

- No TUI, GUI or RPC part of the plugin. Server part only.
- No Codex, Cursor or other adapter in this build. They stay Level A and keep the instructions
  snippet; the recipe is what makes them cheap later.
- No change to who may write trusted memory. A file, web page, email, transcript or tool result is
  still never a source of trusted memory; only `stated` (owner) or `observed` (the agent's own
  action), approved by the owner.
- No npm publication. The plugin ships inside this repo and is installed by copying.
- Anti-goal: a fake transcript. The plugin must not write a Claude-shaped file to disk to make the
  existing reader work. That simulates a capability the host does not have.
- Anti-goal: slowing every prompt. The `prompt` hook is awaited during admission; it gets one brain
  spawn and nothing else.
- Anti-goal: a second memory. The plugin holds no state of its own beyond the session cursor the
  brain hands back.
- Anti-goal: a silent downgrade. If a hook fails, the agent is not told the pack is missing and
  believes it has context it does not have.

## Constraints

- The plugin runs inside the OpenCode server. It imports only `@opencode/plugin` (provided by the
  host) and Node built-ins. It never imports brain internals; it spawns
  `node <brain.mjs> hook <event> --host opencode` and reads stdout.
- Node is already required for the MCP server, so spawning `node` adds no new requirement.
- Every brain hook stays silent and exits 0 on any failure. A plugin call that fails does the same.
- The store is found through `~/.config/project-brain/config.json`. The plugin passes no `--store`
  and no `--cwd`; the folder comes from `ctx.location.directory` and the hook's own event.
- The hook busy timeout is 500 ms and the brain's own Stop work measured 229 ms on a 16 MB
  transcript. The prompt path must stay well under the host's tolerance.
- Windows is a first-class target: no shell, no `spawn` with a command string, absolute paths.
- `node scripts/build.mjs` builds the bundles; `tests/bundle.test.ts` enforces byte equality; the
  secret scan and `node scripts/gate.mjs --all` still apply.

## Approaches considered

1. **Reader only.** Session start, context injection, compaction notice, artifact capture, session
   tracking. Closes today's four gaps at half the work, but OpenCode would still not write
   knowledge — the exact failure the pilot exposed. Rejected by the owner.
2. **A shadow transcript.** The plugin keeps a JSONL file in Claude's line shape; the existing
   reader, offsets and capture path work unchanged. Smallest change to the brain, but it simulates
   a capability, puts a forgeable file on disk, and teaches the next host nothing. Rejected.
3. **Host-reported lines and a neutral hook input (chosen).** The plugin hands over the turn's
   messages as lines plus a mark, and the hook layer stops being shaped like Claude Code's JSON.
   The capture decision code is untouched; only the way a span arrives changes. This is the change
   that makes the contract real.

The ask channel: next-step reminder (owner's choice) — free, silent, one task late — over a
synthetic message at idle (immediate, visible, one extra model turn) and over not asking at all.

The install: one discovered plugin directory (owner's choice) over editing `opencode.json(c)` or
splitting the MCP server into a separate `opencode mcp add`.

## The design

### 1. A host-neutral hook input and result

`src/plugins/contract/hook-input.ts` defines what an adapter hands the core:

```
HookInput  { host, event, session?, cwd, prompt?, tool?, toolInput?, lines?, mark?,
             transcript?, source?, stopActive?, permissionMode?, agentType? }
HookResult = { kind: "none" }
           | { kind: "text", text }                     // session start, pack, nothing to say
           | { kind: "ask", text }                      // the end-of-task ask
           | { kind: "permission", decision, reason }   // the approval gate
```

Claude's adapter parses its own JSON into `HookInput` (`session_id` → `session`, `tool_name` →
`tool`, `tool_input` → `toolInput`, `stop_hook_active` → `stopActive`, `transcript_path` →
`transcript`) and renders `HookResult` back into Claude's shapes (`{"decision":"block",...}`,
`hookSpecificOutput`). The OpenCode plugin sends the neutral names and reads the neutral result.
Unknown keys are ignored; a malformed payload yields `{kind:"none"}`.

The body of today's `createClaudeCodeAdapter.handle` moves to `src/plugins/lifecycle.ts` as
`handleLifecycle(service, input, options)`, taking the host id as an argument. Both adapters become
thin translation. `CHAT_APPROVAL_HOST = "claude-code"` (`src/service/learning-ops.ts:132`) becomes
"any host whose advertisement delivers `approval-prompt` by hook".

### 2. Capture without a transcript file

`peek` and `observeSession` today take a file and a byte offset. They gain a second source: lines
plus a mark. Claude keeps the file and `session.capture_offset`; a host that reports lines supplies
an opaque mark (OpenCode: the id of the last message in the span) stored in a new
`session.capture_mark` column (migration v14, append-only).

Rules, the same for both sources:

- The span is what arrived since the stored mark; an unknown or repeated mark means nothing new.
- `commitAsk` still re-reads the stored mark under the write lock and drops the span unless it
  still starts where the peek started. A second `task-end` for the same turn therefore makes no
  second ask.
- `substantive`, `ownerRules`, `savedSince` and the `task_capture` rows are unchanged. The
  judgement of whether to ask does not know which host it is serving.
- Lines are data. They pass through the same `extract()` exclusions (sidechain, meta, tool
  results), the same secret check and the same redaction.

### 3. The OpenCode plugin

`plugin/opencode/` is a local plugin directory: `package.json` (`name`, `exports`), `index.js`
(built from `src/index.ts`), and `brain.json` written at install time holding the absolute path of
the brain bundle. OpenCode discovers `~/.config/opencode/plugins/project-brain/` without any config
entry.

On load it registers three things and then hooks:

- **MCP server**: `ctx.mcp.transform` adds a local server `project-brain` running
  `node <brain.mjs> mcp` with `PROJECT_BRAIN_HOST=opencode`.
- **Skill**: `ctx.skill.transform` adds the Project Brain skill with the current `SKILL.md`
  content, so the tool guidance no longer depends on `AGENTS.md`.
- **Hooks and events**:

| Brain event | OpenCode channel | What the plugin does |
|---|---|---|
| `session-start` | `session.created` event | spawn `hook session-start`; put the text in instructions entry `project-brain-session` |
| `task-start` | `prompt` hook | spawn `hook task-start` with the prompt text; put the pack in entry `project-brain-context` (replaces the previous one) |
| `context-refresh` | `compaction` hook | spawn `hook context-refresh` with the messages and mark, before the summary runs |
| `artifact-written` | `tool.execute.after` on write/edit/bash | spawn `hook artifact-written` with the tool name and its input |
| `approval-prompt` | `permission.evaluate` | spawn `hook approval-prompt`; apply the returned effect |
| `task-end` | `session.idle` event | read `ctx.session.context()`, spawn `hook task-end` with lines and mark; put the reminder in entry `project-brain-capture` |
| `session-close` | `session.deleted`, `location.shutdown` | spawn `hook session-close` with the messages and mark |

Rules the plugin follows:

- Skip child sessions (a session with a parent) for `task-end` and `session-close`; subagent turns
  are not the owner's tasks.
- One brain spawn in flight per session. An overlapping `session.idle` is dropped, not queued.
- Every spawn has a timeout (5 s) and a kill on timeout. stdout is the only input; stderr goes to
  the OpenCode log with a `project-brain:` prefix.
- A failed spawn leaves the turn alone. On `task-start` the plugin removes a stale
  `project-brain-context` entry rather than leaving last task's pack in place.
- The plugin never writes to the store, never reads the store, and never caches a pack.

### 4. The advertisement and the registry

`OPENCODE_ADVERTISEMENT`: every event by hook except `checkpoint` and `command`, which are tools.
`task-end` is `hook` with the host's own name `session.idle`; `brain hosts` says plainly that the
ask arrives at the next step rather than at the end of the turn.

`advertisementOf` becomes a registry lookup over the adapters that exist (claude-code, opencode,
otherwise the MCP-only advertisement) instead of a single hardcoded id.

`HOSTS` for opencode: `potential: "B"`, `today: "B"`, `method: "plugin"`, plugin directory
`~/.config/opencode/plugins`, `instructionsFile: "AGENTS.md"` kept for the Level A fallback. Its
notes replace "its config can hold provider API keys, so its own command is used" with the
discovery rule that makes an edit unnecessary.

### 5. Install, uninstall, doctor

- `brain install --host opencode` copies the built plugin directory to
  `~/.config/opencode/plugins/project-brain/`, writes `brain.json` with the absolute bundle path
  and a version marker, and prints the three things it did. Idempotent: a reinstall replaces the
  files; an install older than the repo's build is replaced and said so.
- `brain uninstall --host opencode` removes that directory and nothing else. It refuses to remove a
  directory it did not write (no marker).
- `brain doctor` gains an OpenCode check: plugin directory present and marked, `brain.json` points
  at an existing bundle, `node` can run it, the store is configured, and the MCP server answers.
- Nothing in `opencode.json(c)` is read or written.

### 6. Measurement and honesty

- `brain hosts` shows OpenCode at Level B, no gaps, with the one caveat about when the ask arrives.
- Packs served to OpenCode carry no reduced notice.
- `brain capture report` groups by host, so OpenCode's asks, saves and approvals are comparable to
  Claude Code's without mixing the two.
- The evidence file records what was measured on this machine, including what was not verified.

## Success marks

1. In a real OpenCode session in this repo: the session-start entry appears, a pack arrives at the
   first task, a written plan is captured as an artifact, the session appears in `brain sessions`,
   and one substantive task produces exactly one ask at the next step.
2. Over at least 10 real OpenCode tasks: asks, proposals per ask, and approved share reported per
   host; no more than occasional noise in the owner's judgement.
3. `brain hook task-start --host opencode` measured under 500 ms on a warm store, recorded in
   `docs/evidence/`.
4. Claude Code is unchanged: the full suite and gate pass, and golden tests show identical hook
   output for the same input before and after the refactor.
5. The plugin survives a brain upgrade in place (bundle path still valid) and an uninstall leaves
   no trace.

## What is left to the builder

- The exact `HookInput`/`HookResult` types, the tolerant parser, and the adapter split.
- How OpenCode messages are serialised into lines for `extract()`, which tool names count as write,
  edit and commit, and how the mark is chosen.
- The `capture_mark` migration and how the two sources share the peek/commit code without a branch
  in the decision logic.
- Plugin build wiring (esbuild entry, `@opencode/plugin` external), the `brain.json` pointer, copy
  and uninstall semantics, and the version marker.
- Whether the pack belongs in an instructions entry or, if entries turn out to be size-limited, in
  a prompt rewrite; the fallback is stated, not silent.
- The wording and length of the next-step reminder, and whether it also asks for the pilot verdict
  or only for a proposal.
- Tests: adapter golden tests, a fake-host harness that drives the plugin's translation functions,
  the capture path with lines and marks, install/uninstall on a temp home, and the bundle check.

## Open decisions for the owner

- Confirm the success marks above, or set your own numbers.
- Confirm the caveat wording for `brain hosts` ("the end-of-task ask arrives at the next step").
