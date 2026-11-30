# Vision Wave 1: Close the Open Faults — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix every open fault from the 2026-11-30 audit so later waves build on a retrieval core that loses nothing silently.

**Architecture:** No new subsystem and no schema migration. Changes stay in the resolver, the continuation store, the session ledger, the pack contract and their tests. All work happens in a separate git worktree so the live bundle does not change until the owner accepts the wave.

**Tech Stack:** TypeScript 6, Node 24.22.1, `node:sqlite`, Zod 4, MCP SDK 2.4, Vitest 5, esbuild.

**Spec:** `docs/superpowers/specs/2026-11-30-original-vision-completion-design.md` (section "Wave 1")

## Global Constraints

- No new dependency, no model, no schema migration in this wave.
- "A critical constraint missed or dropped without saying so" is a failure.
- Project isolation, private projects, sensitivity, suppression, redaction and the kill switch stay as they are.
- Never run `pnpm build` in `D:\APPDEV\Agents\pwm-system`; it goes live at once. Build only in the worktree.
- Never point a test or probe at the real store (`~/.project-brain`).
- Wrap every test, typecheck, lint and build command: `C:/Users/user/.agentrun/agentrun run -- <command>`; collect exit 75 with `agentrun wait <ID>`.
- Commit only on the wave branch, only after the owner allows commits for this wave. Never push.
- End commit messages with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Each task has an implementer and a separate reviewer.

## Review Focus

1. A critical rule approved after a pack was made: `continue_context` must say the knowledge changed (Task 4).
2. A critical rule archived or made sensitive between pages: its id must not be returned (Task 4).
3. An agent reads many entries before asking for the next page: the handle must still work (Task 4).
4. A session closed days after it went silent: none of its notes may reappear (Task 2).
5. A pack with matches but no variant relationship: no variant warning (Task 3).

## File Structure

| File | Change |
| --- | --- |
| `src/retrieval/resolve.ts` | Drop the phrase rule and the critical cap; correct the variant flag |
| `src/retrieval/continuation.ts` | Longer-lived, re-usable, bounded handles |
| `src/service/brain-service.ts` | `changed` flag; bounded overflow ids with a count |
| `src/sessions/ledger.ts` | Session age from last activity only |
| `src/install/hosts.ts`, `src/mcp/server.ts` | Session availability in `list_sessions` |
| `src/domain/pack.ts`, `src/render/pack-text.ts`, `src/config/tuning.ts` | Contract and rendering for the above |
| `src/retrieval/semantic/`, `tests/vision-semantic.test.ts` | Deleted |

---

### Task 0: Worktree with the current fixes

**Files:** the uncommitted changes under `src/` and `tests/`, the new spec and this plan.

**Interfaces:** Produces the worktree `D:\APPDEV\Agents\pwm-system-wave1` on branch `wave1/faults`; every later path is relative to it.

- [ ] **Step 1:** `git worktree add -b wave1/faults ../pwm-system-wave1` from the live tree.
- [ ] **Step 2:** In the live tree, `git stash push -u -m wave1-fixes -- src tests`; in the worktree, `git stash pop`. Expected: `git status` in the live tree shows only the new docs; the worktree shows the nine source and test files.
- [ ] **Step 3:** Copy the spec and this plan to the same paths in the worktree.
- [ ] **Step 4:** In the worktree: `pnpm install --frozen-lockfile`, then `pnpm run build`, `pnpm test`, `pnpm run typecheck`, `pnpm run lint`. Expected: all pass, including `tests/bundle.test.ts`.
- [ ] **Step 5:** Commit `fix: complete critical recall and continuation`.

### Task 1: Remove the phrase-specific rule

**Files:** Modify `src/retrieval/resolve.ts` (the `criticalTaskSet` block and `inferredRelease`), `tests/fixtures/vision-recall/seed.json`. Test `tests/vision-recall.test.ts`.

**Interfaces:** Produces `Scored` without `inferredRelease`. Indirect wording is covered only by stored triggers.

- [ ] **Step 1:** Replace the test "records the lexical baseline for direct, paraphrased and indirect release tasks" assertions: with `triggers: ["deploy beacon service"]`, `expect(ids("make beacon available to customers")).not.toContain("rule-deploy")`; with a second seeded entry `rule-announce` whose triggers include `"beacon available to customers"`, that task contains `rule-announce` and no `why` contains `"interpreted as deployment"`.
- [ ] **Step 2:** Run `pnpm exec vitest run tests/vision-recall.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Delete the rule; score every candidate once with `taskSet`.
- [ ] **Step 4:** Add the trigger `"beacon available to customers"` to `rule-deploy` in the seed. Rerun both vision recall test files. Expected: PASS.
- [ ] **Step 5:** Commit `fix: cover indirect wording with triggers, not a phrase rule`.

### Task 2: A late close must not revive notes

**Files:** Modify `src/sessions/ledger.ts` (`stateOf`, `listSessions`). Test `tests/sessions.test.ts`.

**Interfaces:** `stateOf(db, lastSeenAt, endedAt)` keeps its signature; age is `now - lastSeenAt`.

- [ ] **Step 1:** Replace "keeps a late-closed session visible for a day after its close" with "does not revive a session closed after it expired": open, report a checkpoint, advance 25 hours, close; `listSessions` has no such session and `getContext` for a matching task has no `sessionDelta` item for it. Keep one case: closed within 1 hour shows `ended`.
- [ ] **Step 2:** Run the file. Expected: FAIL.
- [ ] **Step 3:** Use `lastSeenAt` for age and restore `ORDER BY last_seen_at DESC` in both queries.
- [ ] **Step 4:** Run `tests/sessions.test.ts tests/session-security.test.ts tests/contract.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `fix: expire sessions by last activity`.

### Task 3: Warn about variants only when one exists

**Files:** Modify `src/retrieval/resolve.ts`. Test `tests/vision-recall.test.ts`.

**Interfaces:** `resolution.variantScanPerformed` is true only when a matched entry has `variantOf` set or the family scan returned at least one neighbour.

- [ ] **Step 1:** Test "carries no variant warning without a relationship": one unrelated entry matches; `variantScanPerformed` is `false` and `renderPack(pack)` does not contain `"Variant relationships"`. The existing variant-chain test still expects the warning.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Track a `hasRelationship` boolean in the traversal loop and use it for the field.
- [ ] **Step 4:** Run the file. Expected: PASS.
- [ ] **Step 5:** Commit `fix: show the variant warning only for real relationships`.

### Task 4: Handles that survive normal work

**Files:** Modify `src/retrieval/continuation.ts`, `src/service/brain-service.ts`, `src/mcp/server.ts` (description). Test `tests/retrieval-continuation.test.ts`, `tests/context-continuation.test.ts`.

**Interfaces:**
- `new ContinuationStore<T>(ttlMs = 600_000, now = () => Date.now(), maxHandles = 64)`; `next()` leaves the used handle valid until it expires; issuing beyond `maxHandles` drops the oldest.
- `ContinuationBinding` loses `revision`.
- `ContextContinuationPage` is `{ ids, next, complete, changed: boolean }`; `changed` is `watermark(db) !== request.revision`. No stale error.

- [ ] **Step 1:** Tests:
  - "the same handle returns the same page twice"
  - "keeps a handle for ten minutes": clock at 599_999 ms succeeds, at 600_001 ms throws `/expired or unknown/`
  - "holds at most 64 handles": after 65 `start` calls `size` is 64 and the first handle is unknown
  - "survives an unrelated write and reports it": approve an unrelated entry between pages; the call succeeds with `changed: true`
  - "reports a new critical rule": seed a matching critical rule between pages; `changed: true`
  - "drops an id that is no longer readable": archive one omitted entry and make another sensitive; neither id is returned
- [ ] **Step 2:** Run both files. Expected: FAIL. Remove the old replay and changed-revision expectations; keep the cross-scope ones.
- [ ] **Step 3:** Implement. Update the tool description: a handle lasts ten minutes; when `changed` is true, call `get_context` again after draining.
- [ ] **Step 4:** Run both files and `tests/mcp-stdio.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `fix: keep continuation handles usable`.

### Task 5: Bounded overflow ids in tool output

**Files:** Modify `src/config/tuning.ts`, `src/domain/pack.ts`, `src/service/brain-service.ts` (`withContinuation`), `src/render/pack-text.ts`; `src/service/benchmark.ts` and `src/service/heldout.ts` only if their tests fail. Test `tests/context-continuation.test.ts`.

**Interfaces:**
- `TUNING.maxOverflowIds = 20`.
- `Resolution.overflowCriticalCount?: number` — all omitted critical entries.
- Service output `overflowCritical` holds at most 20 ids; the handle still covers all of them from the first. `resolveContext` and the retrieval trace keep the full list.

- [ ] **Step 1:** Test "lists twenty ids and the full count": 100 matching critical rules with 8 shown; `overflowCritical.length === 20`, `overflowCriticalCount === 92`, draining returns 92 distinct ids, rendered text says `and 82 more`, the notice says `92`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Truncate in `withContinuation`; render from `overflowCriticalCount ?? overflowCritical.length`.
- [ ] **Step 4:** Run `pnpm test` except the bundle file. Expected: PASS.
- [ ] **Step 5:** Commit `fix: bound overflow ids in tool output`.

### Task 6: No limit on matching critical rules

**Files:** Modify `src/retrieval/resolve.ts`, `src/storage/store.ts` (`searchEntries` accepts `-1` as no limit), `src/domain/pack.ts`, `src/render/pack-text.ts`. Test `tests/context-continuation.test.ts`, `tests/vision-recall.test.ts`.

**Interfaces:** `resolution.criticalCandidatesTruncated` is removed. Every approved, in-scope, non-sensitive critical match is scored.

- [ ] **Step 1:** Test "reaches every match beyond 2048": 2100 matching critical rules; shown plus drained ids are 2100 distinct; the notice has no "scan incomplete". Print the duration of one `getContext`; no time gate.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Pass `-1`, remove the slice, the flag, its notice and rendered line.
- [ ] **Step 4:** Update tests that read the removed field. Run the full suite except the bundle file. Expected: PASS.
- [ ] **Step 5:** Commit `fix: score every matching critical rule`.

### Task 7: Tests that can fail, and no pretend semantics

**Files:** Modify `tests/vision-recall-fixtures.test.ts`, `tests/vision-recall-scale.test.ts`, `tests/benchmark.test.ts`, the three evidence notes `docs/evidence/vision-recall-baseline.md`, `vision-semantic-evaluation.md`, `task-6-rollout-evaluation.md`. Delete `src/retrieval/semantic/candidate.ts`, `tests/vision-semantic.test.ts`.

**Interfaces:** None produced.

- [ ] **Step 1:** In the symbolic fixture test assert, per case, `missing` equals `[]` and `forbidden` hits equal `[]`. In the session test, assert both records are found (`toBeDefined()`) and remove the `if` guards.
- [ ] **Step 2:** In the scale test assert shown plus drained ids cover all 601 critical ids it seeds.
- [ ] **Step 3:** In `tests/benchmark.test.ts` assert `metrics.cases === results.length`, `criticalMisses === 0`, `leakage === 0`, `providerTokens === null`, `taskSuccess === null`.
- [ ] **Step 4:** Mutation check: temporarily make `matchingRecords` return `[]`; the session test must fail. Restore it.
- [ ] **Step 5:** Delete the synonym experiment. Append a dated note to each evidence file: what was removed or wrong, that the cases are visible to the implementer and are not held-out evidence, and that no rollout trial has run.
- [ ] **Step 6:** Run the full suite except the bundle file. If a fixture case now misses, report it; do not weaken the assertion.
- [ ] **Step 7:** Commit `test: make recall checks able to fail; remove synonym experiment`.

### Task 8: Say when session awareness is unavailable

**Files:** Modify `src/install/hosts.ts`, `src/mcp/server.ts` (`list_sessions`). Test `tests/contract.test.ts`.

**Interfaces:** `sessionAvailability(channel: Channel | undefined): { state: "available" | "unavailable"; reason: string | null }` — `unavailable` when the host advertises `checkpoint: "none"`; `available` with a reason of `"only sessions an agent registers appear"` when `session-start` is not `"hook"`; `available` with `null` otherwise and for the CLI. `list_sessions` returns it as `availability`.

- [ ] **Step 1:** Tests for one hook host (Claude Code, reason `null`), the MCP-only adapter (reason set), and an advertisement with `checkpoint: "none"` (`unavailable`).
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement beside `capabilityFor`.
- [ ] **Step 4:** Run `tests/contract.test.ts tests/mcp-stdio.test.ts tests/no-bypass.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: report session availability`.

### Task 9: Close the wave

**Files:** Create `docs/evidence/vision-wave1.md`.

- [ ] **Step 1:** In the worktree run `pnpm run build`, `pnpm run typecheck`, `pnpm run lint`, `pnpm test`. Expected: all pass. Commit the bundle: `build: wave 1 bundle`.
- [ ] **Step 2:** A reviewer who implemented nothing reviews `git diff c0c0563..HEAD -- src tests` for correctness, authorization and the Review Focus list. Fix confirmed findings and repeat Step 1.
- [ ] **Step 3:** Write the evidence note: commands, run ids, results, the one-call duration at 2100 critical rules, and what was not verified (no live host session).
- [ ] **Step 4:** Ask the owner for go or stop. On go: merge `wave1/faults` into the live branch with `git merge --ff-only` after checking the live tree is clean, then tell the owner to restart running agent sessions. No migration is involved.
