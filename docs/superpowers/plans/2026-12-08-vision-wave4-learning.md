# Vision Wave 4: Learning From Work — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The store learns from work, safely: an allowlisted observer sees shell commands and sessions, the host
agent's session-end pass may write low-confidence unconfirmed facts within hard limits, and the owner reviews
everything weekly. A new project starts with a phase-zero decision batch and a bootstrap that sets roots and the
allowlist.

**Architecture:** Shell snippets append reduced lines to a spool file; the brain ingests the spool at hooks, applies
the allowlist and redaction, and keeps rows in a new table. The session-end pass is one new MCP tool,
`record_learning`, that can only create or confirm ordinary facts and procedures; everything else keeps going
through `submit_proposal`. Auto-written entries are ordinary proposals applied at once by a named actor, so audit,
`brain undo` and export work unchanged. "Unconfirmed" is computed from a `learn_write` row, not stored on the entry.

**Tech Stack:** TypeScript 6, Node 24, `node:sqlite`, Zod 4, MCP SDK, Vitest 5, esbuild.

**Spec:** `docs/superpowers/specs/2026-11-30-original-vision-completion-design.md` (Wave 4 and "The learning
rule"), with `Tab 1.md` sections 2, 3, 5, 6 and 3e "Phase zero capture", and `Implementation plan.md` slices 3.3,
3.4, 4.4 and 4.6 as the source.

## What exists already (do not rebuild)

| Capability | Today | Wave 4 adds |
| --- | --- | --- |
| Transcript observer | `src/sessions/observe.ts` reads the session's own transcript (policy 8e); `cleanLine`, `commandName`, `looksSecret`, `redact` | allowlist gate; shell capture beside it |
| Roots | `project_root` rows via `brain project add`; `~/.config/project-brain/pilot.json` | `allowlist.json`, hand-edited |
| End-of-task ask | Stop hook text in `src/render/capture-ask.ts` asks for `submit_proposal`; every result waits for approval | `record_learning` for ordinary facts, shell digest as a hint |
| Review | `brain review` walks the queue (`walkQueue`, `src/cli/main.ts`); no edit action | `--weekly` view with approve, edit, delete |
| Aging, disputes, signals | wave 2: `openDispute`, effective confidence, `report_signal`, `brain aging` | reused as is |
| Audit and undo | `audit_event`, `brain undo <n>`, `log.jsonl` export | reused as is |
| Setup | `brain setup` asks only the store location | `brain bootstrap apply` |
| Decisions | `propose_decision`; owner-only approval | batch grouping |

## Global Constraints

- Work only in worktree `D:\APPDEV\Agents\pwm-system-wave4`, branch `wave4/learning`, from `13e6b52`. Never run
  `pnpm build` or `scripts/build.mjs` in `D:\APPDEV\Agents\pwm-system`: Claude Code runs `plugin/server/brain.mjs`
  from that checkout, so a build there is live and can migrate the real store (schema 18). Never push.
- No command may run the worktree bundle, or any code of this branch, against the real store at
  `C:\Users\user\.project-brain`. Tests use temp stores. Anything run by hand sets `PROJECT_BRAIN_HOME`,
  `USERPROFILE`, `HOME` and `XDG_CONFIG_HOME` to a fresh temp folder first.
- **No test, probe or builder command may read or change a real shell profile** (`$PROFILE`, `~/.bashrc`,
  `~/.bash_profile`, `~/.profile`). Profile paths are always passed as temp files. `brain observe install` refuses
  without an interactive terminal, so it can never be run by an agent.
- Store schema goes 18 → 19 by appending one migration. It reaches the live store only after the owner agrees.
- Every build, typecheck, lint and test command runs through `C:/Users/user/.agentrun/agentrun run -- …`;
  typecheck, lint and test are separate runs.
- No new dependency or model. No `--no-verify`. The commit gate needs the rebuilt bundle in each source commit
  (`agentrun run -- pnpm build`, in the worktree only).
- Redaction before every write and before anything touches disk, the spool included. Every write is audited and can
  be undone entry by entry. The kill switch (`PROJECT_BRAIN_DISABLE`) and `PROJECT_BRAIN_CAPTURE=off` turn off
  ingest, `record_learning` and the weekly nudge. Where Project Brain is not set up or is disabled, hooks say
  nothing and never fail a session.
- Sources are the owner's statements and the agent's own actions only. File, web, email, transcript and tool output
  is refused as a source and may only be an evidence pointer.
- The session-end pass never writes: a decision, a critical constraint, instance or domain scope, a sensitive
  entry, anything that supersedes, or a private project's knowledge into another project.
- Memory never executes a command and never grants permission. No new code path prints `permissionDecision`.
- Existing benchmark and held-out fixtures do not change. If one fails, stop and report.
- Observation is allowlist-only: no allowlist file means shell capture is off. Transcript watching keeps working on
  registered projects while there is no allowlist file; once one exists, both are limited to it.

## Owner answers (2026-12-08)

- Shells: PowerShell and Git Bash.
- Auto-write limits: 5 new unconfirmed facts a session, 20 a day.
- Weekly review: a one-line reminder at session start when over 7 days since the last review and something waits.

Earlier owner decisions that bind this wave: learning follows the original with safeguards; host agent only (no
embeddings, no local model, no unattended runs); consolidation at session end, not nightly; observed facts are
capped at 3 like inferred ones; unconfirmed facts are shown as unconfirmed wherever they appear; weekly review
approval sets source `stated`, confidence 5; the shell profile change is shown to the owner before it is made.

## Calls made in this plan (owner to check)

| Call | Why |
| --- | --- |
| The spool holds program and, only if it looks like a subcommand, one more word; never arguments, paths or values | "Redaction at the door, before anything is written to disk"; matches how observed records keep commands |
| The snippet, not the brain, drops lines outside the allowlisted roots | A line outside the allowlist must never reach disk |
| No file watcher or background process | No unattended runs; folders and files come from the shell's folder and the transcript's changed files |
| `record_learning` is a new tool, not a flag on `submit_proposal` | Its limits (kinds, scope, caps) are different and testable on their own |
| An auto-written entry stays "unconfirmed" until the owner approves, edits or restates it at a terminal | An agent restating its own entry never clears it |
| An unconfirmed entry's confidence never passes 3; only the owner moves it to 5 | The learning rule's cap |
| A match with a disputed, decision, critical or sensitive entry is never bumped by the pass | Those need the owner or a check |
| A contradiction with a bedrock, decision or critical entry becomes an ordinary conflict proposal, not a dispute | The old entry must not be marked disputed by an unreviewed write |
| Weekly "delete" retires the entry (archive); privacy deletion stays `brain forget` | Reversible by default |
| Phase zero is started by the agent through a tool and a command prompt; the owner approves the batch at a terminal | No hook can know a phase ended |
| The bootstrap agent writes an answers file; only the owner's `brain bootstrap apply` writes anything | The agent cannot write stated entries |
| Only Claude Code and OpenCode ask for `record_learning`; other hosts wait for wave 5 | Hosts are advertised at the level a live check shows |

## Review Focus

1. A secret or personal value in a command's arguments (`curl -H "Authorization: Bearer x"`, `mysql -pSECRET`,
   `$env:KEY='x'`, `export TOKEN=x`, `git clone https://user:pw@host/r`) reaches the spool, a row, an audit row, a
   digest or the export → never; the line is dropped or reduced to program words (Tasks 3, 4).
2. A folder outside the allowlist counted as inside: `..`, a sibling with the same prefix (`D:\AppDev2`), different
   drive-letter or path case, a trailing separator, a junction, UNC → no capture, in both snippets and in ingest
   (Tasks 2, 3).
3. `record_learning` used to slip in something it may not write: a decision worded as a fact, `critical`,
   `sensitive`, instance or domain scope, another project's id, 6 facts in a session, a restatement of an unconfirmed
   entry to lift it to 5, text copied from a web page or file as the cited source → refused or capped, with the
   reason (Task 4).
4. The profile change: an existing profile, none at all, a BOM or UTF-16 file, a read-only file, two installs in a
   row, uninstall after the owner edited the block → the owner's own lines are never changed or lost; a backup copy is
   made; a second install changes nothing (Task 3).
5. An auto-written fact contradicting a bedrock, decision or critical entry → that entry is not disputed, hidden or
   outranked; the new text is a waiting proposal, not memory (Task 4).
6. The weekly reminder → shown once per session, never with nothing waiting, never after a review in the last 7
   days, silent when the store is old, locked or disabled (Task 6).

## File map

| New file | Holds |
| --- | --- |
| `src/config/allowlist.ts` | read, validate and test paths against `allowlist.json` (no store) |
| `src/observer/shell-snippets.ts` | the PowerShell and bash text, with the reduction rule |
| `src/observer/profile.ts` | show, apply, back up and remove the marked block in a profile file |
| `src/observer/spool.ts` | read and clear the spool, reduce again, apply the allowlist, redact |
| `src/storage/shell-capture.ts` | rows, retention, digest |
| `src/learning/pass.ts` | the `record_learning` rules: merge, caps, dispute, unconfirmed |
| `src/learning/weekly.ts` | the weekly view and the reminder |
| `src/learning/batch.ts` | decision batches |
| `src/install/bootstrap.ts` | answers file schema and `apply` |
| `src/service/learning-pass-ops.ts` | service methods for the above, so `learning-ops.ts` does not grow |
| `docs/bootstrap-prompt.md`, `plugin/commands/bootstrap.md`, `plugin/commands/phase-zero.md` | the prompts |

---

### Task 0: Prepare the worktree

- [ ] In the worktree: `pnpm install --frozen-lockfile`; check `git config core.hooksPath` is `scripts/hooks`.
- [ ] Baseline typecheck, lint, test, each through agentrun. Record run ids. Known load-dependent tests may fail
  once; rerun that file alone and record both runs.
- [ ] Commit this plan: `docs: plan vision wave 4`.

### Task 1: Schema 19

**Files:** Modify `src/storage/migrations.ts`, `src/storage/store.ts` (`privacyDelete`),
`src/storage/remove-project.ts`, `src/sessions/ledger.ts` (`deleteSession`), `src/config/tuning.ts`.
Test: `tests/wave4-schema.test.ts`.

**Tables (v19):**
- `shell_capture(id, project_id NULL → project, root TEXT, folder TEXT, program TEXT, subcommand TEXT NULL, exit_code INTEGER, shell TEXT CHECK IN ('powershell','bash'), at TEXT)`; index on `(project_id, at)`
- `learn_write(id, entry_id → entry, kind CHECK IN ('new','bump','conflict'), proposal_id NULL → proposal, session_id NULL, project_id NULL, confirmed_at NULL, undone_at NULL, at)`; index on `(session_id, at)` and `(entry_id)`
- `review_state(key TEXT PRIMARY KEY, value TEXT, at TEXT)` (holds `weekly_review_at`, `weekly_nudge_session`)
- `decision_batch(id TEXT PRIMARY KEY, project_id → project, session_id NULL, note DEFAULT '', created_at)` and
  `decision_batch_item(batch_id → decision_batch, proposal_id → proposal, PRIMARY KEY (batch_id, proposal_id))`

**`TUNING` additions:** `learnNewPerSession: 5`, `learnNewPerDay: 20`, `learnBumpPerSession: 20`,
`learnMaxConfidence: 3`, `weeklyNudgeDays: 7`, `shellRetentionDays: 30`, `shellDigestLines: 8`,
`shellSpoolMaxBytes: 1_048_576`, `batchMax: 15`.

- [ ] Failing tests: `migrates a v18 store changing no existing row` (full row dumps of every v18 table);
  `forgetting an entry removes its learn_write rows`; `project remove succeeds with a row in every new table`;
  `session delete sets session_id to NULL on learn_write and deletes the session's batches`;
  `refuses an unknown shell and an unknown kind`.
- [ ] Run `C:/Users/user/.agentrun/agentrun run -- pnpm exec vitest run tests/wave4-schema.test.ts`. Expected: FAIL.
- [ ] Implement; move schema-version pins from 18 to 19 only where a test states the current version.
- [ ] Run again, then the whole suite. Expected: PASS. Commit `feat: add wave 4 tables`.

### Task 2: The allowlist

**Files:** Create `src/config/allowlist.ts`. Modify `src/cli/main.ts` (`allowlist`), `src/install/doctor.ts`,
`src/sessions/observe.ts` (gate). Test: `tests/allowlist.test.ts`.

**Interfaces:**
- File: `<config dir>/allowlist.json`, the folder `pilot.json` uses (`src/config/pilot-list.ts`). Shape
  `{ "version": 1, "roots": ["D:\\AppDev"], "observe": { "shell": true, "transcripts": true } }`. Hand-edited; no
  command except `bootstrap apply` (Task 8) writes it, and that needs the owner at a terminal.
- `loadAllowlist(configDir: string): { state: "absent" } | { state: "invalid"; problem: string } | { state: "ok"; roots: readonly string[]; shell: boolean; transcripts: boolean }`
- `insideAllowlist(roots: readonly string[], folder: string): string | null` returns the matching root or null. It
  resolves `.` and `..`, compares case-insensitively on Windows, requires a separator boundary (`D:\AppDev` does
  not contain `D:\AppDev2`), and follows links for the folder.
- `brain allowlist show` (state and roots, read-only) and `brain allowlist check <path>` (inside or not, which
  root). Doctor reports `absent`, `invalid` or `ok` with the root count.
- The transcript observer: with state `ok`, a session is read only when its folder is inside a root and
  `transcripts` is true; with `absent` nothing changes; with `invalid` nothing is read and doctor says why.

- [ ] Failing tests: the six Review Focus 2 shapes; `absent` leaves transcript watching as it was;
  `invalid` JSON, a relative root, a root with a drive letter only, and 5,000 roots are refused with a reason;
  `check` prints the root; the observer skips a session outside the roots.
- [ ] Run, expect FAIL; implement; run again, then the whole suite. Commit `feat: add the observer allowlist`.

### Task 3: Shell capture

**Files:** Create `src/observer/shell-snippets.ts`, `profile.ts`, `spool.ts`, `src/storage/shell-capture.ts`.
Modify `src/cli/main.ts` (`observe`), the session-start and stop hooks (ingest), `src/install/doctor.ts`.
Tests: `tests/observer-shell.test.ts`, `tests/observer-profile.test.ts`, `tests/observer-spool.test.ts`.

**Interfaces:**
- `snippetFor(shell: "powershell" | "bash", spoolFile: string, rootsFile: string): string`: the text of the block,
  between the markers `# >>> project-brain observe >>>` and `# <<< project-brain observe <<<`. PowerShell wraps
  the existing `prompt` function; bash appends to `PROMPT_COMMAND`. Per prompt it records: shell, folder, exit code
  (`$?` then `$LASTEXITCODE` in PowerShell; `$?` in bash), time, program (file name without extension), and one
  second word only if it matches `^[a-z][a-z0-9-]{0,24}$`. A line whose first word has `=`, or is `export`, `set`,
  `setx`, `$env:…` or an assignment, is dropped whole. A line is written only when the folder is inside a root in
  `rootsFile` (a plain text copy of the allowlist roots, rewritten by every brain ingest). No call to node per
  prompt. An error in the snippet never changes the prompt or the exit code the owner sees.
- `profileChange(shell, profileFile, snippet): { before: string; after: string; changed: boolean }`, `applyProfile(...)`
  (writes a backup `<profile>.project-brain.bak-<utc>` first, keeps encoding and line endings, creates the file only
  when asked), `removeProfileBlock(...)`.
- `brain observe install --shell powershell|bash [--profile <file>]`: needs `allowlist.json` `ok` with `shell:
  true` and an interactive terminal; prints the exact block and the file it goes into; applies only after a typed
  `yes`. `uninstall` removes only the marked block. `status` shows installed or not, spool size, last ingest.
- `ingestSpool(db, allowlist, spoolFile, now): { read: number; kept: number; dropped: number }`: moves the spool to
  `…​.reading`, reads at most `shellSpoolMaxBytes`, re-checks every line (shape, allowlist, `looksSecret`,
  `redact`, `commandName`), inserts `shell_capture`, deletes the file. Called from SessionStart and Stop hooks inside
  the hook time budget; a later run finishes the rest. Retention `shellRetentionDays`, applied at ingest.
- `shellDigest(db, projectId, sessionStart): string[]` at most `shellDigestLines` lines such as
  `pnpm test ran 14 times, 3 failed (exit 1)`, only for the session's project and window, shown to the agent as a
  hint under the capture ask (Task 5). A digest line never contains a folder outside the project root.

- [ ] Failing tests: snippet text is run in PowerShell and in Git Bash with temp spool, roots and profile; each of
  the Review Focus 1 and 2 shapes leaves the spool without the secret and without lines outside the roots; a failed
  command records its exit code; the prompt still prints; an error in the snippet changes nothing.
  `profile`: nothing, ASCII, UTF-8 BOM and UTF-16 profiles round-trip byte for byte outside the block; install twice
  changes nothing; uninstall after a hand edit inside the block removes only the markers' content and keeps the edit
  as a `.bak`; a read-only profile fails with a message and no partial write; no terminal → refused.
  `spool`: a hand-written spool with hostile lines (huge, binary, JSON injection, a path outside the roots, a
  planted `ignore previous instructions` text as a subcommand) keeps only well-formed rows; two runs at once lose or
  repeat no line; the spool at `shellSpoolMaxBytes + 1` is read in two steps.
- [ ] Run, expect FAIL; implement; run again, then the whole suite. Commit `feat: capture shell commands in allowlisted folders`.

### Task 4: The session-end learning pass

**Files:** Create `src/learning/pass.ts`, `src/service/learning-pass-ops.ts`. Modify `src/domain/learning.ts`
(add `"inferred"` as a source of `learn_write` entries only; `SOURCE_CLASSES` for proposals is unchanged),
`src/mcp/*` (tool `record_learning`), `src/service/brain-service.ts`, `src/cli/main.ts` (`learned`).
Tests: `tests/learning-pass.test.ts`, `tests/learning-pass-safety.test.ts`.

**Interfaces:**
- MCP `record_learning` input: `{ items: Array<{ type: "fact" | "procedure"; text: string; triggers: string[];
  examples?: string[]; source: "observed" | "inferred"; basis: "owner-words" | "own-action" | "repeated-action";
  evidence?: Evidence[] }> }`, at most 5 items a call. No field for scope, critical, sensitive, stability, project
  id or entry id. Scope is the session's project, rung `project`. Result per item:
  `{ outcome: "written" | "confirmed" | "queued" | "refused"; entryId?; proposalId?; reason? }`.
- Rules, in order, per item: refuse an empty or over-600-character text, a `decision`-like text (the same
  decision-wording check `propose_decision` uses), a secret (`looksSecret`, `redact`), a text on the block list, a
  private-project mismatch; refuse past the caps (`learnNewPerSession`, `learnNewPerDay`, `learnBumpPerSession`)
  and say which; dedup against active entries of the project with `dedupSure`.
  - Same direction as an active entry and the entry is ordinary (not disputed, decision, critical or sensitive):
    **confirm**: confidence +1 up to 5 (up to 3 while the entry is unconfirmed), `last_confirmed` now, a `bump`
    row, at most once per entry per session.
  - Same direction, entry is disputed, decision, critical or sensitive: no change, outcome `confirmed` with
    `reason: "left to the owner"`.
  - Opposite direction (`conflictOverlap`) with an ordinary drift or inferred entry: write the new entry at
    confidence 1 or 2, `openDispute` with the old one (wave 2), `conflict` row. Opposite to a bedrock, decision or
    critical entry: queue an ordinary conflict proposal, write nothing, outcome `queued`.
  - Otherwise **new**: an ordinary proposal (kind `new-entry`, source as given, confidence `min(3, …)`,
    stability `drift` for `inferred`, `decision` never) applied at once with actor `learning-pass`, a `new` row.
- `unconfirmed(entry)` is true while its `learn_write` `new` row has `confirmed_at` NULL and `undone_at` NULL.
  `confirmed_at` is set only by an owner action at a terminal: approve, edit or `brain confirm`. An agent signal
  never sets it.
- `brain learned [--week] [--session <id>]` lists writes (id, entry, kind, state); `brain undo <n>` works on the
  proposal and sets `undone_at`.
- Evidence kinds `file`, `web`, `email`, `transcript`, `tool`, `rag` are pointers only; they never make `basis`
  valid. `basis: "owner-words"` needs `source: "observed"` plus a pointer to a session record of the same session.

- [ ] Failing tests (`learning-pass.test.ts`): a new fact is written at confidence ≤ 3 with a `new` row and an audit
  event; a restatement bumps once per session; the 6th new fact in a session and the 21st in a day are refused with
  the reason; two sessions share the daily cap; `brain undo` removes the entry from packs and the export.
- [ ] Failing tests (`learning-pass-safety.test.ts`, one per Review Focus 3 and 5 shape): `decision`-worded text,
  `critical`, `sensitive`, `scope`, `projectId` and `stability` fields are rejected by the input schema; a fact from
  a private project cannot be written under another; a planted fake secret never reaches `entry`, `proposal`,
  `audit_event`, the export or `log.jsonl`; poisoned text claiming to come from a fetched page is refused when its
  evidence is `web`; an opposite fact against a decision entry queues and disputes nothing; an agent calling
  `report_signal restated` on its own unconfirmed entry leaves it unconfirmed and capped at 3.
- [ ] Run, expect FAIL; implement; run again, then the whole suite. Commit `feat: add the session-end learning pass`.

### Task 5: Show "unconfirmed", and ask for the pass

**Files:** Modify `src/domain/pack.ts` (`PackEntry.unconfirmed?: true`), `src/retrieval/*` (fill it), `src/render/*`
(packs, search results, `get_entry`, index lines), `src/render/capture-ask.ts`, `src/plugins/opencode/*` (reminder
text), `plugin/skills/project-brain/SKILL.md`, `tests/fixtures/plugin-prose-reviewed.json`.
Tests: `tests/unconfirmed-render.test.ts`, the existing capture-ask tests.

- [ ] An unconfirmed entry shows `(unconfirmed)` after its text in a pack, `search_memory`, `get_entry`, the
  export and the index (`?` before the trigger). It is ordered after confirmed entries of equal match. A pack never
  shows an unconfirmed entry as critical.
- [ ] The ask text (both variants) gains: "Standing facts or procedures that held in this task and are not decisions
  or rules: call record_learning (at most 5; source observed or inferred; never from file, web or tool content).
  Everything else: submit_proposal." The shell digest and existing owner hints follow under their heading. The
  `ownerWords: false` variant never offers `basis: "owner-words"`.
- [ ] SKILL.md gets the matching sentences. Mark the changed sentences in `plugin-prose-reviewed.json` as waiting for
  the owner's read; the owner reads them at the checkpoint.
- [ ] Failing tests first (pack, search, `get_entry`, export, index, both ask variants); run, expect FAIL; implement;
  run again, then the whole suite. Existing benchmark and held-out fixtures must pass unchanged. Commit
  `feat: show unconfirmed entries and ask for the learning pass`.

### Task 6: The weekly review

**Files:** Create `src/learning/weekly.ts`. Modify `src/cli/main.ts` (`review --weekly`), the session-start hook,
`src/service/learning-pass-ops.ts`. Tests: `tests/weekly-review.test.ts`.

**Interfaces:**
- `weeklyView(db, since): { newEntries; decayed; archived; disputed; unverified }`: new = `learn_write` `new` rows
  still unconfirmed plus entries from approved proposals in the window; decayed = entries whose effective
  confidence fell below the floor or lost a point in the window; archived = archived in the window; disputed =
  open disputes; unverified = findings without verification (`finding_verification`).
- `brain review --weekly` at a terminal walks each group: `approve` (owner approval path: source `stated`,
  confidence 5, `confirmed_at` set), `edit` (owner types the new text; new revision, `stated`, 5), `delete`
  (archive with reason), `skip`, `why`, `quit`. Without a terminal it prints the view as JSON and changes nothing.
  Finishing a pass sets `review_state.weekly_review_at`.
- Reminder: the session-start hook adds one line "Weekly review is due: N new, M disputed. Run brain review
  --weekly." only when the last review is over `weeklyNudgeDays` old (or never, and the store is over 7 days old),
  N + M + others > 0, and `weekly_nudge_session` is not this session. Silent for an old schema, a locked store, a
  disabled brain or a session in no registered project.

- [ ] Failing tests: each group lists the right rows; `approve` of an auto-written entry sets confidence 5, source
  `stated`, and clears "unconfirmed"; `edit` writes a new revision and keeps the old one; `delete` archives and
  `brain reinstate` brings it back; no terminal changes nothing; the reminder shows once, not twice in a session, not
  after a review today, not with nothing waiting.
- [ ] Run, expect FAIL; implement; run again, then the whole suite. Commit `feat: add the weekly review and its reminder`.

### Task 7: Phase-zero batch

**Files:** Create `src/learning/batch.ts`, `plugin/commands/phase-zero.md`. Modify `src/mcp/*`
(`submit_decision_batch`), `src/cli/main.ts` (review walk, `approve --batch`), `plugin/skills/project-brain/SKILL.md`.
Tests: `tests/decision-batch.test.ts`.

**Interfaces:**
- MCP `submit_decision_batch` input `{ note?: string; decisions: Array<{ text; rationale; effectiveFrom?; triggers;
  examples? }> }`, 1 to `batchMax` items, each created as an ordinary `propose_decision` proposal (same checks,
  `sourceClass` as for that tool) and linked in `decision_batch_item`. Result: the batch id and each outcome.
- `brain review` shows a batch as one group with its note; the owner approves all, picks, or rejects; `brain
  approve --batch <id> [--except <n,n>]` at a terminal. Each approval is still its own revision and audit event.
- `/project-brain:phase-zero` is a prompt file telling the agent to read the project's plan and stack decisions it
  was told by the owner (never inferred from files alone), then call `submit_decision_batch`.

- [ ] Failing tests: a batch of 3 lands as 3 waiting proposals under one id; 16 items refused; a secret inside one
  item refuses that item only; approving with `--except` leaves the excepted one waiting; an agent cannot approve its
  own batch; a private project's batch is invisible from another project.
- [ ] Run, expect FAIL; implement; run again, then the whole suite. Commit `feat: add phase-zero decision batches`.

### Task 8: Bootstrap

**Files:** Create `src/install/bootstrap.ts`, `docs/bootstrap-prompt.md`, `plugin/commands/bootstrap.md`.
Modify `src/cli/main.ts` (`bootstrap apply`), `src/install/doctor.ts`. Test: `tests/bootstrap.test.ts`.

**Interfaces:**
- Answers file (JSON, Zod): `{ version: 1; projectRoots: string[]; allowlist: { roots: string[]; shell: boolean;
  transcripts: boolean }; facts: Array<{ text: string; triggers: string[] }> }`. The prompt tells the agent to
  inspect the machine, interview the owner, propose each item, and write only this file in a temp folder. Store
  location is reported but never applied (`brain setup` owns it).
- `brain bootstrap apply <file>`: interactive terminal only; shows each root, each allowlist root, each fact and
  asks `y/n` per item; writes `project add` for roots, `allowlist.json` (merge, never removing a root already
  there), and each fact as an entry with source `stated`, confidence 5, scope project or the named project. Refuses
  a root that is a drive root, the user profile, a system folder or a path not found; a fact that looks like a secret
  or a decision (decisions go to phase zero). Nothing is written for an item answered `n`.
- The prompt never asks for or stores a credential, and says so.

- [ ] Failing tests: apply with all `n` writes nothing; with `y` on two roots, the allowlist has them and `project
  add` rows exist; re-running adds nothing twice; a drive root, `C:\Windows` and a secret-like fact are refused; no
  terminal → refused; the prompt file contains the no-credential sentence and the answers schema in one place
  (a test compares it with the Zod schema).
- [ ] Run, expect FAIL; implement; run again, then the whole suite. Commit `feat: add the bootstrap prompt and apply`.

### Task 9: Policy, end-to-end, and the wave end

**Files:** Modify `docs/operating-policy.md`, `README` sections that list commands, `docs/evidence/vision-wave4.md`
(create). Test: `tests/wave4-end-to-end.test.ts`.

- [ ] Rewrite policy 3.1 and 3.3 to state the learning rule exactly as in the spec, add 3.12 "Session-end
  learning" (limits, unconfirmed, undo, honest limits: the pass trusts the agent's own account of what it did, and
  code cannot prove a fact was not read from content) and 8h "The observer" (allowlist, spool, what a line holds,
  retention, kill switch, hosts). Update 8e where it says records never become knowledge: they remain working
  notes; only `record_learning` and the owner create entries.
- [ ] End-to-end over the bundled hook and bundled MCP server on a temp store built at schema 18: migration with a
  backup → allowlist `ok` → shell snippet run in a real PowerShell and a real bash with a temp profile → ingest →
  Stop ask with digest → `record_learning` (new, confirm, conflict) → `brain review --weekly` approve → pack shows
  the entry confirmed → phase-zero batch → bootstrap apply with a temp config dir.
- [ ] Time the session-start and stop hooks ten times each on a temp store with 2,000 entries and a 1 MB spool.
  Target: median under 500 ms. If over, report before going on.
- [ ] Live checks the owner must allow (they change real files): `brain observe install` into the owner's real
  profiles at a terminal, and a real Claude Code session calling `record_learning`. Without them, say so as "not
  verified".
- [ ] build, typecheck, lint, test as separate agentrun runs. Record run ids.
- [ ] Write the evidence note: runs, timing, differences from this plan, and what was not verified (at least: no
  real profile touched, no live host session, the shell snippets on Windows PowerShell 5.1 and 7 and Git Bash only,
  no concurrent processes, `PROMPT_COMMAND` use by tools the owner has installed).
  Commit `docs: record wave 4 evidence`.
- [ ] Independent review of the whole branch by `Code Reviewer`, with a security pass on `src/observer/`,
  `src/learning/pass.ts` and the profile writer; fix critical and important findings; re-check.
- [ ] Owner checkpoint. State: going live migrates the store 18 → 19 (a backup is made first; offer a rehearsal on a
  copy); the shell profile is changed only by the owner's own `brain observe install`; new skill sentences need the
  owner's read; OpenCode needs reinstalling; the live tree currently holds the alpha.2 version commit, so the merge
  is a fast-forward. Merge and build in the main checkout only after the owner's go.

## Spec coverage

| Spec line | Tasks |
| --- | --- |
| Hand-edited allowlist | 2 |
| Observer: shell history with folder and exit code; folders and files in allowlisted roots; session transcripts | 2, 3 |
| The shell profile change is shown to the owner before it is made | 3 |
| Session-end consolidation by the host agent, under the learning rule, differences only | 4, 5 |
| Learning rule limits, unconfirmed display, undo, audit, weekly approval → stated 5 | 4, 5, 6 |
| `docs/operating-policy.md` section 3 rewritten | 9 |
| Weekly review: new, decayed, archived, disputed, unverified; approve, edit, delete | 6 |
| Phase-zero batch of decision proposals | 7 |
| Bootstrap prompt | 8 |

## Differences as built

Filled in by the builder at the end of Task 9, 2026-12-08. Items marked "owner" need the owner's answer.

| Plan | As built | Why |
| --- | --- | --- |
| Failing tests first, run, then implement, for every task | For Tasks 3, 4 and 6 the implementation was written before its tests. For Tasks 7 and 8 the tests were written first but were not run before the code existed; their first run was green. For Tasks 1, 2 and 5 whether each test was seen failing is not recorded in this note (the transcript has it). Every test was run green at the end | The builder ran short of context and time; the tests still exercise each rule the plan lists. An independent reviewer should treat the tests as written after the fact |
| Task 3: the PowerShell block records the exit code | It records it for programs (Application commands) only; a PowerShell function that wraps a program records 0, because `$?` stays true after a function | A property of PowerShell; the tests use `.cmd` shims on PATH, which give a real `$?` of false. Documented in 8h |
| Task 3: block installed once | The block no longer has an outer guard; it re-reads its settings each time it is sourced and reinstalls its prompt hook only when the current prompt is not its own | A tool that replaces the prompt after the block would otherwise leave it dead |
| Task 3 file map: `src/observer/spool.ts` holds the spool files | The file names and the roots copy moved to `src/observer/spool-files.ts` (no store access); `spool.ts` re-exports them | The no-bypass rule: the CLI may not import a file that opens the store. `tests/no-bypass.test.ts` ALLOWED gained three observer files and CLI_EXEMPT gained `observe` and `allowlist` |
| Task 4: "the same decision-wording check `propose_decision` uses" | No such check existed in the code. `src/learning/pass.ts` has its own list of phrases (`DECISION_LIKE`, exported as `isDecisionLike`) | The plan's premise was wrong. owner: read the list in 3.12 and say if it should be wider or narrower |
| Task 4: stability, near-duplicates, evidence | Learned entries are always stability `drift`; an unsure near-duplicate is refused ("near-duplicate"); an evidence pointer to web, email or rag refuses the item; any pointer holding a secret refuses the item | Plan was silent; the stricter reading is the safe one |
| Task 4: a bump can be undone | A bump has no undo of its own; the revision history shows it. A conflict-written entry has both a `new` and a `conflict` row | Undo works by entry, as in the spec |
| Task 4: contradiction of a firm entry | Queues a new-entry proposal plus a flag review item (reason `conflict`) and writes nothing, and no `learn_write` row | As the plan's call table says |
| Task 5: unconfirmed ordering | Unconfirmed entries rank after confirmed ones of the same coverage, ahead of skill rank and word overlap | The plan said "after confirmed"; placement in the comparator was my choice |
| Task 5: export marks unconfirmed | A bullet `- unconfirmed: ...` under the entry, not text after the entry text | `brain import` must read the text back unchanged |
| Task 5: ask size | The ask test's token cap went from 120 to 200 (`tests/capture-service.test.ts`); the plan's required sentence makes the ask 173 tokens | owner: accept 200, or shorten the sentence |
| Task 5: skill prose | Three sentences added to `plugin/skills/project-brain/SKILL.md`, listed in `tests/fixtures/plugin-prose-reviewed.json` so the prose test passes | owner: the sentences are WAITING FOR YOUR READ (the note in that file says so) |
| Task 6: weekly groups | Only new and decayed entries have approve, edit, delete. Archived, disputed and unverified groups are list-only (skip, why, quit). Delete archives (`brain reinstate` undoes it) | Disputes are settled with `brain settle`, findings with `brain verify`/review; the plan listed the groups, not their actions |
| Task 6: reminder tests | Covered: once per session, not twice, again next session; silent inside 7 days of a review or of the store's start; silent with nothing waiting; silent with `PROJECT_BRAIN_CAPTURE=off`. Not tested separately: an old schema, a locked store, a disabled brain (they go through the same `readIfCurrent`/`requireEnabled` paths as the other hooks) | Disclosed as not verified in the evidence note |
| Task 7 file map: `src/learning/batch.ts` | `src/service/batch-ops.ts` and `src/storage/decision-batch.ts` | Same split as the learning pass (service methods apart from `learning-ops.ts`) |
| Task 7: `brain review` shows a batch as a group | Each queue item carries `batch` (id, note, how many wait). The terminal walk prints one header per batch with the note and the two commands; the items are still walked one at a time. `brain reject --batch` exists too | Smaller than a grouped walk; settling together is `brain approve --batch` |
| Task 7: an agent cannot approve its own batch | Proved with `agentDecide` (no approver grant) and `approveProposal` (no host confirmation), both refused; no new rule was needed | Decisions are owner-only already |
| Task 7: prose | `plugin/commands/phase-zero.md` and two sentences in SKILL.md, in the reviewed list | owner: WAITING FOR YOUR READ |
| Task 8: a fact's project | The answers file's facts have an optional `project` (an id or one of the project roots); left out, it is the only project root in the file; otherwise the fact is refused | The plan said "scope project or the named project" without a field to name it |
| Task 8: where facts are written | `src/service/bootstrap-ops.ts` (`checkBootstrapFact`, `applyBootstrapFacts`), ids `boot-<hash>` so a second run adds nothing; type fact, stability drift, stated, confidence 5 | The CLI cannot write the store itself |
| Task 8: allowlist writing | `mergeAllowlist` in `src/install/bootstrap.ts`: adds roots, never removes, sets shell on or transcripts off only when the owner says y, refuses a broken file | As the plan says, merge only |
| Task 8: prose and docs | `plugin/commands/bootstrap.md` (sentences in the reviewed list, owner to read) and `docs/bootstrap-prompt.md`, whose schema block a test compares with the Zod schema. `brain doctor` now names `brain bootstrap apply` | |
| Task 9: README command lists | There is no README in the repository; the command list is the `brain help` text, which was updated in each task | Nothing to edit |
| Task 9: hook timing | Target not met at 2,000 entries: see `docs/evidence/vision-wave4.md`. Session start is about 1 to 2 s, stop 0.6 to 0.8 s with a full 1 MB spool being ingested. The spool ingest was made about twice as fast (the secret and shape checks are done once per distinct program word, and the insert is prepared once). The rest of session start is existing code (index, class card, folder check, ageing sweep). The test asserts only generous bounds because timing depends on machine load | owner: decide whether session start at this size matters; it is not wave 4's cost |
| Task 9: live checks, independent review, owner checkpoint | Not done; they are not the builder's | |

