# Vision Wave 2: Memory That Ages and Disagrees — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entries lose or gain trust over time, are checked when used, show their disagreements, and are reachable
through a thin index.

**Architecture:** Nothing about trust is overwritten in a revision: effective confidence is computed at read time
from the revision plus new append-only tables (checks, signals, dependencies, disputes). The only automatic state
changes are the two approved ones: archive of a drift entry at 0, and supersede of an ordinary drift entry that
loses a dispute to a check. New logic lives in `src/memory/`.

**Tech Stack:** TypeScript 6, Node 24, `node:sqlite`, Zod 4, MCP SDK, Vitest 5, esbuild.

**Spec:** `docs/superpowers/specs/2026-11-30-original-vision-completion-design.md` (Wave 2), with `Tab 1.md`
sections 3, 3b, 3d, 3e, 9 as the source.

## Global Constraints

- Work only in worktree `D:\APPDEV\Agents\pwm-system-wave2`, branch `wave2/aging`, cut from `phase/P0-discovery`.
  Never run `pnpm build` or `scripts/build.mjs` in `D:\APPDEV\Agents\pwm-system`. Never push.
- Never read, write or point a test or probe at the real store (`~/.project-brain`).
- Store schema goes 16 → 17 by appending one migration. It reaches the live store only after the owner agrees.
- No new dependency or model. No `--no-verify`. The commit gate needs the rebuilt bundle in each source commit.
- Every build, typecheck, lint and test command runs through `C:/Users/user/.agentrun/agentrun run -- …`, one
  check per run.
- Critical constraints are never cut: not by confidence, variants, disputes or the ordinary cap. One that does not
  fit is named in the overflow list.
- Entries below effective confidence 2 are left out of packs and the index, and stay readable through
  `search_memory` and `get_entry`.
- At most 5 ordinary entries per pack (8 in total), ordered by match, then source (`stated`, `observed`,
  `inferred`), then confidence.
- Drift loses 1 point per 45 days without confirmation, archived at 0. `bedrock`, `decision` stability, type
  `decision` and critical entries never decay.
- Index cap: 100 lines and 1200 estimated tokens. Trigger → pointer only, never entry text.
- Sensitive entries never appear in packs, the index, domain files or fallback pointers. Private-project rules
  are unchanged.
- A failed write on a read path (locked or read-only store) never stops a pack from being returned.
- Entry `verify` text that is not `path-exists: <path>` is kept and shown as today, never executed.

## Owner decisions for this wave (2026-11-30)

1. The index is injected at session start.
2. Project Brain checks local paths itself.
3. A check may auto-supersede only an ordinary drift loser; everything else waits for the owner.
4. An agent's contradiction report lowers confidence no further than 2 in the report step; only the owner's
   goes to 1. Age is subtracted afterwards, so a report on an old fact can hide it (confirmed 2026-12-01).

## Calls made in this plan (owner to check)

| Call | Why |
| --- | --- |
| Dependencies for the bedrock cascade are declared with `brain depends <entry> <on>` | The original names no rule; guessing would mark unrelated facts |
| Disputes are opened by the owner (`brain dispute`, or the conflict choice "dispute") | Automatic detection arrives with consolidation in wave 4 |
| Signals use a new tool `report_signal`, apart from `mark_entry` | A contradicted preference is not a harm report and must not suppress it |
| An index line retires after unhelpful reports from 3 sessions; fewer only lower its rank | Same threshold as harmful marks |
| No "unconfirmed" label yet | It belongs to the wave 4 learning rule |

## Review Focus

1. A critical rule with confidence 1, a failed check, a dispute or a non-matching `fits` → still in the pack or
   named in the overflow (Tasks 3, 6, 7).
2. A version 16 store with old data after migration: nothing is changed by the migration; old drift entries age
   only by the rule, and the number the first sweep would archive is reported before go-live (Tasks 1, 5, 11).
3. A `verify` path that is a network or device path, relative with no project, or escaping the project root → not
   checked, no hang, shown as text (Task 4).
4. Privacy deletion, project removal and session deletion of entries with rows in the new tables → succeed and
   leave no row (Task 1).
5. Store locked or read-only while a check or sweep wants to write → the pack and session start still answer
   (Tasks 4, 5).

---

### Task 0: Worktree

- [ ] `git worktree add ../pwm-system-wave2 -b wave2/aging phase/P0-discovery`, copy this plan in if untracked,
  `pnpm install --frozen-lockfile`, `node scripts/install-hooks.mjs` only if `core.hooksPath` is not already set.
- [ ] Baseline: typecheck, lint, test, each through agentrun. Record run ids. Expected: all pass.
- [ ] Commit the plan: `docs: plan vision wave 2`.

### Task 1: Schema 17 and the memory records

**Files:** Modify `src/storage/migrations.ts`, `src/storage/store.ts` (`privacyDelete`),
`src/storage/remove-project.ts`, `src/sessions/ledger.ts` (`deleteSession`). Create `src/memory/records.ts`.
Test: `tests/memory-records.test.ts`.

**Tables (v17):**
- `entry_check(id, entry_id → entry, revision INTEGER, outcome IN ('passed','failed','recheck'), at)`
- `entry_signal(id, entry_id → entry, signal, session_id NULL, source IN ('owner','agent'), project_id NULL, at)`,
  unique `(entry_id, session_id)` where session is not null; `signal` IN ('accepted-unedited',
  'approved-at-review','restated','edited-back','overridden','rejected-proposal','unhelpful')
- `entry_depends(entry_id → entry, on_entry_id → entry, PRIMARY KEY (entry_id, on_entry_id), CHECK differ)`
- `dispute(id, a_id → entry, b_id → entry, opened_at, closed_at NULL, winner_id NULL, closed_by NULL IN
  ('owner','check','retired'), CHECK a_id <> b_id)`, one open row per unordered pair

**Produces** (in `src/memory/records.ts`):
```ts
export type CheckOutcome = "passed" | "failed" | "recheck";
export type Signal = "accepted-unedited" | "approved-at-review" | "restated" | "edited-back" | "overridden" | "rejected-proposal" | "unhelpful";
export interface SignalFact { signal: Signal; source: "owner" | "agent"; sessionId: string | null; at: string }
export interface Dispute { id: number; a: string; b: string; openedAt: string; closedAt: string | null; winner: string | null }
export function recordCheck(db: BrainDb, entryId: string, revision: number, outcome: CheckOutcome): void  // at most one identical row per entry per day
export function recordSignal(db: BrainDb, w: { entryId: string; signal: Signal; sessionId: string | null; projectId: string | null }): "recorded" | "already"
export function addDependency(db: BrainDb, entryId: string, onId: string): void
export function dependentsOf(db: BrainDb, onId: string): string[]
export function openDispute(db: BrainDb, a: string, b: string, actor?: string): Dispute  // throws for different projects, inactive entries or a === b
export function openDisputesOf(db: BrainDb, ids: readonly string[]): Dispute[]
export function closeDispute(db: BrainDb, id: number, winner: string | null, by: "owner" | "check" | "retired"): void
export function forgetMemoryRecords(db: BrainDb, entryIds: readonly string[]): void
```
Every write is audited.

- [ ] Failing tests: `migrates a v16 store without changing entry or revision rows` (compare full row dumps);
  `records one identical check per day`; `one signal per entry per session`;
  `refuses a dispute across two projects`; `forget removes every new row` ; `project remove succeeds with checks,
  signals, dependencies and a dispute against an instance entry`; `session delete removes its signals`.
- [ ] Run, see them fail. Implement. Run, see them pass; whole suite passes (update schema-version pins from 16
  to 17 only where a test states the current version).
- [ ] Commit: `feat: add memory check, signal, dependency and dispute records`.

### Task 2: Effective confidence

**Files:** Create `src/memory/effective.ts`. Modify `src/learning/standing.ts` (feedback decay),
`src/config/tuning.ts` (`packFloor: 2`, `contradictFloor: 2`). Test: `tests/memory-effective.test.ts`,
`src/learning` standing tests in place.

**Produces:**
```ts
export interface Effective { confidence: number /* 0..5 */; confirmedAt: string; check: CheckOutcome | null }
export function decays(entry: Pick<EntryRecord, "type" | "stability" | "critical">): boolean
export function computeEffective(entry: EntryRecord, facts: { checks: readonly {outcome: CheckOutcome; revision: number; at: string}[]; signals: readonly SignalFact[]; helpfulAt: string }, now: Date): Effective
export function effectiveFor(db: BrainDb, entries: readonly EntryRecord[], standing: ReadonlyMap<string, Standing>, now: Date): ReadonlyMap<string, Effective>  // chunked queries, as standingFor
```

**Rules:** start from the revision's confidence. Apply, oldest first, signals dated after the revision's
`lastConfirmed`: `accepted-unedited`, `approved-at-review`, `restated` → `min(5, c+1)` and refresh
`confirmedAt`; `edited-back`, `overridden`, `rejected-proposal` → agent: `max(min(c, 2), c-1)`; owner:
`max(1, c-1)`; `unhelpful` → no change. Bedrock confidence never changes. `confirmedAt` is the latest of the
revision's value, a `passed` check of this revision, a confirming signal and `helpfulAt`. If `decays`,
subtract `floor(days since confirmedAt / 45)`, not below 0. `check` is the latest outcome for this revision.

In `computeStanding`, feedback weight decays only when `stability === "drift"` and type is not `decision`.
Who can be suppressed does not change (`neverDecays` keeps its meaning).

- [ ] Failing tests with exact values: confidence 5 drift at 44/45/90/225 days → 5/4/3/0; bedrock, decision
  stability, type decision and critical at 1000 days → unchanged; agent `overridden` three times from 4 → 2;
  owner once more → 1; confirm from 5 stays 5; a passed check at day 100 restores the base; a check of an older
  revision is ignored; a harmful mark on a decision-stability fact keeps full weight after 365 days.
- [ ] Fail → implement → pass → commit `feat: compute effective confidence`.

### Task 3: Retrieval floor, order and cap

**Files:** Modify `src/retrieval/resolve.ts`, `src/config/limits.ts` (`maxOrdinaryEntries: 5`),
`src/domain/pack.ts`, `src/service/brain-service.ts` (search note). Tests: `tests/retrieval-aging.test.ts`,
`tests/limits-pin.test.ts` (add the new limit; this safety file change goes to the reviewer).

**Rules:** `Scored.confidence`, `stale` and `lastConfirmed` come from `effectiveFor`. Non-critical entries with
confidence < 2 are removed before the weak/solid selection, and their ids join the trace's rejected list.
`compare`: strong, scope rung, coverage, text overlap, source rank, confidence, standing tier, confirmedAt, id.
Ordinary entries beyond 5 go to `rejected` (so `omitted` and `expansionHandle` name them). `search_memory`
hits below 2 carry `note: "low confidence; confirm before relying on it"`.

- [ ] Failing tests: `leaves out an ordinary entry at confidence 1`; `keeps a critical rule at confidence 1`;
  `offers a weak match as an anchor when the only solid match is below the floor`; `orders equal matches stated >
  observed > inferred, then confidence`; `six ordinary matches give five and name the sixth`;
  `eight critical and five ordinary: all critical placed first, none dropped unnamed`.
- [ ] Fail → implement → pass. Benchmark and held-out tests must pass unchanged; if one fails, stop and report,
  do not edit fixtures. Commit `feat: rank retrieval by source and confidence`.

### Task 4: Verify on use, bedrock flag, cascade

**Files:** Create `src/memory/verify.ts`. Modify `src/retrieval/resolve.ts`, `src/storage/store.ts`
(`reviseEntry`, `supersedeEntry`), `src/render/pack-text.ts`, `src/domain/pack.ts`, `src/cli/main.ts`
(`brain depends <entry> <on>`, owner terminal). Test: `tests/memory-verify.test.ts`.

**Produces:**
```ts
export function checkablePath(verify: string | null, projectRoot: string | null): string | null
export function runCheck(entry: EntryRecord, projectRoot: string | null, exists?: (p: string) => boolean): CheckOutcome | null
export function verifyOnUse(db: BrainDb, entries: readonly EntryRecord[]): ReadonlyMap<string, CheckOutcome>  // at most TUNING.maxChecks = 16; records best effort
// PackEntry gains: readonly check?: "passed" | "failed" | "recheck"
```
`checkablePath`: only `path-exists: <p>` (prefix case-insensitive). Accept a drive-letter or POSIX absolute
path, or a relative path inside the entry's project root. Refuse UNC (`\\`, `//`), device paths, `..` escapes
and relative paths with no project. Existence is `fs.lstatSync`; any error other than "not found" gives no
outcome. Nothing is read or run.

**Behaviour:** matched, non-sensitive, unsuppressed candidates are checked before the confidence floor, critical
first. A pass counts as confirmation in this pack. A fail keeps the entry (if it passes the floor) with the line
"check failed: path not found; find the right value and propose a correction". A failed `bedrock` entry also
opens one owner flag (`review_item` kind `flag`, reason `needs-owner`, escalation `born-flag`) unless one is
open; the entry is not edited. When the owner revises or supersedes a `bedrock` entry, its drift dependents get
`recheck` (shown as "needs re-checking") and dependencies move to the replacement id.

- [ ] Failing tests: pass refreshes a 100-day-old fact back to full confidence; missing path shows the failed
  line; `\\server\share`, `\\?\C:\x`, `..\outside`, relative instance path → `checkablePath` null and the fake
  `exists` never called; bedrock failure opens exactly one flag over two packs and leaves revision 1; superseding
  a bedrock entry marks only declared drift dependents; a critical entry with a failed check stays in the pack;
  read-only store still returns the pack.
- [ ] Fail → implement → pass → commit `feat: check facts when they are used`.

### Task 5: Ageing out, reinstating, falling back

**Files:** Create `src/memory/aging.ts`. Modify `src/storage/store.ts`, `src/plugins/lifecycle.ts`,
`src/service/brain-service.ts`, `src/cli/main.ts` (`brain reinstate <id>`, `brain aging` read-only preview),
`src/render/pack-text.ts`, `src/domain/pack.ts`. Test: `tests/memory-aging.test.ts`.

**Produces:**
```ts
export function decayedEntries(db: BrainDb): EntryRecord[]               // active, decays, effective 0
export function sweepDecayed(db: BrainDb): string[]                      // check first; archive the rest, actor "decay"
export function reinstateEntry(db: BrainDb, id: string, actor?: string): EntryRecord   // store.ts
export function predecessorsOf(db: BrainDb, id: string): { id: string; reason: string }[]
// PackEntry gains: readonly fallback?: { id: string; reason: string }
```
`sweepDecayed` runs quietly at session start. `reinstateEntry`: archived → active plus a `passed` check;
superseded → active, and the current head of its chain becomes superseded by it (one transaction, no cycle),
except when the entry lost a dispute to a check, where only it is restored. New supersedes store the reason on the
new revision; older ones are read from the audit row. A pack entry that is flagged or has a failed check carries
`fallback` for its newest readable, non-sensitive predecessor; `get_entry` returns `previous`.

- [ ] Failing tests: sweep archives only the 0 drift entry (not critical, bedrock, decision); an existing path
  saves it; second sweep is a no-op; reinstated entry survives the next sweep; A→B→C, reinstate A then B leaves
  one active head and no cycle; flagged successor shows fallback id and reason; sensitive predecessor is not
  shown; locked store: session start still returns text.
- [ ] Fail → implement → pass → commit `feat: archive decayed facts and reinstate old versions`.

### Task 6: Variants chosen by `fits`

**Files:** Create `src/memory/variants.ts`. Modify `src/retrieval/resolve.ts`, `src/domain/pack.ts`,
`src/render/pack-text.ts`. Test: `tests/memory-variants.test.ts`; update existing variant tests that expect
every relative in the pack.

**Produces:** `export function chooseVariants<T extends {entry: EntryRecord}>(family: readonly T[], task: ReadonlySet<string>, direct: ReadonlySet<string>): { keep: T[]; others: string[] }`
and `PackEntry.otherVariants?: readonly string[]`.

**Rules:** keep every critical member. Otherwise keep the member(s) with the highest share of `fits` words in the
task, if that share is above 0; if none, keep only the directly matched members. The rest are listed as ids on
the first kept entry. The existing eligibility, sensitivity, suppression and traversal limits stay.

- [ ] Failing tests: "scanned PDF" task picks the OCR variant though the digital one matched the trigger;
  no `fits` match keeps the matched one and names the other; critical sibling always present; a sibling in
  another project is neither shown nor named.
- [ ] Fail → implement → pass → commit `feat: choose variants by the context they fit`.

### Task 7: Disputes

**Files:** Create `src/memory/disputes.ts`. Modify `src/retrieval/resolve.ts`, `src/render/pack-text.ts`,
`src/domain/pack.ts`, `src/service/learning-ops.ts` (conflict outcome `dispute`, terminal only),
`src/cli/main.ts` (`brain dispute <a> <b>`, `brain settle <winner> <loser>`, review option). Test:
`tests/memory-disputes.test.ts`.

**Produces:**
```ts
export function autoSettle(db: BrainDb, dispute: Dispute, outcomes: ReadonlyMap<string, CheckOutcome>): { winner: string; loser: string } | null
export function settle(db: BrainDb, winner: string, loser: string, actor?: string): void
// PackEntry gains: readonly disputedWith?: readonly string[]
```
**Rules:** a retrieved side brings its counterpart (even below the floor; if not readable here, the entry says
the other side is not readable). A pair is placed or omitted together, also by the token trimming; if either is
critical both are handled as critical. Auto-settle only when one side `passed`, the other `failed`, and the loser
is drift, not critical, not type `decision`, not sensitive: loser superseded, actor `brain-check`, dispute closed.
Otherwise the pack says "disputed: ask the user which is right before relying on either". Archiving, forgetting or
superseding a side closes the dispute as `retired`. Chat approval and approver agents cannot choose `dispute`
or settle.

- [ ] Failing tests: counterpart appears with both marked; pair never split at the ordinary cap or token limit;
  drift loser auto-superseded and restorable with `reinstate`; decision loser not changed; both fail → stays open;
  `settle` supersedes and closes; conflict resolved as `dispute` leaves both active; MCP `resolve_conflict` does
  not accept `dispute`.
- [ ] Fail → implement → pass → commit `feat: show and settle disputed facts`.

### Task 8: Explicit confirmation and contradiction

**Files:** Modify `src/domain/learning.ts`, `src/service/learning-ops.ts`, `src/mcp/server.ts`,
`src/cli/main.ts` (`brain confirm <id>`, `brain contradict <id>`), `plugin/skills/project-brain/SKILL.md`,
`tests/mcp-stdio.test.ts`, `tests/fixtures/plugin-prose-reviewed.json`. Test: `tests/memory-signals.test.ts`.

**Produces:** MCP tool `report_signal { entryId, signal, sourceClass?, cwd? }` returning
`{ outcome: "recorded" | "refused", confidence: number, note: string }`.

**Rules:** agents may send every signal except `approved-at-review`. Same refusals as a mark: read-content
source, other project, entry the session proposed (recorded as refused), one per entry per session, daily cap 30.
Bedrock is refused. Silence changes nothing. Skill text: send a signal only when the user accepted unedited work,
restated, edited back, overrode or rejected; send `unhelpful` when a pointer did not help.

- [ ] Failing tests: each refusal; the agent report step stops at 2; owner `contradict` reaches 1; own proposal
  cannot be confirmed; tool listed; operating-policy wording is covered by Task 11.
- [ ] Fail → implement → pass → commit `feat: report preference confirmation and contradiction`.

### Task 9: Thin index

**Files:** Create `src/memory/index-build.ts`. Modify `src/config/limits.ts` (`INDEX_MAX_LINES = 100`,
`INDEX_MAX_TOKENS = 1200`), `src/service/brain-service.ts`, `src/plugins/lifecycle.ts`,
`src/render/pack-text.ts` (`renderSessionStart`), `src/mcp/server.ts` (`get_index`), `src/cli/main.ts`
(`brain index [--project id]`), `tests/mcp-stdio.test.ts`, skill text. Test: `tests/memory-index.test.ts`.

**Produces:**
```ts
export interface IndexLine { triggers: readonly string[]; ids: readonly string[] }
export interface MemoryIndex { page: number; pages: number; lines: readonly IndexLine[]; demoted: number }
export function buildIndex(db: BrainDb, project: ProjectRecord | null, page?: number): MemoryIndex
```
**Rules:** active, approved, non-sensitive, unsuppressed entries of instance, the project's domains and the
project, with confidence ≥ 2 or critical. Line: up to 3 triggers `a | b | c -> id1, id2`. Entries with the same
normalised trigger set merge, at most 5 ids per line, trigger text clipped to 120 characters. Rank: critical,
scope rung, source, confidence, minus unhelpful sessions; 3 or more unhelpful sessions (non-critical) leave the
top page. Lines past either cap move to later pages; the top page ends with the demoted count and "call
get_index with page". Critical entries that do not fit page 1 are counted separately in that line. Session start
renders page 1 inside the data labels, through `inline`. A private project's index only from inside it. A build
failure never blocks session start.

- [ ] Failing tests: 300 entries → ≤100 lines and ≤1200 tokens, all reachable over pages; merge; no entry text,
  sensitive or foreign-project id appears; unhelpful from 3 sessions retires a line; a trigger holding the end
  label is defused; session start contains the index; kill switch gives none.
- [ ] Fail → implement → pass → commit `feat: build and inject a thin memory index`.

### Task 10: Markdown domain files and write log

**Files:** Modify `src/storage/export.ts`. Test: `tests/memory-export.test.ts`.

**Behaviour:** `brain export` also writes `index.md` (instance view, all pages), `index-<project>.md`,
`environment.md` (instance and domain facts), `procedures.md` (procedure, skill), `preferences.md` (decision
stability, constraints) and `log.jsonl` — one line per entry audit event: `{at, id, action, actor}` with action
`add | revise | bump | contradict | decay | archive | supersede | reinstate | delete`; no free text. Entry blocks
show effective confidence and disputes. Project knowledge stays in project files. `log.jsonl` is regenerated from
the audit table, which stays the canonical log.

- [ ] Failing tests: files exist; sensitive text absent; no project entry in domain files; `brain import` of
  `procedures.md` still yields a proposal; log lines parse and contain no reason text.
- [ ] Fail → implement → pass → commit `feat: export domain files, index and write log`.

### Task 11: Policy, checks, evidence, review

**Files:** Modify `docs/operating-policy.md` (new section 3.8 "How memory ages"; delivery limits in section 6;
export in section 8), skill text if needed. Create `docs/evidence/vision-wave2.md`.

- [ ] Document the rules above and the two automatic state changes. Section 3.1's approval rule is not rewritten
  until wave 4.
- [ ] Add `tests/memory-end-to-end.test.ts`: from a seeded v16-shaped store, session start → index → pack →
  signal → sweep → reinstate, through the real hook and MCP entry points.
- [ ] Time one pack with 16 checks and 2,000 matching entries against the 10 s hook limit; record the number.
- [ ] build, typecheck, lint, test as separate agentrun runs; record run ids in the evidence note with what was
  not verified.
- [ ] Commit `docs: record wave 2 evidence`.
- [ ] Independent review by `Code Reviewer` of the whole branch; fix critical and important findings; re-check.
- [ ] Owner checkpoint. Before asking: with the owner's permission only, run the read-only `brain aging` preview
  against a copy of the real store to report what the first sweep would archive. State that going live migrates
  the store to 17 (a backup is made), and that OpenCode needs reinstalling.
