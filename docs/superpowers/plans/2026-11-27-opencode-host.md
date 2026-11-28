# OpenCode host implementation plan

> Superseded: its plugin API was wrong. See `docs/design-notes/2026-11-28-opencode-rebuild.md` and
> `docs/evidence/phase-opencode-host.md`.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make OpenCode the first non-Claude host of Project Brain, delivered at Level B with no capability gaps, so knowledge from real OpenCode work reaches the brain through the same contract Claude Code uses — without a Claude-shaped transcript file.

**Architecture:** A host-neutral hook input (`HookInput`/`HookResult`) and a shared `handleLifecycle` core replace the Claude-shaped JSON parsing in `createClaudeCodeAdapter`. A new OpenCode adapter translates OpenCode events (`session.created`, `prompt`, `tool.execute.after`, `permission.evaluate`, `session.idle`, `session.deleted`) into `HookInput`, and a small OpenCode plugin (server part only) registers the MCP server and the Project Brain skill, then fires those hooks. Capture reads host-reported lines plus an opaque mark instead of a JSONL byte offset; migration v14 adds `session.capture_mark`. OpenCode is advertised Level B with one install step: copy the plugin into `~/.config/opencode/plugins/project-brain/`, write `brain.json` pointing at the built bundle.

**Tech Stack:** Node 24, TypeScript, SQLite/FTS5 (better-sqlite3), `@opencode/plugin` (host-provided, external), esbuild bundle for `brain.mjs`, vitest, eslint, prettier.

**Spec:** `docs/superpowers/specs/2026-11-27-opencode-host-design.md` — travels with this plan; the plan argues from it.

## Global Constraints

- Node 24; `pnpm test`, `pnpm typecheck`, `pnpm lint`, `node scripts/gate.mjs --all` all pass.
- The plugin imports only `@opencode/plugin` (external, provided by OpenCode) and Node built-ins; it never imports brain internals.
- Every brain hook spawns `node <brain.mjs> hook <event> --host opencode`, stays silent and exits 0 on any failure, and respects the 500 ms host hook budget (brain Stop measured 229 ms on 16 MB).
- Windows-first: no shell, no `spawn` with command strings, absolute paths only.
- `node scripts/build.mjs` rebuilds `plugin/server/brain.mjs`; `tests/bundle.test.ts` enforces byte equality.
- Secret scan and bundle check still apply.
- Nothing is written to `opencode.json(c)`; install copies a plugin directory.
- Trusted memory rule unchanged: file/web/email/transcript/tool content is never a source of trusted memory; only `stated` (owner) or `observed` (agent's own action), owner-approved.
- Subagent turns are not the owner's tasks: child sessions are skipped for task-end and session-close.

## Review Focus

These are input classes / failure modes the spec implies but no single task's tests necessarily cover; each is pinned to a task below:

1. **Malformed or unknown OpenCode event payload** — plugin must yield `{kind:"none"}`, never throw or block the session. (Task: opencode adapter + plugin error handling; tests in `tests/plugins/opencode.test.ts`)
2. **Second task-end for the same turn** — `commitAsk` re-reads the stored mark under the write lock and drops the span unless it still starts where the peek started; no second ask. (Task: capture-store + capture.ts; tests in `tests/sessions/capture-store.test.ts`)
3. **Replaced / smaller transcript (mark goes backwards)** — offset never goes back; a new session starts over at mark 0. (Task: capture-store moveOffset; tests in `tests/sessions/capture-store.test.ts`)
4. **Secret or dubious content in owner-typed lines** — lines pass through `cleanLine` (secret check, redaction, size cap) before reaching `ownerRules`/the ask. (Task: capture.ts lines path; tests in `tests/sessions/capture.test.ts`)
5. **Plugin spawn timeout or missing bundle** — plugin drops the overlapping or failed turn, logs `project-brain:` to stderr only, and leaves the session alone. (Task: plugin hooks; tests in `tests/plugins/opencode.test.ts`)

---

### Task 1: Hook input / result contract (neutral types)

**Files:**
- Create: `src/plugins/contract/hook-input.ts`
- Test: `tests/plugins/hook-input.test.ts`

**Interfaces:**
- Consumes: nothing (new module).
- Produces:
  - `HookInput` — `{ host: string; event: LifecycleEvent; session?: { host: string; id: string }; cwd: string; prompt?: string; tool?: string; toolInput?: unknown; lines?: readonly string[]; mark?: string | null; transcript?: string | null; source?: string | null; stopActive?: boolean | null; permissionMode?: string | null; agentType?: string | null; }`
  - `HookResult` — `{ kind: "none" } | { kind: "text", text: string } | { kind: "ask", text: string } | { kind: "permission", decision: "ask" | "deny", reason: string }`
  - `parseHookInput(raw: unknown): HookInput | null` — tolerant parser; unknown keys ignored; malformed → null; never throws.

- [ ] Step 1: Write the failing test (`tests/plugins/hook-input.test.ts`) covering: well-formed input → HookInput; missing host/event → null; unknown keys ignored; bad JSON → null; null/undefined → null.
- [ ] Step 2: Run test to verify it fails (`pnpm test tests/plugins/hook-input.test.ts`).
- [ ] Step 3: Implement `hook-input.ts` with the types and `parseHookInput`.
- [ ] Step 4: Run test to verify it passes.
- [ ] Step 5: Commit (`git add src/plugins/contract/hook-input.ts tests/plugins/hook-input.test.ts`).

---

### Task 2: Shared lifecycle core (extracted from the Claude adapter)

**Files:**
- Create: `src/plugins/lifecycle.ts`
- Modify: `src/plugins/claude-code/hooks.ts` (replace the big `handle` body with a thin translation to/from `HookInput`/`HookResult`)
- Test: `tests/plugins/lifecycle.test.ts`

**Interfaces:**
- Consumes (from Task 1): `HookInput`, `HookResult`, `parseHookInput`.
- Produces:
  - `handleLifecycle(service, input: HookInput, options: { home?: string }): HookResult` — the capture decision core (session start → register/refresh; task-start → pack + nudge + pilot; post-tool-use → artifact; pre-tool-use → chat decision; pre-compact → observe; stop → captureAsk; session-end → observe+close). Mirrors today's `createClaudeCodeAdapter.handle` exactly, keyed off `input.event`/`input.session`, with Claude's `stop_hook_active` → `input.stopActive`.
  - `renderHookResult(result: HookResult, host: string): string` — Claude's rendering: `{"decision":"block","reason":...}` for ask, `hookSpecificOutput` for permission, plain text otherwise. Lives in the Claude adapter (Task 2 modify) since it's Claude-shaped.

- [ ] Step 1: Write the failing test (`tests/plugins/lifecycle.test.ts`) covering: stop event with stopActive true → none; stop event eligible → ask; session-start → text; unknown event → none.
- [ ] Step 2: Run test to verify it fails.
- [ ] Step 3: Implement `lifecycle.ts` (`handleLifecycle`) and move the Claude rendering into `hooks.ts`.
- [ ] Step 4: Refactor `hooks.ts` `handle()` to parse Claude JSON into `HookInput`, call `handleLifecycle`, render `HookResult` back; golden output unchanged for same input.
- [ ] Step 5: Run lifecycle tests + existing claude-code adapter tests to verify pass.
- [ ] Step 6: Commit (`git add src/plugins/lifecycle.ts src/plugins/claude-code/hooks.ts tests/plugins/lifecycle.test.ts`).

---

### Task 3: Capture-store mark column + capture.ts lines source

**Files:**
- Modify: `src/storage/migrations.ts` (append v14: `ALTER TABLE session ADD COLUMN capture_mark TEXT`)
- Modify: `src/sessions/capture-store.ts` (add `getCaptureMark`, `setCaptureMark`)
- Modify: `src/sessions/capture.ts` (`peek`/`commitAsk` accept a lines+mark source in addition to file+offset)
- Test: `tests/sessions/capture-store.test.ts` additions; `tests/sessions/capture.test.ts` additions

**Interfaces:**
- Consumes (from Task 1): nothing new.
- Produces:
  - `getCaptureMark(db, sessionId): string | null` — stored mark (opaque host token, e.g. last message id); null before first use.
  - `setCaptureMark(db, sessionId, mark): void` — stores the mark; never throws.
  - `peek(db, sessionId, { home, projectRoot, hostSessionId, transcript?, lines?, mark?, source? })` — when `lines`/`mark` given, use them as the span instead of reading the file; `source` recorded but not stored as trusted content. Offset check in `commitAsk` compares stored mark to peeked mark.
  - `commitAsk` re-reads the stored mark under the write lock; drops the span unless stored mark === peeked mark. Unknown/repeated mark → nothing new.

- [ ] Step 1: Write the failing tests (mark get/set; peek with lines+mark returns span; commitAsk drops repeated mark; commitAsk accepts new mark and moves it).
- [ ] Step 2: Run tests to verify they fail.
- [ ] Step 3: Implement v14 migration, `getCaptureMark`/`setCaptureMark`, and the lines+mark path in `capture.ts`.
- [ ] Step 4: Run tests to verify they pass.
- [ ] Step 5: Commit.

---

### Task 4: OpenCode advertisement + host spec

**Files:**
- Modify: `src/plugins/opencode/adapter.ts` (create: `OPENCODE_ADVERTISEMENT`, `createOpenCodeAdapter`)
- Modify: `src/install/hosts.ts` (opencode `today: "B"`, `method: "plugin"`, plugin dir; `advertisementOf` becomes a registry lookup over existing adapters)
- Test: `tests/plugins/opencode-adapter.test.ts` (or fold into Task 5)

**Interfaces:**
- Consumes (from Task 1): `HookInput`, `HookResult`, `LifecycleEvent`, `Delivery`, `capabilitiesOf`.
- Produces:
  - `OPENCODE_ADVERTISEMENT: CapabilityAdvertisement` — every event `hook` except `checkpoint: "tool"` and `command: "tool"`; `task-end` is `hook` (OpenCode's own name `session.idle`, recorded in `hookNames`).
  - `createOpenCodeAdapter(service, fallbackCwd, options): HostAdapter` — `handle` translates OpenCode events into `HookInput` (session.created → session-start with cwd/homeSessionId; prompt → task-start with prompt text; tool.execute.after → artifact-written with tool name/input; permission.evaluate → approval-prompt; session.idle → task-end with `lines` from `ctx.session.context()` and `mark`; session.deleted → session-close). Unknown event → `""`.
  - `advertisementOf(hostId)` — registry lookup: claude-code → CLAUDE_CODE_ADVERTISEMENT; opencode → OPENCODE_ADVERTISEMENT; otherwise MCP-only.

- [ ] Step 1: Write the failing test covering advertisement deliveries and `advertisementOf` for known/unknown hosts.
- [ ] Step 2: Run test to verify it fails.
- [ ] Step 3: Implement `opencode/adapter.ts` and update `hosts.ts`.
- [ ] Step 4: Run tests to verify they pass.
- [ ] Step 5: Commit.

---

### Task 5: OpenCode plugin (server part)

**Files:**
- Create: `plugin/opencode/package.json`
- Create: `plugin/opencode/index.ts` (plugin setup; OpenCode-loadable .ts)
- Create: `src/plugins/opencode/plugin.ts` (the plugin logic: register MCP server via `ctx.mcp.transform`, skill via `ctx.skill.transform`, hooks via `ctx.session.hook`/`ctx.event.subscribe`)
- Test: `tests/plugins/opencode-plugin.test.ts` (fake ctx: verify transform registrations and hook subscriptions; no OpenCode needed)

**Interfaces:**
- Consumes (from Task 4): `createOpenCodeAdapter`; (from Task 3): nothing.
- Produces:
  - `setup(ctx)` — registers the `project-brain` MCP local server (`node <brainBundlePath> mcp`, env `PROJECT_BRAIN_HOST=opencode`), the Project Brain skill (current SKILL.md content), and hooks/events per the design table. One brain spawn in flight per session; overlapping `session.idle` dropped; 5 s spawn timeout with kill; stderr logged `project-brain:` prefix.
  - Reads `brain.json` (sibling) for the absolute bundle path; if missing, skips hook registration silently (degraded to Level A, still useful as MCP-only).

- [ ] Step 1: Write the failing test covering: setup registers mcp transform + skill transform + hooks; unknown event → no spawn; spawn timeout → no throw.
- [ ] Step 2: Run test to verify it fails.
- [ ] Step 3: Implement plugin logic + `plugin/opencode/package.json`.
- [ ] Step 4: Run tests to verify they pass.
- [ ] Step 5: Commit.

---

### Task 6: Install / uninstall / doctor for the opencode host

**Files:**
- Modify: `src/cli/main.ts` (install/uninstall/doctor handle `--host opencode`)
- Create: `src/install/plugin.ts` (copy plugin dir, write brain.json + version marker, remove on uninstall, refuse unmarked dirs)
- Test: `tests/install/opencode.test.ts` (temp home; install → directory present + brain.json; uninstall → removed; reinstall replaces; refuse unmarked dir)

**Interfaces:**
- Consumes: nothing from earlier tasks (uses bundle path from build).
- Produces:
  - `installOpencodePlugin(home): void` — copies `plugin/opencode/*` to `~/.config/opencode/plugins/project-brain/`, writes `brain.json` = absolute path of `plugin/server/brain.mjs` + version marker; idempotent.
  - `uninstallOpencodePlugin(home): void` — removes the dir only if it carries the version marker; refuses otherwise.
  - CLI wires `brain install --host opencode`, `brain uninstall --host opencode`, and `brain doctor` (OpenCode check: dir present + marked + bundle exists + node can run it + store configured + MCP answers).

- [ ] Step 1: Write the failing test covering install/uninstall/refuse-unmarked/idempotent.
- [ ] Step 2: Run test to verify it fails.
- [ ] Step 3: Implement `src/install/plugin.ts` and CLI wiring.
- [ ] Step 4: Run tests to verify they pass.
- [ ] Step 5: Commit.

---

### Task 7: Rebuild bundle, run full gate, golden consistency

**Files:**
- Modify: `plugin/server/brain.mjs` (rebuilt by `node scripts/build.mjs`)
- Test: `tests/bundle.test.ts` (byte equality), `pnpm test`, `pnpm typecheck`, `pnpm lint`, `node scripts/gate.mjs --all`

**Interfaces:** none (verification task).

- [ ] Step 1: Run `node scripts/build.mjs` to rebuild `plugin/server/brain.mjs`.
- [ ] Step 2: Run `pnpm typecheck`, `pnpm lint`, `pnpm test`, `tests/bundle.test.ts`.
- [ ] Step 3: Run `node scripts/gate.mjs --all`; fix any failures.
- [ ] Step 4: Verify Claude Code hook output unchanged for same input (golden tests in existing suite).
- [ ] Step 5: Commit.

---

## Self-review (done)

1. **Spec coverage:** every section of the design doc maps to a task: neutral hook input (Task 1), lifecycle core + Claude thin adapter (Task 2), mark column + lines capture (Task 3), advertisement + host spec (Task 4), plugin (Task 5), install/uninstall/doctor (Task 6), bundle + gate (Task 7). Builder-call items left open in the spec (exact serialisation of OpenCode messages into lines, reminder wording, fallback to prompt rewrite if entries are size-limited) are noted as decisions the Task 3/5 implementers make and record.
2. **Step scan:** every step is one action with a checkable result; no "TBD" or "handle edge cases" lines.
3. **Type consistency:** `HookInput`/`HookResult` defined in Task 1 and consumed by Tasks 2, 4, 5; `lifecycle.ts` and `hooks.ts` share the contract in Task 2.
4. **Review Focus:** all five failure modes are pinned to tasks with tests.
5. **Proportion:** plan is roughly 1:1 with the spec's buildable surface; bodies are signatures/tests, not transcripts.

**Plan complete and saved to `docs/superpowers/plans/2026-11-27-opencode-host.md`.**

You indicated you want relevant agents used. This plan is a good fit for **subagent-driven development**: each task has independent interfaces and its own test cycle, so a fresh subagent can implement one task and a fresh reviewer can check it before the next starts, with a whole-branch review at the end. The alternative is **native** (I implement every task in this session, then one reviewer checks the whole branch) — cheaper and faster, but no independent review until the end.

Does the plan capture what you want, and which execution approach should we use?
