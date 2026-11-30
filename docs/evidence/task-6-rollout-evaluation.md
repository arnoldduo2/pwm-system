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
