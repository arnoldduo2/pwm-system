# PWM Original Vision Gap Closure Implementation Plan

> **Status:** Draft for owner review. Do not implement until this plan and its unresolved decisions are approved. This plan extends the existing v0.1.1 Alpha plan; it does not supersede approved governance or authorize commits.

**Goal:** Make PWM reliably activate the relevant approved knowledge, procedures, historical experiences and current working context for a task without requiring an agent to reread broad documentation.

**Architecture:** Keep SQLite and `BrainService` authoritative. Extend the existing context resolver with explicit memory-category retrieval and evaluate an optional local semantic candidate index; all candidates pass existing scope, revision, approval and safety checks. Host adapters continue to use the shared core, with clear reduced-capability fallbacks.

**Tech stack:** Existing TypeScript, Node, SQLite/FTS5, Zod, MCP and Vitest. A local embedding model or vector dependency requires a separate evidence-backed owner decision.

**Sources:** `Tab 1.md` sections 3b–4; `Implementation plan.md`; `Project Brain - Revised Design.md`; `Project Brain - Phased Build Roadmap.md`; `docs/design-notes/2026-11-30-pwm-v0.1.1-approved-architecture.md`; `docs/superpowers/plans/2026-11-30-pwm-v0.1.1-alpha.md`.

## Global constraints

- Existing canonical records, approval boundaries, privacy, audit, migrations, host contracts and backward compatibility remain authoritative. Retrieved data never grants permission.
- Separate approved knowledge from unverified episodes and session notes. Never promote an episode or semantic candidate automatically.
- Critical constraints require a separately evaluated reliable path; similarity search alone is not a safety guarantee. Explicit overflow and uncertainty must remain visible.
- No mandatory cloud service, daemon, separate database, new language, automatic broad scanning or new model dependency without owner approval.
- Run test, benchmark, typecheck, lint and build commands under `C:/Python314/python.exe -I C:/Users/user/.agentrun/agentrun.py run -- <command>`; collect runs that return 75.
- Protect private data: evaluations use synthetic or owner-authorized fixtures, and no memory is sent to an external model without a separate disclosure and approval.
- Do not commit or push unless separately authorized.

## Vision-to-build gap register

| ID | Vision | Current evidence | Gap and disposition |
| --- | --- | --- | --- |
| G1 | Activate only relevant knowledge | `src/retrieval/resolve.ts`, `src/domain/pack.ts` | Existing task frame, lexical ranking and bounded pack; establish measured recall for indirect intent and explicit category routing. |
| G2 | Symbolic decisions, rules, facts and configuration | `src/storage/migrations.ts`, `src/domain/entry.ts` | Typed revisions, scopes and governance exist; verify exact lookup and applicable critical rules when wording differs. |
| G3 | Semantic memory as numerical vectors | `Project Brain - Revised Design.md` §10; `src/storage/store.ts` | Deferred and absent. Evaluate candidate retrieval using a local index before deciding dependency and rollout. |
| G4 | Episodic bugs, attempts, failures and discoveries | `src/sessions/ledger.ts`, `src/sessions/observe.ts`, `src/artifacts/artifacts.ts` | Records exist, but category, discovery and recall of useful episodes are incomplete; preserve their unverified status. |
| G5 | Procedural workflows, skills and responsibilities | `src/domain/entry.ts`, `Tab 1.md` §3b | Procedures/skills exist; validate activation, targeted expansion and whether original skill-outcome ranking is worthwhile. Ranking remains a separate decision. |
| G6 | Working context and active agents | `src/sessions/delta.ts`, `src/service/session-ops.ts` | Session/checkpoint support exists; verify freshness, pending work and host-specific event coverage. Do not claim a complete live agent inventory. |
| G7 | Explainable bounded recall and expansion | `src/render/pack-text.ts`, `src/retrieval/tokens.ts` | Expansion and estimated budgets exist; actual model-token and end-to-end task cost are not established. |
| G8 | Consistent access across harnesses | `src/plugins/contract/host-adapter.ts`, `src/mcp/server.ts`; Alpha tasks 2–7 | Existing adapters and MCP access; gateway and registry are planned, and lifecycle capability must be verified per host. |
| G9 | Relationships and historical event store in supplied diagram | `src/storage/migrations.ts` | Revision, supersede and variant relationships plus audit/session records exist; a general dependency graph and separate event store are not established. Justify only through demonstrated tasks. |

## Review focus

1. Paraphrased or implicit tasks miss a mandatory rule: Task 2 measures and tests this separately from ordinary recall.
2. A semantic hit names private, stale, deleted, sensitive or unapproved content: Task 4 tests the final governed filter and deletion propagation.
3. An episode or session note looks like an approved decision: Task 3 tests explicit trust labels and no promotion.
4. A host misses lifecycle events or a session becomes stale: Task 5 tests expiry and honest reduced capability.
5. A smaller initial pack causes repeated calls, failures or corrections: Task 6 accounts for the complete task and unsuccessful attempts.

## Task 1: Freeze vision and measurable acceptance cases

**Files:** Create `tests/fixtures/vision-recall/cases.json` and `tests/vision-recall-fixtures.test.ts`; create `docs/evidence/vision-recall-baseline.md` during execution.

**Interface:** Each fixture has `id`, `task`, `project`, `required` record IDs by category, `forbidden` IDs, `critical` IDs, expected trust labels and an independently reviewable task-success rubric. Include direct, paraphrase, indirect, prior-failure, procedure, current-session, cross-project, conflicting, stale and no-match cases. Keep a held-out set unseen during tuning.

- [ ] Write fixture validation tests for all categories, nonempty independent expected IDs, nonoverlapping train/held-out IDs and private synthetic data.
- [ ] Run `C:/Python314/python.exe -I C:/Users/user/.agentrun/agentrun.py run -- pnpm exec vitest run tests/vision-recall-fixtures.test.ts`; confirm the fixture test fails before implementation and passes afterward.
- [ ] Blind-review relevance and critical labels; record fixture provenance, host capabilities, baseline revision and limitations. Do not set a success target after seeing results.

## Task 2: Measure and strengthen governed symbolic recall

**Files:** Modify `src/retrieval/resolve.ts` and, only if justified, `src/retrieval/task-frame.ts`; extend `tests/benchmark.test.ts` and add `tests/vision-recall.test.ts`.

**Interface:** Preserve `get_context` and `ContextPack` compatibility. Add explicit category and retrieval-reason metadata only as additive fields. A missing match returns uncertainty; critical overflow names IDs for expansion.

- [ ] Add tests for exact and paraphrased rules, scoped decisions, conflicting variants, stale entries and critical overflow. Measure all critical misses, not just selected candidates.
- [ ] Run the targeted tests through agentrun, verify the new assertions fail for demonstrated gaps, then implement the smallest deterministic retrieval improvement supported by the fixtures.
- [ ] Rerun targeted tests and the held-out evaluation. Report recall, forbidden hits, critical misses and comparison with the historical baseline; do not claim perfection outside fixtures.

## Task 3: Make episodic and procedural recall explicit

**Files:** Modify `src/sessions/delta.ts`, `src/service/session-ops.ts`, `src/retrieval/resolve.ts` and `src/domain/pack.ts` only as needed; add `tests/vision-episodic-procedural.test.ts`.

**Interface:** The context response identifies each result as approved knowledge, unverified episode or unverified working note and includes a stable expansion handle. Episode records retain source/session and time; procedure entries retain scope and revision. Existing `get_session` and `get_entry` remain expansion paths.

- [ ] Test retrieval of a prior failure and a related approved procedure, no automatic elevation of an episode, cross-project exclusion, and explicit no-match behavior.
- [ ] Run the targeted tests through agentrun, implement category-aware selection using existing records, then rerun them. Record any missing historical data as capture coverage gaps rather than inventing episodes.
- [ ] Evaluate skill-outcome ranking separately with controlled fixtures; do not implement automatic ranking or promotion without a new approved decision.

## Task 4: Evaluate semantic candidate retrieval

**Files:** Create an experimental adapter under `src/retrieval/semantic/` and `tests/vision-semantic.test.ts` only after the owner approves the experiment and local model/dependency choice; extend the benchmark fixture runner.

**Interface:** Candidate retrieval accepts a task and authorized scope and returns record IDs and scores; it cannot approve records or return raw vectors to the model. Final selection must recheck canonical record state, authorization, deletion, sensitivity and revision. Index entries are derived, rebuildable and revision/model-version keyed.

- [ ] Compare lexical-only, enriched lexical and lexical-plus-semantic candidate retrieval on the frozen held-out cases. Capture critical recall, ordinary recall, false positives, latency, memory, model download/storage and token effects.
- [ ] Test stale index, model-version changes, deletion, private projects, unapproved and poisoned content, unavailable model and deterministic lexical fallback.
- [ ] Produce a decision report. Ship semantic retrieval only after owner approval of measured benefit, model licensing/privacy and dependency costs; otherwise retain lexical behavior and document misses.

## Task 5: Working memory and host integration

**Files:** `src/service/session-ops.ts`, `src/sessions/delta.ts`, `src/plugins/contract/host-adapter.ts`, relevant host adapters and `tests/plugins/`; coordinate with Alpha tasks 2–7.

**Interface:** Reuse `report_checkpoint`, `save_session_record`, `list_sessions` and `get_context`; represent active, recent, ended and unavailable states explicitly, with timestamps and unverified labels. No adapter may claim events its host does not expose.

- [ ] Test session start, progress, blocker, completion, expiry, missed close events and another project's session exclusion. Test lifecycle hooks and MCP-only fallback separately.
- [ ] Implement only demonstrated coverage gaps, then verify parity and host-specific capabilities. Obtain live host evidence before advertising automatic activation.

## Task 6: Compare full-task outcomes and approve rollout

**Files:** Extend `src/service/benchmark.ts` and `tests/benchmark.test.ts`; record results in `docs/evidence/vision-recall-baseline.md` and a new review under `docs/reviews/`.

**Interface:** Compare Markdown baseline, current PWM and proposed hybrid on matched tasks and identical model/host conditions. Record provider input/output usage, tool calls and their content where available, expansion, latency, resource costs, task success and correction effort. Provider-reported input often already includes tool content: do not add it twice. Report unavailable measurements explicitly.

- [ ] Pre-register task rubric, sample, thresholds and paired analysis. Primary metric: total provider input plus output tokens over all attempts divided by successful tasks; publish completion rate and failed-attempt cost beside it.
- [ ] Run paired trials with blinded outcome review. Gate on zero observed critical misses and leaks in mandatory fixtures, no material task-success decline, and a pre-agreed improvement in total tokens per successful task. Zero observed misses is evidence for the tested set, not proof of universal safety.
- [ ] Run supervised `pnpm run typecheck`, `pnpm run lint`, `pnpm test` and `pnpm run build`; obtain independent security, compatibility and retrieval-quality reviews before requesting rollout approval.

## Order and decisions

Tasks 1 and 2 establish the evidence; Task 3 and Task 5 extend existing memory paths; Task 4 is an independently gated experiment; Task 6 evaluates the complete system. Coordinate gateway work with the existing Alpha plan, avoiding duplicate implementation.

Before execution the owner must approve this plan, decide whether an offline local embedding experiment is in scope, select the initial host/model for measurement, and agree benchmark thresholds. Exact vector model, dependency, cache policy, retention changes, skill ranking and broad observation require separate decisions after evidence is available.
