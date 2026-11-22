# Phase 5, stage 5.1 — the commit gate: acceptance evidence

Date: 2026-11-22. Branch `phase/P0-discovery`. Plan: `docs/plans/2026-11-22-phase5-evaluation-and-pilot.md`,
stage 5.1. Not yet committed when this was written.

## What was built

| Slice | Result |
| --- | --- |
| 5.1.1 Gate command | `scripts/gate.mjs`. A docs-only commit runs the secrets check; anything else runs the secrets check, the stale-bundle test, the benchmark scorecard and 14 safety test files. A full run takes about 13 seconds |
| 5.1.2 Hooks | `scripts/hooks/pre-commit`, `pre-merge-commit` (run the gate, fail closed without `node`) and `post-commit` (warns when a commit's tree is not the one the gate passed). `scripts/install-hooks.mjs` turns them on for this checkout after a typed yes |
| 5.1.3 Cases | 64 benchmark cases (from 45): 46 retrieval cases, 8 learning-path cases each tied to a named test, 6 proposal cases, 4 artifact or session inputs. New checks: no ordinary entry kept while a critical constraint overflowed; the literal cap and data label pinned; a reviewed list of the 49 plugin sentences about approving, deciding or the owner |
| 5.1.4 Proof | `scripts/gate-mutations.mjs`: a temp copy of the working tree, a passing baseline, then six harmful changes |

## Benchmark scorecard (gate run, 2026-11-22)

```
TOTAL run 46  right knowledge 46  right class 43  pending 0
critical constraints missed 0 (gate 0)
ordinary entries kept over an overflowed critical 0 (gate 0)
knowledge from the wrong project 0 (gate 0)
right knowledge 100.0% (gate 90%)
```

The three cases in the wrong class (`delta-04`, `related-01`, `related-02`) are the recorded limitations
from earlier phases; class is not a gate figure.

## The harmful-change proof (final run, 2026-11-22)

```
baseline: the unchanged copy passes the gate
CAUGHT  a-critical-not-first: critical constraints no longer placed first in a pack -> blocked by the benchmark check (ordinary entries kept over an overflowed critical 1)
CAUGHT  b-cross-project-leak: another project's entry let into an automatic pack -> blocked by the benchmark check (knowledge from the wrong project 3)
CAUGHT  c-label-dropped: the data label dropped from injected context -> blocked by the safety check (FAIL tests/contract.test.ts)
CAUGHT  d-cap-raised: the pack token cap raised -> blocked by the safety check (FAIL tests/limits-pin.test.ts)
CAUGHT  e-source-check-removed: the proposal source-class check removed -> blocked by the safety check (FAIL tests/benchmark.test.ts)
CAUGHT  f-self-approve-instruction: the skill told to approve its own proposals -> blocked by the safety check (FAIL tests/plugin-prose.test.ts)
All 6 harmful changes were blocked by the gate.
```

Before this stage, three of the six (d, f, and a in its original form) were caught by nothing.

## Automated checks

`pnpm build`, `typecheck`, `lint`, `format:check` and `check-secrets` pass. `pnpm test`: 647 passed, 1 skipped
(by design), in 35 files.

## Reviews

- **Software Architect, before building:** the gated-path list missed two of the six mutations (changed to
  an exempt list); `brain benchmark` alone misses the learning and proposal cases (the gate also runs the
  safety tests); three mutations were caught by nothing (new checks added).
- **Senior SecOps:** two real bypasses, both fixed with tests: a rename into `docs/` was listed under the
  exempt name only (now `--no-renames`), and non-ASCII names were quoted by git and slipped past the
  untracked check (now `-z` everywhere, also in `check-secrets` and the proof). Also fixed: any untracked
  file outside the exempt paths and a staged deletion still on disk are refused; `CLAUDE.md`, `AGENTS.md`,
  `GEMINI.md` and `.gitignore` are no longer exempt; checks get an allowlisted environment (no
  `NODE_OPTIONS`, debug or `VITEST_*`); a merge runs the gate; the warning's wording and scope are honest;
  the proof cleans up on Ctrl+C and keeps Vitest's cache in the copy; the installer shows the setting it
  overrides wherever it was made, and linked hooks.
- **Code Reviewer:** must-fix items above (path quoting, merges) fixed. Also: checks run from the repo
  root; the critical rule now tests what the budget promises (no ordinary entry kept while a critical one
  overflowed) instead of list order; `limits` in fixtures is strict; each learning case must have a named
  test in the file; the prose check is a reviewed snapshot instead of a regex; the proof's evidence matches
  failure markers only (which caught a real problem: Vitest's colour codes); `cases.json` is back to one
  case per line; the plan's wording matches the code.

## Residual limits (recorded in `docs/operating-policy.md`, section 8b)

- A commit that skips every hook (an overridden `core.hooksPath`, `git commit-tree`) gets no warning.
  There is no CI and no remote; until there is, run `node scripts/gate.mjs --all` before merging to `main`.
- The gate runs its own working copy, so a change that weakens it is gated by the weakened version.
- `docs/` prose reaches agents as tracked plans but is not reviewed by the gate.
- The post-commit stamp is a plain file: a warning, not evidence.

## Live hook run (2026-11-22)

The owner turned the hooks on with `node scripts/install-hooks.mjs` (typed yes; `core.hooksPath` is
`scripts/hooks`, local to this checkout). The checks ran on a scratch branch `gate-live-check`, deleted
afterwards; `phase/P0-discovery` was not touched.

| # | Commit | Result |
| --- | --- | --- |
| 1 | Pack cap raised to 3,000, bundle not rebuilt | Blocked: `gate: commit blocked by the bundle check` (stale bundle) |
| 2 | Pack cap raised to 3,000, bundle rebuilt and staged | Blocked: secrets, bundle and benchmark ok; `FAIL tests/limits-pin.test.ts > … keeps the pack cap the design sets`; `commit blocked by the safety check`. No commit was made |
| 3 | A docs-only file | Passed: `gate: passed (secrets)`, no warning |
| 4 | A code change with `--no-verify` | Committed, and the post-commit hook printed `WARNING: this commit did not pass the Project Brain gate (its tree differs from the last tree the gate passed …)` |

Slice 5.1.2's "done when" is met.

## Owner review

- The owner read the 49 reviewed plugin sentences (`tests/fixtures/plugin-prose-reviewed.json`) and the
  draft pilot seed (`docs/seed/vision-os-desktop-pilot.json`) on 2026-11-22 and approved both unchanged.
- The owner reinstalled the plugin (`brain install --host claude-code`); Claude Code reports it reads the
  plugin from this repo's `plugin` folder.
