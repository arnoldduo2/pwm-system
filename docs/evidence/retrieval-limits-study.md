# Retrieval limits and ordering study

Run 2026-12-16 on a throwaway copy of `fix/retrieval-recall` (`5c518e0`), patched only in scratch. Neither checkout nor
the real store was changed. Models and semantic path as in `embeddings-spike.md`.

**All of this tunes on seen sets.** 25,425 configurations on wave 5a; any "best" row below is picked after the fact
and will score lower on new cases.

## Answer

**No combination reaches recall 80%, 0 missed critical, precision 40% and tokens at most 50% of load-all.** Tokens
never matter (31% at most on wave 5a) and recall and no missed critical can both be had. Precision cannot come with
them.

| Requirement | Best found |
| --- | --- |
| Recall with precision at least 40% | 66.7% (11 critical misses) |
| Fewest critical misses with precision at least 40% | 6 (recall 54.0%) |
| Precision with recall at least 80% | 21.9% (4 critical misses) |
| Precision with 0 critical misses | 18.9% (recall 75.4%) |
| Recall at all | 89.7% (0 critical misses, precision 13.7%) |

## Figures

Wave 5a (84 cases) unless labelled. crit = missed critical; forb = forbidden served; tokens as % of load-all.

| Configuration | recall | crit | precision | forb | tokens | entries/case | old 60: R / crit / P / forb |
| --- | --- | --- | --- | --- | --- | --- | --- |
| today (words, 5/8, 1500) | 47.6 | 14 | 55.7 | 4 | 3.3 | 1.8 | 71.4 / 8 / 57.1 / 3 |
| today + area fix | 47.6 | 14 | 53.9 | 4 | 3.5 | 1.8 | 71.4 / 8 / 57.1 / 3 |
| rules 2/0 (any limits) | 54.0 | 12 | 49.2 | 4 | 4.3 | 2.3 | 71.4 / 8 / 57.1 / 3 |
| rules 2/2, 12/16, 6000 | 59.5 | 12 | 43.1 | 7 | 5.6 | 3.0 | 73.2 / 8 / 51.9 / 4 |
| 8M .60 cap 1 (spike pick) | 52.4 | 13 | 56.9 | 4 | 3.6 | 1.9 | 71.4 / 8 / 56.3 / 3 |
| 8M .40 cap 2, area fix (best recall at P 40) | 66.7 | 11 | 40.4 | 6 | 6.9 | 3.6 | 73.2 / 8 / 42.7 / 4 |
| 8M .20 cap 1, blended order, own critical budget (fewest crit at P 40) | 54.0 | 6 | 40.3 | 5 | 5.1 | 2.8 | 80.4 / 4 / 34.9 / 3 |
| 8M .25 cap 8 (spike top) | 75.4 | 2 | 22.4 | 10 | 15.1 | 8.1 | 91.1 / 0 / 17.1 / 11 |
| 8M .20 cap 16, rules 2/0, area fix, 5/8 (0 crit at today's limits) | 79.4 | 0 | 17.9 | 10 | 19.8 | 10.7 | 96.4 / 0 / 12.5 / 17 |
| 8M .30 cap 8, rank fusion, area fix, own crit budget, 8/12 | 80.2 | 4 | 21.9 | 9 | 16.6 | 8.9 | 83.9 / 3 / 22.1 / 7 |
| 8M .20 cap 16, 8/12 | 84.1 | 0 | 15.7 | 11 | 24.7 | 13.3 | 100 / 0 / 11.8 / 20 |
| 8M .20 cap 16, rules 2/2, blended, area fix, own budget, 12/16 | 89.7 | 0 | 13.7 | 12 | 31.3 | 16.8 | 100 / 0 / 11.1 / 20 |

Benchmark recall stays 100% with 0 critical misses in every row above; its precision goes from 63.3% to 11-63%. No
stale decision, leak or duplicate appears. Old 60 tokens pass 50% of load-all in the last two rows (61% and 65%) and
the 0-crit 5/8 row (56%).

Recall counts a critical entry that did not fit as served, because the pack names its id (the eval does the same).
Its text is not there: the 0-crit 5/8 row is 76.2% on text alone.

## 1. Limits and token budgets, words only

Ordinary 5/8/12, total 8/12/16, budgets 1500/3000/6000, and no limits at all, for each `unionWords` {0,2,3} and
`weakKept` {0,1,2}: **limits change nothing**. Eight of the nine rule settings give one identical result at every
limit; 2/2 gains one entry (58.7% to 59.5%) above 5/8. Word retrieval returns 1.8 to 3 entries a case and does not
reach a limit. The token budget never cut anything, with words or with semantic additions up to 16 entries.

| union/weak | recall | crit | precision | forb |
| --- | --- | --- | --- | --- |
| 0/0 (today) | 47.6 | 14 | 55.7 | 4 |
| 0/1, 0/2 | 51.6, 53.2 | 14 | 49.7, 46.6 | 7 |
| 2/0, 2/1, 2/2 | 54.0, 57.9, 58.7 | 12 | 49.2, 45.4, 43.1 | 4, 7, 7 |
| 3/0, 3/1, 3/2 | 48.4, 52.4, 54.0 | 14 | 54.9, 49.2, 46.2 | 4, 7, 7 |

## 2. Why the ceiling is about 78%

Semantic with no floor and no cap, at today's limits. Required entries: 126.

| | 8M | 32M |
| --- | --- | --- |
| Missed (ceiling) | 29 (77.0%) | 28 (77.8%) |
| Cut by the **5 ordinary entries** limit | 26 | 25 |
| Cut by the 8 total limit, or the token budget | 0 | 0 |
| Filtered by **area** (`weigh-port`, `weigh-units`, `accounts-reversal`) | 3 | 3 |
| Filtered by scope, standing or pack floor | 0 | 0 |
| With no limits | 3 missed, all area | same |

The limit is where they fall, but **ranking is the cause**. No case requires more than 4 ordinary entries, so a
perfect order would fit everything inside 5 and reach 97.6%. Of the cut entries, none ranks in the semantic top 5;
ranks: 6 to 8 (8M 5, 32M 6), 9 to 16 (11, 9), beyond 16 (10, 10). No missed entry is critical.

Cut entries, 8M (case entry #semantic rank): b001 tally-stock-append 10; b014 scout-outbox 19; b018 scout-outbox 8;
b020 led-bank-match 16; b027 php-queue-long-work 7, php-csrf 10; b030 scout-offline-first 6, scout-ui-shona 13; b031
led-timezone-cutoff 8; b055 tally-arch-no-microservices 6, tally-arch-listener 11; b072 php-migrations-only 41; b073
tally-ui-sharp 53, tally-ui-status-colour 18; b074 tally-arch-listener 16; b075 tally-ui-errors 12, tally-ui-sharp 38;
b076 tally-arch-modules 61; b077 scout-ui-one-hand 33, scout-ui-shona 38, scout-offline-first 9; b078
scout-offline-first 9, scout-outbox 12, ts-zod-edges 19; b080 tally-stock-append 24, tally-arch-events 13.

## 3. Orderings

Mean change over all paired cells of the sweep (same model, floor, cap, limits):

| Change | recall | crit misses | precision | forb | Verdict |
| --- | --- | --- | --- | --- | --- |
| Criticals in their own budget of 8 | +0.1 | 0.00 | 0.0 | +0.02 | no effect on average |
| Area fix (with semantic) | +0.8 | +0.02 | -0.9 | 0.00 | very small trade |
| Rank fusion, or cosine + 0.2 or 0.5 x coverage, instead of words first (5/8) | -1.1 | -0.7 | -0.7 | -0.06 | small trade; the three blends average the same |
| Semantic order only, words ignored (5/8) | -22.7 | +4.7 | +10.8 | -3.1 | much worse recall |
| Rules 2/0 under semantic | +3.3 | -0.6 | -2.6 | +0.03 | small gain |
| Larger limits (8/12, 8/16, 12/16) | about +1.0 | +0.02 | -0.9 | +0.02 to +0.06 | matters only with a loose floor |

The blends and the own budget can help a single cell (the "fewest crit at P 40" row), but none moves the frontier near
the bar. The area fix alone adds no recall to word retrieval, adds one wrong decision and displaces one entry today
returns: not worth it by itself. With a floor of 0.2 and cap 16, wider limits do raise recall (79.4% at 5/8 to 89.7% at
12/16), at 14% precision: about one useful entry in seven.

## Recommendation

1. **Do not change pack limits or the token budget.** For word retrieval they do nothing; with embeddings they buy
   recall only by filling packs with entries the task does not need.
2. **Do not build an ordering or area change for its own sake**, and keep the semantic path off.
3. The gap is the ranker. The only experiment left that addresses it is a stronger scorer (option B, or a re-ranker),
   judged first on one figure: how many required entries it puts in the top 5 of the eligible pool. That needs its own
   download approval. If the owner does not want that, the honest course is to revise the bar: at 40% precision this
   study found nothing above 67% recall.

## Not checked

- No new blind set; nothing here is proof on unseen cases. Old 60 and benchmark were run only for the rows shown.
- Fact and entry texts in the sets are short. Real entries are longer, so the token budget may cut there.
- The own critical budget was tried only at 8. Weights other than 0.2 and 0.5, other fusion constants, per-type
  limits, a re-ranker and option B were not tried.
- The blends keep criticals first. Variants and disputes were not exercised (wave 5a has none).
- The patched copy was not put through the repo's test suite; it reproduces the baseline on all three sets and both
  spike cells exactly.

Scratch (temporary): `C:\Users\user\AppData\Local\Temp\claude\s\934376777267\scratchpad\spike2` (`code\GRID2.md`
written before the runs, `code\study.mts`, `code\patch.py`, `out\`).
