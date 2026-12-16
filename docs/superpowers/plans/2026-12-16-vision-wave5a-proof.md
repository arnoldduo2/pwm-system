# Vision Wave 5a: Trace, Proof and Eval Gate — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show that the memory layer works before anything more is added. Every task has a trace that explains a wrong
answer; a blind benchmark compares it with loading all notes; a failing eval blocks a change.

**Architecture:** Two new tables beside the existing ones tie `retrieval_trace` rows, tool calls and audit rows to one
trace id. The benchmark and gate are Vitest files over committed fixtures and the existing scoring in
`src/service/heldout.ts`; the commit gate gains one step. No ranking or classification code changes in 5a.

**Tech Stack:** TypeScript 6, Node 24, `node:sqlite`, Zod 4, Vitest 5, esbuild.

**Spec:** `docs/superpowers/specs/2026-11-30-original-vision-completion-design.md` (Wave 5), with `Implementation
plan.md` slices 5.1 to 5.5, 6.1 and 6.2 as the source. Owner decision 2026-12-16: wave 5 is split, proof first:
**5a** trace, benchmark, eval gate; **5b** router and escalation; **5c** hosts, public-answer cache, identity
pass-through. Each part stops for the owner's go before it goes live.

## What exists already (do not rebuild)

| Capability | Today | 5a adds |
| --- | --- | --- |
| Retrieval log | `retrieval_trace`: session, text hash, class, selected, rejected, tokens; kept 90 days (`KEEP_MS.trace`) | a trace id over it |
| Write log | `audit()` in `src/storage/store.ts`, one choke point for every memory write | link to the trace |
| Held-out scoring | `src/service/heldout.ts`: tiers, recall, critical recall, BM25 baseline, thresholds | load-all baseline, precision, tokens, duplicates, wrong decisions |
| Held-out cases | 60 cases, `tests/fixtures/benchmark/`; **seen** by builders since 2026-11-23 | kept as regression only; a new blind set |
| Commit gate | `scripts/gate.mjs`: secrets, bundle, `brain benchmark`, safety files; `gate-mutations.mjs` proves it blocks | one `eval` step and two mutations |
| Instruction wording | `tests/plugin-prose.test.ts` (sentences about who decides) | required rules per instruction file |
| Class card, subject kit | `classCard`, `ROLE_PROFILES`, `tests/class-card.test.ts` | the two-role scenario |

Last measured (run 3, enriched, seen set): recall 91%, critical recall 88% (needs 90), class accuracy 47% (needs 60).

## Global Constraints

- Work only in worktree `D:\APPDEV\Agents\pwm-system-wave5a`, branch `wave5a/proof`, from `3b6e15f`. Never run
  `pnpm build` or `scripts/build.mjs` in `D:\APPDEV\Agents\pwm-system`: it goes live at once and can migrate the real
  store. Never push.
- No code of this branch runs against `C:\Users\user\.project-brain`. Tests use temp stores; anything run by hand sets
  `PROJECT_BRAIN_HOME`, `USERPROFILE`, `HOME` and `XDG_CONFIG_HOME` to a fresh temp folder first.
- Every build, typecheck, lint and test runs through `C:/Users/user/.agentrun/agentrun run -- <command>`, as separate
  runs. Exit 75: `agentrun wait <ID>`.
- Store schema goes 19 → 20 by appending one migration. It reaches the live store only after the owner agrees.
- No new dependency or model in the product. No `--no-verify`. Each source commit carries the rebuilt bundle.
- **No change to ranking, classification, triggers matching or pack assembly in 5a.** A defect the benchmark shows is
  reported, not fixed here. This keeps the blind set blind.
- The kill switch and `PROJECT_BRAIN_CAPTURE=off` stop tool events; a trace never fails a hook or a write.
- A trace holds no prompt text, arguments, paths or values.
- Existing benchmark and held-out fixtures do not change. If one fails, stop and report.
- Real project notes never enter this repository (it is public on GitHub) and are never sent to another service.
- Each task: one implementer, then `Code Reviewer` on that task's diff; findings fixed before the next task.

## Owner answers (2026-12-16; they replace the recommendations where they differ)

1. Blind set: the made-up set **plus a local-only run on erp-app** (`d:/appdev/xampp/htdocs/erp-app`, not eHauling). The
   erp-app facts and cases are never committed and never sent to another service.
3. The gate is a ratchet against the committed baseline.
4. Success is the strict set: tokens at most 50% of load-all, no missed critical, recall at least 80%, no duplicates,
   no wrong decisions. If missed, record it and stop.
6, 7. Wrong decisions are judged at retrieval; a trace holds tool name, command word and success for 90 days.

Questions 2 and 5 follow the recommendation.

## Owner questions as asked

| # | Question (task) | Recommendation |
| --- | --- | --- |
| 1 | What is the blind set built from? (5) | A committed made-up set of about 150 entries modelled on a real project, for the gate, plus one local-only run on a real project and module (eHauling, as slice 5.1 suggests) |
| 2 | Who writes the blind cases? (5) | A model call with no tools (`model-bridge` `ask_model`, a free model) given only the made-up facts. For the real project: the owner, or a fresh local session in an empty folder |
| 3 | What makes the gate fail? (7) | Ratchet: anything worse than the committed baseline, plus zero tolerance for leaks, a missed critical that passed before, and a superseded decision served. Fixed targets would block every commit today |
| 4 | What counts as success for 5a? (declared in Task 5) | Against load-all: tokens at most 50%, zero critical misses, recall at least 80%, zero duplicates, zero wrong decisions. Precision reported, not gated |
| 5 | If the targets fail? (8) | Record it and stop. A fix is its own slice, measured again on a newly written set |
| 6 | May the benchmark judge wrong decisions without a model answering the tasks? (4) | Yes: count at retrieval (stale or forbidden decision served, required decision absent). Letting agents answer 80 tasks twice costs much of the weekly limit |
| 7 | Trace detail (1) | Tool name, program and subcommand word, success; no prompt text (the host transcript has it); 90 days; only the tools already hooked (shell, file writes) |

## Review Focus

1. A secret or path in a command reaching `trace_event` → never; same reduction as shell capture (Task 2).
2. A trace failure (locked store, old schema, unknown session) → the hook's output and the write are unchanged (Task 2).
3. Two sessions on one project → no event lands on the other's trace. Sub-agents share their parent's session, so
   they share its trace; say so (Task 2).
4. The blind cases edited after triggers or results existed → the hash test fails (Task 5).
5. The gate passing because a check did not run (empty fixtures, skipped test, missing baseline) → it must fail (Task 7).

## File map

| New file | Holds |
| --- | --- |
| `src/storage/trace.ts` | trace and event rows, current trace of a session |
| `src/service/trace-ops.ts` | `trace list` and `trace show`, the cause hints |
| `src/service/eval.ts` | load-all baseline, precision, tokens, duplicates, wrong decisions, miss kind |
| `tests/fixtures/eval/` | `facts.json`, `cases.json`, `triggers.json`, `manifest.json`, `targets.json`, `baseline.json`, `instruction-rules.json`, `PROVENANCE.md` |
| `docs/evidence/vision-wave5a.md` | the runs and what was not verified |

---

### Task 0: Worktree and baseline

- [ ] Create the worktree; `pnpm install --frozen-lockfile`; `git config core.hooksPath` is `scripts/hooks`.
- [ ] Baseline typecheck, lint, test through agentrun; record run ids.
- [ ] Commit this plan: `docs: plan vision wave 5a`.

### Task 1: Schema 20 and trace storage

**Files:** Modify `src/storage/migrations.ts`, `src/storage/store.ts` (`privacyDelete`), `src/storage/remove-project.ts`,
`src/sessions/ledger.ts` (`deleteSession`, `pruneWorkingMemory`). Create `src/storage/trace.ts`. Test:
`tests/trace-schema.test.ts`.

**Tables (v20):**
- `task_trace(id TEXT PK, session_id NULL, project_id NULL, host TEXT, instructions TEXT, opened_at TEXT)`; index
  `(session_id, opened_at)`. `id` is `tr-` + 12 random hex; `instructions` is the bundle version.
- `trace_event(id INTEGER PK, trace_id → task_trace ON DELETE CASCADE, kind CHECK IN ('retrieval','route','tool','write'), ref TEXT NULL, detail TEXT DEFAULT '{}', at TEXT)`; index `(trace_id, id)`.

`route` is 5b's slot: allowed now, written by nothing in 5a.

- [ ] Failing tests: a v19 store migrates with every old row unchanged; an unknown kind is refused; session delete,
  project remove, privacy delete and 90-day pruning leave no orphan or identifying row.
- [ ] Run, expect FAIL; implement; move version pins 19 → 20 only where a test states the current version; run the
  whole suite. Commit `feat: add trace tables`.

### Task 2: Record the trace

**Files:** Modify `src/retrieval/resolve.ts` (the existing trace write only, via `addTrace` returning its row id),
`src/storage/store.ts` (`audit`), `src/service/brain-service.ts`, `src/plugins/lifecycle.ts`. Test: `tests/trace.test.ts`.

**Interfaces:**
- `openTrace(db, {sessionId, projectId, host}): string`; `currentTrace(db, sessionId): string | null`;
  `traceEvent(db, traceId, kind, ref, detail)`; `bindTrace(db, traceId)` so `audit()` adds a `write` event
  (`ref` = audit id) for the bound trace.
- A user prompt (`task-start`) opens a new trace. `get_context` joins the session's current trace, or opens one.
- `retrieval` event: `ref` = `retrieval_trace.id`.
- `tool` events from the hooks already registered (`tool-result`, `artifact-written`); `hooks.json` does not change.
  Detail `{tool, program?, subcommand?, ok}`, reduced by the same function shell capture uses.
- A write by the owner at a terminal, or with no session, has no trace.

- [ ] Failing tests: one prompt then a command then `record_learning` gives one trace with `retrieval`, `tool`,
  `write` in order; Review Focus 1 to 3; kill switch and capture-off; a failed command has `ok: false`.
- [ ] Time the prompt and tool-result hooks ten times each on a 2,000 entry temp store, before and after. Report if
  the median grows by more than 20 ms.
- [ ] Run, expect FAIL; implement; run the whole suite. Commit `feat: record one trace id per task`.

### Task 3: `brain trace`

**Files:** Create `src/service/trace-ops.ts`. Modify `src/cli/main.ts`, `tests/no-bypass.test.ts` lists if needed.
Test: `tests/trace-show.test.ts`.

**Interfaces:**
- `brain trace list [--session <id>] [--limit n]`; `brain trace show <trace-id> [--expected <entry-id>]`, read-only.
- `show` prints the timeline, then the likely cause: **memory** (a served entry is now superseded, disputed, archived
  or marked harmful; or `--expected` was rejected, with where, or was never matched, or is not stored), **tool** (a
  tool event failed), otherwise **prompt or model** (names the host and host session, whose transcript holds the text).
  It says these are hints, not proof.

- [ ] Failing tests: one per cause, plus an unknown id and a private project's trace read from another folder
  (refused). Run, FAIL, implement, PASS. Commit `feat: explain a task from its trace`.

### Task 4: Scoring against load-all

**Files:** Create `src/service/eval.ts` (reuses `heldout.ts`). Test: `tests/eval-score.test.ts` with a tiny
hand-made fixture.

**Interfaces:**
- Case: `HeldoutCase` plus `mayRetrieve: string[]` and optional `role`.
- `loadAll(seed, case)`: every entry `visibleTo` the case's project, superseded ones included, sensitive excluded: what
  a notes folder would put in context.
- Per side: **precision** = returned in `mustRetrieve ∪ mayRetrieve` / returned; **recall** and **critical recall** as
  today; **tokens** = `estimateTokens` over the returned entry texts (the brain's whole-pack estimate is reported
  beside it); **duplicates** = pairs in one result with the same id or a `dedupSure` near-duplicate text;
  **wrong decisions** = cases serving a superseded or reversed decision or a forbidden one, or missing a required one.
- `missKind(entry, task)`: `vocabulary` (no shared token with fact, triggers or examples) or `ranking` (shared, but
  not returned).

- [ ] Failing tests for each measure and both miss kinds; FAIL, implement, PASS. Commit
  `feat: score retrieval against loading all notes`.

### Task 5: The blind set

**How independence is guaranteed.** Order, not promises: when the cases are written, no triggers exist, and the author
cannot read any file. Three commits, in this order:

1. **Facts.** `facts.json`: about 150 entries (seed shape without `triggers` or `examples`), 4 projects with one
   private, about 15 critical constraints, superseded and reversed decisions, sensitive entries. Written by the
   implementer.
2. **Cases.** A call with no tools is given only `facts.json` and the case format. About 80 cases over the existing
   tiers plus `wrong-decision` and `role` (a `ux` and an `architect` on one project). A second such call, seeing facts
   and cases only, audits the labels. `PROVENANCE.md` keeps both prompts, both replies and the model names verbatim.
   `manifest.json` holds the SHA-256 of `cases.json` (line endings normalised). `targets.json` holds the owner's
   answer to question 4.
3. **Triggers.** A third such call, given only the facts and the `submit_proposal` tool description's wording, writes
   `triggers.json`, as write-time phrases are written in real use.

No one edits a case or label after step 3. A wrong label is listed in the evidence note, not changed. Once a case
result has led to a retrieval change, the set counts as seen and a new one is written.

**Local real-project set** (question 1): the same three steps in `C:\Users\user\.project-brain-eval\<name>\`,
outside the repository, facts taken from that project's plans and decisions with the owner's yes, authored per
question 2. Only its scores are recorded.

- [ ] Failing test `tests/eval-fixtures.test.ts`: hash matches; ids unique and real; `must` visible to the case's
  project; every fact has triggers; `facts.json` has no `triggers` or `examples` key; at least 70 cases.
- [ ] Do the three commits. The reviewer checks the order in `git log` and reads `PROVENANCE.md`.

### Task 6: Two agents, and class card plus kit

**Files:** Create `tests/eval-agents.test.ts`. No product change.

- [ ] Equivalence (5.4): 10 blind tasks asked through the Claude Code prompt hook, the OpenCode adapter and MCP
  `get_context` of the bundled server, each with its own session. Same entry ids, same critical set. Differences in
  session-only items (handoffs, activity) are allowed and listed.
- [ ] Scenario (5.5): a `ux` and an `architect` launch on one project. Each gets the class card (sub-agent start) and
  its kit (`get_context` with role); every kit entry is labelled relevant for that role's case; neither gets the
  other role's forbidden entries, another project's, or the whole store.
- [ ] Run. A failure here is a finding: mark it `it.fails` with the reason and report it; do not tune. Commit
  `test: two-agent equivalence and class card with kit`.

### Task 7: The eval gate

**Files:** Create `tests/eval-gate.test.ts`, `tests/eval-instructions.test.ts`, `baseline.json`,
`instruction-rules.json`. Modify `scripts/gate.mjs` (step `eval` after `benchmark`), `tests/gate.test.ts`,
`scripts/gate-mutations.mjs`.

**What it blocks:**

| Change to | Check |
| --- | --- |
| Instructions (`plugin/skills`, `plugin/commands`, `plugin/agents`, `src/plugins/*/SKILL.md`, the capture ask, MCP tool descriptions) | each rule in `instruction-rules.json` (`surface`, `mustContain`, `why`) still present; every tool name an instruction uses exists on the server |
| Index rules | index within its line cap, no critical entry demoted, page 1 points at the entries the baseline says it did |
| Retrieval, ranking, `TUNING` | ratchet against `baseline.json` on the blind set and the old 60 (per case for critical misses, wrong decisions, leaks; totals for recall and duplicates; tokens at most 10% over) |
| Router thresholds | 5b adds its cases to this gate |
| Skills | cases whose required entry is a skill, ranked by its record |

- `baseline.json` is written only with `EVAL_WRITE_BASELINE=1` by hand (the gate's `cleanEnv` drops it). A commit that
  makes it worse needs the owner's yes, named in the commit message.
- The gate report prints case ids and numbers, not case text.
- Limits to state: it checks that rules are written, not that a model follows them; it covers files in this
  repository, not entries changed in a store (approval covers those); `--no-verify` and fast-forward merges skip it.

- [ ] Failing tests: missing baseline, empty cases and a removed rule each fail (Review Focus 5).
- [ ] Add mutations: a required rule removed from `SKILL.md`; the index builder made to drop a critical entry. Run
  `C:/Users/user/.agentrun/agentrun run -- node scripts/gate-mutations.mjs`; every mutation must be caught. This is
  the source's acceptance "a deliberately broken instruction change is blocked".
- [ ] Commit `feat: block changes that fail the evals`.

### Task 8: First measured run

- [ ] Run the blind set once, then the local set. Record both scorecards (brain, load-all, BM25), the retriever commit,
  and pass or fail against `targets.json` in the evidence note. No tuning and no second attempt.
- [ ] Sort misses by `missKind`. Propose embeddings (a separate proposal, not built) only if a critical entry is a
  `vocabulary` miss, or vocabulary misses alone keep recall under 80%. Otherwise say they are not proposed.
- [ ] Write `baseline.json` from this run. Commit `docs: record the wave 5a benchmark`.

### Task 9: Wave end

- [ ] `docs/operating-policy.md`: a section on the trace (what it holds, retention, limits) and one on the eval gate.
- [ ] Build, typecheck, lint, test as separate agentrun runs; record run ids.
- [ ] Evidence note: what was not verified (at least: no live host session, no model answered a task, no concurrent
  processes, the made-up set is not the owner's real store).
- [ ] `Code Reviewer` over the whole branch; fix critical and important findings.
- [ ] Owner checkpoint: going live migrates the store 19 → 20 (backup first; offer a rehearsal on a copy). Live check
  the owner runs: the same three tasks in Claude Code and OpenCode, then `brain trace show`. Merge and build in the
  main checkout only after the owner's go.

## Spec coverage

| Source | Tasks |
| --- | --- |
| Trace id over retrieval, routing, tool call, write (6.2) | 1, 2; routing written in 5b |
| A wrong answer can be traced to its cause | 3 |
| One real project and module; labelled tasks (5.1, 5.2) | 5 |
| Precision, recall, tokens, duplicates, wrong decisions against load-all (5.3) | 4, 8 |
| Two agents; class card plus kit (5.4, 5.5) | 6 |
| Eval gate (6.1) | 7 |
| Independent authorship; embeddings only on keyword misses | 5, 8 |

## After 5a (order on record; each gets its own plan)

**5b, router and escalation** (slices 4.1, 4.2; Tab 1 section 7b). About 30 lines of rules over index match score,
skill success rate and unseen terms choose reflex, routine or full reasoning. It recommends only and never runs a
skill (design call of 2026-11-30, a stated departure from v1). Any lane may hand up once on surprise, never retry in
the same lane, never demote mid-task; tier 2 actions always ask. Each choice and outcome is a `route` event on the 5a
trace, reviewed weekly, and the thresholds join the eval gate. Depends on 5a: the class label it would lean on measured
47% accurate.

**5c, hosts, cache and identity** (slices 6.3 to 6.7). Codex, Antigravity, Hermes (`%LOCALAPPDATA%\hermes`), desktop
cross-session awareness, oc8, a cache for public answers while current, and the asking person passed with the agent
scope. A host is advertised only at the level a live check shows. Last, because the gate and traces then cover it.

**oc8 note (brief look, 2026-12-16).** It is in `D:\APPDEV\Agents\bi`: the engine runs in Docker (`bi/engine`), and the
Business AI OS app reaches it only through `app/server/bizos/engine/oc8_adapter.py`. The engine calls MCP servers over
the network with an allowed-hosts list, so an adapter likely needs an HTTP endpoint that Project Brain does not have
today. The app already has its own eval gate (`bizos/eval_gate.py`) and approvals to reuse. The 5c plan checks all this.
