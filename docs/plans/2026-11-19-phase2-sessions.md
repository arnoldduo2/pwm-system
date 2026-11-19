# Phase 2 plan — sessions, session records and recent activity

Date: 2026-11-19. Status: **approved by the owner on 2026-11-19.**

Follows `docs/plans/2026-11-18-phase0-skeleton-phase1.md` (Phase 2 milestone) and folds in the owner
decisions recorded in `docs/design-notes/2026-11-19-learning-from-use.md`.

## Goal

A session stops being a throwaway. One session can see what another is doing on the same thing, and what a
session achieved, decided and left open is saved as a small structured record that later sessions can find
by pointer. Raw transcripts are never stored, sent anywhere or loaded back into context.

## What the owner will be able to do when it is done

- Start a second session on a project and be told, unasked, that another session is working on the same area
  and where it has got to.
- After a long session compacts, find a saved record of that stretch: phases covered, what was achieved,
  decisions, questions answered, choices made, open items.
- Ask "what did we do in Phase 1?" or "what did we decide about the store location?" in any later session
  and get pointers to the records, then the detail on request.
- Ask a follow-up in a new chat ("how is NVIDIA doing on the market?") and have the earlier topic surface as
  recent activity, marked unverified.

## Rules that do not change

- Session records, checkpoints and activity notes are **working memory, not trusted knowledge**. They are
  shown as "recorded in a session, unverified" and never become entries on their own. Turning a recorded
  decision into a trusted entry is a Phase 3 proposal that the owner approves.
- Project scope applies exactly as for entries: another project's sessions are not shown unasked, and a
  private project's sessions are readable only from inside it.
- Everything a session writes is size-limited and checked for secrets; a payload that looks like a pasted
  transcript, or that contains secret-like text, is refused, not trimmed.
- Hooks never block a session, never create a store, and stay silent under the kill switch.

## Data (schema v4, one appended migration)

| Table | Holds |
| --- | --- |
| `session` | id, host, host's own session id, project (may be none), role, folder, started, last seen, ended, status |
| `checkpoint` | session, kind (start, progress, blocker, completion, hand-off), area, one bounded summary, time |
| `session_record` | session, sequence number, trigger (compaction, stopping point, manual), span (phases covered), status, achieved, decisions, questions answered, choices made, open items, ids of artifacts and entries it refers to, pointer to the host's transcript file, time |
| `session_record_fts` | search index over a record's span, achieved, decisions and open items |
| `activity_note` | session, project (may be none), topic, what was asked, where the result lives, host, time |
| `retrieval_trace.session_id` | new column linking each trace to the session that caused it |

Retention, from the operating policy: a session is active while its last heartbeat is under 30 minutes old;
checkpoints stay eligible for matching for 24 hours after that; activity notes for 7 days. Session records
are kept until the owner deletes them.

## Stages and slices

Each slice is test-first and is done only when its check passes.

### Stage 2.1 — Session ledger

| Slice | Work | Done when |
| --- | --- | --- |
| 2.1.1 | Migration v4 and repository functions in `src/storage/` | Upgrade test from v3 keeps data and leaves a backup copy |
| 2.1.2 | `src/sessions/ledger.ts`: register, heartbeat, end, expiry by the 30-minute and 24-hour rules, with an injectable clock | Tests move the clock and see a session go active, recent, expired |
| 2.1.3 | `src/sessions/checkpoints.ts`: the five kinds, bounded summary, optional area tag | A transcript-shaped or secret-bearing payload is refused and nothing is stored |
| 2.1.4 | Matching delta: at most three other sessions' latest checkpoints that match the task and project, never the asking session's own | Two simulated sessions see each other only when the task matches; an expired one never appears |

### Stage 2.2 — Session records

| Slice | Work | Done when |
| --- | --- | --- |
| 2.2.1 | `src/sessions/records.ts`: validate and store a record; each list bounded in count and length; ids it names must exist and be readable by that session | Oversized, secret-bearing and cross-project references are refused |
| 2.2.2 | Index and pointer retrieval: a pack carries at most two record pointers (span, status, one line, id) inside the existing size limit | "what did we do in phase 1" returns the right record's pointer and not its body |
| 2.2.3 | `get_session`: one record in full, bounded; a session's records in order | A chain of three records from one session reads back in sequence |
| 2.2.4 | Hook-written and record-derived content is marked so it can never be used as a source for an entry | Test in place for Phase 3 to rely on |

### Stage 2.3 — Recent activity

| Slice | Work | Done when |
| --- | --- | --- |
| 2.3.1 | `src/sessions/activity.ts`: topic notes, including from sessions in no project; 7-day expiry | A note from a no-project session is found from another no-project session |
| 2.3.2 | Pack integration: up to two matching notes, labelled "recent activity — unverified", inside the size limit | The NVIDIA follow-up case passes; a note older than 7 days never appears |

### Stage 2.4 — Tools, CLI and pack

| Slice | Work | Done when |
| --- | --- | --- |
| 2.4.1 | MCP tools: `report_checkpoint`, `save_session_record`, `note_activity`, `list_sessions`, `get_session` | Each returns the same result as the CLI; writes go through the service rules above |
| 2.4.2 | CLI: `brain sessions`, `brain session <id>`, `brain records [--project]` | Owner can inspect everything a session wrote |
| 2.4.3 | Pack: `sessionDelta`, record pointers and activity notes join entries and artifact pointers under one enforced limit; when space is short they go before ordinary entries and after directory cards | The size-limit regression tests still pass with all planes filled |
| 2.4.4 | Fresh context: a later pack reflects new checkpoints and revisions; a stale write is still refused | The roadmap's Stage 2.2 acceptance cases pass |

### Stage 2.5 — Claude Code adapter

| Slice | Work | Done when |
| --- | --- | --- |
| 2.5.1 | `SessionStart` (startup, resume): register the session; inject the usual line plus any matching session delta | Live session shows another session's checkpoint |
| 2.5.2 | `SessionStart` (after compaction): one line asking the agent to call `save_session_record` for the stretch just compacted, listing the fields | **Checked in a real session**: the hook fires after `/compact` and a record is saved |
| 2.5.3 | `UserPromptSubmit`: heartbeat; and when a session has gone a set number of prompts without a record (default 10, an owner decision; configurable), one line suggesting a record at the next natural stopping point | The nudge appears once per threshold, not on every prompt |
| 2.5.4 | `SessionEnd`: mark the session ended. A single small write, inside the 1.5-second budget shared with the VISION hook | Timed under 300 ms; never fails the session |
| 2.5.5 | Skill and commands: when to checkpoint, when to save a record, how to read session pointers; `/project-brain:sessions` | Skill text reviewed against the tools |

Known limit, stated now: a hook cannot ask the agent for anything after a session has ended, so a session
that is closed abruptly leaves only its checkpoints and earlier records. The periodic nudge in 2.5.3 is what
keeps that gap small.

### Stage 2.6 — Other hosts

Hosts without hooks (Level A) get the same tools and an updated instructions snippet telling the agent to
checkpoint at start and to save a record at stopping points. No other host's hooks are built in this phase.

### Stage 2.7 — Benchmark, review, evidence

| Slice | Work | Done when |
| --- | --- | --- |
| 2.7.1 | New benchmark cases: matching, non-matching and expired sessions; record pointer by phase and by topic; the NVIDIA follow-up; another project's record denied; a private project's sessions hidden; a secret in a record refused. `poison-04` (transcript-shaped checkpoint) moves from pending to run | All pass; the Phase 1 thresholds still hold |
| 2.7.2 | Independent security review (Senior SecOps profile) of everything that writes: payload validation, scope, the new tools, the hooks | Must-fix and should-fix findings fixed, each with a regression test |
| 2.7.3 | Live check: two real Claude Code sessions on this project; one compaction | Evidence saved to `docs/evidence/phase-2-sessions.md` |

## Out of scope for Phase 2

- Proposals, approval, feedback marks, severity, the review queue and the review agent (Phase 3).
- Turning a recorded decision into a trusted entry (Phase 3).
- Automatic grading of session outcomes, and reading transcript files (after the pilot; reading transcripts
  is not planned at all under the current decisions).
- Hook adapters for hosts other than Claude Code.

## Risks

| Risk | Handling |
| --- | --- |
| The agent ignores the request to save a record | The request is one clear line with the tool name and fields; the periodic nudge backs it up; evidence records how often it worked in the live check |
| The compaction hook does not fire as documented | Slice 2.5.2 is checked in a real session early; if it fails, the periodic nudge alone carries the feature and the gap is reported |
| Session noise in packs | Session items are capped at three, need a task match, and are dropped before entries when space is short |
| A record smuggles text that reads as an instruction | Records are rendered through the same single-line, label-safe path as entries, inside the data block |

## Order of work

2.1, then 2.2 and 2.3, then 2.4, then 2.5 (with 2.5.2 checked live as soon as the tool exists), then 2.6,
then 2.7. Commit only on the owner's word.
