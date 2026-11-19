# Design note: learning from use (Phases 2 and 3)

Date: 2026-11-19. Status: **proposal for owner approval**. Nothing here is built.

This note says what Project Brain should take from `cass_memory_system` (the `cm` tool, v0.5.1, MIT licence,
<https://github.com/Dicklesworthstone/cass_memory_system>), what it should not, and where each piece lands in
the roadmap. The repository was studied read-only on 2026-11-19 from its documentation and source; nothing
from it was run, and no code is copied. Where its README and its source disagreed, the source was used.

## Why

Project Brain today can store, scope and retrieve knowledge safely, but it only learns when the owner loads a
seed file. `cm` is the opposite: it learns from every session and has a worked-out way of earning or losing
trust in a rule, but it has almost no gate on what becomes memory. The two fit together: their learning loop,
behind our approval and scope rules.

## What it does, in brief

| Layer | Their name | Holds |
| --- | --- | --- |
| Episodic | `cass` (a separate tool) | Raw session transcripts from many agent hosts |
| Working | Diary | One structured summary per session |
| Procedural | Playbook | Short rules and anti-patterns, each with a feedback history |

A session ends; an LLM writes a diary entry; a second LLM pass proposes rule changes; plain code deduplicates
and merges them. Before a task, the top rules and related history snippets are returned.

## Borrow

Each item names the mechanism, how it maps onto what exists here, and the phase it belongs to.

### B1. Feedback as dated events with decay — Phase 3

- **Theirs:** every rule keeps a log of `helpful` and `harmful` events. Each event's weight halves every 90
  days. A harmful event counts four times a helpful one.
- **Here:** a new `feedback_event` table (entry id, kind, weight, time, session, source: owner | agent |
  outcome, reason). An entry's standing is computed from its events, never stored as a number that is edited.
  This replaces the fixed 1-5 `confidence` and the 45-day drift step for everything except bedrock facts.
- **Keeps our rules:** events are append-only and auditable, like revisions. Decisions still change only by
  an owner decision; feedback can flag a decision for review but never retires it.

### B2. Maturity stages — Phase 3

- **Theirs:** candidate (under 3 events), established, proven (10 helpful, under 10% harmful), deprecated
  (harmful ratio too high).
- **Here:** a computed `maturity` shown in packs and exports. Thresholds live in `TUNING` and are set against
  the benchmark. Their `mark` path deprecates a rule at 2 helpful and 1 harmful; ours must require more
  evidence before demoting, and a critical constraint is never auto-deprecated, only flagged.

### B3. Track record as a tiebreak only — Phase 3

- **Theirs:** final rank is relevance times a multiplier bounded to plus or minus 10%, shrunk when there are
  few events. They reversed an earlier design where feedback drove ranking.
- **Here:** add the bounded multiplier as one more key in `compare()` in `src/retrieval/resolve.ts`, after
  match strength and scope rung. A proven rule never outranks a better match.

### B4. Harmful rules become warnings — Phase 3

- **Theirs:** a rule that keeps failing is rewritten as "AVOID: ..." and the original is deprecated.
- **Here:** a proposal to supersede the entry with a `constraint` that states the pitfall, reason recorded,
  old entry kept and linked. It goes through approval like any supersede.

### B5. A session diary — Phase 2

- **Theirs:** one structured summary per session: status, accomplishments, decisions, challenges, learnings.
- **Here:** the closing checkpoint of a session carries the same fields, bounded and redacted. It is the
  bridge from the session ledger to proposals, and it is what the recent-activity plane serves for
  follow-up questions across chats. Written by the working agent through `report_checkpoint`, not by a
  separate model call.

### B5a. Session records, captured at compaction — Phase 2 (owner requirement, 2026-11-19)

The owner's requirement: a session's discussion must not be a throwaway. What was decided, asked, answered
and chosen is saved in a structured, small form, locally, and becomes part of memory. The raw transcript is
never sent to another server or model, and is never loaded back into context.

How the three kinds of memory map here, and how each is activated:

| Kind | Here | Activated by |
| --- | --- | --- |
| Episodic (what happened) | The host's own transcript files, which stay where the host keeps them | Never loaded. A session record holds a pointer to the transcript file |
| Working (what a session achieved) | **Session records** | A pointer in a pack when the task matches; the body only through `get_session` |
| Procedural (how things are done) | Entries: decisions, procedures, constraints, skills | Matched to the task, as today |

Like a database query: the pool can be large, but a task reads the index and pulls only the rows it needs.

A session record holds, each field bounded and redacted:

- project, host, session id, start and end time, pointer to the transcript file;
- **span**: which phase or stage the session covered (for example "P0 to P1"), and its status;
- **achieved**: what was completed;
- **decisions**: what was decided and why;
- **questions answered** and **choices made** (the options offered and the one picked);
- **open items** carried forward;
- pointers to the plans and documents it produced (tracked artifacts) and to the entries it touched.

When it is captured: at each compaction, and at session end. A long session therefore leaves several
records, one per stretch, linked in order.

**Owner decision, 2026-11-19: mechanism 2 (ask the working agent) is the one to build.** It works on any
host and needs no reading of transcript files. Mechanism 1 is kept below as a recorded alternative only.

How, without any extra model or server: the host is already writing a summary when it compacts. The two
mechanisms considered:

1. **Shape the summary the host already writes.** A `PreCompact` hook asks for the summary to include a
   fixed "session record" block. After compaction, the `SessionStart` hook (source `compact`) reads that
   block from the local transcript file, redacts it, and stores it. Nothing leaves the machine that was not
   already going to the user's own model provider as part of compaction.
2. **Ask the working agent.** After compaction, the `SessionStart` hook adds one line asking the agent to
   call `report_checkpoint` with the record's fields. Simpler and host-neutral, but depends on the agent
   doing it.

Trust: a session record is working memory, not trusted knowledge. Its decisions are shown as "recorded in
session X", and each can be turned into a proposal that the owner approves to become a `decision` entry.
That is the path from a day's discussion to procedural memory.

Not yet verified: what a `PreCompact` hook receives and whether its output reliably shapes the summary, and
where the compaction summary sits in the transcript file. Hosts without a compaction hook use mechanism 2
or a session-end record only.

### B6. Which entries were shown — Phase 2

- **Theirs:** a log of the rule ids returned for each task, used later to attribute outcomes.
- **Here:** `retrieval_trace.selected` already holds this. Phase 2 links a trace to its session id so a
  session's outcome can be tied to what it was shown.

### B7. The working agent proposes — Phase 3

- **Theirs:** an "onboarding" path where the coding agent reads a session and extracts rules itself, with no
  separate LLM bill.
- **Here:** this is `submit_proposal`. The skill tells the agent when to propose (a correction from the
  user, a procedure that worked, a constraint it hit). No model is called by Project Brain itself, in line
  with the "no small model in v1" decision.

### B8. Negation-aware deduplication — Phase 3

- **Theirs:** exact match, then word overlap of 0.85 or more, then embedding similarity, but never merging
  two rules that give opposite directions ("always X" and "never X").
- **Here:** when a proposal arrives, look for an existing entry in the same scope: exact content hash, then
  token overlap using `src/text/tokens.ts`. A near-duplicate becomes a helpful event on the existing entry
  instead of a new entry. A near-duplicate with opposite polarity is surfaced to the owner as a conflict.

### B9. Guards on automatic grading — after the pilot

- **Theirs:** outcomes are graded from the transcript, with three guards: no blame when more than 8 rules
  were shown, harm needs a clear margin over positive signals, and each transcript record counts once.
- **Here:** automatic grading is deferred with the rest of observation. When it comes, these three guards
  come with it. Until then, feedback comes from explicit marks and from proposals that confirm an entry.

### B10. A learned danger list enforced before the command runs — after the pilot

- **Theirs:** the "trauma guard": a pattern recorded after a destructive command, enforced by a pre-tool hook.
- **Here:** `constraint` entries may carry a command pattern; a Claude Code `PreToolUse` hook on shell
  commands denies a match with the constraint's text. Patterns come only from owner-approved entries in the
  store, never from files in a repository.

### B11. Small ones

| Idea | Here | Phase |
| --- | --- | --- |
| `why`: show where a rule came from | `brain why <id>`: revisions, evidence, feedback events, sessions | 3 |
| `forget` with a blocklist so a removed rule is not re-learned | Rejected proposals and archived entries are remembered by content hash | 3 |
| Inline feedback in a transcript, `[cass: helpful b-123]` | A `mark_entry` tool is simpler and auditable; no transcript parsing | 3 |
| Never learn from its own output | Checkpoints and proposals written by Project Brain's own hooks are excluded as sources | 2 |
| Semantic search blended with keyword, local model | Deferred as already planned; their 60/40 blend and "on only if the model is already present" rule are a sound starting point | after pilot |

## Do not borrow

| Their choice | Why not |
| --- | --- |
| New rules enter memory without approval (the validator is skipped when there is no prior evidence, which is the usual case) | Our rule stands: only the owner promotes knowledge |
| A cloned repository's own playbook is injected as rules, and its danger patterns run in the user's hook | A prompt-injection route. Repository files are never a source of trusted memory here |
| MCP over HTTP with an optional token on loopback and no origin check | stdio, started by the host, has no such exposure |
| Whole transcripts sent to an external LLM, including through a tool-capable `claude -p` subprocess whose cost is not counted | No raw transcript capture in the MVP; the working agent summarises |
| A secret pattern that redacts any 40-character run | It destroys commit hashes. Our patterns are named and bounded |
| A `state` field and per-rule half-life that are stored but never read | Fields that do nothing mislead |
| YAML files with folder locks and a write-ahead journal | SQLite transactions already give us this |

## Roadmap changes proposed

**Phase 2 — sessions** (adds to the existing stage list)

- The closing checkpoint has diary fields: status, accomplishments, decisions, challenges, learnings.
- A retrieval trace is linked to the session that caused it.
- Hook-written records are marked so they are never used as a source.

**Phase 3 — proposals and safety** (adds to the existing stage list)

- `feedback_event` table; standing and maturity computed from events with decay.
- `mark_entry` tool (helpful or harmful, with a reason); `brain why`.
- Proposal intake deduplicates against existing entries and never merges opposite directions.
- Bounded feedback multiplier in ranking.
- "Supersede as a pitfall" as a proposal kind.
- A blocklist of rejected and removed content.

**After the pilot** (stays deferred; listed so it is not lost)

- Automatic outcome grading with the three guards.
- The pre-tool danger guard.
- Semantic search.

## Benchmark additions required

Per the design, a scope change needs cases that prove it does not weaken what exists. Proposed new cases:

- An entry with decayed helpful events outranks an equal match with none, and never outranks a stronger match.
- Old feedback counts less than recent feedback.
- A critical constraint with harmful marks is flagged, not dropped from packs.
- A proposal that restates an existing entry adds an event and no entry.
- "Always X" proposed where "Never X" exists is reported as a conflict, and neither is changed.
- A harmful mark from one project never changes an entry's standing as seen from another project, unless the
  entry is instance or domain scoped.
- Feedback from a file, web page or tool output is refused as a source, like any other write.

## Owner decisions (2026-11-19)

Asked and answered in a decision dialog.

| Question | Decision |
| --- | --- |
| How session records are captured | Ask the working agent: after compaction and at natural stopping points, a hook adds one line asking the agent to save the record through a tool call |
| What a harmful mark does | It is recorded with a **severity** and lowers the entry's confidence score in proportion to that severity. A **review agent** then assesses it. If the review agent is satisfied, its assessment stands; if it is not, the entry is **flagged for the owner** |
| How fast feedback fades | Half-life of 90 days for procedures and facts. Decisions and machine facts never fade |
| Reinforcing an existing entry | A helpful mark is recorded automatically, with no approval. Any change to wording, and any new entry, needs approval. A reinforcement whose **confidence is low goes to the review queue** instead of being applied silently |

### What the harmful-mark decision adds: a review track (Phase 3)

The owner asked for one system that tracks discoveries, flags and marks, each with an assessment.

- **One review queue** holding three kinds of item: a *discovery* (something a session learned that may be
  worth keeping), a *mark* (helpful or harmful, with severity 1 to 5 and a reason), and a *flag* (something
  that needs a person).
- **Severity drives the score.** A harmful mark of severity 1 nudges confidence down; severity 5 drops it
  sharply and takes the entry out of automatic packs until reviewed. The weights go in `TUNING` and are set
  against benchmark cases.
- **The review agent** is a host agent, not a model inside Project Brain (the "no model in v1" decision
  stands). It is started by a command such as `/project-brain:review`, reads the queue through tools, checks
  each item against the entry's evidence and history, and records an assessment: confirm, reject or
  escalate. It cannot settle items from its own session, and it cannot promote a new entry; it can only
  settle marks and raise flags.
- **Escalation to the owner** happens when the review agent is not satisfied, when a critical constraint is
  involved, or when two assessments disagree. The owner's decision is final and is recorded.
- Every item, assessment and outcome is an audit event, so `brain why <id>` can show the whole history.

Still open, to settle when Phase 3 is planned: which installed agent profile acts as reviewer, and how many
independent harmful marks demote an entry without a review.
