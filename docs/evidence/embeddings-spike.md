# Embeddings spike (option A, static embeddings)

Run 2026-12-16 against `7a3253f` (main checkout, read only). Outside the product: nothing built, no package installed.
Step 1 of `docs/superpowers/specs/2026-12-16-embeddings-proposal.md`.

## Verdict: NO-GO

Neither model meets the bar in any of the 110 grid cells.

| Bar | Needed | Setting the grid rule picks (8M, floor 0.60, cap 1) | Best seen in any cell, guards ignored | Met |
| --- | --- | --- | --- | --- |
| Recall | at least 80% | 52.4% (today 47.6%) | 75.4% (8M, 0.25, 8) | No |
| Missed critical | 0 | 13 (today 14) | 2 (8M, 0.25, 8) | No |
| Precision | at least 40% | 56.9% (today 55.7%) | at 40% or more, recall tops out at 65.1% (8M, 0.40, 2) | Yes, only at low recall |
| Added time | within 1 s | about 0.12 s (p95, quiet machine) | 32M about 0.25 s | Yes |

The best-recall cells break the guards: precision 22.4%, forbidden 10 (today 4), tokens 15.1% of load-all.

**It is not only the floor.** With no floor and no cap, inside today's pack limits (8 entries, 5 ordinary), recall is
77.0% (8M) and 77.8% (32M) at 15% precision. So with this ordering no setting of these models can reach 80% under
today's limits. With the limits also removed, recall is 97.6% (all but 3 area entries) at 6% precision and 88% of
load-all, which is load-all in practice.

The reason is ranking. Of the 66 entries today's pack misses, only 39 (8M) and 40 (32M) are among the top 8 by
semantic score; of the 14 critical ones, 9 and 8. Some critical ones rank far down (`php-prepared-queries` #33 in
b026, `tally-negative-stock` #33 in b064 on 32M).

## Figures

Today's word retrieval reproduced the committed baseline exactly before any semantic run.

| Set | | recall | crit. misses | precision | forbidden | stale | wrong | tokens (% load-all) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| wave 5a (84) | today | 47.6 | 14 | 55.7 | 4 | 0 | 18 | 3649 (3.3) |
| wave 5a | picked | 52.4 | 13 | 56.9 | 4 | 0 | 18 | 3923 (3.6) |
| old 60 | today | 71.4 | 8 | 57.1 | 3 | 0 | 5 | 1931 (9.6) |
| old 60 | picked | 71.4 | 8 | 56.3 | 3 | 0 | 5 | 1962 (9.8) |
| benchmark (46) | today | 100 | 0 | 63.3 | 0 | 0 | 0 | 1390 (8.3) |
| benchmark | picked | 100 | 0 | 62.0 | 0 | 0 | 0 | 1411 (8.5) |

Leaks, stale decisions served and duplicates: 0 in every cell of every set.

**Pick.** 46 of 110 cells pass the Task 4 guards. Per model: 8M 0.60/1, 32M 0.45/1 (recall 54.0, precision 52.8,
critical misses 13, forbidden 4, wrong 15, tokens 4.1%). Between them 8M wins (within 2 points, smaller model).
Leave-one-project-out: without scout, ledgerline or peoplebook the pick is unchanged; without tally it is 32M
0.45/1. The most conservative of the picks is 8M 0.60/1.

## Time

Cold `node` process per run, 30 runs each, this machine, OS file cache warm. "Task + phrases" embeds the task and
every phrase of the largest project (tally: 78 visible entries, 722 phrases), which is the design (no vector cache).

| | wall median / p95 (ms) | load median / p95 | one task | all phrases median / p95 | memory |
| --- | --- | --- | --- | --- | --- |
| empty node | 96 / 112 | | | | |
| 8M, one task | 190 / 217 | 68 / 82 | 2 | | 99 MB |
| 8M, task + phrases | 195 / 256 | 59 / 81 | 2 | 27 / 42 | 103 MB |
| 32M, one task | 302 / 373 | 179 / 236 | 3 | | 196 MB |
| 32M, task + phrases | 307 / 364 | 166 / 202 | 3 | 34 / 44 | 202 MB |

An earlier 8M run while the download was still going: empty node 226 / 313, task + phrases 558 / 1009 (load p95 279,
phrases p95 162). A busy machine roughly doubles to quadruples these; added time (load plus embedding) stayed under
0.5 s.

## Models

Downloaded from `huggingface.co/minishlab/<model>/resolve/<revision>/`, MIT (model card metadata). Weights match the
hub's published SHA-256 and every other file matches the hub's git blob id. Only JSON, text and safetensors; nothing
from them was executed or unpickled. 8M: 29,528 rows of 256. 32M: 63,091 rows of 512. SHA-256 of each file:

| File | 8M, revision `bf8b056651a2c21b8d2565580b8569da283cab23` | 32M, revision `6fc8051fab2a1e0ee76689cf08c853792ac285e7` |
| --- | --- | --- |
| `model.safetensors` | `f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2` (30,236,760 B) | `07609e5bd33aad37900b3fd62f4ec96f6daec88ca4d46b9d8b928bfababf6ea0` (129,210,456 B) |
| `tokenizer.json` | `e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50` | `7d75cbc54318138807c401b0f0c9721117c628b39de8e8e0edb6cb17e0ee7d18` |
| `vocab.txt` | `1394523a67ddd404a825428018c0582a6998bcfa044ecbcbf1f4d71adb94c61c` | `4b3452e69455f96c6cfc1cdb212d3b7b1a3e9d2505ab6f61a50022f61467a6a3` |
| `config.json` | `2a6ac0e9aaa356a68a5688070db78fc3a464fefe85d2f06a1905ce3718687553` | `63c00d90824c832c04ec1d02b6a983fb90489bf049f29fbff15ba481b8a432ee` |
| `tokenizer_config.json` | `6725995e3ab3039857ff5bd99178a7cdf42863abb04449e7bb31feb1f55fe567` | same as 8M |
| `special_tokens_map.json` | `a9e8fb6f99fb0b8803f0e6942fdf4d95d6645204620b67dc3310a1024bcbac59` | same as 8M |

**Tokenizer check.** Own BERT normaliser and WordPiece in about 80 lines. Compared id for id with the Hugging Face
`tokenizers` 0.23.3 library already in this machine's Python user site, reading the same `tokenizer.json`, on 1,563
texts (all tasks, facts, triggers and 18 stress strings: accents, CJK, punctuation, emoji, control characters, long
words, special-token literals): 0 mismatching texts for both models. So the proposal's tokenizer risk is small.

## Method

- Today's pack first, unchanged (checked in every cell). Then entries that are active, not sensitive, pass the repo's
  `eligibleFor` scope and area rules, are not suppressed and are above the pack floor, ordered by the best cosine of
  the task against each trigger, example and fact.
- Additions stay inside today's pack limits; a critical one that does not fit is listed as overflow and counts as
  returned, as the eval counts it today (its text is not in the pack).
- Grid written before the first scored run: floors 0.20 to 0.70 in steps of 0.05, caps 1, 2, 3, 5, 8, both models.
  No value added afterwards. The limits-removed figures are diagnostic only.
- The token guard applied to the old 60 (today 9.6%) and benchmark (8.3%) as well as wave 5a.

## Not verified

- Embeddings were not compared with the reference `model2vec` library (not installed): only the token ids were. The
  pooling (drop unknown ids, mean, unit length, per the model config) is from knowledge of that library, not checked
  against its source.
- No new blind set: wave 5a is seen. The figures are regression figures.
- Variant families, disputes and feedback marks were not applied to semantic additions; wave 5a has none. Benchmark
  and old 60 results assume the same.
- Rendered pack text and the 1,500-token pack budget were not checked; tokens are the eval's entry-text estimate.
- Time excludes opening the store and reading entries from it, was not measured with a cold disk cache, antivirus
  first scan, or another machine, and was not measured inside a real hook. A store with far more phrases costs more:
  about 40 to 60 microseconds a phrase here (extrapolation).
- Not tried: a different ordering (for example mixing word and semantic scores), larger pack limits as a setting,
  chunked facts, option B. None is in the approved design or spike.

## Next

As the proposal says: ask the owner before trying option B. Nothing was installed for it. The limits finding applies
to B as well: a stronger model has to rank the required entries into the few free places.

Scripts, grid and raw results (temporary, may be cleared):
`C:\Users\user\AppData\Local\Temp\claude\s\934376777267\scratchpad\spike\code` and `...\spike\out`.

## Every cell

Wave 5a unless labelled. R recall, P precision, crit critical misses, forb forbidden served, tok% tokens as % of
load-all. Guards: `w5a` wave 5a, `old` old 60, `bench` benchmark. Stale, leaks and duplicates are 0 everywhere.

| model | floor | cap | recall | crit. misses | precision | forbidden | stale | wrong | tokens (% load-all) | old 60: R / crit / P / forb / wrong / tok% | bench: R / crit / P / forb / wrong / tok% | guards broken |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| today | - | - | 47.6 | 14 | 55.7 | 4 | 0 | 18 | 3649 (3.3) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | - |
| 8M | 0.20 | 1 | 59.5 | 11 | 46.4 | 5 | 0 | 14 | 5719 (5.2) | 78.6 / 5 / 34.1 / 3 / 5 / 16.9 | 100.0 / 0 / 34.1 / 2 / 0 / 15.1 | old: tokens; bench: tokens |
| 8M | 0.20 | 2 | 65.9 | 10 | 38.8 | 6 | 0 | 13 | 7820 (7.2) | 83.9 / 4 / 25.4 / 6 / 4 / 23.9 | 100.0 / 0 / 24.0 / 2 / 0 / 20.9 | w5a: wrong,precision; old: wrong,forbidden,tokens; bench: tokens |
| 8M | 0.20 | 3 | 70.6 | 7 | 33.9 | 8 | 0 | 12 | 9828 (9.0) | 83.9 / 4 / 19.8 / 7 / 4 / 30.8 | 100.0 / 0 / 19.4 / 2 / 0 / 25.6 | w5a: wrong,forbidden,precision; old: wrong,forbidden,tokens; bench: tokens |
| 8M | 0.20 | 5 | 72.2 | 6 | 25.8 | 8 | 0 | 12 | 13622 (12.5) | 94.6 / 1 / 16.2 / 14 / 5 / 42.5 | 100.0 / 0 / 14.8 / 2 / 0 / 33.3 | w5a: wrong,forbidden,precision,tokens; old: wrong,forbidden,tokens; bench: tokens |
| 8M | 0.20 | 8 | 75.4 | 2 | 20.3 | 10 | 0 | 12 | 18218 (16.7) | 96.4 / 0 / 13.4 / 16 / 5 / 52.1 | 100.0 / 0 / 12.6 / 2 / 0 / 39.0 | w5a: wrong,forbidden,precision,tokens; old: wrong,forbidden,tokens; bench: tokens |
| 8M | 0.25 | 1 | 59.5 | 11 | 46.6 | 5 | 0 | 14 | 5696 (5.2) | 78.6 / 5 / 35.5 / 3 / 5 / 16.3 | 100.0 / 0 / 37.8 / 1 / 0 / 13.6 | old: tokens; bench: tokens |
| 8M | 0.25 | 2 | 65.9 | 10 | 39.2 | 6 | 0 | 13 | 7750 (7.1) | 82.1 / 4 / 27.4 / 6 / 5 / 22.0 | 100.0 / 0 / 29.2 / 1 / 0 / 17.1 | w5a: wrong,precision; old: wrong,forbidden,tokens; bench: tokens |
| 8M | 0.25 | 3 | 70.6 | 7 | 34.5 | 8 | 0 | 12 | 9662 (8.9) | 82.1 / 4 / 22.1 / 7 / 5 / 27.3 | 100.0 / 0 / 24.6 / 1 / 0 / 20.4 | w5a: wrong,forbidden,precision; old: wrong,forbidden,tokens; bench: tokens |
| 8M | 0.25 | 5 | 72.2 | 6 | 26.8 | 8 | 0 | 12 | 13160 (12.1) | 89.3 / 1 / 19.0 / 10 / 5 / 34.4 | 100.0 / 0 / 21.1 / 1 / 0 / 23.6 | w5a: wrong,forbidden,precision,tokens; old: wrong,forbidden,tokens; bench: tokens |
| 8M | 0.25 | 8 | 75.4 | 2 | 22.4 | 10 | 0 | 12 | 16472 (15.1) | 91.1 / 0 / 17.1 / 11 / 5 / 39.1 | 100.0 / 0 / 20.1 / 1 / 0 / 24.6 | w5a: wrong,forbidden,precision,tokens; old: wrong,forbidden,tokens; bench: tokens |
| 8M | 0.30 | 1 | 59.5 | 11 | 46.6 | 5 | 0 | 14 | 5696 (5.2) | 75.0 / 7 / 36.5 / 3 / 5 / 15.2 | 100.0 / 0 / 43.1 / 0 / 0 / 11.8 | old: tokens; bench: tokens |
| 8M | 0.30 | 2 | 65.9 | 10 | 39.1 | 6 | 0 | 13 | 7701 (7.1) | 78.6 / 6 / 29.9 / 5 / 5 / 19.2 | 100.0 / 0 / 35.6 / 0 / 0 / 14.0 | w5a: wrong,precision; old: wrong,tokens; bench: tokens |
| 8M | 0.30 | 3 | 69.8 | 8 | 34.4 | 8 | 0 | 12 | 9553 (8.8) | 78.6 / 6 / 25.9 / 5 / 5 / 22.3 | 100.0 / 0 / 31.3 / 0 / 0 / 16.0 | w5a: wrong,forbidden,precision; old: wrong,tokens; bench: tokens |
| 8M | 0.30 | 5 | 71.4 | 7 | 27.4 | 8 | 0 | 12 | 12690 (11.6) | 83.9 / 3 / 23.7 / 6 / 6 / 26.0 | 100.0 / 0 / 28.7 / 0 / 0 / 17.5 | w5a: wrong,forbidden,precision,tokens; old: wrong,forbidden,tokens; bench: tokens |
| 8M | 0.30 | 8 | 73.8 | 4 | 24.9 | 9 | 0 | 12 | 14283 (13.1) | 83.9 / 3 / 23.2 / 6 / 6 / 26.6 | 100.0 / 0 / 27.9 / 0 / 0 / 17.9 | w5a: wrong,forbidden,precision,tokens; old: wrong,forbidden,tokens; bench: tokens |
| 8M | 0.35 | 1 | 58.7 | 12 | 46.5 | 5 | 0 | 14 | 5661 (5.2) | 73.2 / 8 / 39.8 / 3 / 5 / 13.8 | 100.0 / 0 / 48.4 / 0 / 0 / 10.7 | old: tokens; bench: tokens |
| 8M | 0.35 | 2 | 65.1 | 11 | 39.4 | 6 | 0 | 13 | 7599 (7.0) | 73.2 / 8 / 35.0 / 4 / 6 / 15.5 | 100.0 / 0 / 41.9 / 0 / 0 / 12.2 | w5a: wrong,precision; old: wrong,tokens; bench: tokens |
| 8M | 0.35 | 3 | 69.0 | 9 | 34.9 | 7 | 0 | 12 | 9395 (8.6) | 73.2 / 8 / 32.8 / 4 / 6 / 16.6 | 100.0 / 0 / 39.2 / 0 / 0 / 13.0 | w5a: wrong,forbidden,precision; old: wrong,tokens; bench: tokens |
| 8M | 0.35 | 5 | 70.6 | 8 | 29.4 | 7 | 0 | 12 | 11688 (10.7) | 75.0 / 7 / 31.1 / 4 / 6 / 17.8 | 100.0 / 0 / 38.3 / 0 / 0 / 13.4 | w5a: wrong,forbidden,precision,tokens; old: wrong,tokens; bench: tokens |
| 8M | 0.35 | 8 | 72.2 | 6 | 28.2 | 8 | 0 | 12 | 12331 (11.3) | 75.0 / 7 / 31.1 / 4 / 6 / 17.8 | 100.0 / 0 / 37.3 / 0 / 0 / 13.6 | w5a: wrong,forbidden,precision,tokens; old: wrong,tokens; bench: tokens |
| 8M | 0.40 | 1 | 58.7 | 12 | 46.9 | 5 | 0 | 14 | 5600 (5.1) | 73.2 / 8 / 46.6 / 3 / 5 / 12.0 | 100.0 / 0 / 54.4 / 0 / 0 / 9.7 | old: tokens |
| 8M | 0.40 | 2 | 65.1 | 11 | 41.0 | 6 | 0 | 13 | 7308 (6.7) | 73.2 / 8 / 43.2 / 4 / 6 / 13.0 | 100.0 / 0 / 50.8 / 0 / 0 / 10.2 | w5a: wrong; old: wrong,tokens; bench: tokens |
| 8M | 0.40 | 3 | 66.7 | 11 | 37.8 | 6 | 0 | 13 | 8477 (7.8) | 73.2 / 8 / 42.3 / 4 / 6 / 13.3 | 100.0 / 0 / 49.2 / 0 / 0 / 10.5 | w5a: wrong,precision; old: wrong,tokens; bench: tokens |
| 8M | 0.40 | 5 | 67.5 | 11 | 34.6 | 6 | 0 | 13 | 9585 (8.8) | 73.2 / 8 / 42.3 / 4 / 6 / 13.3 | 100.0 / 0 / 48.4 / 0 / 0 / 10.7 | w5a: wrong,precision; old: wrong,tokens; bench: tokens |
| 8M | 0.40 | 8 | 67.5 | 11 | 34.3 | 6 | 0 | 13 | 9667 (8.9) | 73.2 / 8 / 42.3 / 4 / 6 / 13.3 | 100.0 / 0 / 48.4 / 0 / 0 / 10.7 | w5a: wrong,precision; old: wrong,tokens; bench: tokens |
| 8M | 0.45 | 1 | 56.3 | 12 | 50.2 | 5 | 0 | 16 | 4952 (4.5) | 71.4 / 8 / 49.4 / 3 / 5 / 11.1 | 100.0 / 0 / 57.4 / 0 / 0 / 9.2 | old: tokens |
| 8M | 0.45 | 2 | 60.3 | 12 | 46.0 | 5 | 0 | 14 | 5886 (5.4) | 71.4 / 8 / 47.6 / 4 / 6 / 11.5 | 100.0 / 0 / 55.4 / 0 / 0 / 9.5 | old: wrong,tokens |
| 8M | 0.45 | 3 | 60.3 | 12 | 42.1 | 5 | 0 | 14 | 6538 (6.0) | 71.4 / 8 / 47.1 / 4 / 6 / 11.6 | 100.0 / 0 / 55.4 / 0 / 0 / 9.5 | old: wrong,tokens |
| 8M | 0.45 | 5 | 61.1 | 12 | 41.1 | 5 | 0 | 14 | 6916 (6.3) | 71.4 / 8 / 47.1 / 4 / 6 / 11.6 | 100.0 / 0 / 55.4 / 0 / 0 / 9.5 | old: wrong,tokens |
| 8M | 0.45 | 8 | 61.1 | 12 | 41.1 | 5 | 0 | 14 | 6916 (6.3) | 71.4 / 8 / 47.1 / 4 / 6 / 11.6 | 100.0 / 0 / 55.4 / 0 / 0 / 9.5 | old: wrong,tokens |
| 8M | 0.50 | 1 | 54.8 | 12 | 53.8 | 4 | 0 | 17 | 4542 (4.2) | 71.4 / 8 / 54.8 / 3 / 5 / 10.1 | 100.0 / 0 / 59.6 / 0 / 0 / 8.8 | old: tokens |
| 8M | 0.50 | 2 | 56.3 | 12 | 51.0 | 4 | 0 | 17 | 5005 (4.6) | 71.4 / 8 / 54.1 / 4 / 6 / 10.2 | 100.0 / 0 / 58.5 / 0 / 0 / 9.0 | old: wrong,tokens |
| 8M | 0.50 | 3 | 56.3 | 12 | 50.0 | 4 | 0 | 17 | 5174 (4.7) | 71.4 / 8 / 54.1 / 4 / 6 / 10.2 | 100.0 / 0 / 58.5 / 0 / 0 / 9.0 | old: wrong,tokens |
| 8M | 0.50 | 5 | 56.3 | 12 | 49.5 | 4 | 0 | 17 | 5281 (4.8) | 71.4 / 8 / 54.1 / 4 / 6 / 10.2 | 100.0 / 0 / 58.5 / 0 / 0 / 9.0 | old: wrong,tokens |
| 8M | 0.50 | 8 | 56.3 | 12 | 49.5 | 4 | 0 | 17 | 5281 (4.8) | 71.4 / 8 / 54.1 / 4 / 6 / 10.2 | 100.0 / 0 / 58.5 / 0 / 0 / 9.0 | old: wrong,tokens |
| 8M | 0.55 | 1 | 54.0 | 12 | 55.9 | 4 | 0 | 18 | 4190 (3.8) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 62.0 / 0 / 0 / 8.5 | none |
| 8M | 0.55 | 2 | 54.8 | 12 | 54.9 | 4 | 0 | 18 | 4307 (3.9) | 71.4 / 8 / 55.6 / 4 / 6 / 9.9 | 100.0 / 0 / 62.0 / 0 / 0 / 8.5 | old: wrong |
| 8M | 0.55 | 3 | 54.8 | 12 | 53.6 | 4 | 0 | 18 | 4416 (4.0) | 71.4 / 8 / 55.6 / 4 / 6 / 9.9 | 100.0 / 0 / 62.0 / 0 / 0 / 8.5 | old: wrong |
| 8M | 0.55 | 5 | 54.8 | 12 | 53.0 | 4 | 0 | 18 | 4479 (4.1) | 71.4 / 8 / 55.6 / 4 / 6 / 9.9 | 100.0 / 0 / 62.0 / 0 / 0 / 8.5 | old: wrong |
| 8M | 0.55 | 8 | 54.8 | 12 | 53.0 | 4 | 0 | 18 | 4479 (4.1) | 71.4 / 8 / 55.6 / 4 / 6 / 9.9 | 100.0 / 0 / 62.0 / 0 / 0 / 8.5 | old: wrong |
| 8M | 0.60 | 1 | 52.4 | 13 | 56.9 | 4 | 0 | 18 | 3923 (3.6) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 62.0 / 0 / 0 / 8.5 | none |
| 8M | 0.60 | 2 | 53.2 | 13 | 56.1 | 4 | 0 | 18 | 4019 (3.7) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 62.0 / 0 / 0 / 8.5 | none |
| 8M | 0.60 | 3 | 53.2 | 13 | 55.1 | 4 | 0 | 18 | 4092 (3.8) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 62.0 / 0 / 0 / 8.5 | none |
| 8M | 0.60 | 5 | 53.2 | 13 | 54.8 | 4 | 0 | 18 | 4128 (3.8) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 62.0 / 0 / 0 / 8.5 | none |
| 8M | 0.60 | 8 | 53.2 | 13 | 54.8 | 4 | 0 | 18 | 4128 (3.8) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 62.0 / 0 / 0 / 8.5 | none |
| 8M | 0.65 | 1 | 50.0 | 13 | 56.1 | 4 | 0 | 18 | 3799 (3.5) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 8M | 0.65 | 2 | 50.8 | 13 | 56.1 | 4 | 0 | 18 | 3847 (3.5) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 8M | 0.65 | 3 | 50.8 | 13 | 56.1 | 4 | 0 | 18 | 3847 (3.5) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 8M | 0.65 | 5 | 50.8 | 13 | 56.1 | 4 | 0 | 18 | 3847 (3.5) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 8M | 0.65 | 8 | 50.8 | 13 | 56.1 | 4 | 0 | 18 | 3847 (3.5) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 8M | 0.70 | 1 | 48.4 | 14 | 55.9 | 4 | 0 | 18 | 3726 (3.4) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 8M | 0.70 | 2 | 48.4 | 14 | 55.9 | 4 | 0 | 18 | 3726 (3.4) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 8M | 0.70 | 3 | 48.4 | 14 | 55.9 | 4 | 0 | 18 | 3726 (3.4) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 8M | 0.70 | 5 | 48.4 | 14 | 55.9 | 4 | 0 | 18 | 3726 (3.4) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 8M | 0.70 | 8 | 48.4 | 14 | 55.9 | 4 | 0 | 18 | 3726 (3.4) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.20 | 1 | 57.9 | 13 | 44.4 | 5 | 0 | 15 | 5715 (5.2) | 80.4 / 7 / 38.8 / 5 / 4 / 15.5 | 100.0 / 0 / 41.9 / 0 / 0 / 12.2 | w5a: wrong; old: tokens; bench: tokens |
| 32M | 0.20 | 2 | 64.3 | 10 | 38.5 | 5 | 0 | 15 | 7719 (7.1) | 80.4 / 7 / 32.6 / 6 / 5 / 18.4 | 100.0 / 0 / 34.4 / 0 / 0 / 14.7 | w5a: wrong,precision; old: wrong,forbidden,tokens; bench: tokens |
| 32M | 0.20 | 3 | 67.5 | 9 | 32.8 | 7 | 0 | 13 | 9631 (8.8) | 82.1 / 6 / 30.1 / 9 / 6 / 20.4 | 100.0 / 0 / 31.6 / 0 / 0 / 16.0 | w5a: wrong,forbidden,precision; old: wrong,forbidden,tokens; bench: tokens |
| 32M | 0.20 | 5 | 70.6 | 7 | 27.1 | 7 | 0 | 12 | 12436 (11.4) | 82.1 / 6 / 27.2 / 9 / 6 / 22.4 | 100.0 / 0 / 30.1 / 0 / 0 / 16.9 | w5a: wrong,forbidden,precision,tokens; old: wrong,forbidden,tokens; bench: tokens |
| 32M | 0.20 | 8 | 73.8 | 5 | 25.1 | 8 | 0 | 12 | 13907 (12.8) | 82.1 / 6 / 26.4 / 11 / 7 / 23.1 | 100.0 / 0 / 30.1 / 0 / 0 / 16.9 | w5a: wrong,forbidden,precision,tokens; old: wrong,forbidden,tokens; bench: tokens |
| 32M | 0.25 | 1 | 57.9 | 13 | 44.6 | 5 | 0 | 15 | 5687 (5.2) | 76.8 / 8 / 43.9 / 4 / 4 / 13.2 | 100.0 / 0 / 47.0 / 0 / 0 / 10.9 | w5a: wrong; old: tokens; bench: tokens |
| 32M | 0.25 | 2 | 64.3 | 10 | 39.1 | 5 | 0 | 15 | 7554 (6.9) | 76.8 / 8 / 39.4 / 5 / 5 / 14.6 | 100.0 / 0 / 41.9 / 0 / 0 / 12.2 | w5a: wrong,precision; old: wrong,tokens; bench: tokens |
| 32M | 0.25 | 3 | 67.5 | 9 | 33.7 | 7 | 0 | 13 | 9232 (8.5) | 76.8 / 8 / 37.4 / 5 / 5 / 15.5 | 100.0 / 0 / 40.8 / 0 / 0 / 12.4 | w5a: wrong,forbidden,precision; old: wrong,tokens; bench: tokens |
| 32M | 0.25 | 5 | 70.6 | 7 | 29.2 | 7 | 0 | 12 | 11416 (10.5) | 76.8 / 8 / 36.1 / 5 / 5 / 16.0 | 100.0 / 0 / 39.7 / 0 / 0 / 12.8 | w5a: wrong,forbidden,precision,tokens; old: wrong,tokens; bench: tokens |
| 32M | 0.25 | 8 | 70.6 | 7 | 27.8 | 7 | 0 | 12 | 12042 (11.0) | 76.8 / 8 / 35.8 / 5 / 5 / 16.0 | 100.0 / 0 / 39.7 / 0 / 0 / 12.8 | w5a: wrong,forbidden,precision,tokens; old: wrong,tokens; bench: tokens |
| 32M | 0.30 | 1 | 57.9 | 13 | 45.5 | 5 | 0 | 15 | 5519 (5.1) | 76.8 / 8 / 48.9 / 3 / 4 / 11.9 | 100.0 / 0 / 53.4 / 0 / 0 / 9.6 | w5a: wrong; old: tokens |
| 32M | 0.30 | 2 | 63.5 | 11 | 41.4 | 5 | 0 | 15 | 7042 (6.5) | 76.8 / 8 / 45.7 / 4 / 5 / 12.8 | 100.0 / 0 / 51.7 / 0 / 0 / 10.0 | w5a: wrong; old: wrong,tokens |
| 32M | 0.30 | 3 | 65.9 | 10 | 37.0 | 7 | 0 | 14 | 8226 (7.5) | 76.8 / 8 / 45.3 / 4 / 5 / 13.0 | 100.0 / 0 / 50.0 / 0 / 0 / 10.2 | w5a: wrong,forbidden,precision; old: wrong,tokens; bench: tokens |
| 32M | 0.30 | 5 | 67.5 | 10 | 33.1 | 7 | 0 | 13 | 9582 (8.8) | 76.8 / 8 / 44.8 / 4 / 5 / 13.1 | 100.0 / 0 / 50.0 / 0 / 0 / 10.2 | w5a: wrong,forbidden,precision; old: wrong,tokens; bench: tokens |
| 32M | 0.30 | 8 | 67.5 | 10 | 32.5 | 7 | 0 | 13 | 9809 (9.0) | 76.8 / 8 / 44.8 / 4 / 5 / 13.1 | 100.0 / 0 / 50.0 / 0 / 0 / 10.2 | w5a: wrong,forbidden,precision; old: wrong,tokens; bench: tokens |
| 32M | 0.35 | 1 | 57.1 | 13 | 47.0 | 5 | 0 | 16 | 5281 (4.8) | 73.2 / 8 / 51.9 / 3 / 5 / 10.8 | 100.0 / 0 / 57.4 / 0 / 0 / 9.0 | w5a: wrong; old: tokens |
| 32M | 0.35 | 2 | 61.1 | 13 | 43.8 | 5 | 0 | 16 | 6392 (5.9) | 73.2 / 8 / 50.6 / 4 / 6 / 11.0 | 100.0 / 0 / 55.4 / 0 / 0 / 9.4 | w5a: wrong; old: wrong,tokens |
| 32M | 0.35 | 3 | 62.7 | 13 | 40.6 | 6 | 0 | 15 | 7111 (6.5) | 73.2 / 8 / 50.6 / 4 / 6 / 11.0 | 100.0 / 0 / 54.4 / 0 / 0 / 9.5 | w5a: wrong; old: wrong,tokens |
| 32M | 0.35 | 5 | 63.5 | 13 | 38.4 | 6 | 0 | 14 | 7736 (7.1) | 73.2 / 8 / 50.6 / 4 / 6 / 11.0 | 100.0 / 0 / 54.4 / 0 / 0 / 9.5 | w5a: wrong,precision; old: wrong,tokens |
| 32M | 0.35 | 8 | 63.5 | 13 | 38.4 | 6 | 0 | 14 | 7736 (7.1) | 73.2 / 8 / 50.6 / 4 / 6 / 11.0 | 100.0 / 0 / 54.4 / 0 / 0 / 9.5 | w5a: wrong,precision; old: wrong,tokens |
| 32M | 0.40 | 1 | 55.6 | 13 | 49.3 | 5 | 0 | 16 | 4941 (4.5) | 73.2 / 8 / 54.7 / 3 / 5 / 10.2 | 100.0 / 0 / 58.5 / 0 / 0 / 8.9 | w5a: wrong; old: tokens |
| 32M | 0.40 | 2 | 57.9 | 13 | 46.5 | 5 | 0 | 16 | 5635 (5.2) | 73.2 / 8 / 53.9 / 4 / 6 / 10.4 | 100.0 / 0 / 56.4 / 0 / 0 / 9.2 | w5a: wrong; old: wrong,tokens |
| 32M | 0.40 | 3 | 58.7 | 13 | 44.4 | 6 | 0 | 15 | 6000 (5.5) | 73.2 / 8 / 53.9 / 4 / 6 / 10.4 | 100.0 / 0 / 55.4 / 0 / 0 / 9.3 | w5a: wrong; old: wrong,tokens |
| 32M | 0.40 | 5 | 59.5 | 13 | 43.1 | 6 | 0 | 14 | 6305 (5.8) | 73.2 / 8 / 53.9 / 4 / 6 / 10.4 | 100.0 / 0 / 55.4 / 0 / 0 / 9.3 | w5a: wrong; old: wrong,tokens |
| 32M | 0.40 | 8 | 59.5 | 13 | 43.1 | 6 | 0 | 14 | 6305 (5.8) | 73.2 / 8 / 53.9 / 4 / 6 / 10.4 | 100.0 / 0 / 55.4 / 0 / 0 / 9.3 | w5a: wrong; old: wrong,tokens |
| 32M | 0.45 | 1 | 54.0 | 13 | 52.8 | 4 | 0 | 15 | 4433 (4.1) | 73.2 / 8 / 56.9 / 3 / 5 / 9.8 | 100.0 / 0 / 60.8 / 0 / 0 / 8.7 | none |
| 32M | 0.45 | 2 | 55.6 | 13 | 50.5 | 4 | 0 | 15 | 4765 (4.4) | 73.2 / 8 / 56.9 / 3 / 5 / 9.8 | 100.0 / 0 / 59.6 / 0 / 0 / 8.8 | none |
| 32M | 0.45 | 3 | 55.6 | 13 | 48.5 | 4 | 0 | 15 | 4950 (4.5) | 73.2 / 8 / 56.9 / 3 / 5 / 9.8 | 100.0 / 0 / 59.6 / 0 / 0 / 8.8 | none |
| 32M | 0.45 | 5 | 55.6 | 13 | 48.0 | 4 | 0 | 15 | 5062 (4.6) | 73.2 / 8 / 56.9 / 3 / 5 / 9.8 | 100.0 / 0 / 59.6 / 0 / 0 / 8.8 | none |
| 32M | 0.45 | 8 | 55.6 | 13 | 48.0 | 4 | 0 | 15 | 5062 (4.6) | 73.2 / 8 / 56.9 / 3 / 5 / 9.8 | 100.0 / 0 / 59.6 / 0 / 0 / 8.8 | none |
| 32M | 0.50 | 1 | 48.4 | 14 | 53.7 | 4 | 0 | 18 | 3985 (3.7) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 60.8 / 0 / 0 / 8.7 | none |
| 32M | 0.50 | 2 | 49.2 | 14 | 51.8 | 4 | 0 | 18 | 4207 (3.9) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 60.8 / 0 / 0 / 8.7 | none |
| 32M | 0.50 | 3 | 49.2 | 14 | 50.3 | 4 | 0 | 18 | 4323 (4.0) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 60.8 / 0 / 0 / 8.7 | none |
| 32M | 0.50 | 5 | 49.2 | 14 | 50.0 | 4 | 0 | 18 | 4408 (4.0) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 60.8 / 0 / 0 / 8.7 | none |
| 32M | 0.50 | 8 | 49.2 | 14 | 50.0 | 4 | 0 | 18 | 4408 (4.0) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 60.8 / 0 / 0 / 8.7 | none |
| 32M | 0.55 | 1 | 48.4 | 14 | 54.8 | 4 | 0 | 18 | 3854 (3.5) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.55 | 2 | 49.2 | 14 | 53.7 | 4 | 0 | 18 | 3977 (3.6) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.55 | 3 | 49.2 | 14 | 52.4 | 4 | 0 | 18 | 4069 (3.7) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.55 | 5 | 49.2 | 14 | 52.4 | 4 | 0 | 18 | 4131 (3.8) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.55 | 8 | 49.2 | 14 | 52.4 | 4 | 0 | 18 | 4131 (3.8) | 71.4 / 8 / 56.3 / 3 / 5 / 9.8 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.60 | 1 | 48.4 | 14 | 55.2 | 4 | 0 | 18 | 3780 (3.5) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.60 | 2 | 49.2 | 14 | 54.4 | 4 | 0 | 18 | 3876 (3.6) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.60 | 3 | 49.2 | 14 | 54.1 | 4 | 0 | 18 | 3897 (3.6) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.60 | 5 | 49.2 | 14 | 54.1 | 4 | 0 | 18 | 3897 (3.6) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.60 | 8 | 49.2 | 14 | 54.1 | 4 | 0 | 18 | 3897 (3.6) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.65 | 1 | 48.4 | 14 | 55.6 | 4 | 0 | 18 | 3753 (3.4) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.65 | 2 | 49.2 | 14 | 55.5 | 4 | 0 | 18 | 3801 (3.5) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.65 | 3 | 49.2 | 14 | 55.5 | 4 | 0 | 18 | 3801 (3.5) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.65 | 5 | 49.2 | 14 | 55.5 | 4 | 0 | 18 | 3801 (3.5) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.65 | 8 | 49.2 | 14 | 55.5 | 4 | 0 | 18 | 3801 (3.5) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.70 | 1 | 48.4 | 14 | 55.9 | 4 | 0 | 18 | 3726 (3.4) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.70 | 2 | 48.4 | 14 | 55.6 | 4 | 0 | 18 | 3753 (3.4) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.70 | 3 | 48.4 | 14 | 55.6 | 4 | 0 | 18 | 3753 (3.4) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.70 | 5 | 48.4 | 14 | 55.6 | 4 | 0 | 18 | 3753 (3.4) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
| 32M | 0.70 | 8 | 48.4 | 14 | 55.6 | 4 | 0 | 18 | 3753 (3.4) | 71.4 / 8 / 57.1 / 3 / 5 / 9.6 | 100.0 / 0 / 63.3 / 0 / 0 / 8.3 | none |
