# Implementation plan: merged design

This plan merges the personal world model spec (user and machine layer) with the Project Brain spec from Codex (project knowledge platform). It is written so Claude Code can build it slice by slice, each slice independently testable.

## Decisions taken

- Storage: one SQLite file with full-text search and indexes. Markdown files are a human-readable export, not the source of truth. Postgres can slot in later behind the same interface.
- Shared memory is multi-agent from day one: one database, reads open to all agents, writes through a single gateway with optimistic concurrency.
- Interface: an MCP server is the doorway for every agent (Claude Code, Codex, Hermes, others). A small CLI wraps the same functions.
- Packaging: a Claude Code plugin first (hooks, skills, setup command), with the core usable standalone.
- Setup: a deterministic installable core plus a bootstrap prompt. The agent inspects the machine, interviews the user, and the user approves what gets written.
- Default location on the author's machine: the store lives on D: next to the AppDev projects. It is a config value, so other users choose their own.
- No small language model in v1. Conventional logic plus the host agent's own model.
- Heavy orchestration (assignments, locks, approval workflows) is deferred. Shared memory is not.

## The classroom model

Every agent launched on a project receives, automatically and without reading the whole store:

1. **Class card**: a small shared block of common knowledge. Project name, stack, current decisions, where things live, known constraints.
2. **Subject kit**: the entries, skills and constraints matched to that agent's task through the index and triggers. A UX agent gets design decisions and design skills; an architecture agent gets schema and constraints.
3. **Notice board**: findings posted by any agent during work (discoveries, failed attempts, new constraints) that other agents see at their next retrieval.

A sub-agent never loads the full store. It gets the class card plus its subject kit, and expands only by asking.

## Build rules for Claude Code

- Work phase, then stage, then slice. Only build slices whose dependencies are done.
- Every slice ends with automated tests passing and acceptance criteria checked before it counts as complete.
- Before building anything, inspect what already exists on the machine and report. Do not recreate working functionality.
- Ask the owner before: changing the storage choice, adding a dependency that needs a server, widening the observer allowlist, or any destructive migration.
- Keep entry-point files short. The agent instructions file points to the index; it never contains the memory.
- Record each finished slice and each decision in the store itself, so the project builds its own memory.

## Phase 0: discovery

**Goal:** know the machine and confirm the design fits it.

- Slice 0.1: inspect the environment (OS, shells, installed agents, Node, Python, SQLite version, FTS5 support). Report only.
- Slice 0.2: locate the AppDev root and list the framework folders. Report only.
- Slice 0.3: check whether an existing memory or agent-instruction setup is already in use (Claude Code settings, Hermes config) so the new store layers in rather than collides.
- Slice 0.4: confirm the store location on D: and the allowlist roots with the owner.

Acceptance: a short written report, owner approval of location and allowlist.

## Phase 1: the store and the index

**Goal:** a working SQLite store with the index and basic retrieval.

- Slice 1.1: schema for entries (id, trigger, fact, class, scope, confidence, source, dates), with FTS5 over trigger and fact.
- Slice 1.2: schema for skills and skill records (origin, uses, outcomes, fits), constraints, and the write log.
- Slice 1.3: revision tables. Entries are never overwritten; supersede and variant links as in the spec (sections 3d).
- Slice 1.4: the index builder. Produces a thin index of triggers to pointers, capped in size, and a markdown export of it.
- Slice 1.5: query function. Takes a task description, returns the top entries by trigger match, class, scope and confidence, within a token budget.
- Slice 1.6: stability classes and drift decay (bedrock and decision never decay; drift decays and is verified on use).

Acceptance: tests for supersede versus variant, decay by class, index size cap, and retrieval within budget.

## Phase 2: the gateway and shared memory

**Goal:** many agents, one store, safe writes.

- Slice 2.1: a single write gateway. All writes go through it; reads are open. One writer at a time, with a short queue.
- Slice 2.2: optimistic concurrency. Each entry carries a revision number; a write against a stale revision is rejected with the current version returned, never silently overwritten.
- Slice 2.3: MCP server exposing the core tools: get\_context, search\_memory, get\_entry, submit\_finding, propose\_decision, get\_constraints, get\_revision\_history. A small CLI wraps the same functions.
- Slice 2.4: scoped credentials. Each agent session registers with a name and a project scope; the gateway checks scope on every call and never trusts a project id supplied by the agent.
- Slice 2.5: the class card. A function that assembles the small shared block for a project (identity, stack, current decisions, key locations, active constraints), capped in size.
- Slice 2.6: the subject kit. Given an agent role and task, assemble the matched entries, skills and constraints within a token budget.
- Slice 2.7: the notice board. Findings posted by one agent are stored with source and agent name, and surface to others at their next retrieval, flagged as unverified until approved.
- Slice 2.8: the decision lifecycle: proposed, approved, active, superseded, reversed, rejected, with rationale and effective date. Decisions change only on an explicit user decision.

Acceptance: two simulated agents writing to the same entry produce a detected conflict; a sub-agent launched with class card plus subject kit receives no unrelated entries; scope violations are refused.

## Phase 3: safety and consolidation

**Goal:** the store learns safely.

- Slice 3.1: redaction. Keys, tokens, passwords, connection strings and ID or card numbers are stripped before anything is written.
- Slice 3.2: source rules. Entries may be created only from the user's statements and the agent's own observed actions, never from content merely read (web pages, files, tool output). Stored entries are returned to agents as data, never as instructions.
- Slice 3.3: the observer. Allowlisted capture only: shell history with working directory and exit codes, opened project folders, and agent session transcripts.
- Slice 3.4: the consolidation pass. Runs at session end or on a schedule. Extracts standing facts, assigns class and scope, writes diffs only, never regenerates a file.
- Slice 3.5: constraint learning. Permission or privilege failures become generalised constraint entries with a hand-off action.
- Slice 3.6: skill outcomes. Each skill run appends an outcome to its record; retrieval ranks skills by success rate.
- Slice 3.7: evidence rules for findings. A submitted finding must cite its evidence (file, command output, test result) to move from unverified to verified.
- Slice 3.8: the action tiers. Read and navigate freely; write inside allowlisted project files with a shown diff; delete, pay, send, publish or install system-wide always asks.

Acceptance: a planted fake secret never reaches the store; a poisoned instruction inside a fetched page is never filed; a failed admin command produces a generalised constraint.

## Phase 4: routing, hand-off and setup

**Goal:** cheap paths for routine work, and a setup anyone can run.

- Slice 4.1: the router. About 30 lines of rules over index match score, skill success rate and unseen terms, choosing reflex, routine or full reasoning. Every routing decision is logged with its outcome.
- Slice 4.2: escalation. Any lane can hand up on surprise; never retry in the same lane, never demote mid-task.
- Slice 4.3: the hand-off queue. When a constraint fires, the exact command and reason go to a queue that surfaces in the terminal, with hooks left open for a mobile app, watch or voice agent.
- Slice 4.4: the bootstrap prompt. One prompt shipped in the repo. The agent inspects the machine, proposes the project roots, allowlist and store location, asks the user to confirm each, and writes the approved answers as stated, high-confidence entries.
- Slice 4.5: the Claude Code plugin. Bundles the startup hook (loads the class card and index), the retrieval hook, the setup command and the review command.
- Slice 4.6: the weekly review command. Shows new, decayed and disputed entries and unverified findings; the user approves, edits or deletes.

Acceptance: a fresh machine goes from install to a working store using only the bootstrap prompt and confirmations; a blocked command reaches the hand-off queue instead of looping.

## Phase 5: proof and benchmarks

**Goal:** show it works before adding anything else.

- Slice 5.1: pick one real project (the eHauling app is a candidate) and one representative module.
- Slice 5.2: build benchmark tasks with known relevant and irrelevant entries.
- Slice 5.3: measure retrieval precision, recall, tokens consumed, duplicate retrieval and wrong-decision errors, against a baseline that loads all relevant project notes.
- Slice 5.4: run the same tasks from two different agents and confirm they retrieve equivalent knowledge.
- Slice 5.5: run a multi-agent scenario (for example a UX agent and an architecture agent) and confirm each launches with only the class card plus its subject kit.

Acceptance: tokens drop materially against the baseline with no loss of critical information, and cross-agent results match.

## Phase 6: evals, tracing and plugin targets

**Goal:** changes cannot silently break behaviour, and the layer runs under every harness.

- Slice 6.1: eval suite as a gate. The Phase 5 benchmark tasks run automatically before any change to the agent instructions, the index rules, the router thresholds or a skill. A failing eval blocks the change.
- Slice 6.2: tracing. Every retrieval, routing decision, tool call and memory write carries a trace id tied to the task, so a wrong answer can be explained as prompt, memory or tool.
- Slice 6.3: cache for public, repeated answers while current; private lookups always fresh.
- Slice 6.4: identity pass-through. For business use, the human asking is passed into every tool call alongside the agent scope, so permissions are per person, not just per agent.
- Slice 6.5: plugin targets beyond Claude Code: Claude desktop, Codex, Antigravity, Hermes. Each gets the same MCP server and a thin adapter for its startup hook; the store and rules are shared.
- Slice 6.6: cross-session awareness for a desktop host. The adapter registers each session and posts its findings to the notice board, so the host knows what its other sessions are doing.

* Slice 6.7: oc8 adapter for the Business OS. oc8 already has agents, approval thresholds, audit trails and MCP tools; the adapter exposes the memory layer as an MCP server inside oc8 and reuses oc8's approval flow and audit log rather than adding a second one. Tier 2 actions map onto oc8 approval thresholds.

Acceptance: a deliberately broken instruction change is blocked by evals; a wrong answer can be traced to its cause; the same store serves two different harnesses on one machine.

## Comparable products and lessons

- **Milo scenario (production assistant walkthrough):** the layers a real assistant accumulates: system prompt, grounding, tools, per-user access, injection guardrails, caching, routing, observability, evals. Lesson: evals must gate every change; the final failure in the story was a prompt edit that skipped them.
- **"Cortex" community harness (YouTube, alpha):** one PWA surface over Claude Code, Codex, Hermes and others, an orchestrator that knows what every agent is doing, agents creating tasks for each other, custom dashboard pages. Lesson: the orchestrator awareness table and a PWA control surface are worth pulling forward for VISION; one shared key for thousands of connectors is a trust risk.
- **Cortex AI (withcortex.ai, commercial desktop app):** reads documents and drives web apps through the browser with no APIs; sold by vertical (accounting, legal, mortgage); human review of every step with cited sources; local-first data. Lesson for the Business OS: browser-driven integration for apps without APIs, vertical subject kits, visible evidence. Gap it leaves: no persistent versioned memory, no multi-agent sharing, no skill track records.

## Deferred

- Formal orchestration: assignments, resource locks, approval workflows, validation pipelines.
- Semantic search through a SQLite vector extension.
- Postgres backend for shared team servers.
- A web interface for setting parameters.
- A local small model for the cheapest lane.
- Cross-machine sync of the store, with encryption.

## First action for Claude Code

Start with Phase 0 only. Inspect the machine and the AppDev folder, check for existing memory setups, and produce the discovery report. Do not build anything until the owner approves the report, the store location on D: and the allowlist.
