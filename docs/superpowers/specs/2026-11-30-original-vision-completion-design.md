# Design: finish Project Brain to the original vision

Date: 2026-11-30. Status: **approved by the owner on 2026-11-30**, including the calls listed at the end.
Nothing in this document is built yet, apart from the continuation fixes already in the working tree.

## Intent

An agent starts a task already knowing where things live, how the owner does things and what it must not do,
without rereading journals, and gets better as work happens. `Tab 1.md` and `Implementation plan.md` are the
source. Where a later document or the code contradicts them, they win.

## Goals

- Every capability in `Tab 1.md` and phases 1 to 6 of the implementation plan works end to end: reachable from
  a hook, MCP tool or command, stored, retrieved and tested. A table nothing reads does not count.
- Every open fault from the 2026-11-30 audit is fixed.

## Non-goals (the original itself places them later)

Phone or watch remote control, cross-machine sync, a local routing model, learned routing thresholds,
per-skill cost tracking, Postgres, a web settings interface, formal orchestration.

## Anti-goals (a failure even if it works)

- A critical constraint missed or dropped without saying so.
- A secret, private-project knowledge or text merely read becoming memory.
- Memory granting permission for an action.
- A migration reaching the live store before the owner agrees.

## Constraints

- SQLite stays canonical (chosen by the implementation plan). Immutable revisions, project isolation, private
  projects, redaction and the kill switch stay.
- No new dependency or model. Extraction uses the host agent. Embeddings need measurements that show keyword
  search misses, then a separate approval.
- `pnpm build` in this working tree goes live at once and can migrate the real store. Waves are built in a
  separate git worktree; the live tree changes only at a checkpoint the owner accepts.
- Tests, typecheck, lint and build run through agentrun. Nothing is pushed unless asked.
- Each slice has an implementer and a separate reviewer.

## Approaches

| Approach | Trade-off | Decision |
| --- | --- | --- |
| Waves with checkpoints | A wrong turn is caught early; needs the owner between waves | **Chosen** |
| All waves without stops | Faster for the owner; expensive to correct | Rejected |
| Core loop first, rest later | Cheapest; leaves the vision unfinished | Rejected |

## Owner decisions (2026-11-30)

1. Build in waves with checkpoints.
2. Learning follows the original, with safeguards.
3. Host agent only: no embeddings, local model or unattended runs for now.
4. All hosts, including Hermes and oc8.

## The learning rule

The session-end pass may write without approval, inside these limits:

- A match with an existing entry bumps its confidence (at most 5) and `last_confirmed`.
- A new fact is added as `observed` or `inferred`, confidence at most 3, shown as **unconfirmed** wherever it
  appears.
- Never without approval: a decision, a critical constraint, instance or domain scope, a sensitive entry,
  superseding anything, or a private project's knowledge crossing projects.
- A contradiction marks the old entry `disputed`; both are shown together.
- Sources are the owner's statements and the agent's own actions only. File, web and tool output is refused.
- Redaction runs before any write. Every write is logged and can be undone entry by entry.
- Weekly review approval sets source `stated`, confidence 5.

`docs/operating-policy.md` section 3 is rewritten to match, because it currently forbids this.

## Waves

Each wave ends with: tests, typecheck, lint and a build in the worktree; an independent review; a short
evidence note stating what was not verified; and the owner's go or stop before it goes live.

### Wave 1: close the open faults

- Remove the hardcoded "available to customers" rule; cover indirect wording through stored triggers.
- A late session close must not revive old notes.
- Show the variant warning only when a relationship exists.
- Continuation: a handle survives unrelated writes and normal reading time; tool output lists a bounded number
  of overflow ids plus the count; matches beyond 2,048 are reachable by paging.
- Replace tests that cannot fail with tests that can. Remove the synonym-list "semantic" experiment and say so
  in its evidence note.
- Report session states including `unavailable`.

### Wave 2: memory that ages and disagrees (original phase 1)

- Source order and confidence in retrieval: entries below confidence 2 are left out; at most about 5 ordinary
  entries, ordered by match, then source trust, then confidence. Critical constraints are never cut.
- Drift entries lose one point per 45 days without confirmation and are archived at 0. Bedrock and decision
  entries never decay. Feedback decay stops applying to non-drift entries.
- Verify-on-use for checkable facts (a path exists); a bedrock contradiction raises a flag and can mark
  dependent drift entries for re-checking.
- Variants chosen by `fits`; a failed current version can load the superseded one with its reason; reinstating
  an old version is one step.
- Disputed state: retrieved together, both visible; settled by a check, or by asking the owner when needed.
- Preference confirmation and contradiction from explicit signals only.
- A thin index of trigger to pointer, capped near 100 lines, with merge, demotion and lower rank after
  repeated unhelpful pointers. Markdown export into domain files.

### Wave 3: skills, constraints, hand-off (original 2 and 3.5 to 3.8)

- Skill records: origin, uses, last used, outcomes, notes. Outcomes appended on use; success rate ranks skills;
  a poor record is flagged at review.
- Constraints with an action, learned from permission failures, interactive-input refusals and "never do X";
  generalised; confidence bumps; flagged when the command succeeds without hand-off.
- Hand-off queue shown in the terminal, with done and resume or park.
- Action tiers: a pre-tool hook surfaces matching constraints and asks for tier 2 actions.
- Notice board: findings visible to other agents at their next retrieval, labelled unverified.
- Class card (name, stack, current decisions, locations, constraints) and a subject kit chosen by role.
- Decision lifecycle with rationale and effective date; evidence required to mark a finding verified.

### Wave 4: learning from work (original 2, 3 and 4.4 to 4.6)

- Hand-edited allowlist; observer for shell history with directory and exit code, folders and files in
  allowlisted roots, and session transcripts. The shell profile change is shown to the owner before it is made.
- Session-end consolidation by the host agent, under the learning rule above, writing differences only.
- Weekly review: new, decayed, archived, disputed and unverified; approve, edit or delete.
- Phase-zero batch of decision proposals and the bootstrap prompt.

### Wave 5: routing, proof and hosts (original 4.1 to 4.2, 5 and 6)

- Router rules choosing reflex, routine or full reasoning, escalation, and a log of choice and outcome.
- Trace id linking retrieval, routing, tool call and write. Eval gate on changes to instructions, index rules,
  router thresholds and skills.
- Held-out benchmark against the load-all-notes baseline, written by someone who has not seen the triggers.
  Embeddings are proposed only if it shows keyword misses.
- Hosts: Codex, Antigravity, Hermes (found at `%LOCALAPPDATA%\hermes`), desktop cross-session awareness, oc8,
  cache for public answers, identity pass-through. A host is advertised only at the level a live check shows.
  oc8 was not found on this machine; the owner supplies its location before that slice.

## My calls, for the owner to check

| Call | Why | Departs from the original? |
| --- | --- | --- |
| The router recommends a lane; it never runs a skill script itself | Memory must not execute actions | **Yes**: v1 text says lane 1 runs the script |
| Keep the approver and reviewer agent grants | Opt-in, created only by the owner | **Yes**: the original has the user approve |
| Keep private projects and default-deny scope | Safety; decisions must not leak | Stricter than "reads open to all" |
| Keep Markdown as export only | The implementation plan chose SQLite | Tab 1 describes editable files |
| Observed facts are capped at 3 like inferred ones | Unconfirmed should not outrank confirmed | Narrows the merge rule |
| Consolidate at session end, not nightly | No unattended runs | Allowed by the original |

## Left to the builder

Schema shapes, module boundaries, command and tool names, and thresholds not given above. Each wave gets its
own implementation plan before it starts.
