# Strategic review — vision, implementation, roadmap (2026-11-23)

Method: original notes and design read in full; core retrieval code read by the lead; three independent
read-only reviews (vision challenge, memory/retrieval, integration/reliability). Where reviewers disagreed
with the code, the code won (see "Corrections"). Nothing in the project was changed by this review.

## Verdict

Project Brain today is a **well-built, safe, scoped trigger-phrase lookup**. It is not yet a context
activation system, and its own pilot shows it is not yet a learning one. The safety, scoping, revision,
budget and install engineering is strong. The two things the vision depends on most are the weakest:
(1) matching a task to knowledge it does not share words with, and (2) knowledge getting *into* the brain
from real work.

## D1. Original vision (reconstructed)

From `Tab 1.md` (the source), `Revised Design`, `Implementation plan`:

- A shared, agent-independent store of **standing facts, procedures, constraints, decisions** (not episodes),
  read through a thin index so only a few entries load per task ("driving: the routine lights up, nothing
  else does").
- Facts carry stability (bedrock/decision/drift), confidence with decay, supersede-vs-variant history,
  scope (global vs project).
- Learns from work: observer -> nightly consolidation -> proposals -> owner review. Skills with outcome
  records; constraints learned from failures; effort-routing lanes (reflex/routine/full).
- Later narrowed (Revised Design) to a bounded, project-scoped context resolver; learning and routing were
  deferred behind a pilot gate. Owner changes of 2026-11-22 widened hosts, artifacts, cross-project recall.

## D2. Implementation audit (verified)

| Area | State | Evidence |
| --- | --- | --- |
| SQLite store, immutable revisions, supersede, archive, tombstones, migrations, backups | Built, works | store.ts, migrations.ts |
| Scope ladder, default-deny project isolation, private projects | Built, works | resolve.ts, benchmark xproj cases |
| Bounded pack (1,500 tokens), critical constraints never silently dropped | Built, works | resolve.ts:618-654 |
| Redaction, source/evidence rules, proposals + approval, feedback marks | Built, works | safety/, learning/ |
| MCP server + CLI + Claude Code plugin/hooks, installer, doctor | Built; live-verified only on vision-os-desktop | phase-4 evidence |
| Artifact/plan tracking, project memory-file discovery | Built; drives the whole pilot result | artifacts/ |
| Retrieval | **Lexical only**: FTS5 (porter) OR-query, then coverage of hand-written trigger/example phrases | store.ts:623, resolve.ts:136 |
| Match classes | Heuristic; 3 of 46 benchmark cases wrong; gate ignores class | resolve.ts:545, benchmark.ts:124 |
| Session write-back | Tool-call dependent; pilot: **0 checkpoints/records/proposals/marks in 9 sessions** | phase-5-pilot.md |
| Transcript watcher (5.4) | Built, records activity only, never run live | observe.ts |
| Observer/consolidation, skill outcomes, routing lanes, decay, variants at read time | **Not built** (deferred, or stored but unused) | see D3 |

Tests: `pnpm typecheck` passes. `pnpm test` showed 1 failure under full-suite load
(`contract.test.ts` slow-store bound, 2535 ms vs 2000 ms); the file passes alone. The resume plan's "755
passed" is therefore load-sensitive, not stable. Treat as a flaky timing test to fix.

## D3. Architecture alignment

| Vision capability | Status |
| --- | --- |
| Right knowledge, bounded | Present, for lexical hits |
| Scope separation (personal / project / private) | Present, solid |
| Recognise a task it has no trigger words for | **Absent** (paraphrase/synonym = silent "novel") |
| Similar prior work, variations | **Absent** (traces store only a hash; "delta" is a stopword heuristic) |
| Accepted vs rejected decisions with reason | **Mostly absent** (rejected proposals are not retrievable knowledge; supersede reason lives in audit only) |
| "Already established, don't re-explain" | **Absent** |
| Progressive retrieval | Weak (one pack + overflow handle) |
| Stability classes and decay | Stored; **only used to exempt feedback decay**. No time decay of confidence, stale is a flag |
| Variants | Stored; **ignored at read time** |
| Relationships between memories | **Absent** (flat entries + two pointers) |
| Growth control | Store grows unbounded (traces, revisions, .bak files); no consolidation |
| Agent independence | MCP/service API is neutral; Claude specifics leak into service layer and observer |

Key problem: every retrieval miss is **silent**. A miss returns "novel / work normally", so the agent
proceeds without a constraint that existed.

## D4. Roadmap review

- Complete: Phases 0-4 and Phase 5 stages 5.1-5.4 as code. Pilot closed on four file/status questions.
- Incomplete: roadmap 1.3 acceptance ("all four classes pass") is open; 5.4 and 5.3 live runs; Phase 3/4
  live checks.
- Missing: held-out retrieval evaluation; write-path measurement with a threshold; miss visibility;
  host-neutral milestone (Codex); store retention/pruning; consolidation.
- Wrong priorities: the resume plan spends most effort on operational checks (tree-kill stub,
  stdin-close). The central unknowns (does retrieval generalise, does anything write back) are not in it.
  Marking the 3 class misses as "limitations" in the gate hides a failed roadmap acceptance.
- Dependency: the pilot's planned next step (move the journal out of the repo) depends on write-back
  working; the pilot proved it does not.

## D5. Design decisions

Keep: SQLite as canonical store; immutable revisions; default-deny scope; bounded pack with protected
critical constraints; data-not-instructions rendering; proposals + owner approval; MCP as neutral
transport; plugin-first with level-A fallback; bundle-in-repo with byte-equality test.

Improve: match class logic; stopwords in the FTS query and the 60-row pre-score cap (recall at scale);
stability/decay/variant semantics (use them or remove them from the design); contract vs watcher
(contract says no transcript polling; 5.4 does it); instance-vs-project drop order.

Conflicts with vision: treating semantic retrieval as deferred (it is the core of "activation");
treating write-back as agent behaviour rather than a system guarantee; learning machinery (~170 KB across
learning-ops/review/proposals/domain) far larger than retrieval (25 KB) while nothing yet feeds it.

## D6. Revised implementation plan (sequenced; builds on existing code)

1. **Measure before building (offline, no live agents).** Held-out paraphrase benchmark: entries frozen,
   queries written by someone/something that has not seen the triggers; includes hard negatives, "similar
   to earlier work", "already decided X do Y". Score class, recall@k, wrong-entry rate, tokens. Thresholds
   set before the run. Baseline against plain BM25 over entry text without triggers.
2. **Fix confirmed retrieval defects**: drop stopwords from the FTS OR query; score a larger candidate set
   than 60; `known` must not come from artifact pointers alone; add a miss signal to the pack
   ("no match; unresolved terms: ...") so a miss is visible to the agent and in traces.
3. **Close the retrieval gap per the measurement**: first add LLM- or owner-written triggers at write time
   (cheap, same architecture); add a local embedding index over entry text only if step 1 shows triggers
   cannot reach the threshold. Lexical stays as the first stage.
4. **Make write-back a system guarantee**: at session end, derive *proposals* (not records) from the
   observed activity plus the agent's final message, through the existing proposal/approval path. Measure
   write rate per session and acceptance rate; set a go/no-go.
5. **Decide stability/decay/variant semantics**: implement them in ranking and staleness, or delete them
   from the design so docs match code.
6. **Rejected-approach memory**: a first-class "considered and rejected, because" entry kind, retrievable
   when its topic matches.
7. **Host-neutral cleanup**: move Claude-specific code out of service/sessions behind the adapter contract;
   add a `transcript-observe` capability; honour `CLAUDE_CONFIG_DIR`.
8. **Hardening**: injection filter on observed text (commit subjects, file names, "Asked:" lines); `.bak`
   retention; trace pruning; realpath in the path guard; fix the flaky contract timing test.
9. Then the resume plan's live items, with the owner-only ones unchanged.

## D7. Engineering execution plan

| Component | Owner role | Done when |
| --- | --- | --- |
| Held-out eval set + harness | Test automation + independent reviewer | Frozen set committed; thresholds written first; baseline numbers recorded |
| Retrieval fixes and trigger generation | Backend/retrieval engineer | Held-out recall and class thresholds met without regressing the existing 46 |
| Write-back pipeline | Backend + security reviewer | >= N% of sessions yield an approved-or-rejected proposal; no secret/injection in packs |
| Host-neutral refactor | Architect + code reviewer | No `claude` strings in service/domain/storage; contract test passes with a stub second host |
| Hardening | Security reviewer | Planted injection via commit/file name cannot reach another session's pack |

No agent approves its own security- or persistence-changing slice.

## D8. Live testing strategy

Strategy "finish, then live test" stands, with one change. The risk is not live testing steering design; it
is that the two largest unknowns are architectural and are only visible by measurement. Offline held-out
evaluation (step 1) gives that evidence without live sessions and without drifting the design. Live tests
then run through real Claude Code work with: pre-declared tasks; per-session capture of pack, misses
(task, unresolved terms), agent follow-up reads of files the pack should have covered, write rate, and
owner verdict. Review weekly; changes only through the benchmark gate.

## D9. Interoperability roadmap

1. Level A for every host through MCP (exists). 2. Neutral event normalisation in the contract plus a
transcript-reader interface. 3. Codex adapter as the second host, with its own fixtures, before any other.
4. Same store and service; no memory-core change. Defer identity/permissions beyond a single owner.

## Corrections to reviewer claims (checked against code)

- "FTS lacks stemming so inflections miss": **wrong**. `entry_fts` uses `porter unicode61`
  (migrations.ts:72). Stopwords in the OR query and the 60-cap are still valid concerns.
- "`use` stems to `us`": **wrong** (the `e` rule needs length > 4). `session -> sess` is true but applied on
  both sides, so harmless.
- Reviewer-reported leaks of Claude names into the service layer, the contract/watcher contradiction, and
  the lack of observed-text injection filtering were not independently re-read by the lead; treat as
  strong leads to confirm in the slice that fixes them.
