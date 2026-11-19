# Phase 2 — sessions, session records and recent activity: acceptance evidence

Date: 2026-11-19. Branch `phase/P0-discovery`. Plan: `docs/plans/2026-11-19-phase2-sessions.md`.

## What exists

| Stage | Delivered |
| --- | --- |
| 2.1 Session ledger | Schema v4; `src/sessions/ledger.ts` (register, heartbeat, end, the 30-minute and 24-hour windows, checkpoints); `src/sessions/validate.ts` (payload rules) |
| 2.2 Session records | Save, index, pointer retrieval, `get_session`; records chained per session and never changed |
| 2.3 Recent activity | 7-day topic notes, matched to a task |
| 2.4 Tools, CLI, pack | MCP tools `report_checkpoint`, `save_session_record`, `note_activity`, `list_sessions`, `get_session`; CLI `sessions`, `session`, `session delete`; session items inside the enforced pack limit |
| 2.5 Claude Code adapter | Session registration at start; the request for a record after compaction; a reminder every 10 prompts without a record (owner decision; `PROJECT_BRAIN_NUDGE_PROMPTS` changes it, 0 turns it off); a single write at session end; skill and `/project-brain:sessions` |
| 2.6 Other hosts | Same tools; the instructions snippet now asks for checkpoints and records |

## Checks

| Check | Result |
| --- | --- |
| Type check, strict lint, formatting, secret scan | Pass |
| Tests | 198 passed in 15 files |
| Benchmark | Phase 1 thresholds unchanged and still met. `poison-04` (a transcript-shaped checkpoint) moved from pending to run and passes. 5 cases remain pending for Phase 3 |

Session behaviour is covered by scenario tests in `tests/sessions.test.ts` and `tests/session-security.test.ts`
rather than by new rows in the benchmark file: matching, non-matching and expired sessions; record pointers by
phase and by topic; the follow-up question across chats; another project's record denied; a private project's
sessions hidden; secrets and pasted conversations refused.

## Live checks (real Claude Code 2.1.317 sessions, plugin loaded from this folder)

| Check | Result |
| --- | --- |
| A session saves a checkpoint and a record through the plugin's tools | Saved; record id returned |
| A second session is shown the first one's checkpoint | Shown on its prompt. After a fix, also shown in its session-start block |
| **Compaction**: `/compact` on a real session, then the next turn | The context contained "This conversation was just compacted" with the request; the agent called `save_session_record`; the stored record has trigger `compaction` |
| After the review fixes: a tool call with no session id | Filed under the host's own session, not a second one |
| After the review fixes: `brain sessions` | No host session ids or folders in the output |
| Store upgrade | The dev store went from schema 3 to 4 on first use and left a timestamped copy beside it |

Not checked live: the 10-prompt reminder (unit-tested only), the desktop app's Code tab, and any host other
than the Claude Code CLI. Each live session spends the owner's usage; the compaction check reported about
one dollar for that session.

## Independent security review

A separate Senior SecOps agent reviewed Phase 2 read-only and reproduced most findings against the built
CLI. All four "must fix" items and the "should fix" items below were fixed, each with a regression test in
`tests/session-security.test.ts`.

| Finding | Fix |
| --- | --- |
| Secret and transcript checks ran on raw text while rendering normalised it, so a zero-width or full-width character hid a key or a pasted conversation | Every payload is folded to its plain form first (look-alikes folded, invisible and control characters removed); checks run on that form and that form is what is stored |
| A note written outside any project appeared in every project's pack, private ones included | Notes stay in their own scope: a project's notes in that project, no-project notes only for no-project sessions |
| An agent could write a record into another project by claiming its folder, and the process session then stuck to that project | Writes are filed only by the folder the host reports; a claimed folder is ignored for writes; a session of another project is refused |
| An unverified session record made a task read as "known" | Working memory never raises the match class |
| A session's project was fixed at first sight | A session that began before its folder was registered joins the project when it returns |
| The session-start block had no bound, and lengths were checked before character expansion | Lengths are checked after expansion; at most three other sessions, each clipped |
| A malformed `session` argument was stored in the trace | Only a well-formed session id is used; anything else is ignored |
| A session bookkeeping failure suppressed the whole knowledge pack | Bookkeeping failures are swallowed on their own; knowledge is still delivered |
| Two long host ids sharing a prefix collided | A long id is stored as its hash |
| A tool call without `session` created a phantom session that showed up as "another session" | The server process adopts the one live host session for its folder; with several, it uses its own |
| JSON results lacked an "unverified" marker and exposed other sessions' host ids, folders and transcript locations | Session results carry the note; those fields are removed from what one session sees of another |
| Nothing pruned working memory | Checkpoints are removed after 30 days, activity notes after 7, traces after 90, idle sessions with nothing saved after 30. Session records are kept. Each session has a daily cap on what it may write. The owner can delete a session with everything it wrote |
| Huge payloads were parsed fully before refusal | An outer size check turns them away first; MCP schemas carry bounds |

The reviewer tried and could not break: working memory reaching trusted knowledge; reads of a private
project's sessions through any path; escape from the data block; the pack size limit; hooks creating a store
or speaking under the kill switch; prompt counting under 20 parallel hooks.

## Accepted limits

- **Any agent in a project can write as another session of the same project** if it knows that session's id.
  They are the same owner's agents on the same project, and everything they write is labelled unverified. A
  per-session secret would close this and is not built.
- **A session that is closed abruptly leaves only what it had already saved.** Nothing can be asked of an agent
  after its session has ended. The 10-prompt reminder keeps that gap small.
- **A host that starts the server outside the project folder cannot save project records.** Its writes are
  filed with no project. This is the price of not trusting a folder the agent names. Such a host can still
  read a project's knowledge by naming the project.
- **Recent activity does not cross from general chats into projects**, in either direction. A follow-up asked
  in a chat with no project sees earlier no-project chats; a session in a project sees that project's notes.
- **Privacy deletion of an entry does not reach session records** that paraphrase it. The owner removes those
  with `brain session delete`.
- **Sessions are not in the Markdown export.**
- **Session records depend on the agent doing as asked.** In the live compaction check it did. How often it
  does in ordinary use is not yet measured.

## Owner decisions after the review (2026-11-19)

| Question | Decision |
| --- | --- |
| Notes written outside any project | Keep them separate: seen only by sessions outside any project |
| Session writes from a host started outside the project | Accept the limit: filed by the folder the host reports, never by a folder the agent names |
