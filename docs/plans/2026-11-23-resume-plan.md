# Project Brain — resume plan (finish the build, then live tests)

Date: 2026-11-23. Branch `phase/P0-discovery`. Written from a read-only audit of the design
(`Project Brain - Revised Design.md`), the roadmap (`Project Brain - Phased Build Roadmap.md`), the Phase 5
plans and the evidence files. The owner's instruction: finish the build first, then tune design choices
in live tests.

## 1. State on 2026-11-23 (checked today)

| Check | Result |
| --- | --- |
| `pnpm test` | 39 files, 755 passed, 1 skipped (by design) |
| `pnpm typecheck` | passes |
| `node scripts/gate.mjs --all` | passed (bundle, benchmark, safety, secrets) |
| Benchmark | 46 retrieval cases: 46 right knowledge (100%), 43 right class; 3 known class misses |
| Working tree | clean; last commit `97d0673` (stage 5.4) |

## 2. Gap list (what the design or roadmap asks for that is not yet proven)

Items marked **owner** need a decision or an interactive terminal; the rest the build can do itself.

### A. Phase 0 — sign-off still open (owner)

- `docs/discovery-report.md` says "draft for owner approval". Roadmap Stage 0.1 acceptance requires owner approval.
- `docs/operating-policy.md` says "draft for owner approval" in its header, although owner decisions of
  2026-11-20 and 2026-11-23 are recorded inside it. Stage 0.2 acceptance requires a signed-off policy.
- Benchmark corpus (Stage 0.2.3, at least 30 labelled cases): met with 46 retrieval cases plus learning,
  proposal and artifact cases (64 in total).

### B. Phase 1 — novelty classes (owner decision)

- Roadmap 1.3 acceptance: "all four task classes pass labeled fixtures". Today 3 of 46 cases are in the
  wrong class: `delta-04` (known, expected known-with-delta), `related-01` (novel, expected related-but-novel),
  `related-02` (known, expected related-but-novel). Recorded as limitations of word-based matching.
- Semantic/vector retrieval is deferred by the design, so these may stay as recorded limitations. The owner
  must decide: accept the three as limitations (the gate currently does not count class) or fix matching
  within lexical retrieval.

### C. Phase 2 — session records depend on the agent (measured in use)

- Phase 2 evidence: "how often agents write records in ordinary use is not yet measured". Stage 5.4 was
  built to cover this by reading transcripts, but that path is itself unmeasured in live use (see D).

### D. Phase 5 — live checks still open

1. Stage 5.4: a real vision-os-desktop session leaves an observed record without calling any tool. Not run.
2. Stage 5.4: code review of the watcher is not recorded in its evidence (the security review is).
3. Stage 5.3: the next session in a registered project moves the real store to schema 9 and finds the memory
   files; rerun pilot question 1 in a fresh session. Not run.
4. Hand-over (owner order: watching first): copy the journal to `Desktop\vision-journal`, then the build
   session works from Project Brain. Owner action.

### E. Phase 3 — learning, not verified live (needs owner or an interactive session)

- Successful chat approval through a real Claude Code prompt (interactive only).
- Grant pickup by a plugin-started server: needs `brain grant <role> <name>` at a terminal first (owner).
- Review tools appear only with a real grant token.

### F. Phase 4 — install, not verified live

- A live uninstall after the D1 fix (does `marketplace remove` without `--scope` clear `known_marketplaces.json`).
- A real `claude` hang stopped by the tree-kill timeout.
- Whether the MCP process ends when Claude Code kills the server instead of closing stdin.
- Hosts other than Claude Code, live (installs are tested against temp config copies only). Owner decision
  2026-11-22 #1: level A for every host; level B one host at a time in waves.

### G. Design items with no direct evidence yet

- Design 14: the "checkpoint at task start, state change, blocker, completion, hand-off" lifecycle, as seen
  from a live session (depends on D1/D2).
- Design 11 (success measures): "journal-baseline context is materially larger than the bounded-pack
  baseline without improving task correctness" — measured once on the pilot (87% smaller median), not on a
  wider set.
- Roadmap 4.2.4 "confirm the plugin injects data-labelled context": covered by tests and the pilot, but the
  labelled block in a live session is recorded only for vision-os-desktop.

## 3. Plan — build first (no owner needed unless noted)

### Decisions taken 2026-11-23 (owner, in dialog)

- **Novelty (2B):** record the three cases as limitations with reasons; do not tune matching now.
- **Sign-off (A):** discovery report and operating policy approved; status lines updated.
- **Offline live checks (3):** run now, in a throwaway store, no real-store data.

### Done today

- Sign-off status recorded in `docs/discovery-report.md` and `docs/operating-policy.md`.
- MCP server exits with code 0 when its stdin closes (`node plugin/server/brain.mjs mcp --store <temp>`, 20 s
  timeout). Covers the first half of check 3.2 below; the host-kill half is still open.

### Still to do

1. **Close the novelty decision in the gate.** Mark `delta-04`, `related-01`, `related-02` in the gate's
   scorecard as recorded limitations with their reasons (the scorecard already prints them). Re-run
   `node scripts/gate.mjs --all` and `pnpm test`.
2. **Offline live checks** in a throwaway store (`--store <temp path>`):
   - Tree-kill timeout with a stub `claude` that hangs (run the stub, not the real CLI).
   - MCP server when the host kills it rather than closing stdin.
   - Claude Code install, uninstall and re-install from the local marketplace. Not run today: it writes the
     user's real Claude Code configuration, so it needs an explicit go-ahead or a temp config copy.
   - Transcript watcher on a recorded vision-os-desktop transcript.
4. **Code review of stage 5.4** by an independent reviewer (code-reviewer role), findings fixed and re-run
   through the gate.
5. **Record evidence** for each step in `docs/evidence/` with PASS / FAIL / NOT VERIFIED, using the same
   format as the earlier evidence files.

## 4. Plan — live tests (after build; uses real sessions)

Each test is one short headless run unless marked otherwise. The evidence says `claude -p` with
`--model haiku` costs about $0.01 a run; the default model cost $0.63 for one turn.

1. Live store migration: first session in a registered project moves the store to schema 9; the memory
   files are found; pilot question 1 answered from the pack. (Stage 5.3)
2. Observed record: one real vision-os-desktop session leaves an observed record with no tool call. (Stage 5.4)
3. Chat approval: owner approves a non-decision proposal in an interactive Claude Code session. (Owner, Phase 3 check 2)
4. Grant pickup: owner makes a token with `brain grant`; a plugin-started server lists the review tools.
   (Owner, Phase 3 check 5)
5. Labelled context in a fresh session of each registered project; no cross-project entry. (Roadmap 4.2.4)
6. Hand-over: journal copied to `Desktop\vision-journal`; one build session works from Project Brain for a
   real task; its checkpoint and observed record appear. (Owner action after 2 passes.)

## 5. Exit criteria for "build finished"

- Every item in section 2 is either PASS in evidence, or recorded by the owner as an accepted limitation.
- `pnpm test`, `typecheck` and `gate --all` pass on the final commit.
- The owner signs off the discovery report and operating policy.
- Live tests 1 to 6 are recorded.

Only after these does the owner start tuning design choices in production-like use (Phase 5 review: keep and
expand, fix and re-pilot, or stop).
