# Phase 3 plan — proposals, feedback and review

Date: 2026-11-19. Status: **approved by the owner on 2026-11-19; building is deferred until the owner says to start. Nothing in this plan is built.**

Follows the roadmap's Phase 3 ("Safe knowledge evolution") and the owner decisions recorded in
`docs/design-notes/2026-11-19-learning-from-use.md`.

## Goal

The store starts to learn from use, without ever trusting something nobody approved. Agents can propose
knowledge and mark what helped or harmed; a review agent settles what it can; the owner decides the rest.
An entry's standing is earned from dated feedback that fades, not set once by hand.

## What the owner will be able to do when it is done

- Have a session say "this is worth keeping" and see it arrive in a queue as a proposal, with its evidence.
- Turn a decision recorded in a session into a trusted entry with one approval.
- See an entry's standing rise as sessions confirm it and fall as they report harm, with recent feedback
  counting more than old.
- Run a review: a review agent goes through the queue, settles the marks it is sure about, and hands the
  owner only what needs a person.
- Ask `brain why <id>` and see where an entry came from, how it changed, and every mark against it.
- Edit knowledge through a Markdown file and have the change come back as a proposal, not a silent edit.

## Rules that do not change

- Only the owner makes something trusted. An agent proposes; it never approves, and never its own proposal.
- A proposal's source is the user's statement or the agent's own action. File, web, email, transcript and
  tool content can be attached as evidence, never used as the source.
- Decisions and machine facts do not fade and are never retired by feedback. Feedback can only flag them.
- Entries are never overwritten. Every change is a new revision with an audit event.
- Nothing is written across projects. Feedback from one project never changes how another project sees an
  entry, unless the entry is instance or domain scoped.

## Data (schema v5, one appended migration)

| Table | Holds |
| --- | --- |
| `proposal` (exists, extended) | kind (new entry, revision, supersede, pitfall, promotion up the scope ladder, import edit), payload, scope, source class, originating session, status (open, approved, rejected, withdrawn), reviewer assessment, decided by, decided at |
| `evidence_reference` (exists) | sanitised pointer and digest for a proposal or entry |
| `feedback_event` | entry, kind (helpful or harmful), severity 1 to 5 for harmful, weight, reason, session, source (owner, agent, review agent), time, status (applied, pending review, rejected) |
| `review_item` | one queue for three kinds: discovery (a proposal), mark (a feedback event needing review), flag (needs the owner); state; assessments |
| `blocked_content` | content hashes of rejected proposals and removed entries, so they are not re-learned |

## How standing is computed

- Each feedback event has a weight that halves every **90 days**. Decisions and bedrock facts are exempt.
- Standing = decayed helpful weight minus decayed harmful weight, where a harmful event's weight grows with
  its **severity**. The numbers live in `TUNING` and are set against benchmark cases.
- **Maturity** is derived, never stored: candidate, established, proven, flagged.
- In ranking, standing is a bounded tiebreak after match strength and scope. It cannot lift a weaker match
  over a stronger one.
- A helpful mark is applied at once. A harmful mark lowers standing by its severity at once and opens a
  review item. A severity 5 mark takes the entry out of automatic packs until reviewed, except a critical
  constraint, which stays in packs and is flagged.

## Stages and slices

Each slice is test-first and done only when its check passes.

### Stage 3.1 — Redaction and the source rule (first, because everything after writes)

| Slice | Work | Done when |
| --- | --- | --- |
| 3.1.1 | `src/safety/redact.ts`: one function used at every persistence boundary; named patterns incl. card numbers (Luhn-checked) and ID numbers; counts logged, never values; uncertain input refused | Planted secrets never reach the store, traces or packs through any write path |
| 3.1.2 | Source classes enforced in the service: `stated` and `observed` may be a source; `file`, `web`, `email`, `transcript`, `tool`, `rag` may only be evidence | A proposal sourced from a file or web page is refused; the same content attached as evidence is accepted and stays unverified |

### Stage 3.2 — Proposals and approval

| Slice | Work | Done when |
| --- | --- | --- |
| 3.2.1 | Proposal intake through `submit_proposal` (aliases `submit_finding`, `propose_decision`); `get_constraints` as an alias for a constraints-only context lookup: validate, normalise, redact, attach evidence, record the originating session | An agent's proposal appears in the queue and in no pack; the aliases behave identically |
| 3.2.2 | Deduplication at intake: exact hash, then word overlap, never merging opposite directions ("always X" against "never X"); a near-duplicate becomes a helpful mark; an opposite becomes a conflict for the owner; blocked content is refused | The benchmark cases for restatement, conflict and blocked content pass |
| 3.2.3 | Approval, rejection, withdrawal as immutable transitions: approve creates the entry or revision, supersede, variant, pitfall, or promotion. `brain approve`, `brain reject`, `brain undo` | Only an approval makes a proposal retrievable; a rejected one is remembered and not re-learned; an approval can be undone |
| 3.2.3b | In-chat approval: `approve_proposal` and `reject_proposal` tools, gated on Claude Code by a `PreToolUse` hook that makes the host show its own permission prompt | **Checked in a real session**: the host prompts before the tool runs; with the prompt declined nothing changes |
| 3.2.4 | "Promote from a session record": pick a recorded decision and raise it as a proposal with the record as evidence | A decision recorded in Phase 2 becomes an entry after one approval |
| 3.2.5 | Markdown import: an edited export comes back as revision proposals; no silent two-way sync | An edit in the file changes nothing until approved |

### Stage 3.3 — Feedback and standing

| Slice | Work | Done when |
| --- | --- | --- |
| 3.3.1 | `feedback_event` and the standing calculation with decay; maturity derived | Old feedback counts less than recent; decisions do not fade |
| 3.3.2 | `mark_entry` tool: helpful, or harmful with severity and reason. One mark per entry per session | A helpful mark is applied at once; a harmful mark lowers standing and opens a review item; harmful marks from three separate sessions take the entry out of automatic packs until reviewed |
| 3.3.3 | Ranking: the bounded tiebreak in `compare()` | A proven entry outranks an equal match with no record, and never a stronger match |
| 3.3.4 | Replace the fixed drift step from Phase 1 with event-based decay, keeping "verify before relying" for drift facts | Phase 1 stale-fact cases still pass |

### Stage 3.4 — The review track

| Slice | Work | Done when |
| --- | --- | --- |
| 3.4.1 | One queue (`review_item`) for discoveries, marks and flags; `list_review_queue`, `get_review_item` | The owner and the review agent see the same queue |
| 3.4.2 | Review agent tools: `assess_item` (confirm, reject, escalate, with reasoning). It cannot assess items from its own session and cannot approve a new entry | An assessment by the session that raised the item is refused |
| 3.4.3 | The review agent itself, shipped in the plugin as `plugin/agents/brain-reviewer.md` and started by `/project-brain:review`, with instructions to check each item against the entry's evidence and history | A run settles the clear marks and escalates the rest |
| 3.4.4 | Escalation: unsatisfied reviewer, a critical constraint, or two assessments that disagree become a flag for the owner | Nothing is demoted to "do not use" without that path |
| 3.4.5 | Owner review: `brain review` walks the queue; `brain approve`, `brain reject`, `brain why <id>` | The owner can clear a queue of ten in a few minutes |

### Stage 3.5 — Controls

| Slice | Work | Done when |
| --- | --- | --- |
| 3.5.1 | `brain archive`, `brain forget` (privacy deletion, with the blocklist), `brain backup` | Retention and tombstone policy holds; a forgotten entry is not re-learned |
| 3.5.2 | Sessions in the Markdown export; privacy deletion reports the session records that mention the entry | The owner is told what else to remove |

### Stage 3.6 — Benchmark, review, evidence

| Slice | Work | Done when |
| --- | --- | --- |
| 3.6.1 | The five pending benchmark cases run (proposals from file and web, secrets in proposals, a cross-project write). New cases from the design note: decay, tiebreak bound, critical constraint flagged not dropped, restatement, conflict, feedback isolation between projects, feedback from read content refused | All pass; Phase 1 and 2 thresholds still hold |
| 3.6.2 | Independent security review of every write path | Must-fix and should-fix findings fixed, each with a regression test |
| 3.6.3 | Live check: a real session proposes; the review agent runs; the owner approves one item and rejects one | Evidence saved to `docs/evidence/phase-3-learning.md` |

## Owner decisions (2026-11-19)

Asked and answered in a decision dialog.

| # | Question | Decision |
| --- | --- | --- |
| 1 | Where approvals can happen | **In chat as well as at the command line.** |
| 2 | Which agent is the reviewer | **One shipped with the plugin** (`plugin/agents/brain-reviewer.md`), so it exists wherever the plugin is installed |
| 3 | Harmful marks that demote without a review | **Three separate sessions** marking the same entry harmful take it out of automatic packs until reviewed. A critical constraint is flagged instead and stays in packs |
| 4 | Tool names | **New names plus aliases**: `submit_proposal` is the main tool; `submit_finding`, `propose_decision` and `get_constraints` are also registered and map onto the same behaviour, so `bi` works unchanged |

### How in-chat approval stays the owner's approval

The risk with an approve tool is that an agent calls it without really having asked. The design keeps the
decision with the owner in three ways:

- **The host asks, not the agent.** On Claude Code a `PreToolUse` hook on the approve and reject tools makes
  the host itself show its permission prompt, with what is being approved in the prompt text. The owner's
  click on that prompt is the approval. To be confirmed against the current Claude Code docs and in a real
  session before it is relied on; if the host cannot be made to prompt, in-chat approval is not offered on
  that host.
- **Hosts without such a hook approve at the command line only.** The approve tool is not registered for
  them.
- **Everything is audited and can be undone.** `brain undo <approval>` reverses an approval as a new revision,
  and `brain why <id>` shows who approved what, when and from which session.

Decisions, critical constraints and anything instance-wide always show the full text in the prompt.

## Out of scope for Phase 3

- Automatic grading of sessions from their outcomes, and any reading of transcripts.
- The pre-command danger guard.
- Semantic search.
- Hook adapters for other hosts.

## Risks

| Risk | Handling |
| --- | --- |
| Approval fatigue | Near-duplicates become marks, not proposals; the review agent settles clear marks; the queue is ordered by what blocks most |
| An agent games standing with repeated marks | One mark per entry per session; marks from the session that proposed the entry do not count; daily caps as in Phase 2 |
| The review agent is wrong | It can only settle marks and raise flags; every assessment is audited and the owner can overturn it |
| A harmful mark hides a good rule | Only severity 5 removes an entry from automatic packs, and never a critical constraint; review restores it |

## Order of work

3.1, then 3.2, then 3.3, then 3.4, then 3.5, then 3.6. Commit only on the owner's word.
