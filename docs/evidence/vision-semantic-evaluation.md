# Task 4 semantic retrieval evaluation

## Scope

This is an isolated offline candidate-retrieval experiment. It is not wired into `get_context`,
does not approve or expose records, and does not replace the governed lexical resolver.

The adapter uses a deterministic synonym-expanded token baseline as a stand-in for a local
embedding index. This makes the comparison reproducible without downloading a model or adding a
runtime dependency. It is evidence for the experiment shape, not evidence that a production model
has been selected.

## Results

The experiment recovers synonym-only candidates such as `release` for a deployment record and
`recover` for a prior failure record. Candidates are IDs plus scores only; authorization, scope,
approval, sensitivity, deletion, revision and poisoning checks remain the responsibility of the
canonical resolver.

## Decision

Do not ship semantic retrieval yet. The deterministic stand-in demonstrates the evaluation seam,
but it does not measure a real embedding model's recall, latency, memory, licensing, privacy,
download/storage cost or stale-index behavior. A real local model experiment requires a separately
approved model/dependency choice and held-out paired measurements before production integration.
