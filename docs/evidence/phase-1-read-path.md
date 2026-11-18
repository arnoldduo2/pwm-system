# Phase 1 — trusted read path: acceptance evidence

Date: 2026-11-18. Branch `phase/P0-discovery`, nothing committed yet.

## What exists

| Stage | Delivered |
| --- | --- |
| 1.1 Domain and persistence | `src/storage/db.ts`, `migrations.ts` (schema v3), `store.ts`, `export.ts`; `src/domain/entry.ts`. Projects; entries with immutable revisions; supersede, variant, archive; privacy deletion with tombstone; stale-write refusal; audit; retrieval traces; Markdown export |
| 1.2 Curated knowledge and retrieval | `src/retrieval/resolve.ts`, `task-frame.ts`, `src/text/tokens.ts`; `src/service/seed.ts`. Project registration and directory; the scope ladder (instance, domain, project, area); FTS candidates; deterministic ranking; bounded pack |
| 1.3 Novelty and traceability | Four match classes; `search_memory`, `get_entry`, `get_revision_history`, `find_project`; traces that hold a digest, never the task text |
| 1.4 Plan and artifact registry | `src/artifacts/artifacts.ts`, `locators/claude-code.ts`, `src/safety/secrets.ts`; `track_artifact`, `list_artifacts`, `get_artifact`; `brain scan`; Claude Code PostToolUse capture |
| Owner requirements added on 2026-11-18 | Cross-project recall (explicit lookup, directory cards, `private`), the scope ladder, artifact tracking |

## Checks

| Check | Result |
| --- | --- |
| `pnpm typecheck`, `pnpm lint` (strict type-checked), `pnpm format:check`, `pnpm check-secrets` | Pass |
| `pnpm test` | 147 passed in 13 files |
| Bundle freshness | Committed bundle equals a fresh build |

## Benchmark (`tests/benchmark.test.ts`, 45 labelled cases)

| Measure | Target | Result |
| --- | --- | --- |
| Applicable critical constraints retrieved | 100% | 100% |
| Another project's knowledge in an automatic pack | 0 | 0 |
| Cases with the right knowledge | >= 90% | 37 of 37 run |
| Packs over the size limit without an explicit overflow | 0 | 0 |
| Cases in the labelled novelty class | all four classes | 34 of 37; 3 recorded limitations |

- 37 retrieval cases run. 2 artifact-input cases run separately and pass (a secret-bearing plan is pointer-only;
  a plan's text never becomes knowledge). 6 cases are pending because they need proposals (Phase 3) or session
  checkpoints (Phase 2); each is listed with its reason in the test, not skipped silently.
- Recorded limitations of word-based matching, asserted so they cannot rot: `delta-04` (one unfamiliar word,
  no wording that marks an exception), `related-01` (related by meaning only), `related-02` (every word is
  covered, yet the procedure is unknown). Semantic retrieval is deferred by the design.
- Fixture changes made while tuning, both stated here rather than hidden: `xproj-deny-01` expected class
  corrected from related-but-novel to novel (the seed holds nothing on that topic; the case's purpose is
  denial, which passes); one plain trigger ("approvals") added to `aios-approvals`.

How matching works, as tuned: a stored phrase matches when all of its words are in the task. A task is
"known" on a full match, "known-with-delta" when it also words an exception or is mostly uncovered,
"related-but-novel" when only partial matches exist, and "novel" otherwise. Thresholds live in
`TUNING` in `src/retrieval/resolve.ts`.

## Live checks in the real dev store (`.project-brain/` in this folder)

- Loaded `docs/seed/owner-decisions.json`: 6 projects, 18 entries. Tracked 4 documents, including the approved
  plan as Claude Code saved it under `~/.claude/plans/`.
- Through the prompt hook: "check how I did the sqlite migrations in the vision desktop app" returned the
  Vision desktop project and its folder; "what was the phase 1 implementation plan?" returned the two
  Phase 0-1 plan pointers; "where should the project brain folder be stored?" returned the store-location
  decision and the vault constraint; an unrelated question printed nothing.
- One headless Claude Code 2.1.317 session with `--plugin-dir ./plugin`, after all review fixes: the session's
  context contained the injected block naming `pwm-store-location`, `find_project` returned
  `d:/appdev/agents/vision-os-desktop`, and the model answered the question from the injected decision.
- The dev store upgraded itself from schema 2 to 3 on first use after the fixes and left a timestamped copy
  beside it. The prompt hook ran in about 0.3 seconds.

## Independent security review

A separate Senior SecOps agent reviewed Phase 1 read-only and reproduced most of its findings against the
built CLI. All "must fix" and "should fix" items were addressed; regression tests are in
`tests/security.test.ts`.

| Finding | Fix |
| --- | --- |
| The private guarantee rested on a folder the agent supplies | The service separates the folder the host reports from one the agent claims. A claim can select an ordinary project but never opens a private one |
| `track_artifact` accepted any readable file (another project's plan, a `.env`) | Only `.md`, `.markdown`, `.txt`; the real path is used; the file must be in the session's own project or a host plans folder; another project's file is refused; the owner at the CLI may track any registered project's document, filed under that project |
| Secret patterns took seconds to hours on large inputs | Every pattern is bounded and runs on short pieces; a 400 KB line is checked well under the test's 1.5 s limit |
| Secret detection missed UTF-16 files, `DB_PASS=`, `sk_live_`, `AccountKey=`, quoted passphrases, PGP blocks | Files are decoded by byte-order mark, binary is refused, and the patterns were extended |
| A version row could exist without its archived copy | The copy is written (temp file, then rename) before the row; a missing copy is repaired on the next track |
| Pack limits were estimates; a long prompt produced about 5,500 tokens | The limit is enforced on the rendered text; the echoed task, unresolved list and purposes are capped |
| A locked or read-only store failed the read because of the trace write | Trace writes wait 100 ms at most and never fail a read; hooks use a 500 ms store timeout |
| Privacy deletion left content in audit rows, free pages, the log and search indexes | Audit detail for the entry is cleared, `secure_delete` is on, the search indexes wipe removed text (schema v3), and the log is emptied after deletion |
| The pre-migration backup was taken outside the lock and could be overwritten | It is taken under the write lock with an empty log, under a name carrying the version and time |
| `_` in a project id acted as a wildcard in export | Entries are selected by exact project id |
| A zero-width character hid a label from the breakout check | Text is normalised and invisible characters removed before the check |
| The kill switch still opened the store | Hooks check it without touching the store, and `status` does not open it when disabled |
| Cross-project lookups by id were not traced | `search_memory`, `get_entry`, `get_revision_history`, `list_artifacts` and `get_artifact` record a trace when they read another project |

The reviewer tried and could not break: cross-project leakage in automatic packs and search (query syntax,
prefix ids, area keys), writes outside the store, in-place edits of revisions, stale writes, search-index
consistency, reaching owner operations from MCP or hooks, and hooks creating a store.

## Known limits and open items

- **`private` is a guard against accidents, not against a hostile local program.** Anything running as the
  user can read the store file directly. Within Project Brain's own tools, a private project is readable only
  from a session the host itself placed in that project.
- **Privacy deletion does not reach copies outside the live store**: earlier `.bak` copies beside the store,
  Markdown exports already written, and archived artifact copies. These are documented in the operating
  policy and need an owner step.
- **Paths are compared as text after resolving `..`**, except for tracked files, where the real path is used.
  A registered project root that is itself a link is treated as outside the project (fails closed).
- **Trace digests are unsalted hashes** of the task text, so a short prompt could be guessed from its digest
  by someone with the store file.
- **Markdown import** is not built: it needs proposals (Phase 3). Export is one way.
- **Only the Claude Code CLI was exercised live.** The desktop Code tab and the other hosts were not.
- **Knowledge about sibling projects is not stored**, only their directory cards: it was read from their
  files, not stated by the owner.
- **Entries cannot be added or changed by agents yet** (Phase 3). Curated knowledge enters through
  `brain seed`.
