# Vision wave 5a: trace, proof and eval gate

Built 2026-12-16 on branch `wave5a/proof` from `3b6e15f`. Plan:
`docs/superpowers/plans/2026-12-16-vision-wave5a-proof.md`. Went live later on 2026-12-16 (7a3253f, store schema 20) on the owner's go; not pushed.

## Result: the success targets are not met

One run of the blind set (84 cases, 152 made-up entries), retrieval code as at `597c961`, run
`20261216-145405-0283c7`. Nothing was tuned before or after.

| | brain | load-all | BM25 | target |
|---|---|---|---|---|
| recall | 47.6% | 100% | 54.8% | at least 80% |
| critical recall | 56.3% | 100% | 43.8% | |
| critical misses (case and entry) | 14 | 0 | 18 | 0 |
| cases with a wrong decision | 18 | 82 | 37 | 0 |
| duplicates | 0 | 0 | 0 | 0 |
| tokens, share of load-all | 3.3% | 100% | 8.1% | at most 50% |
| precision | 55.7% | 5.3% | 27.5% | reported |

No leak and no stale decision was served. Old 60 held-out cases, no extra phrases: recall 71.4%, critical recall
75%, precision 57.1%, 5 wrong-decision cases, no leaks.

Owner decision: a missed target is recorded and the wave stops there. A fix is its own slice, measured on a newly
written set; `baseline.json` names the failing case ids, so whoever tunes has seen this set.

## Reading the numbers

The review found no harness fault that explains the result, and reproduced it.

1. They measure the per-prompt pack. A Claude Code session also gets project decisions and constraints in full at
   session start: 13 of the 14 critical misses and 28 of all 66 misses have their text there. MCP-only hosts do not.
2. The blind triggers average 2.97 content words a phrase, `tests/fixtures/seed.json` 1.77. A phrase needs half its
   words in the task and fact text is never scored, so long phrases miss more. What real agents write is unchecked.
3. BM25 returns a fixed 5 (4.46 on average); the brain returns 1.77.
4. Three required entries are area-scoped and the harness passes no area (b005, b024, b074): counted as misses.
5. All 18 wrong-decision cases are missed required decisions. None served a stale or forbidden one.
6. Token share counts entry text; the brain's whole-pack estimate is about 9.4% of load-all.
7. 64 of 152 entries have 6 or 7 trigger phrases, under the asked 8.

## Why entries were missed (66 required)

| | all | critical | not critical |
|---|---|---|---|
| vocabulary | 28 | 6 | 22 |
| "ranking" (`missKind`) | 38 | 8 | 30 |

Nothing was lost to order, caps or the token budget. Of the 38: 27 had no phrase with half its words in the task
(all 8 critical ones), 8 were half-matches on one word dropped because another entry matched solidly, 3 are the
area cases above. Three of the 38 share words only with fact text, so are vocabulary misses in substance.

**Embeddings are proposed**, under the plan's rule (a critical entry is a vocabulary miss: b022, b025, b026, b034,
b076, b078). Not built. The half-phrase rule is a second, cheaper cause to try first.

## Two agents, class card and kit

The same entries and critical set came back on the Claude Code hook, the OpenCode adapter and MCP for 10 tasks.
Findings, kept as expected failures: empty kits for b077 and b078; role changes little (b075 and b076, b079 and
b080 get the same kit); one unlabelled extra entry for b073 and b080; b022 gets nothing on any host.

## Gate

All 8 gate mutations were blocked. After the review, the blind set's facts, triggers and the held-out cases are
hashed and the fixture test runs inside the gate; a baseline with a missing figure now fails.

## Not done, not verified

- The local erp-app set (question 1) was not built or run.
- No live host session, no model answered a task, no concurrent processes, no Linux or macOS.
- The migration (store 19 to 20) was not rehearsed on a copy of the real store.
- The made-up set is not the owner's real store. Its authors were Claude subagents that could read the files named
  to them, not calls with no tools (`tests/fixtures/eval/PROVENANCE.md`).
- Forbidden entries that are not decisions are not ratcheted (four are served: b038, b041, b045); an entry named
  only in the overflow list counts as retrieved.
- `prettier --check` fails on 10 files this wave did not touch.

## Recall parked (owner, 2026-12-16)

The recall targets are not met and retrieval stays as measured above. Two word rules reach 54% when on (branch
`fix/retrieval-recall`, committed off, not merged), two static embedding models fail the bar, and no pack limit or
ordering meets recall 80% with precision 40% (best found 67%). Details: `embeddings-spike.md`,
`retrieval-limits-study.md`, and on that branch `retrieval-recall-fix.md`. A stronger ranker was not tried.
