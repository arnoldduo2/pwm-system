# Task 6 rollout evaluation

## Pre-registered scope

The local benchmark compares governed PWM retrieval against synthetic labelled cases. The
primary local metrics are successful labelled cases, critical misses, forbidden/leaked records,
and resolver duration. A real paired full-task trial must additionally measure provider input and
output tokens over all attempts, completion rate, correction effort, and end-to-end task success.

## Local result

`runBenchmark` now emits a machine-readable summary line with case count, successful cases,
critical misses, leakage, and duration. Provider token usage and task-success outcomes are marked
`unavailable` because this repository does not control an external model provider or a real task
workload. The existing synthetic gate remains: no critical misses or leakage and at least 90%
correct labelled knowledge.

## Rollout decision

This is evidence infrastructure, not rollout approval. A supervised paired trial with a pre-agreed
sample, rubric, blinded outcome review, and identical host/model conditions is still required.
Independent security, compatibility, and retrieval-quality reviews must occur after that trial.

## Correction, 2026-11-30 (wave 1)

- Wrong: no test asserted the metrics described above, and the scale test did not check that every critical rule it seeded could be reached. Both now assert it.
- Removed: the synonym-list "semantic" experiment and the phrase-specific deployment rule.
- The benchmark cases are visible to the implementer. They are a regression gate, not held-out evidence.
- No rollout trial has run.
