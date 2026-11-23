# Project Brain Implementation Plan

> **For agentic workers:** implement one accepted slice at a time. Each slice requires an accountable engineering agent, an independent reviewer, automated verification, and recorded acceptance evidence before the next dependent slice begins.

**Goal:** Build a local, project-scoped context resolver that gives independent AI sessions only the durable and live project knowledge relevant to their task.

**Architecture:** A local SQLite core holds immutable revisions of approved durable knowledge and TTL-bound session checkpoints. A resolver creates a bounded context pack from a task frame. Host plugins make task-start retrieval, labelled context injection, and structured checkpoints normal agent behaviour; MCP and CLI are the portable local transport beneath those plugins and the fallback for hosts without plugin hooks.

**Spec:** `D:\APPDEV\Agents\pwm-system\Project Brain - Revised Design.md`

## Global constraints

- No code exists at plan creation; Phase 0 establishes the actual runtime and reference host plugin before implementation begins.
- SQLite is canonical. Markdown is generated for inspection and uses explicit validated import/edit paths.
- Project retrieval is default-deny across project scopes. Global environment facts use a separate explicit scope.
- The MVP has no raw transcript or shell-history observation, automated consolidation, semantic search, cross-machine sync, or multi-host rollout.
- Trusted context contains only approved revisions. Proposals, raw evidence, and unverified findings are excluded by default.
- Initial pack cap: 1,500 tokens, eight durable entries, and three matching session items. Safety constraints may not be silently truncated.
- The first reference plugin is selected by discovery; do not assume Claude Code, Codex, Keso, Hermes, or another host in advance.
- Plugins are the primary integration. MCP-only access is supported as a reduced-capability fallback and must not claim automatic lifecycle continuity.
- The installed Agents library supplies the implementation and review roles after Phase 0 inventories the actual available profiles. No agent self-approves persistence or security-sensitive work.

## Intended implementation layout

This is the intended TypeScript/Node layout if discovery confirms that runtime. If discovery selects an established local runtime instead, preserve these module boundaries and rewrite the roadmap’s file paths before Phase 1.

- `src/domain/` — typed entities, invariants, validation, and status transitions.
- `src/storage/` — SQLite connection, migrations, repositories, transaction handling, and export/import.
- `src/retrieval/` — task frames, lexical matching, ranking, pack assembly, token budget enforcement, and traces.
- `src/sessions/` — registration, heartbeats, checkpoints, expiry, and relevant-delta selection.
- `src/service/` — authorization boundary and application services.
- `src/mcp/` and `src/cli/` — local transport adapters only; no business rules.
- `src/plugins/contract/` — host-neutral lifecycle and capability interfaces.
- `src/plugins/<host>/` — one selected reference plugin, with host hooks, commands, and context rendering only.
- `tests/` — unit, integration, adversarial safety, and benchmark fixtures.

## Agent delivery gates

| Gate | Accountable role | Required evidence |
| --- | --- | --- |
| Slice design | Software architect | Interface/acceptance review against the spec |
| Implementation | Core/backend engineer | Focused tests passing |
| Security review | Security engineering role | Scope, provenance, redaction, and authorization review where applicable |
| Quality review | Test automation + code review roles | Regression tests, maintainability review, and reproducible results |
| Acceptance | Evidence/quality role | Saved result linked to the slice and decision log |

Phase 0 creates a role map from the installed Agents library. The visible `forex-intel-agent` profile is domain-specific and must not be assigned engineering responsibilities without an explicit fit review.

## Phase 0 — Discovery, governance, and baseline

### Stage 0.1: Local capability and agent-library inventory

- Slice 0.1.1: Inspect OS, supported runtimes, SQLite/FTS5, plugin/hook/MCP capabilities of installed agent hosts, and the existing local agent-role library. Do not install or modify anything.
- Slice 0.1.2: Produce the engineering role map: architect, implementer, security reviewer, test engineer, code reviewer, and evidence reviewer; identify any capability gaps.
- Slice 0.1.3: Produce a host capability matrix: task-start hook, root discovery, bounded context injection, structured checkpoint events, commands/skills, local-core connectivity, and MCP-only fallback behaviour.
- Slice 0.1.4: Select the first reference host plugin only after confirming it can provide task-start resolution and structured session checkpoints.

**Acceptance:** a read-only discovery report names the selected runtime, reference plugin, host capability matrix, installed role mapping, and gaps. The owner approves the choice.

### Stage 0.2: Privacy and operational approval

- Slice 0.2.1: Confirm store location, project-root registration policy, global-scope policy, external-model disclosure, and sensitive-entry exclusion.
- Slice 0.2.2: Confirm deletion/tombstone behavior, backup location, and retention of session checkpoints.
- Slice 0.2.3: Create a benchmark corpus of at least 30 labeled task cases: known, known-with-delta, related-but-novel, novel, cross-project denial, stale fact, poisoned input, and secret-like input.

**Acceptance:** signed-off operating policy and versioned benchmark fixtures; no memory capture is enabled.

## Phase 1 — Trusted read path

### Stage 1.1: Domain and persistence core

- Slice 1.1.1: Define typed entities for projects, entries, immutable revisions, triggers/examples, proposals, evidence references, audit events, and retrieval traces.
- Slice 1.1.2: Implement SQLite migrations and repositories with transaction boundaries, WAL configuration, and stale-write detection.
- Slice 1.1.3: Implement Markdown export plus explicit validated import/edit proposals; prohibit silent two-way sync.

**Acceptance:** tests prove immutable revision history, supersede vs variant behavior, archival, privacy tombstones, and failed stale writes.

### Stage 1.2: Curated knowledge and retrieval

- Slice 1.2.1: Implement project registration and scope validation; cross-project reads and writes fail closed.
- Slice 1.2.2: Implement task-frame construction with `unknown` fields and preserved original task wording.
- Slice 1.2.3: Implement FTS-based candidate retrieval and deterministic ranking by scope, current status, trigger/example match, confidence, and freshness.
- Slice 1.2.4: Implement context-pack assembly: project card, subject kit, match explanation, revision watermark, expansion handle, and protected constraint handling.

**Acceptance:** benchmark fixtures show 100% retrieval of applicable critical constraints, zero cross-project leakage, at least 90% relevant-pack success, and no pack exceeding the configured cap without an explicit overflow result.

### Stage 1.3: Novelty handling and traceability

- Slice 1.3.1: Implement `known`, `known-with-delta`, `related-but-novel`, and `novel` classifications from task-frame and candidate evidence.
- Slice 1.3.2: Implement targeted expansion by entry/topic; prohibit a whole-store expansion route.
- Slice 1.3.3: Store retrieval traces with selected/rejected identifiers and pack-budget result, without raw sensitive task text.

**Acceptance:** all four task classes pass labeled fixtures. The omelette-style related-but-novel case returns trusted cooking anchors but no invented procedure.

## Phase 2 — Live cross-session awareness

### Stage 2.1: Session ledger

- Slice 2.1.1: Implement session registration, scoped identity binding, heartbeat, and expiry.
- Slice 2.1.2: Implement structured checkpoints for start, meaningful change, blocker, completion, and hand-off; reject transcript-shaped or secret-like payloads.
- Slice 2.1.3: Implement matching delta selection: no more than three relevant active/recent items, 30-minute active threshold, and 24-hour routine-retrieval expiry.

**Acceptance:** two simulated sessions on one project observe only relevant checkpoint deltas; a non-matching session does not appear; expired records no longer enter routine packs.

### Stage 2.2: Fresh context

- Slice 2.2.1: Include session delta and revision watermark in `get_context`.
- Slice 2.2.2: Implement refresh behavior that returns only current approved revisions and newly relevant session changes.
- Slice 2.2.3: Verify a context snapshot never silently becomes trusted after another session changes the underlying entry.

**Acceptance:** concurrent scenarios prove that a fresh resolution sees relevant updates, while stale writes are rejected rather than merged silently.

## Phase 3 — Safe knowledge evolution

### Stage 3.1: Proposals and approval

- Slice 3.1.1: Implement proposal submission with source class, sanitized evidence reference, project scope, and originating session/agent.
- Slice 3.1.2: Implement user approval, rejection, supersede, and variant actions as immutable revision transitions.
- Slice 3.1.3: Keep all proposals and unverified findings out of trusted packs by default.

**Acceptance:** an agent can propose a useful fact, but only explicit approval makes it retrievable as trusted context.

### Stage 3.2: Safety boundary

- Slice 3.2.1: Apply deterministic redaction and fail-closed secret-like input handling at every persistence boundary.
- Slice 3.2.2: Enforce the source/evidence distinction: file, web, RAG, email, tool, and transcript content cannot directly promote memory.
- Slice 3.2.3: Add delete/archive/export controls under the agreed retention and tombstone policy.

**Acceptance:** planted secrets, prompt injections, copied tool output, and cross-scope attempts cannot become trusted memory or appear in a trusted pack.

## Phase 4 — Plugin contract and reference integration

### Stage 4.1: Plugin contract, MCP, and CLI

- Slice 4.1.1: Define host-neutral plugin lifecycle interfaces for task start, context refresh, session registration, checkpoint reporting, session close, commands, and capability advertisement.
- Slice 4.1.2: Expose bounded read tools: `get_context`, `search_memory`, `get_entry`, and `get_revision_history`.
- Slice 4.1.3: Expose controlled write tools: `register_session`, `report_checkpoint`, `submit_proposal`, and explicit approval operations.
- Slice 4.1.4: Implement CLI equivalents for inspection, export, import proposal, benchmark, and recovery diagnostics.

**Acceptance:** plugin contract tests prove lifecycle ordering and capability fallback; MCP and CLI produce equivalent scoped results; transport calls cannot bypass service-layer validation.

### Stage 4.2: Reference host plugin

- Slice 4.2.1: Package and install the reference plugin for the host chosen in Phase 0.
- Slice 4.2.2: Implement task-start resolution before normal planning, project-root discovery, labelled context rendering, commands, and only supported structured checkpoint events.
- Slice 4.2.3: Publish a capability limitation and MCP-only fallback if the host cannot emit a required lifecycle event.
- Slice 4.2.4: Confirm the plugin injects data-labelled context, not executable instructions, and respects the pack cap.

**Acceptance:** two real sessions through the reference plugin receive relevant bounded context and session awareness without manual journal reading. An MCP-only fallback is explicitly marked reduced-capability.

## Phase 5 — Evaluation and pilot gate

### Stage 5.1: Evaluation as a release gate

- Slice 5.1.1: Run the benchmark suite automatically for changes to schema, ranking, pack assembly, adapter behavior, or agent instructions.
- Slice 5.1.2: Add regression cases for poisoned content, scope leakage, stale revisions, missed critical constraints, context overflow, and related-novel tasks.
- Slice 5.1.3: Block promotion when safety cases or agreed retrieval thresholds fail.

**Acceptance:** a deliberately harmful ranking/instruction change fails the gate with traceable evidence.

### Stage 5.2: Real-project pilot

- Slice 5.2.1: Select one project and a representative task set.
- Slice 5.2.2: Measure journal-baseline context size against bounded-pack size and record task outcomes.
- Slice 5.2.3: Review false matches, missing context, stale facts, session-awareness usefulness, and user approval burden.

**Acceptance:** the owner approves measured value before automated observation, additional adapters, or broader rollout begins.

## Phase 6 — Deliberate expansion, after pilot approval

Possible later stages, each requiring a new design review and benchmark additions:

- Opt-in observation and consolidation from narrow, redacted sources.
- Skill outcome records and routing between routine and full-reasoning lanes.
- Semantic/vector retrieval.
- Additional Codex, Claude Code, Keso, Hermes, Antigravity, and other host plugins, each preceded by a capability-matrix update and adapter-specific evaluation fixtures.
- Team/server backend, encryption, cross-machine sync, and per-human identity pass-through.
- Cache, richer tracing, web UI, hand-off surfaces, and orchestration integration.

## Start condition

The next executable work is **Phase 0 only**. Do not scaffold the runtime, create a database, install dependencies, or enable observation until the discovery report and operating policy are approved.

## Planning change note — current authority and deferred scope

This roadmap supersedes the delivery order in the earlier merged implementation plan. It retains the intended end-state, but deliberately proves the smallest safe cross-session memory loop before adding scale, automation, or broad platform coverage.

### Already promoted into MVP requirements

The following are mandatory foundations, not future enhancements:

- immutable data/revision model, provenance, sensitivity, project scope, archive/deletion, migrations, export/import, recovery diagnostics, backup policy, and kill-switch behaviour;
- consent/retention policy, redaction before persistence, default-deny project isolation, session identity, approval gates, and explicit access-denied behaviour;
- benchmark fixtures for false positives/negatives, conflicting and stale knowledge, prompt injection, secrets, scope leakage, and context overflow;
- defined failure behaviour for unavailable transport, locked storage, malformed records, missing registered project roots, redaction uncertainty, and unsupported host lifecycle events;
- plugin-first host contract, with MCP-only use explicitly identified as reduced capability.

### Intentionally deferred after Phase 5 pilot approval

- host plugins beyond the selected reference plugin;
- automatic transcript/shell-history capture, nightly consolidation, and broad notice-board synchronization;
- skill-success ranking, learned/three-lane routing, vector retrieval, and a local small model;
- cache, business/person identity pass-through, orchestration awareness, oc8, and mobile/watch/voice hand-off surfaces;
- Postgres/team-server deployment, encryption, cross-machine synchronization, and broad multi-host rollout.

An agent must not treat deferred work as a missing implementation task or add it to an active MVP slice. It may propose a later-phase change only with owner approval, an updated design decision, and evaluation cases that prove it does not weaken the approved MVP behaviour.

## Owner-directed change note — 2026-11-22

Recorded after Phases 0 to 4 were built (commits `7e624d1` to `4a6b73f`, branch `phase/P0-discovery`). The owner
made these decisions during the build, in decision dialogs. They change parts of this document; where they
conflict with it, they win. Plans and evidence are in `docs/plans/` and `docs/evidence/`.

| # | Change | Where it is specified |
| --- | --- | --- |
| 1 | **Installable to any agent host.** One host-neutral core and MCP server. Every host gets level A (MCP tools plus an instructions snippet, marked reduced capability). Claude Code is the reference host with hooks (level B). Other hosts get level B one at a time in host waves, each after a capability check and its own fixtures. This brings forward the "additional host plugins" that sections above defer until after the pilot | Discovery plan; `src/install/hosts.ts`; Phase 4 plan |
| 2 | **Plan and artifact tracking.** Plans and similar documents, including those saved in host folders, are tracked, versioned and archived in the store, so they survive being deleted. They are reference material, never trusted knowledge | Phase 1, stage 1.4 |
| 3 | **One store per instance, many projects, explicit cross-project recall.** This replaces "one project at a time". Automatic packs stay current-project only. A named lookup of another project is allowed, read-only, labelled and traced. A `private` project is listed by name only | Phase 1, stage 1.2 |
| 4 | **Scope ladder and recent activity.** Entries are scoped instance, domain, project or area, and the narrowest matching rung wins. Promotion up the ladder is a proposal the owner approves. Short recent-activity notes are kept for 7 days and are never trusted facts | Phase 1; Phase 2 |
| 5 | **Walking skeleton first.** The MCP server, CLI and Claude Code plugin were built as a thin skeleton before the store, ahead of the original Phase 4 order | Discovery plan, Phase S |
| 6 | **Learning from use.** Feedback marks with decay, a reviewer agent shipped with the plugin, and in-chat approval through the host's own permission prompt (Claude Code only). In-chat approval needs default, accept-edits or plan mode and exactly one live Claude Code session on the project; otherwise `brain approve` at a terminal | `docs/design-notes/2026-11-19-learning-from-use.md`; Phase 3 plan; `docs/operating-policy.md` |
| 7 | **Tool names.** `submit_proposal` is the main write tool. `submit_finding`, `propose_decision` and `get_constraints` are kept as aliases | Phase 3 plan |
| 8 | **Real install.** `brain setup` asks where the store lives (default `%USERPROFILE%\.project-brain`). The dev-store fallback is removed everywhere. Claude Code installs from a local directory marketplace, which Claude Code 2.1.330 reads from this folder, not a committed copy. The owner can remove a whole project (`brain project remove`) | Phase 4 plan and evidence |
| 9 | **Task-end capture.** A Stop hook asks the agent once after a substantive task to submit knowledge through `submit_proposal`, with hints taken from the owner's own words. Measured by `brain capture report`; pass marks: 15 asks, one proposal per three asks, half of them approved | `docs/superpowers/specs/2026-11-23-task-end-capture-design.md` |

The "Start condition" above (Phase 0 only) is historical: Phases 0 to 4 are complete. The next phase is Phase 5,
the evaluation gate and the real-project pilot. Deferred items not listed above (observation and
consolidation, vector retrieval, routing, team server, sync) remain deferred.
