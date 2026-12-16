# Proposal: local embeddings for retrieval

Status: **Proposed**, for the owner's approval. Nothing is built or downloaded.

## Why

On the wave 5a set 66 required entries were missed (`docs/evidence/vision-wave5a.md`): 28 share no word with the task
(6 critical), 27 have no phrase with half its words in the task (8 critical), 8 are dropped one-word matches and 3 are
area-scoped. A simulation made for the recall plan puts the best that word matching can do at about 75% recall and
19% precision, under the 80% target and with 7 critical misses left.

## Options (no new server)

| | A. Static embeddings (Model2Vec), own code | B. Small transformer through Transformers.js |
| --- | --- | --- |
| New packages | none | `@huggingface/transformers` 4.3.2 (Apache-2.0, 10 MB), which pins `onnxruntime-node` 1.30.0 (MIT, 301 MB, install script) and also pulls `onnxruntime-web` and `sharp` |
| Model download | `potion-base-8M`, 30 MB + 1 MB tokenizer, MIT; or `potion-retrieval-32M`, 129 MB + 2 MB, MIT | `all-MiniLM-L6-v2` int8, 23 MB, Apache-2.0; or `bge-small-en-v1.5` int8, 34 MB, MIT |
| Fits the one-file plugin | Yes: read a table, look tokens up, average | No: native binaries cannot be bundled, so installing the plugin would need `node_modules` |
| Retrieval quality (MTEB, model cards) | 31.1 (8M), 35.1 (32M retrieval) | 42.9 (MiniLM) |
| Latency per hook | Expected low; **not measured** | Loads the model in every new hook process; **not measured** |
| Cost to us | A tokenizer and a file reader of our own to keep correct | Large install, platform binaries, upgrades |

Not offered: Ollama (installed here, but it is a server and may not be running) and any hosted API (text would leave
the machine). Doing nothing is the third choice: keep word matching and accept that the targets are not met.

## Design, if approved

- A second admission path after the existing scope, area, sensitive and standing filters. It reads entries by scope,
  because today's candidates come from a word search and would never include a vocabulary miss.
- Compare the task with each trigger, example and fact; take the best score. Admit above a fixed floor, ranked after
  every word match, with a cap, and never raising the match class. So nothing returned today is lost.
- Vectors are computed in memory. No store migration unless latency forces a cache.
- **Privacy:** no text leaves the machine. The model is fetched once by an explicit command, from a pinned revision
  with a checked SHA-256, never from a hook. For option B, official ONNX Runtime builds send telemetry by default:
  `ORT_DISABLE_TELEMETRY=1` must be set before it loads, and verified.
- **Missing or broken model, or over budget:** word matching only, as today, with no error. Proposed budget: 1 s
  added at the 95th percentile, well inside the 10 s hook limit, where a timeout would lose the whole pack.
- **Rollback:** a switch, off by default until it passes. Off, or the file deleted, gives today's behaviour.

## Expected effect

**Unknown until measured.** It can reach the 28 vocabulary misses and many of the 27 below-half ones. It does not
fix the 3 area ones. Static models are weaker than transformers and may not be enough. No model guarantees zero
critical misses. Loosely related entries are the main risk: precision, tokens and forbidden entries served.

## How it would be measured

1. **Spike, outside the product**, in a scratch folder on the seen set: recall, critical misses, precision,
   forbidden entries served, tokens, cold-process time on this machine. The grid of floors and caps is written down
   first; pick by the recall plan's Task 4 guards, with its leave-one-project-out check.
2. **Go on** only with at least 80% recall, no missed critical, precision at least 40% and time inside budget.
3. Build, review, freeze, then write a **new** blind set as in the recall plan's Task 7 and run it once. The wave 5a
   set stays a regression check only.

## Recommendation

Approve **the spike only, with option A**: download `potion-base-8M` and `potion-retrieval-32M` (about 162 MB in all)
into a scratch folder, no packages, no product change. If both miss the bar, come back and ask before trying option
B; do not install it now. Building it into the product is a later, separate approval.

## Not checked

- No model was run: no quality or latency figure here is ours. MTEB is a general benchmark, not this task.
- The `potion` tokenizers ship a `vocab.txt`; that our own tokenizer can match them exactly is not verified. The
  spike must compare token ids with the published tokenizer on sample text.
- Package sizes are the npm unpacked sizes of each package alone, all platforms; the installed total was not
  measured, nor `onnxruntime-web` or `sharp` at the pinned versions.
- Whether the telemetry variable fully works in `onnxruntime-node` 1.30.0: the ONNX Runtime document read is the
  current main branch.
- No licence tag on the `Xenova/bge-small-en-v1.5` conversion; MIT is the base model's.

## Sources (read 2026-12-16)

- https://huggingface.co/minishlab/potion-base-8M and https://huggingface.co/minishlab/potion-retrieval-32M
- https://huggingface.co/Xenova/all-MiniLM-L6-v2 and https://huggingface.co/Xenova/bge-small-en-v1.5
- https://huggingface.co/BAAI/bge-small-en-v1.5
- https://registry.npmjs.org/@huggingface/transformers/latest
- https://registry.npmjs.org/onnxruntime-node/1.30.0
- https://github.com/huggingface/transformers.js (offline use: `env.allowRemoteModels`, `env.localModelPath`)
- https://github.com/microsoft/onnxruntime/blob/main/docs/Privacy.md
