# Vision Wave 3: Skills, Constraints, Hand-off — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Skills keep a track record, blocked commands become known constraints and reach the owner through a
hand-off queue, risky actions are asked about, agents see each other's unverified findings, and a new agent gets a
class card and a kit for its role.

**Architecture:** All new state is in tables beside the entries (schema 18); existing revisions are not rewritten.
Command reading and tier rules are pure code in `src/actions/`, reached by hooks only through the service. The
pre-tool hook can only add context, ask or deny; its result type has no way to express "allow". The notice board is
a read view over open proposals, not a second store.

**Tech Stack:** TypeScript 6, Node 24, `node:sqlite`, Zod 4, MCP SDK, Vitest 5, esbuild.

**Spec:** `docs/superpowers/specs/2026-11-30-original-vision-completion-design.md` (Wave 3), with `Tab 1.md`
sections 3b, 3c, 3e, 6 and `Implementation plan.md` slices 2.5 to 2.8 and 3.5 to 3.8 as the source.

## What exists already (do not rebuild)

| Capability | Today | Wave 3 adds |
| --- | --- | --- |
| Skills | entry type `skill`, triggers, `fits`, variants, helpful and harmful marks | origin, uses, outcomes, notes, ranking, review flag |
| Constraints | entry type `constraint`, `critical`, `get_constraints`, pitfall proposals | command rule with an action, learning, hook, events |
| Findings | `submit_finding` queues a proposal no pack shows | board view, verification with evidence |
| Pre-tool hook | Claude Code only, three approval tools | a second matcher for shell and risky MCP tools |
| Class card | `instanceCard` (task matched) and `projectCard` (identity only) | stack, decisions, locations, constraints, not task bound |
| Role | echoed in the task frame, not used | role profiles for the subject kit |
| Decisions | type `decision`, supersede with reason, owner-only approval | rationale view, effective date, reversed state |
| Evidence | `evidence_reference` pointers on proposals | verification records |
| Hand-off | nothing | queue |

## Global Constraints

- Work only in worktree `D:\APPDEV\Agents\pwm-system-wave3`, branch `wave3/skills`, from `fda443f`. Never run
  `pnpm build` or `scripts/build.mjs` in `D:\APPDEV\Agents\pwm-system`: Claude Code runs
  `plugin/server/brain.mjs` from that checkout, so a build there is live and can migrate the real store (schema 17).
  Never push.
- No command may run the worktree bundle, or any code of this branch, against the real store at
  `C:\Users\user\.project-brain`. Tests use temp stores. Anything run by hand sets `PROJECT_BRAIN_HOME`,
  `USERPROFILE` and `HOME` to a fresh temp folder first. `pnpm brain` is never run without them.
- Store schema goes 17 → 18 by appending one migration. It reaches the live store only after the owner agrees.
- Every build, typecheck, lint and test command runs through `C:/Users/user/.agentrun/agentrun run -- …`;
  typecheck, lint and test are separate runs.
- No new dependency or model. No `--no-verify`. The commit gate needs the rebuilt bundle in each source commit
  (`agentrun run -- pnpm build`, in the worktree only).
- Memory never executes a command and never grants permission. No code path prints `permissionDecision: "allow"`.
  No stored text is ever passed to a shell.
- Redaction before every write; every write audited; approval boundaries, private-project and sensitive rules
  unchanged; the kill switch turns every new hook and tool off.
- Nothing from a command's output or error text is stored. Learned text comes from the fixed class table, or holds
  the program and subcommand only (`commandName` in `src/sessions/observe.ts`).
- A hook never fails or blocks a session because of an error. The tier is decided before the store is read, so a
  locked store cannot drop an ask. Where Project Brain is not set up or is disabled, hooks say nothing.
- A hook behaviour is advertised for a host only after a live check shows it. Others get the `check_action`
  fallback and say so.
- Critical constraints are never cut silently: one that does not fit is named.
- Existing benchmark and held-out fixtures do not change. If one fails, stop and report.

## Owner questions (the default is built unless the owner answers otherwise)

Ask before the task named. All four change what the owner is asked or sees.

| # | Question | Default in this plan | Before |
| --- | --- | --- | --- |
| Q1 | Which deletes does the hook ask about? | Every delete, except when all targets are literal paths inside the OS temp folder | Task 2 |
| Q2 | A tier 2 action in `bypassPermissions` or `dontAsk` mode | Answer `ask`; where the live probe shows no prompt, `deny` and point to `request_handoff` | Task 4 |
| Q3 | A constraint learned from a failure, before approval | Queued proposal; meanwhile the hook mentions it as unconfirmed, context only, for 30 days | Task 6 |
| Q4 | Who may mark a finding verified | Another session than the poster, with file or command-result evidence, or the owner; it stays unapproved | Task 8 |

### Owner answers (2026-12-04)

The owner answered all four with the recommended option:

- Q1: the hook asks about every delete except when all targets are literal paths inside the OS temp folder.
- Q2: in `bypassPermissions` and `dontAsk`, answer `ask`; where the live probe shows that no prompt appears,
  `deny` and point to the hand-off queue.
- Q3: a constraint learned from a failure is a queued proposal; until approval the hook mentions it as
  unconfirmed, context only, for 30 days.
- Q4: a finding may be marked verified by a session other than the poster with file or command-result evidence,
  or by the owner; it stays unapproved.

## Calls made in this plan (owner to check)

| Call | Why |
| --- | --- |
| A `hand-off` rule only adds context; `ask-first` and `never` rules ask | `never` means never automatically; the owner at the prompt still decides |
| A hand-off is marked done only by the owner at a terminal | Tab 1: the user runs it and marks it done |
| The queue surfaces as a message after `request_handoff`, a session-start line and `brain handoff` | A shell profile change waits for wave 4, where it is shown first |
| Tier 2 "anything outside the allowlist" waits for wave 4 | There is no allowlist yet |
| Tier 0 and tier 1 add nothing | The host already shows diffs and its own prompts |
| Only Claude Code gets the pre-tool hook in this wave | OpenCode's `permission.evaluate` was probed, not built; host work is wave 5 |
| A command rule is words (program and subcommand), never a regular expression | Reviewable, no runaway matching |
| Changing or removing an existing command rule is decided at a terminal | Weakening a restriction is the owner's call |
| A poor skill is labelled and flagged, never suppressed | "flagged at review rather than silently reused" |
| Skill text stays within the 600 character entry limit; longer scripts are named by path | No second content store |
| A replacement decision with a future effective date names the old one until that date | One active entry per chain stays true |

## Review Focus

1. A tier 2 command hidden by composition: `a && rm -rf x`, `bash -c '…'`, `agentrun run --shell bash -c '…'`,
   `powershell -Command "…"` → asked. `git commit -m "rm -rf"` and `grep "npm publish" f` → not asked (Task 2).
2. Locked or corrupt store, or a 100 KB command, at the pre-tool hook → answers inside the time limit; a tier 2
   command is still asked (Tasks 2, 4).
3. A secret inside a hand-off command or a failing command → refused, or reduced to program words; in no table,
   audit row or export (Tasks 5, 6).
4. A failure that only prints a permission phrase (`grep "Access is denied" log`, a failing test whose output
   quotes it) → no constraint learned (Task 6).
5. A private project's notices, hand-offs, rules and skill notes seen from outside → none shown or named
   (Tasks 5, 7, 8).

## File map

| New file | Holds |
| --- | --- |
| `src/actions/command.ts`, `tiers.ts`, `failures.ts` | command reading, tiers, failure kinds and command classes; no store |
| `src/domain/action.ts` | shared types and Zod shapes: rules, checks, hand-offs, tiers |
| `src/memory/constraints.ts`, `skills.ts`, `decisions.ts` | records and rules over the new tables |
| `src/sessions/handoff.ts` | the queue |
| `src/learning/board.ts` | notices and verification |
| `src/retrieval/class-card.ts`, `roles.ts` | class card, role profiles |
| `src/render/action-text.ts` | hook verdicts and messages |
| `src/service/action-ops.ts` | service methods for the above, so `learning-ops.ts` does not grow |

---

### Task 0: Prepare the worktree

- [ ] In the worktree: `pnpm install --frozen-lockfile`; check `git config core.hooksPath` is `scripts/hooks`.
- [ ] Baseline typecheck, lint, test, each through agentrun. Record run ids. Expected: all pass.
- [ ] Commit this plan: `docs: plan vision wave 3`.

Baseline (2026-12-04, `fda443f`): typecheck `20261204-171433-a14d15` exit 0; lint `20261204-171443-76be75` exit 0;
test `20261204-171523-f7d235` exit 1 (1331 passed, 2 failed, 2 skipped): `memory-files` "refreshes from the
session-start hook" (hook time budget) and `opencode-installed` (database is locked). Both files passed on their
own in `20261204-171741-36ef24` (64 of 64), so they are load-dependent and not from this wave.

### Task 1: Schema 18

**Files:** Modify `src/storage/migrations.ts`, `src/storage/store.ts` (`privacyDelete`),
`src/storage/remove-project.ts`, `src/sessions/ledger.ts` (`deleteSession`). Test: `tests/wave3-schema.test.ts`.

**Tables (v18):**
- `entry_action(entry_id, revision, action IN ('hand-off','ask-first','never'), commands TEXT /*JSON*/, instead TEXT NULL)`, primary key `(entry_id, revision)`, references `entry_revision`
- `constraint_event(id, entry_id → entry, kind IN ('surfaced','blocked','passed','handoff-done'), session_id NULL, project_id NULL, at)`, unique `(entry_id, kind, session_id)` where session is not null
- `handoff(id, project_id NULL → project, session_id NULL, host, command, reason, entry_id NULL → entry, state IN ('open','parked','done','cancelled'), worked INTEGER NULL, note DEFAULT '', created_at, updated_at, seen_at NULL)`
- `skill_record(entry_id PRIMARY KEY → entry, origin, notes DEFAULT '')`
- `skill_outcome(id, entry_id → entry, revision, outcome IN ('success','failed'), note DEFAULT '', session_id NULL, project_id NULL, source IN ('owner','agent'), at)`
- `finding_verification(id, proposal_id → proposal, session_id NULL, source IN ('owner','agent'), kind, pointer, digest NULL, at)`
- `decision_record(entry_id PRIMARY KEY → entry, effective_at NULL, reversed_at NULL, reversal_reason NULL)`
- `project_stack(project_id → project, item)`, primary key both
- `review_item` rebuilt (SQLite cannot change a CHECK; follow the v6 pattern) with reasons `poor-skill` and
  `constraint-passed` added. Every row, id, index and `review_assessment` reference is preserved.

- [ ] Failing tests: `migrates a v17 store changing no existing row` (full row dumps of every v17 table);
  `keeps review items and their assessments through the rebuild`; `accepts the two new reasons and refuses an
  unknown one`; `forgetting an entry removes its action, events, skill and decision rows and empties hand-offs that
  name it` (command, reason, note, `entry_id`); `project remove succeeds with a row in every new table`;
  `session delete leaves no row naming the session` (set to NULL on events, outcomes and verifications; the
  session's hand-offs deleted).
- [ ] Run `C:/Users/user/.agentrun/agentrun run -- pnpm exec vitest run tests/wave3-schema.test.ts`. Expected: FAIL.
- [ ] Implement; move schema-version pins from 17 to 18 only where a test states the current version.
- [ ] Run again, then the whole suite. Expected: PASS. Commit `feat: add wave 3 tables`.

### Task 2: Read commands and rank actions

**Files:** Create `src/actions/command.ts`, `src/actions/tiers.ts`, `src/domain/action.ts` (types below).
Test: `tests/actions-tiers.test.ts`.

**Produces:**
```ts
export type Shell = "bash" | "powershell";
export interface Segment { readonly words: readonly string[]; readonly raw: string; readonly opaque: boolean }
export function readCommand(command: string, shell: Shell): readonly Segment[]
export type Tier = 0 | 1 | 2;
export type Danger = "delete" | "publish" | "send" | "pay" | "system-install";
export interface Ranked { readonly tier: Tier; readonly dangers: readonly Danger[] }
export function rankCommand(segments: readonly Segment[], ctx: { tempDir: string; cwd: string }): Ranked
export function rankTool(toolName: string): Ranked            // MCP tool names
export function startsWithCommand(segment: Segment, ruleCommand: string): boolean
```

**Rules:** split on `;`, `&&`, `||`, `|`, `&` and newlines, outside quotes. Strip `VAR=x` prefixes and these
wrappers, then read what they run (depth at most 4): `sudo`, `env`, `time`, `nohup`, `xargs`, `bash|sh -c`,
`powershell|pwsh -Command`, `cmd /c`, `agentrun run [--shell s -c]`. The program is its base name, lower case,
without `.exe|.cmd|.bat|.ps1`. Quoted arguments are read as commands only after a wrapper. Command substitution or
a variable in program position marks the segment `opaque` (not guessed). Only the first 20,000 characters are read;
a longer command is tier 2.

Tier 2 table (data in `tiers.ts`):
- delete: `rm`, `rmdir`, `del`, `erase`, `rd`, `remove-item`, `ri`, `git clean -f`, `git reset --hard`,
  `git branch -D`, `docker rm|rmi|volume rm|system prune`, `kubectl delete`, `terraform destroy`,
  `gh repo delete`, `DROP|TRUNCATE|DELETE FROM` in an argument of `psql|mysql|sqlite3`. Q1 exemption: every target
  is a literal absolute path inside `tempDir`.
- publish: `git push`, `npm|pnpm|yarn publish`, `cargo publish`, `twine upload`, `docker push`,
  `gh release create`, `vercel --prod`.
- send: `sendmail`, `mail`, `send-mailmessage`, `gh pr comment`, `gh issue comment`.
- pay: `stripe` with `create` on `charges`, `payouts`, `transfers` or `payment_intents`.
- system-install: `winget|choco|apt|apt-get|yum|dnf|brew install`, `npm|pnpm i|install|add` with `-g|--global`,
  `msiexec`, `install-module`, `new-service`, `sc create`, `reg add HKLM…`, `netsh`, `bcdedit`.
- MCP tools: the name after the last `__` is, or starts with followed by `_` or `-`: `delete|remove|trash`
  (delete), `send` (send), `publish` (publish), `pay|buy|purchase` (pay). The `project-brain` server is tier 0.

- [ ] Failing tests: one table row per entry above and per Review Focus 1 string, asserting tier and dangers;
  `a temp-only delete is not asked; temp plus project is`; `Remove-Item -Recurse in PowerShell is delete`;
  `a 100 KB command is tier 2 and ranked in under 100 ms`.
- [ ] Fail → implement → pass → commit `feat: rank commands by action tier`.

### Task 3: Constraints carry an action

**Files:** Create `src/memory/constraints.ts`. Modify `src/domain/action.ts`, `src/domain/entry.ts`,
`src/domain/learning.ts`, `src/storage/store.ts`, `src/learning/proposals.ts`, `src/service/learning-ops.ts`
(`needsOwner`), `src/render/pack-text.ts` (`entryLine`, `renderDecisionPrompt`), `src/domain/pack.ts`,
`src/mcp/server.ts` (`ProposalShape`), `src/sessions/capture.ts` (owner hint "I'll run that one myself").
Test: `tests/constraint-rules.test.ts`.

**Produces:**
```ts
export const CommandRule = z.object({
  action: z.enum(["hand-off", "ask-first", "never"]),
  commands: z.array(line(60, "A command")).min(1).max(12),   // words only, no shell syntax
  instead: line(300, "instead").optional(),
});
// EntryInput.action?: CommandRule  (optional, no default; type "constraint" only)
// EntryRecord.action: CommandRule | null;  PackEntry.action?: CommandRule
// ProposedEntry.action?: CommandRule;  EntryPatchInput.action?: CommandRule | null
export interface RuleMatch { readonly ref: string; readonly action: CommandRule["action"]; readonly text: string; readonly instead: string | null; readonly confirmed: boolean }
export function matchingRules(db: BrainDb, project: ProjectRecord | null, segments: readonly Segment[], now: Date): RuleMatch[]
export function recordConstraintEvent(db: BrainDb, w: { entryId: string; kind: "surfaced" | "blocked" | "passed" | "handoff-done"; sessionId: string | null; projectId: string | null }): "recorded" | "already"
export function lastHit(db: BrainDb, entryId: string): string | null
```

**Rules:** a new revision keeps the rule unless the patch changes it (`null` removes). An entry without a rule
hashes exactly as before. `matchingRules` reads active, approved, non-sensitive, unsuppressed constraints of the
instance, the project's domains and the project, with effective confidence ≥ 2 or critical; critical first, at most
5. "Never do X" arrives as an ordinary proposal with `sourceClass: stated` (a host that cannot prove the owner's
words stores it as `observed`, as today). Decision prompts show the action, commands and `instead`. `needsOwner`
returns "a change to a command rule" for any revision, supersede or import edit that alters or drops a rule.

- [ ] Failing tests: `an entry without a rule keeps its v17 content hash` (re-seeding the benchmark seed adds no
  revision); a rule on a fact is refused; a command holding `;` or `|` is refused; a text revision keeps the rule;
  chat approval of a new ordinary rule shows its commands; chat approval of a removal is refused; another project's
  rule does not match; a pack line reads "action: hand off" with `instead`.
- [ ] Fail → implement → pass → commit `feat: give constraints a command rule`.

### Task 4: Surface rules and ask before tier 2

**Files:** Create `src/service/action-ops.ts`, `src/render/action-text.ts`. Modify `src/service/brain-service.ts`,
`src/config/host-trust.ts`, `src/plugins/contract/host-adapter.ts`, `src/plugins/contract/hook-input.ts`,
`src/plugins/lifecycle.ts`, `src/plugins/claude-code/hooks.ts`, `src/plugins/opencode/adapter.ts`,
`src/plugins/mcp-only/adapter.ts`, `src/cli/main.ts` (hook event names, `brain check "<command>"`),
`src/mcp/server.ts` (`check_action`), `plugin/hooks/hooks.json`, `tests/learning-security.test.ts`,
`tests/contract.test.ts`, `tests/contract/harness.ts`, `tests/no-bypass.test.ts`, `tests/mcp-stdio.test.ts`.
Test: `tests/tool-check.test.ts`.

**Produces:**
```ts
export interface ActionCheck { readonly tier: Tier; readonly dangers: readonly Danger[]; readonly rules: readonly RuleMatch[]; readonly storeRead: boolean }
// BrainService
checkAction(request: Where & { tool: string; input: unknown; hostSession?: HostSessionRef }): ActionCheck
// src/render/action-text.ts
export function verdictOf(check: ActionCheck, permissionMode: string | undefined): { decision: "ask" | "deny" | null; reason: string | null; context: string | null }
// HookResult gains
| { kind: "tool"; event: "PreToolUse" | "PostToolUse" | "PostToolUseFailure" | "SubagentStart"; decision?: "ask" | "deny"; reason?: string; context?: string; notice?: string }
// LIFECYCLE_EVENTS gains "tool-check", "tool-result", "subagent-start"; MissingCapability gains "action-check"
// src/config/host-trust.ts
export const NO_PROMPT_MODES: ReadonlySet<string>
```

**Rules:** decide `ask` when the tier is 2 or a confirmed `ask-first` or `never` rule matches; per Q2 it becomes
`deny` in a mode in `NO_PROMPT_MODES` (initially `dontAsk`, `bypassPermissions`; the probe of Task 12 confirms or
empties it). Matching rules go in a labelled context block of at most 600 tokens; unconfirmed ones read
"unconfirmed, seen to fail before". A surfaced confirmed rule records `surfaced`. The reason shown to the user is
fixed words plus the matched segment through `inline`, at most 200 characters. No rule and tier below 2 → empty
output. `hooks.json` adds a second `PreToolUse` group, matcher
`Bash|PowerShell|mcp__.*__(delete|remove|trash|send|publish|pay|buy|purchase)([_-].*)?`, running
`hook pre-tool-check`, timeout 10; the approval group stays first and unchanged. The safety test changes to assert
two groups, the first exactly as before.
Fallback: hosts without the hook name "no pre-tool check" in the reduced notice (still under 200 characters), and
their skill text (Task 11) says to call `check_action` before deleting, publishing, sending, paying, installing,
or running a command that has failed on rights before.

- [ ] Failing tests: tier 2 in `default` → `ask` JSON; in a no-prompt mode → `deny` naming `request_handoff`;
  `ls` → empty; `hand-off` rule → context only; `ask-first` → ask; `no verdict ever contains "allow"` (over the
  whole tier table); `a locked store still asks for rm -rf`; garbage stdin and kill switch → empty; OpenCode and
  MCP-only advertisements report `action-check` missing; `check_action` returns the same rules.
- [ ] Fail → implement → pass → commit `feat: surface constraints and ask before risky actions`.

### Task 5: Hand-off queue

**Files:** Create `src/sessions/handoff.ts`. Modify `src/domain/action.ts`, `src/service/action-ops.ts`,
`src/mcp/server.ts`, `src/cli/main.ts`, `src/retrieval/resolve.ts`, `src/domain/pack.ts`,
`src/render/pack-text.ts`, `src/render/action-text.ts`, `src/plugins/lifecycle.ts`,
`src/plugins/claude-code/hooks.ts`, `plugin/hooks/hooks.json` (`PostToolUse` on the `request_handoff` tool,
running `hook tool-result`), `src/config/limits.ts` (`maxHandoffs: 3`), `tests/limits-pin.test.ts`,
`tests/no-bypass.test.ts`, `tests/mcp-stdio.test.ts`. Test: `tests/handoff.test.ts`.

**Produces:**
```ts
export interface Handoff { id: number; projectId: string | null; sessionId: string | null; host: string; command: string; reason: string; entryId: string | null; state: "open" | "parked" | "done" | "cancelled"; worked: boolean | null; note: string; createdAt: string; updatedAt: string }
export function requestHandoff(db: BrainDb, w: { projectId: string | null; sessionId: string | null; host: string; command: string; reason: string; entryId: string | null }): { outcome: "queued" | "already"; id: number } | { outcome: "refused"; note: string }
export function listHandoffs(db: BrainDb, filter: { projectId?: string | null; states?: readonly Handoff["state"][] }): Handoff[]
export function setHandoff(db: BrainDb, id: number, state: "done" | "parked" | "cancelled", w: { by: "owner" | "agent"; worked?: boolean; note?: string }): Handoff
// ContextPack.handoffs?: readonly Handoff[]
```
MCP: `request_handoff {command, reason, entryId?, session?, cwd?}`, `list_handoffs {cwd?}`,
`park_handoff {id, note}`. CLI: `brain handoff` (all projects at the owner's terminal; otherwise the current
folder's only), `brain handoff done <n> [--failed] [--note "…"]`, `brain handoff park|cancel <n> [--note "…"]`.

**Rules:** the command is at most 2,000 characters and is refused, never redacted, if it looks secret or redaction
would change it ("tell the user in chat instead"). The same open command in a project → `already`. At most 20 open
per project. Agents may only park, with a note. `done` and `cancel` need the owner at a terminal; `done` without
`--failed` on a hand-off naming a rule records `handoff-done` and an owner `restated` signal (confidence +1).
Packs and session start of that project show open and parked items, and done ones the project has not been shown
yet ("done by you: resume from there"; sets `seen_at`), inside the token limit, dropped before critical entries.
After `request_handoff`, Claude Code shows the user `systemMessage`: "Hand-off N waiting: <command>. Run it, then:
brain handoff done N". Where that hook is missing, the tool result asks the agent to say the same line.

- [ ] Failing tests: refusals (secret, `password=` argument, over length, 21st item); duplicate; an agent cannot
  mark done (no MCP route; CLI without a terminal refused); done raises effective confidence by 1; the next pack
  shows a done item once; private project items invisible from outside; a newline or end label in a command is
  defused in the pack and the message.
- [ ] Fail → implement → pass → commit `feat: queue blocked commands for the owner`.

### Task 6: Learn constraints from failures

**Files:** Create `src/actions/failures.ts`. Modify `src/service/action-ops.ts`, `src/memory/constraints.ts`,
`src/plugins/claude-code/hooks.ts`, `src/plugins/contract/hook-input.ts` (`error?: string`, `failed?: boolean`),
`src/plugins/lifecycle.ts`, `src/cli/main.ts`, `plugin/hooks/hooks.json` (`PostToolUse` and `PostToolUseFailure`
on `Bash|PowerShell`, running `hook tool-result` and `hook tool-failure`), `src/learning/review.ts` (headline for
`constraint-passed`). Test: `tests/constraint-learning.test.ts`.

**Produces:**
```ts
export type FailureKind = "permission" | "interactive";
export function failureKind(segments: readonly Segment[], error: string): FailureKind | null
export interface CommandClass { readonly id: string; readonly commands: readonly string[]; readonly text: string; readonly instead: string }
export function classOf(segment: Segment, kind: FailureKind): CommandClass | null
// BrainService
reportToolResult(request: Where & { hostSession?: HostSessionRef; tool: string; command: string; failed: boolean; error?: string; background: boolean; interrupted: boolean }): { context: string | null }
```

**Rules:**
- Learn only from a failed, uninterrupted command. Permission phrases: `Access is denied`, `System error 5`,
  `requires elevation`, `run as administrator`, `UnauthorizedAccessException`, `a password is required`,
  `Operation not permitted`. Interactive: `is not a TTY`, `NonInteractive mode`, `requires an interactive`,
  `needs the owner at an interactive terminal`, `stdin is not interactive`. Bare `EPERM` or `EACCES` do not count.
  Commands that only read or print (`cat`, `type`, `grep`, `rg`, `findstr`, `get-content`, `echo`,
  `git log|show|diff`) and test runners never teach. With several segments, only a segment in a class table can be
  blamed; otherwise nothing is learned.
- Classes: `windows-admin` (netsh, sc, reg add, new-service, bcdedit, dism), `unix-root` (sudo, apt, apt-get,
  systemctl), `interactive-login` (gh auth login, gcloud auth login, npm login, ssh-keygen, docker login). A class
  is proposed at instance scope with its fixed text. Anything else: project scope, command = program and
  subcommand, text from a fixed template. Each is a non-critical `constraint`, `drift`, `sourceClass: observed`,
  rule action `hand-off`, sent through ordinary proposal intake (dedup, block list, daily cap).
- Q3: `matchingRules` also returns open proposals carrying a rule, made in the last 30 days, `confirmed: false`:
  instance class rules everywhere, project ones inside their project only. They never ask or deny.
- A failure matching a confirmed rule records `blocked` and, once per session, an agent `restated` signal.
- The failure context says: do not retry variants; compose the exact command; call `request_handoff`; continue with
  independent work, or park.
- A successful, non-background command matching a confirmed `hand-off` rule records `passed` and opens one
  `constraint-passed` review item ("the environment may have changed"). The rule is not changed.
  `brain close` or `brain archive` settles it.

- [ ] Failing tests: `a failed netsh with Access is denied queues one windows-admin constraint that also covers sc
  and reg add`; a second failure adds none; each Review Focus 4 input teaches nothing; a command with a token
  argument stores program words only (dump every table); a rejected one is never proposed again; success opens
  exactly one item; background success opens none; an unconfirmed rule gives context only.
- [ ] Fail → implement → pass → commit `feat: learn constraints from blocked commands`.

### Task 7: Skill records

**Files:** Create `src/memory/skills.ts`. Modify `src/retrieval/resolve.ts` (`compare`),
`src/memory/index-build.ts`, `src/learning/proposals.ts` (origin at approval), `src/domain/learning.ts`
(`ProposedEntry.origin?`), `src/service/action-ops.ts`, `src/mcp/server.ts` (`report_skill_outcome`),
`src/cli/main.ts` (`brain skill <id>`, `brain skill outcome <id> success|failed [--note]`,
`brain skill note <id> "…"`), `src/render/pack-text.ts`, `src/domain/pack.ts`, `src/config/tuning.ts`,
`src/learning/review.ts`, `tests/no-bypass.test.ts`. Test: `tests/skill-records.test.ts`.

**Produces:**
```ts
export interface SkillRecord { origin: string; uses: number; lastUsed: string | null; succeeded: number; failed: number; recentNotes: readonly string[]; ownerNote: string; standing: "untried" | "mixed" | "proven" | "poor" }
export function skillRecordOf(db: BrainDb, entry: EntryRecord): SkillRecord
export function recordSkillOutcome(db: BrainDb, w: { entryId: string; outcome: "success" | "failed"; note: string; sessionId: string | null; projectId: string | null; source: "owner" | "agent" }): "recorded" | "refused"
export function skillRank(record: SkillRecord | null): -1 | 0 | 1
```

**Rules:** standing over the last 20 runs: fewer than 3 `untried`; success share ≥ 0.8 `proven`; < 0.5 `poor`;
else `mixed` (`TUNING.skillMinRuns: 3`, `skillProven: 0.8`, `skillPoor: 0.5`, `skillWindow: 20`). `skillRank` is 1
for proven, -1 for poor, 0 for everything else including non-skills; it is compared after coverage and before text
overlap, so a better match still wins and the order stays consistent. Same refusals as a mark (read-content source,
other project; a session's outcome on a skill it proposed is stored but not counted); at most 5 outcomes per
session per skill and 30 a day. A failure needs a note of at most 200 characters. Becoming `poor` opens one
`poor-skill` review item; superseding or archiving the skill closes it. Pack line: "used 7 times, 6 worked", or
"poor record: 1 of 4 worked; check before using". `get_entry` returns `record`. Default origin: "built in
<project>, <yyyy-mm>", or "added by the owner".

- [ ] Failing tests: thresholds at 2, 3 and over 20 runs; at equal coverage proven ranks above untried above poor;
  a higher-coverage poor skill still ranks first; exactly one review item; refusals and caps; a note with a secret
  is refused; the index orders skills the same way; the benchmark passes unchanged.
- [ ] Fail → implement → pass → commit `feat: keep skill records and rank skills by outcome`.

### Task 8: Notice board and verification

**Files:** Create `src/learning/board.ts`. Modify `src/retrieval/resolve.ts`, `src/domain/pack.ts`,
`src/render/pack-text.ts`, `src/service/action-ops.ts`, `src/service/learning-ops.ts` (the "appears in no context
pack" note), `src/mcp/server.ts` (`verify_finding`), `src/cli/main.ts` (`brain board`,
`brain verify <proposal> --evidence <kind>:<pointer>`), `src/config/limits.ts` (`maxNotices: 3`),
`tests/limits-pin.test.ts`, `tests/no-bypass.test.ts`. Test: `tests/notice-board.test.ts`.

**Produces:**
```ts
export interface Notice { proposalId: number; type: EntryType; text: string; host: string; when: string; verified: boolean; contradicts: string | null }
export function noticesFor(db: BrainDb, project: ProjectRecord | null, taskTokens: readonly string[], ownSessionIds: readonly string[], limit: number): Notice[]
export function verifyFinding(db: BrainDb, w: { proposalId: number; sessionId: string | null; source: "owner" | "agent"; evidence: EvidenceInput }): "verified" | "already" | "refused"
// ContextPack.notices?: readonly Notice[]
```

**Rules:** the board is open proposals of kind `new-entry` or `pitfall`, project or area scope of this project,
not sensitive, at most 14 days old, not posted by the asking session or its server process, sharing 2 topic words
with the task or matching a whole trigger. Failed attempts and new constraints are posted the same way. Rendered
under "Notice board (findings from other agents, not approved knowledge):", each "unverified" or "checked by
another agent with evidence, not approved". Never in the index, the class card, or across projects; no effect on
match class; dropped after recent activity and before session items. A proposal that is withdrawn, rejected or
approved leaves at once. Q4: `verify_finding` needs one evidence item of kind `file` or `tool` (command output or
test result), redacted as proposal evidence is; the posting session is refused; verification changes no proposal
status and no confidence. The owner's review queue shows the verification and its pointer.

- [ ] Failing tests: a second session sees it, the poster does not; no evidence → refused; `web` evidence →
  refused; self-verification refused; private and other projects see nothing; a poisoned end label is defused;
  rejection removes it; notices never displace a critical constraint; `search_memory` does not return a notice.
- [ ] Fail → implement → pass → commit `feat: show other agents' findings and verify them with evidence`.

### Task 9: Decision lifecycle

**Files:** Create `src/memory/decisions.ts`. Modify `src/domain/learning.ts` (`ProposedEntry.effectiveFrom?`, ISO
date), `src/learning/proposals.ts` (record at approval, restore on undo), `src/storage/store.ts`
(`reinstateEntry` clears a reversal), `src/retrieval/resolve.ts`, `src/render/pack-text.ts` (pack line, decision
prompt), `src/service/action-ops.ts`, `src/cli/main.ts` (`brain decisions [--project id]`,
`brain reverse <id> --reason "…"`), `tests/no-bypass.test.ts`. Test: `tests/decision-lifecycle.test.ts`.

**Produces:**
```ts
export type DecisionState = "proposed" | "approved" | "active" | "superseded" | "reversed" | "rejected";
export interface DecisionView { ref: string; state: DecisionState; rationale: string; effectiveAt: string | null; text: string }
export function decisionOf(db: BrainDb, entry: EntryRecord, now: Date): DecisionView
export function listDecisions(db: BrainDb, project: ProjectRecord, now: Date): DecisionView[]   // proposals included
export function reverseDecision(db: BrainDb, entryId: string, reason: string, actor?: string): void
```

**Rules:** derived on read, so older decisions need no backfill: rationale = the current revision's reason, else
the approving proposal's; effective = `effective_at`, else the revision date. `approved` means accepted with a
future date: shown "takes effect <date>", and if it replaced another, "until then follow <old id>". Reversal: the
owner at a terminal, reason required; archives the entry and records it. Nothing else (age, check, feedback,
agent) ever reverses a decision. `get_entry` returns `decision`.

- [ ] Failing tests: each state; a future date names the old id until the date, then not; undoing an approval
  removes the record; reversal needs a terminal and a reason; MCP offers no way to reverse; a decision made before
  schema 18 shows rationale and date.
- [ ] Fail → implement → pass → commit `feat: track the life of a decision`.

### Task 10: Class card and subject kit by role

**Files:** Create `src/retrieval/class-card.ts`, `src/retrieval/roles.ts`. Modify `src/retrieval/resolve.ts`,
`src/service/brain-service.ts`, `src/mcp/server.ts` (`get_class_card`), `src/cli/main.ts`
(`brain card [--project id]`, `brain project stack <id> <item>...` at the owner's terminal),
`src/plugins/lifecycle.ts`, `src/plugins/claude-code/hooks.ts`, `plugin/hooks/hooks.json` (`SubagentStart` →
`hook subagent-start`), `src/render/pack-text.ts`, `src/config/limits.ts` (`CARD_MAX_TOKENS = 600`),
`tests/no-bypass.test.ts`, `tests/mcp-stdio.test.ts`. Test: `tests/class-card.test.ts`.

**Produces:**
```ts
export interface ClassCard { project: string; purpose: string; stack: readonly string[]; locations: readonly string[]; decisions: readonly { id: string; text: string; effectiveAt: string }[]; constraints: readonly { id: string; text: string; critical: boolean }[]; omitted: number; omittedCritical: readonly string[] }
export function buildClassCard(db: BrainDb, project: ProjectRecord, now: Date): ClassCard
export const ROLE_PROFILES: Readonly<Record<string, readonly string[]>>
export function roleWords(role: string | undefined): readonly string[]
```

**Rules:** stack = owner-declared items, else the project's domains. Locations = project folders plus up to 5
active facts with a `path-exists:` verify. Decisions = effective, unreversed project decisions, newest first, at
most 8. Constraints = project and domain constraints, critical first, at most 8. No sensitive or suppressed entry;
non-critical ones below confidence 2 left out. Critical ones that do not fit 600 tokens are named by id. Delivered
at session start (before the index), at subagent start with the line "call get_context with your task and role",
and by `get_class_card`. A private project's card only from inside it.
Roles: `architect` (schema, architecture, interface, constraint), `ux` (design, interface, style, accessibility),
`reviewer` (review, convention, security), `tester` (test, verify, fixture), `backend` (api, database, schema),
`frontend` (frontend, component, style), `ops` (deploy, release, environment). With a known role, up to 3 ordinary
project or domain entries whose whole trigger is covered by task plus role words are added after the task matches,
inside the ordinary cap, marked "for the role <name>". A role never removes an entry, never widens scope, never
changes match class. An unknown role changes nothing.

- [ ] Failing tests: card sections and caps; 12 critical constraints → none unnamed; sensitive and other-project
  entries absent; an architect and a ux call on the same task get their own entries and nothing unrelated; no role →
  pack identical to before; subagent-start output is valid and empty with the kill switch.
- [ ] Fail → implement → pass → commit `feat: give agents a class card and a role kit`.

### Task 11: Export, skill text and prose

**Files:** Modify `src/storage/export.ts`, `plugin/skills/project-brain/SKILL.md`,
`src/plugins/opencode/SKILL.md`, `src/plugins/antigravity/SKILL.md`, `src/install/hosts.ts`
(`INSTRUCTIONS_SNIPPET`), `tests/fixtures/plugin-prose-reviewed.json`. Test: `tests/wave3-export.test.ts`.

**Rules:** export adds `constraints.md` (instance and domain constraints with action, `instead`, last hit),
`skills/<id>/skill.md` and `record.md` (origin, used, last_used, outcomes, notes), and rules inside project files.
No sensitive text, no project entry in shared files, folder names sanitised. Skill text: call `check_action` where
no hook does it; `request_handoff` instead of retrying, then continue or park; report skill outcomes; post
discoveries and failed attempts with `submit_finding`; verify another agent's finding only with evidence; as a
sub-agent call `get_class_card`, then `get_context` with a role.

- [ ] Failing tests: files exist with those fields; sensitive and private-project text absent from shared files;
  `brain import` of `constraints.md` still yields proposals only.
- [ ] Fail → implement → pass → commit `feat: export constraints and skill records`.

### Task 12: Policy, checks, live probe, evidence, review

**Files:** Modify `docs/operating-policy.md` (new 3.9 "Constraints, hand-off and action tiers", 3.10 "Notice board
and verification", 3.11 "Skills and decisions"; sections 6 and 8; the rule that an unapproved proposal appears in
no pack now excepts the notice board and Q3). Create `docs/evidence/vision-wave3.md`.
Test: `tests/wave3-end-to-end.test.ts`.

- [ ] Policy states the limits plainly: command reading is not a sandbox; aliases, scripts, variables and other
  tools can hide an action; the hook never grants anything.
- [ ] End-to-end over the bundled hook and bundled MCP server on a temp store built at schema 17: migration with a
  backup → session start with class card → failed netsh → proposal and hand-off → owner done → next pack → a second
  session sees a finding → verify → skill outcomes → decision reversal.
- [ ] Time `hook pre-tool-check` ten times on a temp store with 2,000 entries and 200 rules. Target: median under
  500 ms. If over, report before going on (a thin bundle like `read-hook.mjs` is the fallback).
- [ ] Live probe, only with the owner's go (it starts Claude Code runs): a throwaway folder with its own
  `.claude/settings.json` and a short probe script that is not Project Brain code and opens no store, with the
  installed Project Brain plugin disabled for that run. For `default`, `acceptEdits`, `plan`, `auto`,
  `bypassPermissions` and `-p`, record: does a hook `ask` prompt; is `additionalContext` seen; does the MCP matcher
  pattern fire; do `PostToolUseFailure` (field `error`), `SubagentStart` and `systemMessage` work, for Bash and
  PowerShell. Set `NO_PROMPT_MODES` from it. Any event not shown is advertised `none` for Claude Code, with its
  fallback. Without the owner's go, all new Claude Code events stay unverified and the note says so.
- [ ] build, typecheck, lint, test as separate agentrun runs. Record run ids.
- [ ] Write the evidence note: runs, probe results, timing, differences from this plan, and what was not verified
  (at least: no live plugin session of this build, no concurrent processes, OpenCode and Antigravity actions
  unhooked, tier table not exhaustive). Commit `docs: record wave 3 evidence`.
- [ ] Independent review of the whole branch by `Code Reviewer`, with a security pass on `src/actions/`, the hooks
  and the board; fix critical and important findings; re-check.
- [ ] Owner checkpoint. State: going live migrates the store 17 → 18 (a backup is made first); new prompts will
  appear before tier 2 actions; session start grows by up to 600 tokens; changed skill sentences need the owner's
  read (one from wave 2 is still unread unless done since); OpenCode and Antigravity need reinstalling. Merge and
  build in the main checkout only after the owner's go.

## Spec coverage

| Spec line | Tasks |
| --- | --- |
| Skill records: origin, uses, last used, outcomes, notes; ranking; poor record flagged | 7, 11 |
| Constraints with an action; permission, interactive and "never do X"; generalised; bumps; success flag | 3, 5, 6 |
| Hand-off queue in the terminal, done and resume or park | 5 |
| Action tiers; pre-tool hook surfaces constraints and asks for tier 2 | 2, 4 |
| Notice board, labelled unverified | 8 |
| Class card and role-based subject kit | 10 |
| Decision lifecycle with rationale and effective date | 9 |
| Evidence required to mark a finding verified | 8 |
| Wave end | 12 |

## Differences as built (2026-12-04)

| Task | Difference |
| --- | --- |
| 1-3 | `skill_outcome` has a `counted` column. Forgetting an entry cancels hand-offs not yet done. A command segment also carries its wrappers, input and an unread mark; more than four wrappers make it unread (tier 2). Substitutions are read in argument positions; heredocs are handled. `matchingRules` takes an optional folder; a rule that asks is never pushed out of the five shown; a pitfall keeps a command rule; reads guard against a missing table |
| 4 | `ActionCheck` has a `subject`; `check_action` reads only a current store and answers "not set up"; the reduced-host notice has a shorter fallback. `NO_PROMPT_MODES` is the setting for Q2: `dontAsk` and `bypassPermissions` answer `deny` until the probe shows otherwise |
| 4-6 | Claude Code advertises `tool-check` and `tool-result` as `hook` before any live check, against the global constraint. Setting them to `none` was tried (`20261204-184904-264405`): Claude Code then reports reduced capability and nine assertions change, one in `session-security`. Reverted; owner question |
| 5 | Parked items count toward the 20 and toward duplicates. An unknown or inapplicable `entryId` is refused. `park_handoff` takes a folder; `brain handoff --json`. Hand-offs are shown only in the current project and marked seen only by an agent host or session start. The waiting one is found by the command text |
| 6 | Unconfirmed rules come after approved ones within the five |
| 7 | Skill operations live in `learning-ops`. A pack shows a record only once the skill was used |
| 8 | The board leaves out findings whose evidence is read content (`file`, `web`, `email`, `transcript`, `rag`, `artifact`) and shows nothing to a task from an unknown session, which keeps existing safety and benchmark tests unchanged; owner question. Board operations live in `learning-ops`; `brain verify` is for the owner at a terminal |
| 9 | Operations live in `brain-service`. An archived, not reversed, decision shows as superseded |
| 10 | `setStack` is in `src/storage/stack.ts`. Card list lines are indented, without "- ". `brain card --json`. The role kit leaves out variants and disputed entries. `SubagentStart` is registered and advertised `none` until probed |
| 11 | `skills/` holds shared skills only; project skills and rules are in the project file. An export removes the skill files an earlier one wrote. `tests/controls.test.ts` lists `constraints.md` |
| 12 | The probe is a script and written steps (`scripts/probe/wave3-hooks.mjs`, the evidence note); not run. Owner checkpoint not done |
| review | Opaque and unread commands are tier 2; the reader follows more wrappers and knows more deletes, and reads at most 500 parts. The temporary-folder exception is applied by shell, resolves links and is off when the line makes one |
| review | An approved `ask-first` or `never` rule is not suppressed or aged; it is shown "under review". Rules are loaded once per command |
| review | Hand-offs are filed and shown by the host folder; the command is stored as written and unseen characters are refused. Skill notes stay with the writing project |
| review | The class card labels disputes and lists a decision still holding beside its dated replacement. The failure hook neither creates nor migrates a store. Asking when the configured store is missing was tried and reverted (safety tests); owner question |
| review | The probe also checks a hook past its time limit, a message after an MCP tool and which tools run commands. A second server process by the same agent is documented, not detected (S5) |
| review 2 | One cap on every way into a command; a failed check asks. Quoted PowerShell values, bash `case`, variable folders, `cmd` `if` and `for`, more wrappers and deletes. The temporary-folder exception is off for any line that moves, copies or unpacks. The export leaves skill files without its banner. Six review test files joined the gate's safety list. The probe was run headless by the main session |
| owner decision 2026-12-04 (relayed by the main session) | With the configured store missing, the check before a command asks (refuses where no prompt is shown, pointing to no hand-off) about deletes and what could not be read; all else stays silent. Never set up stays silent. `ActionCheck` has `storeMissing`; the service has `storeGone`. This replaces the open question in the first "review" rows |
| live probe 2026-12-04 | Interactive runs by the owner on Claude Code 2.1.332 in `bypassPermissions` and `auto` only: `ask` showed a prompt, `deny` blocked, and **a command whose hook outlasted its 10 s limit ran in both**. `default`, `acceptEdits` and `plan` not run interactively |
| owner decision 2026-12-04 (relayed by the main session) | `bypassPermissions` left `NO_PROMPT_MODES` and answers `ask` (Q2 settled; `dontAsk` still denies); an unattended bypass run blocks on it with no hand-off pointer. `subagent-start` is advertised `hook` for Claude Code |
