# Project Brain — Revised Design Foundation

> Planning status: approved direction, not yet implemented.
>
> This document consolidates the Personal World Model specification, the prior Project Brain plan, the planning audit, and the production-AI lifecycle described in the supplied video transcript. It is the product and architecture specification for the first build plan.

## 1. Product intent

Project Brain is a local, project-scoped context resolver for AI agents. Its job is to let an agent session begin work with the smallest reliable mental model for its task, rather than rereading project journals, transcripts, or broad documentation.

The primary outcome is cross-session continuity with bounded context:

- A new session knows the active project decisions, relevant procedures, constraints, and pertinent work from other sessions.
- A session receives only knowledge relevant to its task and may expand deliberately by topic.
- A related but unfamiliar task receives useful anchors without pretending that a new procedure is already known.
- Memory improves task performance and reduces rediscovery; it never grants permission for an action.

## 2. Product boundaries

### Project Brain is

- Durable, approved project and operating knowledge: decisions, facts, procedures, constraints, and reusable skills.
- Short-lived, structured awareness of relevant active sessions: task, module or area, current state, blocker, and checkpoint.
- A deterministic service that resolves a bounded context pack for an agent task.
- A plugin-first integration model: host plugins supply lifecycle behaviour, while a local MCP and CLI layer provides portable access to the shared core.

### Project Brain is not

- A transcript archive or a project journal that each session rereads.
- A replacement for RAG over authoritative business documents.
- A replacement for tool permissions, role-based access, prompt-injection defenses, tracing, or product-specific workflows.
- A general multi-agent orchestrator, remote-control system, or cross-machine sync service in the first release.

## 3. The production-AI stack

The video-derived "Milo" lifecycle is adopted as a layered model.

| Layer | Responsibility | Project Brain role |
| --- | --- | --- |
| Agent identity | System instructions, role, tone, task boundaries | Consumes the task and role; does not replace host instructions |
| Authoritative knowledge | RAG/search over policies, manuals, repositories, and records | May be named as a reference source; retrieved content never becomes durable memory by default |
| Project continuity | Decisions, procedures, constraints, skills, and active work | Project Brain owns this layer |
| Host behaviour | Plugins, hooks, skills, and lifecycle events | Project Brain plugins make retrieval, context injection, and structured checkpoints part of normal agent work |
| Action / transport | MCP tools, CLI, and APIs | MCP is the portable connection to the core and a fallback for hosts without plugin hooks; it does not authorize business actions |
| Authorization | User identity, scopes, approvals, tool permissions | Project Brain enforces its own read/write scopes and must not bypass host enforcement |
| Safety | Untrusted-content handling, redaction, action tiers | Project Brain stores data, never executable instructions |
| Operations | Caching, routing, observability, evaluations | Retrieval traces and evaluations begin in MVP; cost routing comes later |

The central rule is: **RAG grounds an answer in authoritative source material; Project Brain provides approved operational continuity.** A file, web page, email, tool result, or RAG chunk may support an evidence-backed proposal but is not itself an authority to create trusted memory.

## 4. Knowledge planes

Project Brain separates information that has different trust, retrieval, and retention needs.

| Plane | Contains | Trust / lifecycle | Default task-start behaviour |
| --- | --- | --- | --- |
| Durable knowledge | Facts, decisions, procedures, constraints, skills | Immutable revisions; approved entries are trusted | Retrieve only if task-matched |
| Session ledger | Active task, area, checkpoints, blocker, completion state | Structured, scoped, TTL-bound; not durable by default | Retrieve only matching active/recent items |
| Proposal queue | Agent-submitted findings and decision proposals | Unverified until approval | Excluded from trusted pack; available only by explicit request |
| Evidence/audit | Sanitized references, write events, retrieval traces | Never injected as routine context | Explicit inspection only |

This separation replaces the journal as the cross-session hand-off mechanism. The session ledger communicates what is happening now; durable knowledge communicates how the project works.

## 5. Task-time context resolution

### 5.1 Task frame

Every resolution begins with a structured task frame, derived from the user request, current project root, and optional agent role:

- project identity and scope
- goal/action
- domain/object
- optional module or file area
- optional role
- original task text

Fields may be `unknown`. The resolver must preserve uncertainty rather than inventing a label.

### 5.2 Match classes

| Class | Meaning | Resolver response |
| --- | --- | --- |
| Known | A procedure, decision, or constraint directly applies | Return the relevant current entries and skill record |
| Known with delta | The pattern applies but task details differ | Return anchors and identify the unresolved delta |
| Related but novel | The domain is known but the requested procedure is not | Return nearby trusted anchors; direct the host agent to inspect/research normally |
| Novel | No reliable match | Return only essential project card and make novelty explicit |

The “cook an egg / make an omelette” case is `related but novel`: known cooking context is useful, but an unproven omelette procedure is not silently invented or retrieved as if it were established.

### 5.3 Context pack

`get_context` returns a structured, bounded pack:

1. **Project card** — current identity, active decisions, high-priority constraints, and key locations.
2. **Subject kit** — task-matched durable knowledge, procedures, skills, and variants.
3. **Relevant session delta** — matching active/recent ledger items only.
4. **Resolution metadata** — task frame, match class, why each item matched, revision watermark, omitted count, and expansion handle.

Initial hard limits are 1,500 tokens total, up to eight durable entries, and up to three session-ledger items. Critical constraints are protected from silent truncation; a pack that cannot safely include one returns an explicit overflow response.

### 5.4 Freshness and expansion

Each pack is a snapshot with a revision watermark. A later resolution sees current approved revisions and relevant ledger changes. The agent expands by requesting a named topic or entry, never by loading the whole store.

## 6. Plugin-first, MCP-backed integration

Project Brain is packaged for each compatible agent host as a **thin plugin** over one shared local core. The plugin is the primary product integration because it makes Project Brain part of how an agent starts, plans, continues, and closes a task; an MCP connection by itself cannot guarantee those lifecycle behaviours.

### Plugin responsibilities

1. Discover the registered project root and establish a scoped session.
2. At task start, build or forward the task frame and resolve the bounded context pack before planning.
3. Inject the returned pack as explicitly labelled data, never as higher-priority instructions.
4. Register structured checkpoints for start, state change, blocker, completion, and hand-off.
5. Surface user-facing commands for search, expansion, proposal, approval, review, and diagnostics.
6. Respect host-specific context and lifecycle limits; advertise missing capabilities rather than simulating them.

### Core and transport responsibilities

- The shared core owns storage, retrieval, scope checks, revisions, approvals, expiry, redaction, and evaluation logic.
- MCP is the standard local protocol between a plugin and the core, and remains a reduced-capability fallback for hosts that cannot load plugins.
- CLI supports inspection, recovery, exports, and deliberate user operations through the same service layer.
- A host plugin cannot erase provider-managed or model-native memory. It makes Project Brain the authoritative operational-memory layer for registered projects by consistently supplying the approved, task-relevant context.

### Host capability contract

Before an adapter is accepted, it must be assessed for task-start hook, project-root discovery, bounded context injection, structured checkpoint events, local-core connectivity, commands/skills, and its safe fallback behaviour. Codex, Claude Code, Keso, Hermes, and future hosts are independent plugin targets; none is assumed to have the same capabilities.

## 7. Canonical storage and human inspection

SQLite is the canonical local store. It is chosen because independent sessions are the product’s core use case and need reliable queries, revision history, scope checks, and transactional writes.

Human-readable Markdown exports are generated views. They are not silently re-imported after manual edits. A deliberate `import` or CLI edit path validates a proposed change, creates a revision, and preserves audit history. This avoids two sources of truth while retaining inspection and correction.

The store is local by default. Its path, project roots, and host integration are approved during setup.

## 8. Data model invariants

The implementation must model these entities:

- `project`: canonical project identity, approved root paths, visibility policy.
- `entry`: stable logical identity and type (`fact`, `decision`, `procedure`, `constraint`, `skill`).
- `entry_revision`: immutable content, status, source/provenance, confidence, stability, scope, timestamps, supersede/variant links, and approval state.
- `trigger` / `task_example`: retrieval phrases and known task patterns attached to a revision.
- `session`: host session identity, project scope, role, started/last-seen timestamps.
- `checkpoint`: TTL-bound structured session state; never promoted automatically.
- `proposal`: untrusted finding or decision suggestion awaiting approval.
- `evidence_reference`: sanitized pointer or digest; never raw secret-bearing content by default.
- `audit_event`: append-only write and approval history.
- `retrieval_trace`: task-frame digest, selected/rejected identifiers, match class, token result, and outcome link.

An entry is never overwritten. A new revision either updates the current revision, supersedes a prior approach, or is a context-specific variant. Archiving removes an entry from normal retrieval; privacy deletion removes its content from future retrieval and records only the minimum permitted tombstone/audit metadata.

## 9. Trust, scope, and safety

1. **Default-deny project scope.** Project knowledge is private to its approved project. Global environment facts are a separate, explicit scope.
2. **Proposals, not autonomous promotion.** Agents may submit proposals and checkpoints. Only an explicit user approval can promote trusted facts or alter active decisions in the MVP.
3. **Source is not evidence.** User statements and agent actions may be sources. File, web, email, transcript, RAG, and tool content may only be evidence references.
4. **Redact before persistence or external exposure.** Secret-like input is removed before storage, trace recording, or model calls. Uncertain material is rejected, not guessed safe.
5. **Memory is data.** Retrieved fields are rendered as non-executable data and cannot override host system instructions or action permissions.
6. **Action permissions remain independent.** Context confidence never authorizes write, delete, payment, publication, or tool access.
7. **External-model disclosure.** If a host sends retrieved memory to an external provider, setup must disclose that and support exclusion of sensitive entries.
8. **Atomic writes.** A stale revision write fails with the current revision. Confidence, evidence, and approval state change together or not at all.

## 10. MVP capability boundary

The MVP proves one outcome: two independent sessions on one local machine can receive equivalent, task-relevant project context and relevant session awareness without replaying a project journal.

Included:

- one local store and one project at a time
- curated durable entries and explicit proposal/approval workflow
- lexical retrieval, task frames, bounded context packs, novelty classification
- plugin contract, local MCP/CLI transport, and one selected reference host plugin
- session checkpoints with expiration
- retrieval and safety evaluations

Deferred:

- raw transcript/shell-history observation and automated consolidation
- semantic/vector search, learned routing, and local small models
- additional host plugins, cross-machine sync, team server/Postgres
- work assignment, locks, mobile hand-off, web UI, cache, and business identity pass-through

## 11. Success measures

The MVP is successful only when fixture and real-project trials show:

- critical constraints are retrieved whenever applicable;
- unrelated project knowledge is excluded;
- context packs stay within the configured budget;
- known, delta, related-novel, and novel tasks are correctly distinguished in benchmark cases;
- active matching sessions are visible without transcript/journal injection;
- project scope cannot be crossed;
- poisoned/secret-bearing input cannot enter trusted memory;
- the journal-baseline context is materially larger than the bounded-pack baseline without improving task correctness.

## 12. Assumptions to verify during discovery

- A TypeScript/Node implementation is the provisional default, selected for plugin packaging, MCP integration, and local CLI packaging; discovery may choose an already-supported runtime instead.
- The first reference host plugin will be selected from the locally installed agent environments, not assumed in advance.
- The initial store remains single-machine and local-only.
- The second video mentioned in discussion was not available as a transcript in the materials inspected for this document. Its confirmed ideas can be added as a revision when supplied.

## 13. Agent-assisted engineering model

The installed Agents library is part of the delivery process, not part of the runtime product. Before implementation, discovery inventories the actual locally available engineering agents and maps them to the responsibilities below. Domain-specific profiles are not reused outside their domain merely because they are installed.

| Responsibility | Required delivery role |
| --- | --- |
| Slice design and interfaces | Software architect |
| Production implementation | Backend/core engineer |
| Trust, scope, redaction, and authorization review | Security reviewer |
| Automated checks and adversarial fixtures | Test automation engineer |
| Independent maintainability review | Code reviewer |
| Acceptance evidence and regression record | Evidence/quality reviewer |

Each implementation slice has one accountable implementer, an independent reviewer, and reproducible acceptance evidence. An agent may not self-approve its own security-sensitive or persistence-changing slice. The Phase 0 inventory selects the concrete installed role profiles and host capabilities; if a required profile is absent, the responsibility remains mandatory and is assigned to the closest available engineering agent.

## 14. Live-session defaults for the MVP

- A session registers only its project scope, role, task frame, and timestamps; it never uploads a raw transcript as a checkpoint.
- A checkpoint is written at task start, meaningful state change, blocker, completion, or explicit hand-off. It contains a concise status, optional bounded area/module tag, and a sanitized summary.
- A session is active while its last heartbeat is under 30 minutes old. Completed or inactive checkpoints remain eligible for matching retrieval for 24 hours, then expire from routine retrieval.
- An adapter that cannot provide a structured checkpoint must not claim cross-session awareness; it continues to use durable context only.
- Privacy deletion removes entry and evidence content from future retrieval. The minimal retained tombstone contains only identifier, deletion time, actor type, and deletion category—not the deleted fact, source text, or evidence.

## 15. Planning change note — MVP scope and future capabilities

This design intentionally refines the earlier merged plan. The goal has not changed: Project Brain remains the durable, cross-session operational-memory layer for agents. What changed is the delivery order, so the system proves the core loop before accumulating platform complexity.

### Required in the MVP

The following audit gaps are **not deferred**. They are foundations of the MVP and are specified in this document and the build roadmap:

- stable entry/revision identity, provenance, sensitivity, scope, state, timestamps, archive, and privacy-deletion semantics;
- project isolation, local agent/session identity, authorization failure behaviour, and explicit approval before trusted-memory promotion;
- bounded retrieval evaluations for false matches, missing critical constraints, conflicts, stale facts, poisoned content, and overflow;
- baseline recovery design: migrations, export/import, diagnostics, backup policy, and kill-switch behaviour;
- plugin capability contract, including safe reduced-capability behaviour when a host cannot inject context or emit lifecycle events.

### Intentionally deferred until after the pilot gate

The following are valuable later capabilities, not omissions or rejected ideas:

- additional host plugins beyond the one reference plugin;
- automated transcript/shell-history observation, nightly consolidation, and automatic learning from captures;
- notice-board expansion beyond the bounded session ledger;
- learned skill scoring, three-lane effort routing, semantic/vector retrieval, and local small-model routing;
- cache, business/person identity pass-through, orchestration awareness, web/mobile/voice hand-off surfaces, and oc8 integration;
- team server/Postgres, encryption for synchronization, and cross-machine sync.

These items may move forward only after the Phase 5 pilot demonstrates safe bounded retrieval, useful session awareness, and measurable value against the journal baseline. Any agent reading earlier material must treat this document and the phased roadmap as the current authority; it must not reintroduce deferred scope into the MVP without an explicit owner decision and corresponding evaluation coverage.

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

The "Planning status" line at the top is historical: Phases 0 to 4 are built. The next phase is Phase 5,
the evaluation gate and the real-project pilot. Deferred items not listed above (observation and
consolidation, vector retrieval, routing, team server, sync) remain deferred.
