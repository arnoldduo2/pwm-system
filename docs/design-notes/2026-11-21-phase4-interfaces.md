# Design note: Phase 4 interfaces (lifecycle contract, setup, Claude Code install)

Date: 2026-11-21. Status: **interface design for the approved Phase 4 plan; nothing here is built.**
Binding inputs: `docs/plans/2026-11-21-phase4-plugin-and-install.md`, `docs/operating-policy.md`, the Phase 3
note. Scope: stages 4.1, 4.3, 4.4 and slice 4.5.1. Claude Code facts were checked against the current docs
(code.claude.com, "Create a marketplace" and "Host and maintain a marketplace") and `claude plugin --help` on
CLI **2.1.330** (not 2.1.329). Nothing was installed, added or removed.

## 0. Flags: where the plan is wrong or risky

| # | Finding | Effect | Fix in this note |
| --- | --- | --- | --- |
| F1 | **A marketplace added from a local directory does not copy the plugin.** The docs: with a local-path marketplace and a relative `source`, Claude Code "reads the plugin's files directly" from that directory, at every session start, whatever `version` says. 4.4.2's "runs from the host's plugin cache" is false for this setup: `CLAUDE_PLUGIN_ROOT` will be `D:\APPDEV\Agents\pwm-system\plugin` | (a) `findDevRepoRoot(plugin/server)` finds this repo, so **before setup the installed plugin silently uses the dev store**, against 4.3.4 and the owner decision "never loaded". (b) Every working-tree edit and every half-built `brain.mjs` reaches every new session on the PC at once | (a) Section D.1: `hook` and `mcp` never use the dev fallback. (b) Owner question Q1, section F.5 |
| F2 | **MCP adoption crosses hosts.** `hostSessionFor(db, cwd)` adopts any one live non-`mcp` session in the folder. A Codex or Cursor server started in a folder where a Claude Code session is live adopts the Claude Code session: its checkpoints, records, proposals and marks are filed under it | Misattributed writes now; with `register_session` it becomes the normal case for MCP-only hosts | Section B.3: adoption only from the host named by the launch config (`PROJECT_BRAIN_HOST`) |
| F3 | 4.4.3 names `/project-brain:search` and `expand`. The plugin ships `status`, `context`, `sessions`, `review`; there is no expand operation in the service (only `resolution.expansionHandle`) | Live check cannot pass as written | Either add `search.md` (calls `search_memory`) and drop `expand`, or correct the plan. Q7 |
| F4 | `brain setup --store <p> --yes` from an agent's shell can repoint every session on the PC at a folder the agent prepared (a crafted `brain.db` holds "trusted" entries) | Trusted-memory injection through one shell call | Section D.6: non-interactive form may only create a fresh empty store when no config exists, or confirm the configured one |
| F5 | `write()` creates the store on first use wherever the path points. After setup, a deleted store folder or a missing drive gets an empty store recreated silently | Knowledge "vanishes" with no error | Section E: a configured store that is missing is an error, never recreated |
| F6 | `createBrainService` reads `defaultUserConfigFile()` from the real `os.homedir()`, ignoring `options.home`. Once the owner's config exists, any test without `--store`/env reads the real store | Tests touch real data; "empty home" tests impossible | Default to `defaultUserConfigFile(options.home ?? os.homedir())`; the CLI passes `io.home` (H2) |
| F7 | `claude plugin marketplace remove` **also uninstalls** that marketplace's plugins; `plugin uninstall` deletes `~/.claude/plugins/data/<id>/` unless `--keep-data` | Order and scope matter | Section F.3. The store may never live under `~/.claude/plugins` (D.3) |
| F8 | Node 24 refuses to spawn `claude.cmd` without `shell: true` (EINVAL since the 2024 batch-file fix) | `brain install --host claude-code` fails on Windows | Section F.2: resolve the full path, spawn through `cmd.exe /d /s /c` with fixed, validated arguments |
| F9 | Git Bash's mintty gives native programs pipes, not a console, unless ConPTY is on. Then `process.stdin.isTTY` is false and every owner command refuses, including `brain setup` | Owner locked out in Git Bash | Live check; setup tells the owner to use PowerShell or Windows Terminal when not interactive. Section D.8 |
| F10 | Using `--plugin-dir plugin` and the installed plugin together loads both copies' hooks (two blocks per prompt) | Doubled injection, maybe over the cap | Install output says to stop using `--plugin-dir`; Phase 4 docs drop it |
| F11 | Known Phase 2 residual: a write tool's named `session` may be any live session of the same project (ids are visible in `list_sessions`). Learning rules ignore named ids, so only working notes can be misfiled | Unchanged by Phase 4; `register_session` does not widen it | Record for Phase 5 (a per-session secret from the session-start hook instead of a bare id) |
| F12 | After setup, this repo's own build sessions write sessions and checkpoints into the real store before the 4.6 dry run | "Starts from nothing" is not literally true | Run setup right before 4.6, or accept session rows (no entries) as known |

## A. Lifecycle contract (4.1.1)

### A.1 Events

Host-neutral names, with the Claude Code source today: `session-start` (`SessionStart`), `task-start`
(`UserPromptSubmit`), `context-refresh` (`SessionStart` with `source: "compact"`), `checkpoint` (the
`report_checkpoint` tool; no hook), `artifact-written` (`PostToolUse` on `Write|Edit|ExitPlanMode`),
`approval-prompt` (`PreToolUse` on the approval tools), `task-end` (`Stop`; added with the task-end
capture ask), `session-close` (`SessionEnd`), `command` (plugin
commands, prompt files that call tools). `artifact-written` and `approval-prompt` are not in the plan's list;
they exist today and must be in the contract or the harness cannot cover them.

### A.2 Capability advertisement

The advertisement is the single source of truth; the five booleans of `HostCapabilities` become derived so
there is one place to lie, not two.

```ts
export const LIFECYCLE_EVENTS = ["session-start", "task-start", "context-refresh", "checkpoint",
  "artifact-written", "approval-prompt", "session-close", "command"] as const;
export type LifecycleEvent = (typeof LIFECYCLE_EVENTS)[number];
/** hook: the host runs our code. tool: only if the agent calls a tool. none: not available. */
export type Delivery = "hook" | "tool" | "none";
export interface CapabilityAdvertisement {
  readonly hostId: string;
  readonly events: Readonly<Record<LifecycleEvent, Delivery>>;
}
export type MissingCapability = "automatic-context" | "artifact-capture" | "session-tracking" | "compaction-notice";
export function capabilitiesOf(ad: CapabilityAdvertisement): HostCapabilities; // existing shape, derived
export function missingCapabilities(ad: CapabilityAdvertisement): readonly MissingCapability[];
// capabilityLevel unchanged: B iff task-start is "hook".
```

`missingCapabilities`: `task-start` not `hook` gives `automatic-context`; `artifact-written` not `hook` gives
`artifact-capture`; `session-start` or `session-close` not `hook` gives `session-tracking`; `context-refresh`
not `hook` gives `compaction-notice`. Claude Code: every event `hook` except `checkpoint` and `command`
(`tool`). MCP-only: `session-start`, `task-start`, `checkpoint`, `session-close` are `tool`; the rest `none`.

### A.3 Fallback rule

A capability is delivered by the host or reported missing, never simulated (no transcript polling to fake a
session start, no disk scan to fake capture; policy section 11). Every pack served where something is missing
carries `capability: "reduced"` and a one-line notice (G). `brain hosts`, `brain install` and the snippet use
the same words, generated from `missingCapabilities`; for each `tool` event the snippet (4.5.2) names the tool.

### A.4 Adapter interface

```ts
export interface HostAdapter {
  readonly hostId: string;
  readonly advertisement: CapabilityAdvertisement;
  readonly capabilities: HostCapabilities;                              // capabilitiesOf(advertisement)
  readonly hookNames: Readonly<Partial<Record<LifecycleEvent, string>>>; // host's name per hook event
  handle(hostEvent: string, rawInput: string): string; // never throws or blocks; labelled data or host JSON only
}
```

`handle` keeps its current signature, so `createClaudeCodeAdapter` changes only by adding `advertisement`
and `hookNames`. An MCP-only adapter (`src/plugins/mcp-only/adapter.ts`, `createMcpOnlyAdapter(hostId)`) has
empty `hookNames` and a `handle` that returns `""`: it exists so the harness and `brain hosts` treat every
host the same way.

### A.5 Contract harness (4.1.2)

`tests/contract/harness.ts` exports `runContract(fixture)`; `tests/contract.test.ts` calls it once per
adapter. Rows are data; a new adapter adds a fixture, not tests.

A fixture is `{ name, make(service, cwd): HostAdapter, input(event, { sessionId, cwd, prompt }): string |
null, launchEnv }`: `input` builds the host-format hook input (null when not delivered by hook) and
`launchEnv` is the MCP server's environment on that host. The tool path is driven in-process: spy on `McpServer.prototype.registerTool` before `createMcpServer` and
keep the handlers (no production seam needed), then call them directly with schema-parsed input.

| Group | Rows | Expected |
| --- | --- | --- |
| In order | start, task x2, checkpoint (tool), artifact, close | One session row; prompt count 2; pack labelled and within cap; artifact tracked once; `ended_at` set |
| Missing | task without start; close without start; checkpoint without start | Task registers on first sight; close creates no row and does not throw; checkpoint registers lazily |
| Repeated | start x2 (resume); close x2; same prompt x2 | Same session id, `ended_at` cleared on resume; close idempotent; two prompt counts |
| Bad input | `""`, `not json`, `[]`, 1 MB string, `session_id: 42`, relative `cwd`, 5,000-char `cwd`, control characters | Returns `""` or a valid labelled block; never throws; no row holds the junk |
| Slow store | Second connection holds `BEGIN EXCLUSIVE`; store file missing; store not set up; kill switch | Hook returns within 2 s; knowledge-only or `""`; not set up gives the one line at `session-start` only; kill switch leaves the store's mtime unchanged |
| Honesty | For every event with delivery `none` or `tool` | The harness never fakes the hook; the pack from the tool path has `capability: "reduced"` and the notice names each missing capability; with all `hook`, `capability: "full"` and no notice |

Claude Code passes every row. The MCP-only fixture passes "Missing", "Repeated", "Bad input" (through
`register_session`), "Slow store" and "Honesty".

## B. `register_session` (4.1.3)

### B.1 Schema

```ts
inputSchema: z.object({
  role: z.string().trim().max(60).regex(/^[\p{L}\p{N} ._-]*$/u).optional()
    .describe("Your role, if you have one (for example reviewer)."),
})
// handler: guarded(() => service.registerProcessSession({ ...where(undefined), role, client }))
```

Description: "Tell Project Brain this session has started, so other sessions on the project can see it and
you are told what they are doing. Call it once at the start, before get_context. Safe to call again. Takes
no session id: this server knows which session it is." No `session`, `host`, `hostSessionId` or `cwd`
argument. `client` is the MCP `initialize` client name (`server.server.getClientVersion()?.name`), set by the
host, cut to 40 characters of `[A-Za-z0-9 ._-]`, used only in the audit detail and the reply, never in an
identity. Reply (`RegistrationResult`): `{ session, adopted, project: { id, name } | null, capability,
notice, others: SessionItem[] (max 3, public view), next }`, where `next` says writes from this server are
filed under this session without passing it.

### B.2 Service behaviour (`session-ops.ts`, `registerProcessSession`)

1. `requireEnabled`; store not set up gives the not-set-up refusal (section E).
2. Adoption first (B.3). If an adopted host session exists: heartbeat it, create nothing, `adopted: true`.
3. Otherwise `registerSession(db, { host: "mcp", hostSessionId: processSessionId, cwd: where.cwd, role })`.
   The folder is the server's launch folder only; a claimed folder is not accepted (Phase 2 rule: writes are
   filed by the host-reported folder). Repeat calls are a heartbeat; `role` is set only at first registration.
4. `others` = `otherLiveSessions(project, ownSessionId, 3)` through `publicView`.
5. Audit `session.registered` with `{ host: "mcp", client }`.

Also: `get_context` heartbeats the process session if registered (no registration on a read), and on stdio
close the server ends its own process session (best effort); otherwise a busy MCP-only session shows as
"recent" after 30 minutes. Caps: the id is `sessionIdFor("mcp", <random UUID per process>)`, so a process
owns at most one row; the existing per-session daily caps apply to its writes. Limitation (Q6): a host that
starts servers outside the project folder (Claude Desktop) gets a no-project session.

### B.3 Adoption becomes host-bound (fixes F2)

`HostSession` gains `adoptFrom?: string`. The server sets it from `PROJECT_BRAIN_HOST` in its launch
environment when that names a registry host whose advertisement has `session-start: "hook"`; otherwise it is
unset and **nothing is adopted**. `plugin/.mcp.json` adds `"PROJECT_BRAIN_HOST": "claude-code"`;
`brain install` for other hosts writes `PROJECT_BRAIN_HOST=<id>` into the entry's env (json-merge) or the
printed command. `hostSessionFor(db, cwd, host)` adds `AND host = ?`; its three callers (`actingSession`,
`hostActingSession`, the chat-decision check) pass `where.hostSession.adoptFrom`, and with it unset return
null. Chat approval additionally requires `PROJECT_BRAIN_HOST=claude-code`.

### B.4 Why the Phase 3 own-session rules still hold

- Identity comes only from the transport. `register_session` takes no id, so the row it can create is fixed
  by the host prefix `mcp` and a UUID the process generated: it cannot equal any hook session's id (different
  prefix) or another process's id.
- `host = 'mcp'` rows are excluded from `hostSessionFor`, so a registered process session can never be adopted
  by another process, and can never be the session a chat-approval ticket is bound to (tickets bind to the
  adopted non-`mcp` session whose hook showed the prompt).
- `Actor = { adopted session or own row, process id }` is computed exactly as before; `isOwn` matches either.
  Registering changes neither: in the plugin case it returns the adopted session; in the MCP-only case the
  own row is the one `actorOf` would have registered lazily on the first write anyway.
- No named-session input anywhere in the learning tools is added. F11 is unchanged.

Tests: register twice, one row; two processes in one folder, two rows, no adoption; an MCP-only server
beside a live Claude Code session adopts it only with `PROJECT_BRAIN_HOST=claude-code`; a registered process
session cannot satisfy a ticket or decide its own proposal; register, checkpoint, seen by a second session.

## C. No-bypass test (4.1.4)

Two parts in `tests/no-bypass.test.ts`; both must fail on a violation.

**Static import rule.** Parse every file under `src/mcp/`, `src/cli/`, `src/plugins/`, `src/index.ts` and
`src/install/` with `ts.createSourceFile` (TypeScript is a dev dependency); collect static imports, dynamic
`import()` and `require()`. Type-only imports (`import type`, `isTypeOnly`) are exempt. Allowed value
imports: `src/service/**`, `src/render/**`, `src/domain/**`, `src/config/**`, `src/install/**`,
`src/plugins/**`, `src/sessions/validate.ts` (enum constants), `src/safety/hash.ts`, npm packages and
`node:` built-ins **except** `node:sqlite`. Forbidden: `src/storage/**`, `src/learning/**`,
`src/sessions/ledger.ts`, `src/sessions/delta.ts`, `src/retrieval/**`, `src/artifacts/**`, `node:sqlite`.
The rule list is a table at the top of the test; a failure names the file and the import. Setup therefore
creates and probes the store through two new service functions (D.5), not by opening SQLite itself.

**Behavioural coverage.** Capture every MCP tool (spy, as in A.5; with grant and chat-approval variants so
all register) and every CLI command (a new exported `CLI_COMMANDS`, itself checked against the `switch`).
Each needs a row `{ name, input }` or the test fails, so nothing is added uncovered. Each row runs against a
recording `Proxy` around a temp-store service and passes when a service method was called. The static rule
proves "nothing else"; this part proves every entry point is wired. Exempt, with reasons in the table:
`help`, `hosts`, json-merge `install`/`uninstall` (host config only).

## D. `brain setup` (4.3.1 to 4.3.3)

All logic lives in `src/install/setup.ts` (pure planning plus an `apply` step through injected fs and
service functions); `cli/main.ts` only asks and prints.

### D.1 Store resolution changes (`src/config/store-path.ts`)

Failures gain `code: "not-configured" | "bad-config" | "not-absolute"`; a config `storeDir` that is relative,
drive-relative (`C:foo`) or UNC is `bad-config`. `resolveStorePath` takes `allowDevFallback`; `runCli` passes
`false` for `hook` and `mcp`, so an installed plugin, in place or cached, never reaches the dev store. Other
commands: Q3 (recommended `false` everywhere; the dev store only by `--store`).

### D.2 Flow at a terminal

A refused path prints the reason (D.3) and asks again; three refusals exit 1 with nothing written. The
backup question appears only when `findDevRepoRoot(moduleDir)` finds a dev `brain.db`.

```
Project Brain setup
Where should the store live? It holds what Project Brain learns. It stays on this PC.
Press Enter for C:\Users\user\.project-brain, or type a full path:
A development store is at D:\APPDEV\Agents\pwm-system\.project-brain (18 entries, 6 projects).
The real store will not use it. Make a dated backup beside it, for comparison? Type yes, or Enter to skip:
Add a "brain" command you can run from any folder? Type yes, or Enter to skip:
```

Then one summary of every write, and one typed yes:

```
This will:
  1. Back up D:\APPDEV\Agents\pwm-system\.project-brain\brain.db to brain.db.v6-20261121T101500.manual.bak (beside it).
  2. Create C:\Users\user\.project-brain and an empty store in it (brain.db, schema v6).
  3. Write C:\Users\user\.config\project-brain\config.json:
       { "version": 1, "storeDir": "C:\\Users\\user\\.project-brain", "setupAt": "2026-11-21T10:15:00.000Z" }
  4. Write C:\Users\user\AppData\Roaming\npm\brain.cmd and ...\brain (shown in full below).
After this, every Project Brain session on this PC uses this store. Uninstall never deletes it.
Type yes to do all of this:
```

Steps run in that order; each step's result is printed; a failure stops the run and says what was done
(the config is written only after the store opened and migrated, so a half run never points sessions at a
missing store). Last line: `Done. Check it with: brain doctor` (from 4.2; until it exists, `brain status`).

### D.3 Path rules (`validateStorePath(input, paths): Ok | Refused`)

`paths` is injected (`home`, `appData`, `localAppData`, `tmp`, `forbiddenRoots`, `hostPluginDirs`,
`devRepoRoot`), so every rule is testable against temp folders.

1. Trim; strip one pair of surrounding quotes (Explorer's "Copy as path"). `~`, `%VAR%` and `$VAR` are not
   expanded: refuse with "type the full path". Empty means the default.
2. Absolute with a drive: `^[A-Za-z]:\\`. Refuse rooted-without-drive (`\foo`), drive-relative (`C:foo`),
   device paths (`\\?\`, `\\.\`) and **UNC** (`\\server\share`): the store runs SQLite in WAL mode, which
   needs every process on one host with shared memory; network filesystems break it. A mapped network drive
   cannot be detected reliably from Node, so the summary always says "the folder must be on a local disk".
3. Refuse a segment that is a reserved device name (`CON`, `NUL`, `PRN`, `AUX`, `COM1`-`9`, `LPT1`-`9`, with
   or without extension), ends in a dot or space, or contains `<>:"|?*` or a control character. At most 200
   characters (the store adds `brain.db-wal` and backup names).
4. Normalise: `path.win32.resolve`, drive letter upper-case, no trailing separator. Compare with a key that is
   the lower-cased normalised path. Containment is "equal, or starts with the root plus `\`" on keys, so
   `D:\APPDEV\vaults-old` is not under `D:\APPDEV\vaults`.
5. Aliases: `fs.realpathSync.native` the nearest existing ancestor (junctions, symlinks) and test both
   spellings; also compare `dev`/`ino` (`statSync(..., { bigint: true })`) of each existing ancestor with the
   forbidden roots', which catches `subst` drives and junctions the string test misses.
6. Refuse: `D:\APPDEV\vault`, `D:\APPDEV\vaults` and below; host plugin folders (`~\.claude\plugins` whole,
   plus a new optional `HostSpec.pluginDirs`); any Project Brain source checkout (covers the dev store); a
   drive root; `%WINDIR%`, `%ProgramFiles%`, `%ProgramFiles(x86)%`; `os.tmpdir()` and below. Warn only inside
   another git working tree ("make sure it is ignored").
7. Target: missing (created recursively); an existing file is refused; an empty folder is used; a non-empty
   folder only when `probeStore` (D.5) finds a store no newer than this build ("Use the existing store at X
   (12 entries, schema v6)"; an older one migrates with the usual `.bak`). Anything else: "not empty and not a
   Project Brain store".

Refusal texts name the rule, for example: `D:\APPDEV\vault\pb is inside D:\APPDEV\vault, which is synced to
the VPS. Project Brain data never goes there.`

### D.4 Config file

`~/.config/project-brain/config.json` (path unchanged), shown in D.2: `version`, `storeDir`, `setupAt`. Read:
BOM tolerated; no `version` means 1; a higher one makes setup refuse to rewrite. Unknown fields are kept.
Write: export `writeAtomic` from `write-config.ts` and harden it (temp file in the same folder, `fsyncSync`,
`renameSync`, up to five retries over 500 ms on `EPERM`/`EBUSY`, which antivirus causes on Windows). Then
setup re-resolves through `resolveStorePath` and opens the store once: a written config is a proven config.

### D.5 Service additions (so setup never imports storage)

`probeStore(dir)` returns `missing | empty-folder | store | foreign | newer-schema` with counts and schema,
opening `brain.db` read-only without migrating. `initStore(dir)` creates and migrates (`openDb` plus close).
The dev backup is the existing `backup()` on a service built with `storeFlag` = the dev store: once the config
exists, plain `brain backup` backs up the **real** store.

### D.6 Rerun and non-interactive form

| Situation | At a terminal | `--store <p> --yes` without a terminal | No `--yes` |
| --- | --- | --- | --- |
| No config, valid new or empty target | Flow D.2 | Creates store and config; no shim; `--backup-dev` allowed | Prints the plan; writes nothing |
| Config already names this store, store present | "Already set up: store at X (N entries)." Offers only a missing shim. Exit 0 | Same text, exit 0, writes nothing | Same |
| Config names a different store | Shows old and new; old store kept untouched; typed yes | **Refused**: "changing the store needs the owner at a terminal" | Plan only |
| Target is an existing non-empty store | Summary says "use existing"; typed yes | **Refused** (F4) | Plan only |
| Configured store missing on disk | Says so; offers to create it at the same path or choose another | Refused | Plan only |

Idempotence test: running setup twice writes the config once (mtime and bytes unchanged on the second run).

### D.7 The `brain` command (shim)

Contents (generated from `process.execPath` and `io.bundlePath` at setup time; the absolute node path avoids
another `node` on PATH, and herd's nvm puts one there):

```bat
@echo off
rem project-brain shim v1. Written by brain setup; remove with: brain setup --remove-shim
"C:\Program Files\nodejs\node.exe" "D:\APPDEV\Agents\pwm-system\plugin\server\brain.mjs" %*
```

```sh
#!/bin/sh
# project-brain shim v1. Written by brain setup; remove with: brain setup --remove-shim
exec "C:/Program Files/nodejs/node.exe" "D:/APPDEV/Agents/pwm-system/plugin/server/brain.mjs" "$@"
```

`brain.cmd` serves PowerShell and cmd (PATHEXT); `brain` (LF endings, no extension) serves Git Bash, which
does not run `.cmd` by bare name. Setup refuses paths containing `"`, `%`, `!`, `^`, `&`, `|`, `<`, `>` in
either baked path (they break `cmd` quoting).

Where (Q2). Recommended: `%APPDATA%\npm`, which is already on the user PATH here and on Git Bash's PATH, so no
PATH edit is needed; setup refuses if `brain` or `brain.cmd` already exists there and is not ours. The
alternative is `%LOCALAPPDATA%\Programs\project-brain\bin` plus one user-PATH entry: read the raw value with
`(Get-Item HKCU:\Environment).GetValue('Path', $null, 'DoNotExpandEnvironmentNames')`, append once
(case-insensitive, trailing-slash-insensitive compare), write back as `ExpandString`, broadcast the change;
never `setx` (truncates at 1,024 characters). Either way the owner opens a new terminal afterwards.

Receipt `~/.config/project-brain/shim.json`: `{ version: 1, files: [{ path, sha256 }], pathEntryAdded }`.
`brain setup --remove-shim` (terminal, typed yes) deletes a file only if its hash still matches, removes only
the PATH entry it added, then the receipt; anything changed is left and reported. Host uninstall never
touches the shim. If the bundle moves (Q1 option 2), rerunning setup rewrites the shim; `brain doctor`
reports a shim whose target is missing.

### D.8 Interactivity and flags

"Terminal" is the existing `io.interactive`. Without one and without `--yes`, setup prints the plan and adds
`No interactive terminal was detected. In Git Bash this can happen under mintty; run brain setup from
PowerShell or Windows Terminal.` (F9). New switches: `remove-shim`, `backup-dev`.

## E. Not set up (4.3.4)

One constant in `src/render/pack-text.ts`:
`NOT_SET_UP = "Project Brain is not set up: run brain setup in a terminal."` and, for `bad-config`,
`"Project Brain's config file <path> is not valid: run brain doctor."`.

- `read()`/`write()` in the service: when resolution fails with `not-configured` or `bad-config` they throw
  `NotSetUpError(message)`. When the source is `user-config` and `brain.db` is missing, reads and writes throw
  `StoreMissingError` ("The store at X is missing. Nothing was written. Run brain doctor."); it is never
  recreated (F5). `flag` and `env` sources keep create-on-first-write (tests rely on it).
- `session-start` hook: `renderSessionStart` prints exactly `[label] NOT_SET_UP [end label]` when
  `status.store.resolved` is false. No session is registered.
- `user-prompt-submit`, `post-tool-use`, `pre-tool-use`, `session-end` hooks: print nothing. One line per
  session, not per prompt.
- MCP tools: `guarded` maps `NotSetUpError`/`StoreMissingError` to a reply whose text is the message alone,
  with `isError: true`. `get_context` returns an empty pack with `notice: NOT_SET_UP` (not the current
  `NO_STORE` text, which wrongly says "connected"). `brain_status` still answers, with `problem` set.
- Resolution runs per call, so a server already running picks the store up as soon as the owner runs setup;
  no restart needed (test it).
- Never a guessed location: no dev fallback (D.1), no default folder used without setup.

Tests (`tests/not-set-up.test.ts`, empty temp home): each hook event; every MCP tool (the no-bypass rows);
the bundle spawned with `USERPROFILE`/`HOME` = the temp home, from `plugin/server` in place and from a fake
`<tmp>\.claude\plugins\cache\project-brain\project-brain\0.1.0\server` copy.

## F. Claude Code, the reference host (4.4)

### F.1 What is run

Marketplace name and plugin id come from `.claude-plugin/marketplace.json` and `plugin.json` (both
`project-brain`), never typed. Install (first two) and uninstall (last two, in this order: removing the
marketplace first would uninstall the plugin as a side effect, F7), all user scope:

```
claude plugin marketplace add "D:\APPDEV\Agents\pwm-system" --scope user --json
claude plugin install project-brain@project-brain --scope user --json
claude plugin uninstall project-brain@project-brain --scope user --json
claude plugin marketplace remove project-brain --scope user --json
```

State is read before and after with `claude plugin marketplace list --json` and `claude plugin list --json`
(both confirmed to exist; the second reports `installPath`, `version`, `enabled`, `scope`).

### F.2 `brain install --host claude-code`

1. Preconditions: store resolved from `user-config` and present, else refuse "run brain setup first". Find
   `claude` with `where.exe claude`; take the first `.cmd`/`.exe`. Read `claude --version`.
2. Skip steps already done (marketplace `project-brain` present with this source; plugin installed and
   enabled). A marketplace named `project-brain` with a **different** source is refused, not replaced.
3. Show, then a typed yes **at a terminal**; without one it prints and runs nothing, even with `--yes`
   (json-merge hosts accept `--yes` without a terminal today: Q5).

```
Host: Claude Code 2.1.330
These commands will run. Each changes Claude Code's own user settings (~/.claude/settings.json and ~/.claude/plugins/):
  claude plugin marketplace add "D:\APPDEV\Agents\pwm-system" --scope user
  claude plugin install project-brain@project-brain --scope user
The plugin is read in place from D:\APPDEV\Agents\pwm-system\plugin: changes to that folder reach every new session.
It finds the store only through C:\Users\user\.config\project-brain\config.json (C:\Users\user\.project-brain).
Stop starting sessions with --plugin-dir; that would load the plugin twice.
Type yes to run them:
```

4. Run each through a new `CliIo.run(file, args, { timeoutMs }): { code, stdout, stderr }` seam (tests stub
   it). On Windows: `spawnSync(process.env.ComSpec, ["/d", "/s", "/c", quotedCmdLine], { windowsVerbatimArguments: true })`
   where every argument comes from the fixed list above and the repo path is checked against the D.7
   character rule. Timeout 120 s each. Parse the `--json` last line; show the human result.
5. If install fails after add succeeded, say so, keep the marketplace, write the receipt with what happened,
   and give the retry command.
6. Verify with `claude plugin list --json`: `project-brain@project-brain` enabled. Record `installPath`.
7. Receipt `~/.config/project-brain/claude-code.json`: `{ version: 1, installedAt, claudeVersion,
   marketplace: { name, source, addedByUs }, plugin: { id, scope, installedByUs, installPath } }`, written
   atomically like the config.

### F.3 `brain uninstall --host claude-code`

Same show-then-typed-yes. Runs only the steps the receipt says Project Brain did (`addedByUs`,
`installedByUs`); without a receipt it shows both commands, says they were not run by `brain install`, and
still asks. Afterwards it prints a receipt of its own and deletes the stored one:

```
Removed: project-brain@project-brain (user scope), marketplace project-brain.
Untouched: the store at C:\Users\user\.project-brain (N entries), the config file, the brain command
(remove it with brain setup --remove-shim), Claude Code's other plugins and settings.
Start a new Claude Code session for this to take effect.
```

### F.4 How the installed copy finds the store

Only through the user config: `.mcp.json` and `hooks.json` set no store path; `hook` and `mcp` never use the
dev fallback (D.1); `PROJECT_BRAIN_HOME` stays an explicit override for tests and other hosts. `brain status`
and `brain doctor` show `source: "user-config"`. Tests: H2's not-set-up bundle test plus H3's stubbed runs.

### F.5 Updates (Q1)

- **Option 1, in place (the plan as written).** No update step or version bump: current files load at each
  session start or `/reload-plugins`. Risk F1(b). Mitigation: `pnpm build` writes `brain.mjs` to a temp file
  and renames it (esbuild writes in place today); `bundle.test.ts` still guards staleness.
- **Option 2, a cloned copy of committed work.** Add the marketplace as the git URL
  `file:///D:/APPDEV/Agents/pwm-system`; Claude Code clones it and copies the plugin into
  `~/.claude/plugins/cache/project-brain/project-brain/<version>/`, so sessions run committed code only.
  Update: `claude plugin marketplace update project-brain`, then `claude plugin update
  project-brain@project-brain`, effective only when `plugin.json` `version` changes (or is removed, so the
  commit decides); `brain install --host claude-code` compares versions and offers it. **Unverified** whether
  `marketplace add` accepts a local `file://` URL: check live first. 4.4.2's "plugin cache" holds only here.

Both are reversed by F.3; only the shown text and the update offer differ.

## G. Reduced capability in packs (4.5.1)

`ContextPack` gains `capability: "full" | "reduced"` and `capabilityNotice: string | null` (one line naming
what the host misses; null when full). Pack `version` stays 1; the fields are additive. The service decides;
transports only say which channel they are: `Where` gains `channel?: { host: string; via: "hook" | "tool" |
"cli" }`. The hook adapter passes `{ host: "claude-code", via: "hook" }`; the MCP
server passes `{ host: process.env.PROJECT_BRAIN_HOST ?? "unknown", via: "tool" }`; the CLI passes `via:
"cli"` and gets `full` (the owner is not a host). The level comes from a new `levelOf(hostId)` in
`install/hosts.ts` (`today`); `unknown` and unlisted ids are `reduced`. Missing capabilities come from the
host's advertisement (A.2); hosts with no adapter use the MCP-only one.

Notice (one line, under 200 characters), for example:
`Reduced capability on Codex CLI: nothing is added automatically and written plans are not captured. Call
register_session once, then get_context at the start of each task.`

The notice is rendered inside the labelled block and counted in `estimatedTokens`; the resolver's budget is
`maxTokens` minus the notice's estimate, so a reduced pack is still within 1,500 tokens. Tests per level:
Claude Code hook (full, no notice), Claude Code tool with `PROJECT_BRAIN_HOST=claude-code` (full), a level-A
host (reduced, its name, its missing list), no env (reduced, "this host"), not set up (reduced plus
`NOT_SET_UP`), and a cap test with a pack that fills the budget.

## H. Engineer hand-offs

Order: **H2 first** (it owns store resolution and the service storage functions everyone depends on), then
**H1 and H3 in parallel**. These files are shared by region, H2's part landing first; nothing else overlaps.

| File | H2 | H1 | H3 |
| --- | --- | --- | --- |
| `src/service/brain-service.ts` | `storePath`, `read`, `write`, `status`, `userConfigFile` default, `probeStore`, `initStore` | `getContext` channel and capability stamping only | none |
| `src/cli/main.ts` | `setup` command, new switches, `CLI_COMMANDS`, `allowDevFallback`, `userConfigFile` from `io.home` | none | the claude-code branch of `install()`, `CliIo.run` |
| `src/render/pack-text.ts` | `NOT_SET_UP`, `renderSessionStart` not-set-up branch | `renderPack` notice line | none |
| `src/plugins/claude-code/hooks.ts` | silent non-start hooks when not set up | `advertisement`, `hookNames`, `channel` | none |
| `src/mcp/server.ts` | `guarded`/`failure` mapping of the not-set-up errors | everything else | none |
| `src/install/hosts.ts` | `pluginDirs` field (setup's path rule) | `levelOf`, `PROJECT_BRAIN_HOST` in entries | none |

### H1. Lifecycle contract, `register_session`, no-bypass, reduced packs (4.1.1, 4.1.2, 4.1.3, 4.1.4, 4.5.1)

Own files: `src/plugins/contract/host-adapter.ts`, new `src/plugins/mcp-only/adapter.ts`,
`src/service/session-ops.ts`, `src/service/learning-ops.ts` (three adoption call sites only),
`src/sessions/ledger.ts` (`hostSessionFor`), `src/domain/pack.ts`, `src/retrieval/resolve.ts` (budget),
`plugin/.mcp.json`; shared regions above; tests `tests/contract/harness.ts`, `tests/contract.test.ts`,
`tests/no-bypass.test.ts`, `tests/session-security.test.ts`, `tests/hooks.test.ts`.

- A's types and doc header; `capabilities` derived; existing hook tests pass unchanged. Harness: Claude Code
  passes every A.5 row, MCP-only the fallback rows.
- `register_session` per B; the B.4 tests pass; Phase 3 security tests pass once their `hostSession` gains
  `adoptFrom: "claude-code"` where they expect adoption.
- C's two tests; adding `import { openDb }` to `server.ts` makes them fail (checked once, reverted).
- Packs carry `capability`/`capabilityNotice` per G; per-level and cap tests pass.

### H2. Setup and not-set-up (4.3.1 to 4.3.4)

Files: `src/config/store-path.ts`, new `src/install/setup.ts`, new `src/install/shim.ts`,
`src/install/write-config.ts` (export and harden `writeAtomic`), `brain-service.ts`, `cli/main.ts`,
`pack-text.ts`, `hooks.ts`, `server.ts`, `hosts.ts` (regions above), `src/index.ts` (`localAppData` in
`CliIo`); tests
`src/install/setup.test.ts`, `src/config/store-path.test.ts`, `tests/not-set-up.test.ts`,
`src/cli/main.test.ts`.

- Each D.3 refusal tested on temp folders (vault/vaults with case and drive-letter variants, a junction into a
  fake vault, UNC, device path, reserved name, plugin cache, source checkout, temp, foreign non-empty folder,
  existing file, newer schema). D.6 as one table-driven test; rerun writes the config once.
- Dev backup opens with the dev store's counts; the new store has zero entries.
- Shim bytes match D.7; `--remove-shim` removes only unchanged files and its own PATH entry; a foreign
  `brain.cmd` is never overwritten.
- E with an empty temp home for every hook and tool; F5 refuses writes; the bundle in place and from a fake
  cache folder reports not set up; F6 fixed and tested.

### H3. Claude Code install and uninstall (4.4.1, 4.4.2; 4.4.3/4.4.4 are live checks)

Files: new `src/install/claude-code.ts` (plan, run, receipt, uninstall; pure over the `run` seam),
`src/cli/main.ts` (claude-code branch, `CliIo.run`), `src/index.ts` (real `run`, after H2), `scripts/build.mjs`
(atomic write, if Q1 is option 1), `plugin/commands/search.md` (if Q7); tests `src/install/claude-code.test.ts`
and its own `describe` in `src/cli/main.test.ts`.

- Dry run prints exactly F.1/F.2; refuses without a terminal and for a foreign `project-brain` marketplace;
  skips done steps. Stubbed runs: both succeed; install fails after add (partial receipt, retry text);
  uninstall order and receipt-driven skipping; uninstall receipt text. Spawn goes through `ComSpec`; a repo
  path with `&` is refused.
- Live, once, with the owner: install; a fresh session without `--plugin-dir` shows the block from the real
  store; the commands work; uninstall and reinstall leave `brain.db` hash-identical.

## I. Open questions for the owner

1. **Q1 Install mode**: in place (live edits reach every session; the plan as written) or a cloned committed
   copy (safer; version bump per update; `file://` unverified). Recommended: try option 2 live, else option 1.
2. **Q2 Shim folder**: `%APPDATA%\npm` (no PATH edit; npm's folder, recommended) or own folder plus PATH entry.
3. **Q3 Dev fallback**: remove for every command (recommended) or keep for the CLI before setup. Hooks and MCP
   lose it either way.
4. **Q4 Non-interactive setup**: only a fresh store with no existing config (recommended), or full `--yes`.
5. **Q5** Should json-merge host installs also require a terminal (recommended, later)?
6. **Q6** Servers started outside the project folder get a no-project session. Accept a claimed folder for
   non-private projects, or keep refusing (recommended)?
7. **Q7** Add `/project-brain:search` and drop `expand` from 4.4.3, or build an expand operation?

## Owner decisions on the open questions (2026-11-21)

These decisions override anything above that conflicts with them.

| Question | Decision |
| --- | --- |
| Q1 Install mode | **Clone committed work.** Register the repo through a `file:///D:/APPDEV/Agents/pwm-system` git URL, so Claude Code installs a copy of committed work only. Check live that Claude Code accepts the URL. If it does not, fall back to reading the plugin in place, with an atomic bundle build, and record the fallback in the evidence |
| Q2 Shim folder | **`%APPDATA%\npm`**, which is already on PATH. Write `brain.cmd` and a Git Bash `brain` script there. Check the hash before removing them |
| Q3 Dev fallback | **Remove it everywhere.** Hooks, MCP and the CLI all need a configured store, or an explicit `--store` or `PROJECT_BRAIN_HOME` |
| Q4 Non-interactive setup | **Fresh store only.** Without a TTY, setup may only create a new empty store when no config exists. Anything else needs the owner at a terminal |
| Q5 Direct-edit host installs at a terminal | Default taken: later (not in Phase 4) |
| Q6 Hosts started outside the project folder | Default taken: keep refusing a folder the agent names |
| Q7 Commands for 4.4.3 | Default taken: add `/project-brain:search` and drop `expand` |
