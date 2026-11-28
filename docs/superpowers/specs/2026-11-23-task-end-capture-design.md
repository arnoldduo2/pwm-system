# Task-end capture: getting knowledge into the brain from real work

Status: approved by the owner on 2026-11-23 (approach A with hints; visible "Nothing to record." line; success marks as proposed). Date: 2026-11-23. Branch `phase/P0-discovery`.
Context: `docs/reviews/2026-11-23-strategic-review.md` (D6 step 3), `docs/evidence/phase-5-pilot.md`.

## Intent and why

The pilot ran 9 sessions on vision-os-desktop. Project Brain received no checkpoints, no session
records, no proposals and no marks from them. Everything it knew came from a hand-written seed and
the project's own files. The brain only improves if knowledge from real work reaches it, and today
that depends on the agent choosing, unprompted, to call a tool. It does not.

The owner chose "session-end proposals" as the direction. This design delivers that as a
guaranteed *moment* of asking, without changing who may write trusted memory.

## What was found in the code

- `SessionEnd` runs after the agent has gone; nothing can be asked of it (`hooks.ts`, session-end).
- The transcript watcher (`sessions/observe.ts`) is plain extraction, no AI. It records activity
  (what was asked, files, commits, tests, dialog choices) as an observed session record. It
  produces no proposals and no decisions.
- The safety design says content read from a transcript can never be the *source* of trusted
  memory. Only what the owner said (`stated`) or what the agent itself did or saw (`observed`) can.
  So the system cannot derive proposals from the transcript by itself. A proposal must be the
  owner's words or the agent's own claim, and the owner approves it either way.
- Claude Code's `Stop` hook (fires when the agent finishes answering) is not used today. It can
  return `{"decision":"block","reason":"..."}`, which makes the agent continue once with that
  reason, and its input carries `stop_hook_active` to prevent loops.

## Goals

1. After a substantive task, the agent is asked once, at a deterministic moment, whether the task
   settled anything worth keeping, and can answer through the existing `submit_proposal` path.
2. Measure it: how often the system asks, how often a proposal follows, how many are approved.
3. Proposals written this way carry the varied trigger phrases that make retrieval work
   (measured: recall 71% to 91% on the held-out set).

## Non-goals and anti-goals

- No automatic promotion. Nothing becomes trusted without the owner's approval.
- No AI pass over the transcript (approach C below). Deferred until measurement says it is needed.
- No other host in this slice. The contract gains the event; Codex and others come later.
- Anti-goal: nagging. If the agent is asked at every turn, or the owner sees noise proposals,
  this has failed even if the write rate rises.
- Anti-goal: blocking or slowing the host. The hook never errors, never loops, and adds at most
  one extra agent turn per task.

## Constraints

- Hook budget 10 s; on any failure print nothing and exit 0 (existing rule).
- The kill switch and "not set up" states leave the hook silent.
- Only for registered projects. Not for sub-agents.
- Text injected into the agent is data-labelled, short, and within the existing size discipline.
- The benchmark gate, secret scan and bundle check still apply; the plugin bundle is rebuilt.

## Approaches considered

- **A. Ask the agent once at task end (chosen).** A `Stop` hook asks the agent to propose durable
  learnings. Stays inside the source rule, costs one extra turn, no dependency. Still the agent's
  judgment, but at a forced moment. Quality of proposals depends on the agent.
- **B. Mine the owner's own words.** Detect explicit rule statements in the owner's prompts and
  dialog answers ("always", "never", "from now on", "use X instead") and draft proposals. Fully
  deterministic and in-rule, but low recall: it only catches rules the owner states outright.
- **C. A headless model reads the record at session end** and drafts proposals. Highest recall,
  but adds cost and a dependency on the host CLI, and lets a model read transcript content that
  tool output may have poisoned. Rejected for now.

Chosen: A, with B used only to supply hints inside A's prompt. The owner did not pick between them;
this is the recommendation, taken as the default.

## The design

**Trigger (`brain hook stop`).** On `Stop`, ask the agent to capture only when all hold:
the project is registered; `stop_hook_active` is false; the event is not from a sub-agent; the
task was substantive (the observed activity since the last capture shows a file change, a commit,
or a dialog decision); the session has not already submitted a proposal or saved a record since
the task began; and the session was not already asked for this task. Otherwise print nothing.

A `Stop` spends what it read (the capture offset moves past it), whether it asks or not, a
read-only task included. A `Stop` with `stop_hook_active` set never asks, and spends only when an
ask was recorded since the owner's latest prompt; otherwise the span is left for the next `Stop`.
A new session gets its capture offset when first registered (the end of its transcript as it
stands); a session without one, or whose transcript became smaller, starts at the owner's latest
prompt. Rule hints carry one turn: they may also come from the owner's previous message, which
neither makes a span substantive nor is offered again once a task covered it. "Saved since the
task began" is measured from the later of the last prompt and the last stored task. (Amended
2026-11-28, owner decisions.)

**The ask.** A short, system-written reason (target under 120 tokens), roughly: if this task settled
a decision, rule, constraint or procedure worth keeping, or an approach that was tried and
rejected, submit it with `submit_proposal` (`stated` if the owner said it, `observed` if you did
or saw it), with eight to fourteen varied trigger phrases; otherwise answer "Nothing to record" in
one line. Never invent. The proposal waits for the owner.

**Hints from B.** Up to three rule-like statements taken from the owner's own prompts and dialog
answers in this task, each cut to 160 characters, secret-checked and redacted, labelled as the
owner's words. They are suggestions the agent may use or ignore.

**State and measurement.** Per session and task, store: asked, when, the proposals submitted in the
following turn, and whether the agent answered "Nothing to record" (inferred: asked, no proposal).
A report (`brain capture report`, or a section of `brain pilot report`) shows eligible tasks,
asked, proposals per ask, and approved, edited and rejected counts.

**Contract.** Add a host-neutral lifecycle event for "agent finished a task" to
`plugins/contract` with a capability advertisement; Claude Code delivers it by hook, others
advertise "not delivered" and keep using the instructions-only path.

**Success (the owner's call, proposed defaults).** Over at least 15 asked tasks in real work: at
least one proposal per three asks, at least half of proposals approved or approved after editing,
and the owner reports no more than occasional noise. If proposals per ask is near zero, the next
step is to evaluate approach C; if most are rejected, tighten the "substantive" test.

## Calls made after the builder check (the builder's calls, marked as such)

1. **Trigger source: my call.** The Stop hook does not use the observer's shared offset and does
   not write observed records. It runs the existing `extract()` read-only over the transcript from
   its own per-session capture offset ("peek"). This keeps the record cadence and the 48-a-day
   quota unchanged, and reuses the same exclusions (sidechain, meta and tool-result lines). It is
   read on a host event, not polled, so the contract's "no polling" rule is not breached.
2. **"Already saved": my call.** Only agent-saved records and proposals from this session count
   (record trigger is not `observed`; proposal `sessionId` equals this session). Observed records
   never suppress a capture ask.
3. **Phrase limits: corrected.** The proposal schema allows up to 8 triggers and 6 examples
   (`domain/learning.ts:64,78`). The ask requests up to 8 triggers plus up to 6 examples, together 8
   to 14 phrases. The earlier tool and skill wording ("eight to fourteen triggers") was wrong and
   has been fixed; the recall gain was measured with phrases used as examples.
4. **Pilot overlap: my call.** A task here is the span from a prompt to its `Stop`. It is separate
   from the pilot's `task_outcome`. No special handling: the pilot question stays in the agent's
   reply; the capture turn follows it.
5. **Sub-agents: my call.** Only `Stop` is registered, not `SubagentStop`, so no sub-agent check
   exists in the trigger list.
6. **Hints: my call.** Built with the same extraction helpers as the observer (`cleanLine`,
   owner-typed lines only), with a planted-instruction test.
7. The contract adds the event to every advertisement; mcp-only advertises it as not delivered.

## What is left to the builder

Storage shape for the capture state; the exact wording and token size of the ask; the
"substantive task" thresholds; how a "task" is delimited (prompt-to-stop); the rule-like phrase
detector; tests and fixtures, including a planted instruction in a prompt that must not escape its
label; where the report lives.

## Open decisions for the owner

- Confirm approach A with B hints (the default taken here), or choose B only or C.
- Confirm the proposed success numbers, or give your own.
- Whether the owner sees a short "Nothing to record." line after a qualifying task, or the agent
  is told to say as little as possible. A silent turn cannot be forced, and "ignored" cannot be told
  from "nothing" when the agent is silent.
