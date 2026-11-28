# Rebuilding the OpenCode host

Date: 2026-11-28. Status: built (see `docs/evidence/phase-opencode-host.md` for results and deviations).
Originally proposed as design only. Supersedes the interface assumptions of
`docs/superpowers/specs/2026-11-27-opencode-host-design.md`; its goals and anti-goals still stand unless an
open question below says otherwise.

## 1. What is installed

| Item | Value | Mark |
|---|---|---|
| Desktop app CLI | 2.3.2 (`resources/opencode-cli.exe`) | VERIFIED (`--version`, `opencode-cli.version`) |
| `%APPDATA%/ai.opencode.desktop/cli/2.3.2-x64` (the running one) | same binary | VERIFIED (SHA-256 identical) |
| `%APPDATA%/npm/opencode.cmd` | a shim to the `resources` binary | VERIFIED (read the file) |

So there is one version, 2.3.2, with the V2 plugin API (`@opencode/plugin`). The names and payloads the current
code assumes (a `session.idle` event, a `tool.execute.after` event, raw string payloads) are not this API.

How things were verified. "Probe": the real binary with isolated HOME, USERPROFILE, APPDATA, LOCALAPPDATA and
XDG folders (confirmed with `debug paths`), a dead outbound proxy, a probe plugin and a local mock model on
127.0.0.1; no paid call. "Docs": https://opencode.ai/docs/build/plugins/server/ and `/docs/build/plugins/`.
"Binary": JavaScript embedded in the executable.

## 2. Verified interface

### Loading (probe and binary unless marked)

- Discovery: `<config>/plugins/` and `<config>/plugin/`: direct `.ts`/`.js` files and immediate folders.
  `<config>` follows `XDG_CONFIG_HOME`, else `~/.config/opencode`. Project `.opencode/plugins/` loads too (docs).
- A folder holding only `index.js` loads. With a `package.json` carrying `name` and `exports`, resolution goes
  through those (`./server` or `.`) (docs, binary).
- Default export `{ id, setup }` (`Plugin.define` returns its argument). `setup(ctx)` may return a cleanup.
- The host provides `@opencode/plugin` and `effect` as virtual modules; importing them from a plugin's own
  `node_modules` throws. Plain ESM JavaScript and `node:` built-ins work.
- The host is Bun. `process.execPath` is the OpenCode binary. `spawn("node", ...)` with stdin worked.
  `import.meta.url` gives the installed folder.
- Editing the plugin file reloads it (cleanup, then `setup`). Cleanup did NOT run when `run --standalone` ended.
- One instance per project folder (`ctx.location.directory`; also `ctx.app.version`). Session hooks fired only
  in the instance of that session's folder; events reached every instance.

### Hooks and events

`await ctx.session.hook(name, fn)`, `ctx.tool.hook(name, fn)`, `ctx.permission.hook("evaluate", fn)`,
`ctx.event.subscribe({ types?, signal? })` (async iterable of `{ type, data, location? }`).
Hooks receive a mutable object; changes are made on it, not returned.

| Need | Channel and payload | Mark |
|---|---|---|
| Session start | No usable signal for a root session: `session.created` was seen only for a child. Detect the first prompt | VERIFIED (probe) |
| User prompt | session `prompt`: `{ sessionID, messageID, prompt: { text, files?, agents?, skills? }, metadata?, delivery }`. Runs once at admission, awaited. Also fires for subagent child sessions and for slash commands (expanded text). Synthetic and shell messages do not run it (docs; shell seen). A throw rejects the prompt (HTTP 500); an 8 s sleep delayed it 8 s | VERIFIED (probe) |
| Model call | session `context`: `{ sessionID, agent, model, system[], messages[], tools, options }` | VERIFIED (probe) |
| Tool before | tool `execute.before`: `{ tool, sessionID, agent, messageID, id, input }` | VERIFIED (probe) |
| Tool after | tool `execute.after`: the same plus `status` and `result { output, content, metadata }` or `error`. Shell exit code in `result.metadata.exit` | VERIFIED (probe) |
| Tool names | `write {path, content}`, `edit {path, oldString, newString}`, `shell {command}`, `question {questions}`, `subagent {agent, prompt}`, MCP `project-brain_<tool>` | VERIFIED (model request schemas, calls). `patch` shape (some GPT models) and writes nested inside Code Mode `execute`: UNVERIFIED |
| Permission | `{ sessionID, agent?, action, resources[], metadata?, source?, effect, message? }`; set `effect`, `message`. `deny` blocked with our reason; `ask` raised `permission.asked`. Configured denies skip the hook (docs). Under `run --auto` our ask was approved by itself within milliseconds; under `run` without it, rejected by itself | VERIFIED (probe) |
| Compaction | session `compaction`: like `context`, optional `result`. `ctx.session.context()` inside it still returns the whole span before compaction | VERIFIED manual. Automatic: UNVERIFIED |
| Turn end | session `experimental.idle` `{ sessionID, background }`, awaited, before the `idle` message is appended. Not in the docs hook list. Did not fire for a failed turn. Events `session.execution.succeeded` / `failed` `{ data.sessionID }` | VERIFIED (probe, binary). Interrupted turn: UNVERIFIED |
| Session delete | event `session.deleted` `{ data.sessionID }`, for parent and child, seen by every instance; `context()` then fails `Session.NotFoundError` | VERIFIED (probe) |
| App exit | `location.shutdown` is defined in the binary | UNVERIFIED; do not rely on it |
| Fork | session `fork` hook and `session.forked`; the new session has `fork`, copied history, and (create response) no `parentID` | VERIFIED (probe) |

### Injecting context and continuing

- `ctx.session.instructions.entry.put({ sessionID, key, value })` inside `prompt` reached the same turn's system
  prompt as `<context key="...">`. A changed value is also appended to history as a `system` message, so old
  packs stay in history (as Claude Code's injected packs do). VERIFIED. `remove`: docs only. Size limit and
  survival across compaction: UNVERIFIED.
- Continue the agent: `ctx.session.synthetic({ sessionID, text, description, metadata })` inside
  `experimental.idle` ran one more model step. Adding `resume: false` did not stop that. VERIFIED. A loop guard
  is mandatory.

### MCP and skill (probe)

- `ctx.mcp.transform(e => e.set("project-brain", { type: "local", command: [node, brain, "mcp"], environment,
  codemode: false }))`: connected, tools listed to the model by name, a call succeeded. Without
  `codemode: false` tools sit behind `execute` (docs). A `cwd` field exists (docs); default working folder
  UNVERIFIED, so set it.
- `ctx.skill.transform(e => e.add({ id: Skill.ID.make(..), name: Skill.Name.make(..), description,
  path: Skill.Info.fields.path.make(file), content }))`: listed to the model.

### Reading messages

`ctx.session.context({ sessionID })` returns the active context (from the last compaction) in order.
`ctx.session.get({ sessionID })` gives `parentID`, `fork`, `location.directory`. Message ids are not always in
list order, so a mark is located by position. VERIFIED (probe).

| `type` | Content | Owner typed? |
|---|---|---|
| `user` | `text`, `files[]` (base64, separate from text), `agents`, `skills`, `metadata` | Not provable, see section 5 |
| `synthetic` | `text`, `metadata.source` (`shell`, `subagent`, ours) | No |
| `system`, `skill`, `compaction`, `idle`, `agent-switched`, `model-switched`, `location-switched` | | No |
| `shell` | the owner's `!` command and output | Not a prompt |
| `assistant` | `content[]`: `text`, `reasoning`, `tool { id, name, state { status, input, content, metadata } }` | No |

`question` results carry `metadata.answers` (for example `[["Beta"]]`) beside `input.questions`.

## 3. Decision

A thin, self-contained JavaScript plugin translates the shapes above into the brain's neutral hook input and
spawns an installed copy of `brain.mjs`.

Rejected: (a) bundle brain code into the plugin (runs under Bun, loses the Node pin and `node:sqlite`);
(b) point at the checkout's bundle (no copy, but whatever changes the checkout runs in every OpenCode project);
(c) MCP only (cheapest, no capture). Cost accepted: upgrades need a reinstall, and one undocumented hook.

### Files and build

- `src/plugins/opencode/`: `plugin.ts` (runtime), `translate.ts` (pure: payload to hook input, messages to
  lines), `host-types.ts` (narrow local types of section 2), `index.ts` (default export).
- `plugin/opencode/` becomes build output only, committed like `brain.mjs`: `index.js`, `package.json`
  (`{"type":"module"}`, no `name`/`exports`), `skills/project-brain/SKILL.md`. Remove the hand-written
  `index.ts` that imports `../../src`.
- `scripts/build.mjs`: second esbuild entry, ESM, node platform, `external: ["@opencode/plugin"]`, atomic
  write. Bundle test: byte freshness, and the only non-relative imports are `@opencode/plugin` and `node:`.
  No npm dependency is added.
- Installed folder: `index.js`, `package.json`, `brain.mjs`, `skills/`, `install.json`.

### Runtime rules

- Every file is read relative to `import.meta.url`. Nothing executable or instructive is read from
  `ctx.location.directory`.
- Node is spawned by the absolute path recorded in `install.json`, for hooks and MCP. On Windows a bare `node`
  started with its working folder in a project can pick up a `node.exe` planted there (libuv behaviour, not
  probed here).
- `node brain.mjs hook <event> --host opencode`: argument array, no shell, `windowsHide`, cwd = the session's
  folder. The CLI must pick the adapter by `--host` and print the neutral `HookResult` as JSON for OpenCode.
  Claude Code output is unchanged.
- Every hook body is in try/catch. Prompt path budget 2 s in total, other calls 5 s, then kill. Calls for one
  session are queued, not dropped. Act only on sessions this instance has seen in a hook.
- Never set `PROJECT_BRAIN_CHAT_APPROVAL`, so approval tools are not registered.

### Event mapping

| Brain event | Channel | Action |
|---|---|---|
| session-start | first `prompt` of a root session | entry `project-brain-session` |
| task-start | `prompt`, root only | entry `project-brain-context`; on failure remove the stale entry; stamp `metadata.projectBrain` |
| context-refresh | `compaction` | send lines and mark; never set `result` |
| artifact-written | `execute.after`, completed `write`/`edit` | send the absolute path under tool names the core knows |
| task-end | `experimental.idle`; also watch `succeeded` and run it if no idle hook preceded | send lines; entry `project-brain-capture` with the ask; remove it when the next turn ends |
| session-close | `session.deleted` | close with no lines |

## 4. Capture with a mark

- Each line carries its message `id`. The plugin sends the context (text and tool facts, never `files`, newest
  4 MB at most). The brain slices after `session.capture_mark` and stores the last id. The plugin holds no mark.
- No stored mark (first sight, fork, old session): start at the latest stamped user message, so copied or
  earlier work is not taken for this task.
- Mark not found but the context holds a `compaction`: take what follows it. Otherwise take nothing, move the
  mark to the end and log it.
- A repeated mark means nothing new; `commitAsk` compares and sets under the write lock. A failed turn is picked
  up by the next successful one.
- Missing in the core as read today: `handleLifecycle` and `captureAsk` do not pass `lines`/`mark`,
  `observeSession` accepts no lines (needed at compaction), and `peek` does not slice. Another engineer is
  editing these files, so re-check and rebase on that result.
- Serialise into what `extract()` reads, in memory over stdin, never as a file: `write`/`edit` to
  `Write`/`Edit` with an absolute path; `shell` to `Bash` plus a result marked `is_error` when the status is not
  completed or the exit code is not 0 (that `context()` keeps `metadata.exit` is UNVERIFIED: fixture first);
  `question` to `AskUserQuestion` from `metadata.answers`. Child sessions send nothing.

## 5. Trust

Excluded with certainty: child sessions (`parentID`), every non-`user` message type (synthetic including
subagent reports and our ask, system, skill, compaction summaries, shell), attachments (`files`), and history
before the mark including fork copies.

Not excludable: a root `user` message produced by a slash command (including project command files; MCP prompts
presumably too, UNVERIFIED), by another plugin calling `session.prompt`, or by an API client such as
`opencode run`. A command's expanded text reached the hook and history with no marker, and `command.list`
returned only name and description. Another plugin may also rewrite prompt text. Our metadata stamp proves
admission, not authorship. Dialog answers share the weaker form of this: an API client can answer a form.

Recommended: send NO prompt text as owner words from OpenCode (`asked` and "words" hints stay empty). Dialog
answers, files, commits and tests are still captured and still trigger the ask. Trade-off: thinner session
records. Prompt text is still used to retrieve the pack, which stores nothing as trusted. See question 1.

## 6. Install, uninstall, doctor

- The CLI dispatches on host id `opencode`. Sources are found from the running bundle's own location, never
  `process.cwd()`. The target honours `XDG_CONFIG_HOME`. Show the plan and require confirmation.
- `install.json`: product id, version, absolute Node path, SHA-256 of each file.
- Install: refuse if the target exists without a valid marker or is a symlink or junction. Stage outside
  `plugins/` (anything inside is discovered), move the old folder aside, rename, restore on failure. A modified
  or unknown file stops the replacement and is named.
- Uninstall: same refusals; remove only listed files, then the folder if empty. `opencode.json(c)` is never read
  or written.
- Doctor: marker and hashes, Node path exists, `brain.mjs` runs, MCP initialises, store configured, OpenCode
  version against 2.3.x (warn otherwise). It says plainly that delivery is proven only by the live check.
- Windows locking of a loaded plugin folder is UNVERIFIED: retry the rename, then report.

## 7. What can honestly be advertised

| Capability | Verdict on 2.3.2 |
|---|---|
| Session start, context per task | Achievable, at the first prompt |
| Compaction notice | Achievable (manual compaction verified) |
| Artifact capture | Achievable for `write`/`edit`; `patch` and Code Mode writes unverified; no plan-mode event |
| End-of-task ask | Achievable through the experimental hook; not after failed turns; no owner words by default |
| Session tracking | PARTIAL. Close is seen only on delete, without messages; app exit is not signalled. Idle sessions must expire |
| Approval gate | NOT achievable. The hook can ask, but auto mode or an API client answers, so it does not prove a person. Advertise `none`; approve at a terminal |
| Checkpoint, command | Tool only |

"Level B with no gaps" is NOT achievable. Advertise `approval-prompt: none` and `session-close: none` (see
question 3), and keep `today: "A"` until the live check passes. Correct `OPENCODE_HOOK_NAMES` and the
`brain hosts` notes to the names above.

## 8. Tests and the live check

- Translation tests on fixtures in the shapes of section 2: each excluded type, child, fork, command,
  compaction, missing and repeated mark.
- Fake `ctx` harness: hooks never throw, budgets hold, per-session queue, other-folder events ignored, one ask.
- Install and uninstall on a temp home: unmarked folder, junction, modified file, unrelated cwd, failure midway.
  CLI tests for `--host opencode`; the MCP command contains `mcp`. Bundle test as in section 3.
- Claude Code: golden hook outputs unchanged; full suite and gate.
- `scripts/opencode-live-check.mjs`, costing nothing (the method this probe used): temp HOME, APPDATA and XDG
  folders, assert `debug paths`, install there, dead proxy, `OPENCODE_DISABLE_MODELS_FETCH`,
  `OPENCODE_DISABLE_AUTOUPDATE` and `OPENCODE_DISABLE_CLAUDE_CODE` set to 1, a test-only plugin registering a
  mock provider (`@opencode/ai/providers/openai-compatible` on 127.0.0.1) that scripts tool calls; drive `serve`
  over HTTP; assert pack in the system prompt, MCP and skill present, artifact tracked, one ask delivered next
  turn, nothing from synthetic or child text stored. Kill only the process it started (a `timeout` wrapper left
  `serve` running on Windows). Not part of `pnpm test` because it needs the app.
- Isolation caveat: despite the temp HOME and the disable flag, OpenCode listed skills from `.claude` or
  `.agents` folders above the temp project folder. Run the check under a root with no such ancestor.
- Owner by hand, once: `brain install --host opencode`, restart the desktop app, give one real task in this
  repo, check `brain doctor`, `brain sessions` and one ask at the next step. That the desktop app behaves like
  the CLI with this folder is UNVERIFIED (same binary; the running app was not touched). That task uses your
  chosen model and may cost.

## 9. Open questions for the owner (recommendation first)

1. Owner words from OpenCode: (a) none (recommended: keeps the rule that only owner-typed text can become
   "stated"); (b) accept root `user` text, knowing command, MCP-prompt, plugin and API text can pose as yours,
   and rely on your approval to catch it.
2. End-of-task ask: (a) next-step reminder, your earlier choice (recommended: no extra model turn);
   (b) same-turn continuation, now verified possible, immediate but one extra model step.
3. Session close: (a) advertise it as missing and expire idle sessions (recommended); (b) count delete as
   delivery and state the caveat.
4. Brain copy: (a) copy `brain.mjs` into the plugin and reinstall to upgrade (recommended); (b) point at the
   checkout, so upgrades are automatic but the checkout runs inside every OpenCode project. Choosing (a) changes
   the old success mark "survives a brain upgrade in place".

## Owner decisions (2026-11-28, decision dialog)

These answer the open questions and are binding for the rebuild.

1. **Owner words:** OpenCode sends none. Work is recorded; nothing from OpenCode is marked `stated`.
2. **End-of-task ask:** a reminder on the owner's next prompt. No same-turn continuation, so
   `experimental.idle` is not used to continue the agent.
3. **Session close:** advertised as missing; idle sessions expire.
4. **Program:** install copies `brain.mjs` into the plugin folder; upgrading means installing again.
