# Transformer ranker spike (option B)

Run 2026-12-22 on a scratch copy of `bd02c36`. No repository file changed, the real store was not opened, inference was
local. Grid and picking rule: `code/GRID3.md`, written before the first scored run (SHA-256 in
`out/first-scored-run.txt`). Anything marked **exploratory** was looked at afterwards.

## Verdict: NO-GO

None of the 16,560 settings meets the bar on wave 5a. None reaches 80% recall at any precision inside today's pack
limits, and none gets under 4 missed critical entries.

| Bar | Needed | Setting the rule picks (BGE, append, floor 0.675, cap 2) | Best in any cell | Met |
| --- | --- | --- | --- | --- |
| Recall | at least 80% | 70.6% (today 47.6%) | 78.6%, at 28.7% precision | No |
| Missed critical | 0 | 6 (today 14) | 4, at 36.7% precision | No |
| Precision | at least 40% | 43.1% (today 55.7%) | with precision 40%, recall tops out at 71.4% | Yes, only at lower recall |
| Tokens | at most 50% | 6.7% | | Yes |
| Added time, p95 | at most 1 s | 1.9 to 2.6 s as packaged with cached vectors; 3.3 s or more without | see Cost | No |

The gain is real but not enough: +15.6 to +30.9 points of recall over today (95%, bootstrap). On cases the choice had
not seen, expect about 66% recall, not 70.6%.

**Transformers rank hardly better than the static model already tried.** That is the finding that matters.

## 1. Baseline

Reproduced exactly before any model run, on the untouched copy and again after the one-line scratch patch: wave 5a
47.6 / 14 critical / 55.7 (equal to `baseline.json`, same missed ids), old 60 71.4 / 8 / 57.1, benchmark 100 / 0 / 63.3.

## 2. Ranking figures (wave 5a, 126 required, 32 critical)

Required entries (all / critical) in the top places of the eligible pool (48 entries on average, 62 at most). No product
limits, no word matches. "R at P 40" is the best recall with precision at least 40%.

| Ranker | top 3 | top 5 | top 8 | R at P 40, one global cut | R at P 40, fixed top k |
| --- | --- | --- | --- | --- | --- |
| static 8M (best of phrases and fact) | 79 / 22 | 86 / 23 | 94 / 26 | 55.6 | 62.7 |
| static 32M | 75 / 21 | 84 / 25 | 98 / 26 | 52.4 | 59.5 |
| MiniLM, best phrase | 82 / 25 | 90 / 27 | 97 / 28 | 64.3 | 65.1 |
| BGE, best phrase | 85 / 24 | 92 / 27 | 97 / 28 | 60.3 | 67.5 |
| BGE with query prefix, best phrase | 84 / 25 | 95 / 26 | 97 / 27 | 61.9 | 66.7 |
| BGE with query prefix, mean of phrases | 82 / 23 | 88 / 23 | 91 / 25 | 57.1 | 65.1 |
| BGE, fact text only | 62 / 17 | 69 / 19 | 78 / 21 | 46.8 | 44.4 |
| Cross-encoder on fact, top 20 of BGE | 67 / 19 | 78 / 23 | 87 / 23 | 52.4 | 50.8 |
| Cross-encoder on fact + phrases, top 20 of BGE | 78 / 22 | 85 / 23 | 93 / 24 | 62.7 | 61.9 |

All 24 rankers: `out/ranking.txt`. 80% recall is 101 entries. The best top 5 holds 95 and the best top 8 holds 98 (a static model), so
no selection rule inside a 5 or 8 entry pack can reach it from these rankings.

- Of the 66 entries word matching misses (study: 39 and 40 in the top 8 for the static models), 41 (MiniLM) and 39 (BGE)
  are in the top 8. Of the 14 critical ones, 10 and 10 (static 9 and 8).
- The cross-encoder makes the order **worse** than the encoder that feeds it. It is trained on questions and passages;
  these are tasks and rules.
- Required criticals still far down: `php-prepared-queries` #36 (b026) and #52 (b076), `tally-negative-stock` #20 (b064),
  `scout-no-duplicate-delivery` #27 (b078), all BGE. The link needs a reasoning step, not similar wording.
- An oracle that picks the best cut for each case, knowing the answers, reaches about 92% at 40% precision, for the
  static models too. It is an upper bound no real rule had (the gap rule in the grid tried), not a target.
- Exploratory: with no pack limits and one global cut, recall 80% comes at 22.1% precision at best.

## 3. Pack results, product filters and limits

crit = missed critical, forb = forbidden served, wrong = cases with a wrong decision.

| Set | Setting | recall | crit | precision | forb | stale | leaks | wrong | tokens (% load-all) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| wave 5a | today | 47.6 | 14 | 55.7 | 4 | 0 | 0 | 18 | 3,649 (3.3) |
| wave 5a | **pick**: BGE best of phrases and fact, append, 0.675, cap 2 | 70.6 | 6 | 43.1 | 6 | 0 | 0 | 11 | 7,317 (6.7) |
| old 60 | today | 71.4 | 8 | 57.1 | 3 | 0 | 0 | 5 | 1,931 (9.6) |
| old 60 | pick | 78.6 | 6 | 51.8 | 5 | 0 | 0 | 5 | 2,346 (11.7) |
| benchmark | today | 100 | 0 | 63.3 | 0 | 0 | 0 | 0 | 1,390 (8.3) |
| benchmark | pick | 100 | 0 | 48.4 | 0 | 0 | 0 | 0 | 1,801 (10.8) |

Duplicates 0; the pick loses no word match. It was re-run alone and scored with the repo's own scorer: same figures.

**Replacing word matching** instead of adding after it does not help. Best recall at precision 40% on wave 5a:

| Order | recall | crit | precision |
| --- | --- | --- | --- |
| append after word matches | 71.4 | 6 | 42.3 |
| keep only whole-phrase word matches, ranker chooses the rest | 70.6 | 5 | 40.2 |
| ranker only | 69.0 | 8 | 40.1 |
| ranker score plus word coverage | 69.0 | 10 | 41.7 |

Best per model at precision 40%: BGE 71.4, MiniLM 70.6, cross-encoder 64.3. The static 8M model, appended the same way
in the first spike, gave 65.1 (11 critical misses, precision 41.0).

## 4. How far to trust the pick

These are seen sets: **the figures are not proof on new cases.**

- Leave one project out (picked on the others, scored on the one left out, added up): recall **65.9%**, 8 critical
  misses, precision 43.7%. The rule picked a different setting in 4 of 5 folds, so 84 cases cannot settle the setting.
  By project: ledgerline 88.5%, peoplebook 71.4%, tally 62.1%, scout 50.0%.
- Bootstrap over cases, fixed pick, 95%: recall 60.7 to 80.8, precision 38.1 to 48.4, critical misses 1 to 12.
- Bootstrap that picks again and scores on cases not drawn: recall 66.5% on average (53.7 to 81.1), precision 41.3%. In 4
  of 500 resamples some setting met the bar.

## 5. Non-critical entries alone (criticals guaranteed elsewhere)

94 of the 126 required entries are non-critical. Precision here is over non-critical entries only.

| Setting | recall | precision | Total recall if every required critical is served |
| --- | --- | --- | --- |
| today | 44.7 | 55.7 | 58.7 |
| main pick | 67.0 | 40.6 | 75.4 |
| pick made for this line: BGE with prefix, mean of phrases and fact, append, 0.525, within 0.05 of the top, cap 3 | 68.1 | 43.6 | 76.2 |
| the same, projects left out | 63.8 | 41.3 | 73.0 |

On the other sets that second pick gives 87.5 / 44.7 (old 60) and 100 / 47.6 (benchmark). 80% in total needs 69 of the
94. The most any setting finds at precision 40% is 65 (77.0% in total); with 69, the best precision is 34.4%
(exploratory). So **the critical route plus this ranker comes close to 80% and still misses it.** The static 8M cell above
finds 61, or 73.8% in total: two entries fewer than the main pick, with no package.

## 6. Cost

i9-11950H, Windows, Node 24.22.1. Cold process: load, one task, all 722 phrases of the largest project (78 entries).
Times in ms, median / p95, 30 runs. **The machine was busy** (Defender and other sessions, 50 to 100% CPU), so p95 is
high; p10 shows a calmer moment. "Added" is against an empty Node process in the same round. "Lean" calls ONNX Runtime
and the tokenizer package directly, without Transformers.js; its best scores matched Transformers.js.

| Variant | wall | added | added p10 | memory |
| --- | --- | --- | --- | --- |
| empty Node | 88 / 294 | | | 65 MB |
| Transformers.js, MiniLM, fresh phrases | 1,446 / 3,108 | 1,362 / 2,639 | 1,064 | 189 MB |
| Transformers.js, MiniLM, cached | 732 / 1,811 | 657 / 1,448 | 494 | 163 MB |
| Transformers.js, BGE, fresh | 2,087 / 3,843 | 1,996 / 3,335 | 1,524 | 205 MB |
| Transformers.js, BGE, cached | 947 / 2,468 | 880 / 1,917 | 646 | 177 MB |
| Transformers.js, BGE, fresh + re-ranker | 2,374 / 4,534 | 2,314 / 4,147 | 2,043 | 251 MB |
| lean, MiniLM, fresh | 1,095 / 2,521 | 1,008 / 2,010 | 844 | 158 MB |
| lean, MiniLM, cached | 504 / 1,127 | 387 / 801 | 305 | 140 MB |
| lean, BGE, fresh | 1,706 / 3,976 | 1,670 / 3,521 | 1,406 | 173 MB |
| lean, BGE, cached | 608 / 1,316 | 530 / 1,065 | 409 | 154 MB |
| lean, BGE, cached + re-ranker | 1,023 / 2,359 | 998 / 1,975 | 752 | 197 MB |
| WASM 4 threads, MiniLM, cached | 1,018 / 1,967 | 925 / 1,708 | 742 | 297 MB |
| WASM 4 threads, BGE, cached | 1,163 / 2,504 | 1,095 / 2,001 | 784 | 333 MB |
| WASM 4 threads, BGE, fresh (10 runs, busier) | 9,957 / 10,602 | | | 541 MB |

- A second sample at 100% CPU: added p95 was 2,564 (Transformers.js, BGE, cached), 1,281 (lean, BGE, cached) and 1,172
  (lean, MiniLM, cached).
- Embedding phrases fresh fails the 1 s budget even in calm moments for BGE. A vector cache would be needed. Only lean
  MiniLM with a cache was inside 1 s at p95, in one of two samples.
- Where the time goes (BGE, Transformers.js): import 0.27 s, model load 0.5 s, task 14 ms, phrases 1.1 s fresh or 7 ms
  from a 1.1 MB cache. Re-ranking 20 facts: 120 / 231 ms, plus about 0.25 s to load the model.
- Not included: opening the store, reading and checking the cache.

**Installed size, Windows x64 only:** 252 MB for Transformers.js and what npm installs with it (145 MB of that is
`onnxruntime-web`, 67 MB the native runtime, 20 MB `sharp`), plus 23 or 34 MB per model. All platforms: 486 MB. The
smallest native set that loaded a model here is 30 MB (`onnxruntime.dll`, its binding and glue).

## 7. How it could ship (not recommended)

- **Native:** cannot go in the single bundled file. About 30 MB of binaries per platform next to the plugin, or
  downloaded by an explicit command, plus the model and a vector cache in the store. The package has no binary for Intel
  Macs.
- **WASM:** one 14 MB portable file, still beside the bundle, plus the model. Roughly twice the added time of lean
  native with a cache, about 10 s without one.
- Transformers.js itself is not needed: the tokenizer package (37 KB) and the runtime are enough.

## 8. Downloads

Nothing beyond the approved list. ONNX, JSON and text only. Every ONNX file matches the hub's published SHA-256 and every
JSON file its git blob id.

| Model | Revision | File, bytes | SHA-256 | Licence |
| --- | --- | --- | --- | --- |
| `Xenova/all-MiniLM-L6-v2` | `751bff37182d3f1213fa05d7196b954e230abad9` | `model_quantized.onnx` 22,972,370 | `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1` | Apache-2.0 |
| `Xenova/bge-small-en-v1.5` | `ea104dacec62c0de699686887e3f920caeb4f3e3` | `model_quantized.onnx` 34,014,426 | `6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4` | none on the conversion; base model MIT (per the proposal) |
| `cross-encoder/ms-marco-MiniLM-L6-v2` | `233902d25c440f23af6f7d6e94d2946bac0bee0a` | `model_quint8_avx2.onnx` 23,200,716 | `c80a8b34256ea453093d612e3ac48d3d965a0c0a48c7906709af8b8e28461bf9` | Apache-2.0 |

SHA-256 of the JSON files: `out/fetch.log`.

- **Re-ranker choice:** the publisher's own ONNX build, Apache-2.0, the smallest. On the Jina card's comparison the
  alternatives under 100 MB score within one point of it (48.64 against 48.80 and 49.60).
- **npm:** `@huggingface/transformers` 4.3.2, `onnxruntime-node` 1.30.0, `onnxruntime-web` 1.31.0-dev.20260914,
  `@huggingface/tokenizers` 0.2.x, `sharp` 0.35.x and small dependencies. Mostly MIT or
  Apache-2.0; the Windows `sharp` binary is Apache-2.0 and LGPL-3.0-or-later.
- **Install scripts: none was run** (`--ignore-scripts`). `onnxruntime-node`'s script downloads extra GPU binaries from
  NuGet; its list for Windows is empty and only Linux x64 has an entry. `sharp` and `protobufjs` also declare scripts;
  they were not read, not run and not needed.
- `ORT_DISABLE_TELEMETRY=1` was set before every load and `allowRemoteModels` was false in every run.
- Model checks: MiniLM and the cross-encoder give values close to their cards' examples (cross-encoder 8.33 and -4.46
  against 8.61 and -4.32).

## Not verified

- No new blind set. Whether full-precision or larger models rank better (not approved, not tried).
- That telemetry is really off: the variable was set, traffic was not captured.
- Time on a quiet machine, with a cold disk cache, in a real hook, on another machine; Linux and macOS.
- The area rule keeps 3 required entries out of reach (`weigh-port`, `weigh-units`, `accounts-reversal`), as in the study.
- "Unneeded" means not listed in the case as required or allowed; some extras may be useful in practice.
- Variant families and disputes were not applied to entries the ranker adds.

## Recommendation

1. **Do not build option B.** It misses recall and critical entries, and as packaged also time, at a cost of 250 MB or
   more. A re-ranker makes it worse.
2. **Stop looking for a better small ranker on this data.** Two static models, two small transformers and a
   cross-encoder all stop between 64% and 71% recall at 40% precision.
3. Keep the critical route separate, as already chosen: no ranking here gets critical misses to zero.
4. If the owner wants part of the gain, the choice is a new bar, not a new model: about 65% recall at about 42% precision.
   The static 8M model gets most of that in the one-file plugin. It would need a new blind set first.
