# Vision Wave 5b: Router and Escalation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Do not build until the owner has answered the four questions below.** The plan is written for the recommended
answers.

**Goal:** Each task gets a lane (reflex, routine, full), a surprise hands it up once, both are on its trace, and the
rules are measured before any agent sees them.

**Architecture:** A pure function over the context pack that retrieval already builds. It writes `route` events on the
5a trace (schema 20 already allows them: no migration). It executes nothing and calls no model.

**Tech Stack:** TypeScript 6, Node 24, `node:sqlite`, Vitest 5. No new dependency or model.

**Spec:** `docs/superpowers/specs/2026-11-30-original-vision-completion-design.md` (wave 5, "My calls" row 1),
`Tab 1.md` 7b, `Implementation plan.md` slices 4.1, 4.2 and 6.1.

## What recall being parked means here

Retrieval missed its targets on the 5a blind set: recall 47.6%, 14 critical misses, precision 55.7%
(`docs/evidence/vision-wave5a.md`). The router sees only what retrieval returned, so:

| Retrieval error | Effect on the lane | Risk |
| --- | --- | --- |
| Misses the known skill or procedure | full | Wasted effort only. Likely the common case, so reflex and routine will be rare |
| Returns a wrong skill as a strong match | reflex or routine | The cheap path follows the wrong procedure |
| Misses a critical constraint that applies | reflex or routine stays | The cheap path runs without the rule. The router cannot see what was not retrieved |
| Words of the task are uncovered | never reflex | Safe, but long prompts will almost never be reflex |

Escalation on "a constraint fired that was not in the pack" also fires for retrieval misses, so its count mixes router
and retrieval faults. No rule in this plan fixes these. That is why routes are recorded and not shown (question 2).

Two more limits. The 5a set holds 3 skills in 152 entries, so it cannot measure reflex; how many skills with three or
more recorded runs the real store holds is not checked. A lane is advice: this plan has no way to change a host's
model, and the trace does not record which model answered.

## Scope

**In:** the lane rules; a route event per task; escalation on two surprises; the lane in `brain trace show` and the
weekly review; a blind route set; route figures in the eval gate; the advice line, built and switched off.

**Out:** running a skill script or any command (question 1); calling or choosing a model, local or remote; learned
thresholds and per-skill cost (v1 non-goals); any change to ranking, triggers, pack assembly or `check_action`
answers; new hooks, MCP tools or tables; hosts, cache and identity (5c).

## Rules of the router

Thresholds live in `src/config/tuning.ts`. First row that applies wins.

| Lane | When |
| --- | --- |
| full | Class `novel` or `related-but-novel`; a lookup of another project; a refused pack; critical overflow; an incomplete variant scan |
| reflex | Class `known`; no uncovered word; a `strong` skill with standing `proven` (3 or more runs, 80% or better) that is not flagged, stale, unconfirmed, disputed, failed on check, offered with a fallback or waiting for a date |
| routine | Class `known` or `known-with-delta`; a `strong` procedure or skill whose standing is not `poor` |
| full | Anything else |

`known` from a document pointer or project position alone has no strong entry, so it is full.

A task is one trace (5a: a user prompt opens one). The first route on a trace stands. It can go up once and never down.
A follow-up prompt is a new trace and is routed afresh.

## Global constraints

- Worktree `D:\APPDEV\Agents\pwm-system-wave5b`, branch `wave5b/router`, from `7a3253f` or the current tip of
  `phase/P0-discovery`. Never build in the main checkout (it goes live at once). Never push.
- Nothing from this branch runs against `C:\Users\user\.project-brain`. Tests use temp stores; anything run by hand
  sets `PROJECT_BRAIN_HOME`, `USERPROFILE`, `HOME` and `XDG_CONFIG_HOME` to a fresh temp folder.
- Every build, typecheck, lint and test runs through `C:/Users/user/.agentrun/agentrun run -- <command>`.
- A route never fails a hook, a pack or a write (`briefly`, as the rest of the trace).
- A route event holds the lane and fixed reason codes: no task text, no entry id, no words from an entry.
- Existing eval and benchmark fixtures and `baseline.json` figures do not change. If one fails, stop and report.
- Each task: one implementer, then `Code Reviewer` on that task's diff; findings fixed before the next.
- Before the owner checkpoint: this session's MCP server reported the store at schema 20 while it knows 19, so a
  running server is older than the store. Restart hosts and confirm the live build before comparing anything.

## Safety: what stops it running or calling something unasked

- There is nothing to run or call. The router returns a lane and reason codes. Task 2 has a test that `router.ts`
  imports only types and `tuning.ts`.
- A lane grants nothing. `check_action` gives the same answer in every lane (Task 4 test), and still cannot answer
  "allow". The 2026-12-07 decision stands: `auto` and `bypassPermissions` never ask. So Tab 1's "tier 2 always asks"
  is not true in those modes, and 5b does not change that.
- Skill standing comes from agent reports: three successes make a skill `proven`. That is acceptable for advice and
  is not acceptable as a permission to execute anything.
- The advice line is off in `TUNING.routeShown`. Turning it on is a commit that goes through the gate with the
  owner's yes.
- The kill switch stops routing with everything else.

---

### Task 0: Worktree and baseline

- [ ] Create the worktree; `pnpm install --frozen-lockfile`; `core.hooksPath` is `scripts/hooks`.
- [ ] Typecheck, lint, test as separate agentrun runs; record run ids. Commit this plan.

### Task 1: Blind route set (before any router code)

**Files:** Create `tests/fixtures/route/` (`skills.json`, `triggers.json`, `cases.json`, `manifest.json`,
`targets.json`, `PROVENANCE.md`). Test: `tests/route-fixtures.test.ts`.

- About 15 made-up skills and procedures with run records (proven, mixed, poor, untried), added beside
  `tests/fixtures/eval/facts.json`, which is read and not changed.
- About 60 cases `{id, project, task, lane, mustRetrieve}`, at least 15 per lane, including tasks that look like a
  known skill but differ, and tasks with a critical constraint.
- Same three-commit order and authorship rule as 5a Task 5: facts, then cases by a caller with no tools and a second
  label audit, then triggers. Authors never see the rules table above. State in `PROVENANCE.md` what each could read.

- [ ] Failing test: hashes match; ids real; at least 60 cases and 15 per lane; `skills.json` has no triggers.
- [ ] Commit in order. Reviewer checks the order in `git log`.

### Task 2: The rules

**Files:** Create `src/service/router.ts`. Modify `src/config/tuning.ts`, `src/domain/pack.ts`,
`src/retrieval/resolve.ts` (`toPackEntry` only). Test: `tests/router.test.ts`.

**Interfaces:**
- `route(pack: ContextPack): { lane: "reflex" | "routine" | "full"; reasons: readonly RouteReason[] }`, about 30 lines.
- `PackEntry.strong?: true`, set only for a direct full-phrase match. Entries brought in by relation, dispute,
  replacement or role copy their parent's `strong` internally and must not show it.

- [ ] Failing tests: one per table row and per excluding condition; a related entry is not `strong`; the import test;
  5a eval and benchmark figures unchanged. Implement. Commit `feat: choose a lane from the context pack`.

### Task 3: Record the route

**Files:** Modify `src/service/brain-service.ts` (`getContext`), `src/storage/trace.ts`. Test: `tests/route-trace.test.ts`.

- `getContext` adds `route` (`ref` = lane, detail `{reasons}`) to the bound trace if it has none. So MCP-only hosts
  are covered; `get_constraints` and the command line record none.

- [ ] Failing tests: prompt then command gives `retrieval, route, tool` (in that order); a later `get_context`,
  including a sub-agent's, adds no second route; a locked store leaves the pack byte-identical; kill switch.
- [ ] Time the prompt hook ten times on a 2,000 entry temp store, before and after; report over 20 ms growth.
- [ ] Commit `feat: record the lane on the trace`.

### Task 4: Escalation

**Files:** Modify `src/service/brain-service.ts` (`reportToolResult`, `checkAction`), `src/storage/trace.ts`. Test:
`tests/route-escalate.test.ts`.

- Surprise (question 3): a failed shell command, or a stored command rule matching whose entry was not selected by this
  trace's retrievals. A tier 2 ask with no stored rule is not a surprise.
- One step per trace: reflex to routine, or routine to full. A second `route` event
  `{from, reasons: ["tool-failed" | "rule-unexpected"]}`. Full stays full. A second surprise adds nothing.
- "Never retry in the same lane" can only be advice: the line says so; nothing enforces it.

- [ ] Failing tests through the Claude Code adapter: each surprise; second surprise; full; no trace; the check's
  decision and context are identical with and without routing, and when the trace write fails.
- [ ] Time the pre-tool check as in Task 3 (a check that outlasts its hook limit lets the command run). Write only
  when a rule matched.
- [ ] Report which hosts give each signal. Failed file writes and MCP tools give none today; do not add hooks.
- [ ] Commit `feat: hand a task up once on surprise`.

### Task 5: The advice line, and reading the routes

**Files:** Modify `src/plugins/lifecycle.ts`, `src/render/pack-text.ts`, `src/service/trace-ops.ts`,
`src/render/trace-text.ts`, `src/learning/weekly.ts`. Test: extend `tests/trace-show.test.ts`,
`tests/weekly-review.test.ts`, `tests/route-trace.test.ts`.

- With `routeShown` on, one fixed line is appended where it fits the pack's token limit (as the save-record reminder
  is), and on a hand-up. Text: the lane, "advice from stored matches, not permission; rules may be missing".
  With it off, hook output is byte-identical to today's.
- `brain trace show` prints the lane, its reasons and any hand-up.
- Weekly review adds one line: routes per lane, hand-ups, and reflex or routine traces with a failed tool. It states
  that a lane set too high cannot be detected.

- [ ] Failing tests for both switch states and both displays. Commit `feat: show routes to the owner`.

### Task 6: Gate and first measurement

**Files:** Create `tests/eval-route.test.ts`, `tests/fixtures/route/baseline.json`. Modify `scripts/gate.mjs` (the
eval step's file list), `scripts/gate-mutations.mjs`, `tests/gate.test.ts`, `src/service/eval.ts`.

**Figures, on real retrieval:**

| Figure | Gate (ratchet) | Needed to switch the line on (question 4) |
| --- | --- | --- |
| Reflex given where the label is not reflex | may not rise | 0 |
| Routine or reflex where a required critical entry was not returned | may not rise | 0 |
| Routine where the label is full | may not rise | at most 10% of full cases |
| Exact lane matches | may not fall | better than always-full |
| Reflex cases that got reflex | reported | reported |

- Each wrong lane is listed with whether its required entries were returned: a retrieval fault or a rule fault.
- One run, no tuning after it. A changed `TUNING` threshold goes through the gate from then on.

- [ ] Failing tests: missing baseline, empty cases and a changed hash each fail. Mutation: reflex without a proven
  skill must be caught. Run `node scripts/gate-mutations.mjs` through agentrun.
- [ ] Commit `feat: gate router thresholds`, then `docs: record the wave 5b route run`.

### Task 7: Wave end

- [ ] `docs/operating-policy.md` 8i: lanes, escalation, what a route does not do, the switch.
- [ ] `docs/evidence/vision-wave5b.md`: figures against the table, run ids, and what was not verified (no live host
  session, no model followed a lane, no host changed model, made-up skills).
- [ ] Build, typecheck, lint, test; `Code Reviewer` over the branch.
- [ ] Owner checkpoint: merge and build only after the go. No migration.
- [ ] Later, separate decision: after two weeks of real routes, review the weekly line and the figures; turn the
  advice on only if the table's right column is met. With recall as it is, expect that it will not be.

## Owner questions

**1. Lane 1 and skill scripts.** The spec (2026-11-30, "My calls") reads: "The router recommends a lane; it never runs
a skill script itself". The brief for this plan cites a Project Brain entry of the same date: the router may run one
only under the approver-agent grant rule. That wording is not in the spec or any other repository file, and the store
could not be read from this session. Also: skills are text today, with no script field.

| Option | Meaning |
| --- | --- |
| A (recommended) | 5b runs nothing. Reflex names the skill; the agent runs any command through its own shell, so host permissions and the pre-tool check apply |
| B | Later slice 5b-2: Project Brain runs a script, only for a process holding a live approver grant (checked on each call, as `decide_proposal`), only an owner-approved script pinned by hash |

Under B the command runs inside the MCP server, outside the host's permission prompt and the pre-tool check, and tier 2
actions inside a script file cannot be read (operating policy 3.9). B needs its own plan and an answer to that. A does
not contradict the grant rule: it allows less.

**2. Build now, or wait for retrieval?**

| Option | Meaning |
| --- | --- |
| A (recommended) | Build as above: record routes, show nothing. Cheap, and gathers real figures without steering any agent |
| B | Build and show the line at once. Agents may take a cheap path without a rule that retrieval missed |
| C | Postpone 5b until recall is taken up again; do 5c first |

**3. Which failed command is a surprise?**

| Option | Meaning |
| --- | --- |
| A (recommended) | Any failed shell command, once per task. Simple; a failing test during TDD or a search with no match will hand up, and the recorded counts will show how often |
| B | Only failures that match a stored rule or pitfall. Quieter; misses new errors, which is what escalation is for |
| C | Any failure except a fixed list (search and test programs). Less noise, one more list to maintain |

**4. What must hold before the advice line is switched on?**

| Option | Meaning |
| --- | --- |
| A (recommended) | The right column of the Task 6 table, then your yes after two weeks of recorded routes |
| B | Allow some misses (for example reflex wrong at most 5%, critical misses reported only) |
| C | Never switch it on in v1: the routes are a measurement only |

The blind route cases follow your 5a answer to "who writes the cases" (a caller with no tools); say if that changed.

## Owner answers (2026-12-16)

1. Lane 1: already settled on 2026-11-30, the router runs no skill script.
2. Build now and record routes only; agents see nothing.
3. Any failed shell command is a surprise, at most once per task.
4. The advice line is switched on only if every bar in option A holds, then on the owner's yes after two weeks of recorded routes.
