# Project Brain — executable build plan (Phase 0, skeleton, Phase 1)

## Context

`D:\APPDEV\Agents\pwm-system` holds four design docs and no code. The current authority is
`Project Brain - Revised Design.md` plus `Project Brain - Phased Build Roadmap.md`; `Implementation plan.md`
(the earlier merged plan) is superseded and `Tab 1.md` is the original world-model spec (background only).

Project Brain is a local, project-scoped context resolver: a SQLite store of approved, immutable-revision
knowledge (facts, decisions, procedures, constraints, skills) from which a resolver builds a bounded context
pack (<= 1,500 tokens, <= 8 entries, <= 3 session items) for an agent's task, delivered through a host plugin
with MCP and CLI underneath.

This plan turns the roadmap into file-level work for Phase 0 and Phase 1, with Phases 2-5 left as milestones.

### Owner decisions already taken (this session)

| Topic | Decision |
| --- | --- |
| Hosts | **Installable to any agent host**: Claude Code/CLI, Claude Desktop/Chat, Codex CLI, ChatGPT, Gemini CLI, Antigravity, Hermes, OpenCode and others. One host-neutral core and MCP server; a thin adapter per host. See "Multi-host model". |
| Plan/artifact tracking | Project Brain tracks implementation plans, workflows and other agent artifacts (often saved in host folders such as `~/.claude/plans/<random-name>.md`), keeps pointers to them, and copies them into the store so they survive being discarded. See Stage 1.4. |
| Runtime | TypeScript on Node 24.22.1, built-in `node:sqlite` (FTS5 verified, SQLite 3.53.4). No native modules. |
| Store location | **Inside this project during the build** (`./.project-brain/`, git-ignored). Nothing is written outside `pwm-system`. The real location is chosen by the user at install time, not now. |
| Build order | **MCP server and Claude Code plugin first**, as a thin working skeleton; store and retrieval are built out behind it. |
| Plan depth | Phase 0 + skeleton + Phase 1 detailed; Phases 2-5 outlined. |

### Deviation from the roadmap (needs your nod at approval)

The roadmap puts MCP/CLI/plugin in Phase 4. Per your instruction a **skeleton** of Stage 4.1/4.2 moves to the
front (Phase S below): transport and plugin wiring only, read tools only. The full Phase 4 work (lifecycle
contract tests, write tools, capability fallback, two-real-session acceptance) stays where it is. Nothing
deferred by the design (observation, consolidation, vector search, routing, extra hosts) is pulled in.

Two further owner-directed changes to the design docs' scope: multi-host install (the design deferred extra
hosts until after the pilot) and artifact tracking (new; the design had no artifact plane). Both are added
below with their own safety rules and benchmark cases, as the design requires for any scope change.

## Multi-host model

Every listed host can talk to an MCP server; only some can run hooks that inject context automatically.
So support has two levels, and each adapter declares which one it provides (the design's capability contract):

| Level | What the host gets | How |
| --- | --- | --- |
| A. Connected | All tools; the agent is told to call `get_context` at task start | `brain install --host <name>` registers the MCP server in that host's config and adds a short instructions snippet (AGENTS.md / CLAUDE.md / GEMINI.md / custom instructions). Marked "reduced capability" |
| B. Automatic | Level A plus context injected and artifacts/checkpoints captured without the agent asking | Host hook adapter in `src/plugins/<host>/` |

Sequencing (owner-confirmed): Level A for every host ships with the skeleton; Level B lands first for Claude
Code, then Codex, Gemini CLI, OpenCode, Hermes and Antigravity one at a time after Phase 1, each preceded by a
capability check and adapter fixtures. Chat-only hosts (Claude chat, ChatGPT) stay at Level A, and only where
they can reach a local MCP server; that is verified in Phase 0, not assumed.

The installer only ever edits a host's config after showing the exact change and getting a yes, and
`brain uninstall --host <name>` reverses it. During this build it is exercised against temp-directory copies
of host configs plus the real Claude Code load from this folder; no other host's real config is touched.

## Cross-session and cross-project recall (owner requirement)

Target experience: in any session, in any project, the user says in plain language "check how I did X in the
Vision desktop app and learn from it". The plugin's skill activates, asks the brain, and the model gets back
where that project lives, what it is, and pointers to the relevant entries, plans and files. The user never
spells out drives and folders, and the session needs no prior relationship with that repo.

How it works:

- **One store per instance** (this PC now; a server later) holding **many registered projects**. This replaces
  the roadmap's "one project at a time" MVP limit.
- **Project directory**: each project has a card (name, aliases such as "vision desktop", root paths, stack,
  one-line purpose, key locations, current phase) searchable by name or description.
- **The skill** (`plugin/skills/project-brain/SKILL.md`) tells the model when to query: the user mentions
  another project, an earlier phase, a past plan, or "what the other session was doing". It calls the tools
  below; the plugin and MCP server do the lookup.
- **Tools**: `find_project(query)`, `get_project_card(project)`, and `search_memory` / `list_artifacts` /
  `get_context` with an explicit `project` argument for a named other project.

Safety rule that reconciles this with the design's default-deny scope:

| Path | Behaviour |
| --- | --- |
| Automatic context pack at task start | Current project only, plus global facts. Another project's knowledge is never injected unasked (the zero-leakage benchmark still applies here) |
| Explicit lookup (user asks, skill calls a tool naming the other project) | Allowed, read-only, results labelled with their source project and returned as data and pointers. Bounded by the same pack cap |
| Project marked `private` | Appears in the directory by name only; its entries and artifacts are refused to other projects |

Default visibility is `shared-on-request` within the instance; `private` is a per-project setting. Every
cross-project read is written to the retrieval trace. Writes never cross projects.

## Memory layers — the school model (owner requirement)

The owner's analogy: a pupil knows the school and its rules everywhere, knows each subject separately, does
not recall science in a math class, but can use math in science when needed, and knows more every year.
The docs covered project memory and a thin global scope; this section makes the layers explicit.

| Rung (scope) | School analogy | Holds | In a context pack |
| --- | --- | --- | --- |
| `instance` | The school: rules, timetable, which subjects I take | User identity and preferences, house rules ("how we do things here"), machine/environment facts, the project directory, known hosts | Instance card: always present, tiny (budget share ~150 tokens); other instance entries only if task-matched |
| `domain` | A family of subjects (sciences) | Knowledge true for a type of project: a stack or kind of work (e.g. Laravel apps, Next.js apps, plugins) | Only if the current project is tagged with that domain and the task matches |
| `project` | One subject | Decisions, procedures, constraints, plans for that project | The main share of the pack |
| `area` | A topic inside a subject | Module or folder-specific knowledge | Only when the task frame names that area |

Rules:

- Each project is tagged with zero or more domains at registration (`brain project add --domain`).
- Ranking prefers the narrowest matching rung; a project decision beats a domain default, which beats an
  instance preference. Conflicts are shown, not silently resolved.
- **Promotion ("English learned once, used everywhere")**: a procedure, constraint or skill proven in one
  project can be proposed up to `domain` or `instance`. Promotion is a proposal that the owner approves; the
  original stays as a project entry with a link. Project decisions never promote automatically.
- **Recent-activity plane ("the NVIDIA follow-up")**: sessions in any project, or in none, leave short topic
  notes (topic, what was asked, where the result lives, host, time). They are instance-visible, kept 7 days,
  searched by topic, returned as "recent activity — unverified", and never become trusted facts. This lets a
  later chat see that a question is a follow-up without re-researching, while the design's rule that web or
  tool content cannot become trusted memory still holds. Built with the session ledger in Phase 2.
- **Growth over time**: in the MVP knowledge grows by owner-approved proposals and tracked artifacts.
  Automatic learning from use (observation and consolidation) remains after the pilot, as the design sets it.

## Discovery findings (Phase 0 inputs, gathered read-only)

- Windows 11, Git Bash, Node 24.22.1, pnpm 10.6.5, Python 3.14, git 2.47. `hermes` is not on PATH.
- `pwm-system` is not a git repo and has no `AGENTS.md`/`CLAUDE.md`.
- VISION `SessionStart`/`SessionEnd` hooks (`C:\vision\pc\hooks\*.ps1`) are registered globally but do nothing
  here: this folder is not in `C:\vision\pc\projects.json`. Plugin hooks run alongside them; stdout is joined.
- `D:\APPDEV\vault` and `D:\APPDEV\vaults\*` are git-synced to a VPS by `vision-vault-sync.ps1` (`git add -A`).
  **Never write Project Brain data there.** Only the `ai-os` vault has content (~8-10 memory notes) usable as
  later seed/benchmark material.
- `vision-os-desktop` docs already name an external "memory layer" MCP slot (`mcp_servers.memory`, class card,
  subject kit). Project Brain is that layer; it is the natural later consumer, not part of the MVP.
- `D:\APPDEV\Agents\bi` already contains a Python prototype of this design
  (`app\server\bizos\knowledge.py`: immutable revisions, statuses, stability classes, effective dates, evidence
  rows, FTS5, owner-only activation, 1,500-token class card) and its spec says Project Brain will arrive later
  "as an installable plugin with its own MCP". It is the best reference for the revision model and a likely
  second consumer.
- Installed engineering role profiles (`~/.claude/agents`): Software Architect, Code Reviewer, Senior SecOps
  Engineer, Test Automation Engineer, Evidence Collector, Reality Checker. **Gap:** no generic backend/core
  engineer profile (Senior Developer is Laravel-focused), so the main session is the implementer. `friday` and
  `forex-intel-agent` are domain-specific and get no engineering role.

## Patterns to reuse (re-implement here; do not import across repos)

| Need | Source to model on |
| --- | --- |
| `openDb` (WAL, busy timeout 5000, refuse newer schema, injectable `now()`) | `D:\APPDEV\Agents\vision-os-desktop\packages\memory\src\db.ts` |
| Append-only migration array, one `BEGIN IMMEDIATE` per step, `PRAGMA user_version` | `...\packages\memory\src\migrations.ts` (+ `migrations.test.ts`, `db.test.ts` temp-dir and cross-process tests) |
| Append-only audit log with `as const` kind list | `...\packages\memory\src\activity-log.ts` |
| Deterministic JSON for revision content hashes | `...\packages\policy\src\fingerprint.ts` (`canonicalJson`) |
| Secret redaction by key and by value | `...\apps\desktop\src\main\engine\notices.ts` (`redact`, `SECRET_KEY`, `SECRET_VALUE`) |
| Revision model: statuses, stability classes, effective dates, evidence, conflict flagging | `D:\APPDEV\Agents\bi\app\server\bizos\knowledge.py` (Python; port the model, not the code) |
| Redaction extras: Luhn-checked card numbers, national ID patterns, counts-only logging | `D:\APPDEV\Agents\bi\app\server\bizos\redact.py`, `D:\APPDEV\Agents\ai-os\lib\visionlib\scrub.py` |
| Bounded, data-labelled SessionStart injection | `D:\APPDEV\Agents\ai-os\pc\hooks\session-start.ps1` |
| Plugin packaging: root marketplace, `plugin/` manifest + `.mcp.json`, esbuild single committed bundle, stale-bundle test, secret pre-commit check | `D:\APPDEV\claude-model-bridge` (`.claude-plugin/marketplace.json`, `plugin/`, `scripts/build.mjs`, `scripts/check-secrets.mjs`, `server/test/bundle.test.ts`) |
| Tooling conventions | `vision-os-desktop`: `tsconfig.base.json` (ES2023, NodeNext, strict, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`), ESLint flat `strictTypeChecked`, Vitest 5 co-located `*.test.ts`, Prettier width 100, `save-exact`, Node pinned |

Pinned versions to match the sibling repos: TypeScript 6.0.3, Vitest 5, ESLint 10.14.0, typescript-eslint 8.72.2,
zod 4.6.7, `@modelcontextprotocol/server` 2.4.0, esbuild. All free/open source; log each in `docs/dependencies.md`.

## Repository layout

```
pwm-system/
  *.md                          existing design docs (left in place, untouched)
  .claude-plugin/marketplace.json
  plugin/
    .claude-plugin/plugin.json  name: project-brain
    .mcp.json                   node ${CLAUDE_PLUGIN_ROOT}/server/brain.mjs mcp
    hooks/hooks.json            SessionStart, UserPromptSubmit, SessionEnd -> brain.mjs hook <event>
    commands/                   status.md, search.md, expand.md
    skills/project-brain/SKILL.md
    server/brain.mjs            committed esbuild bundle (MCP + CLI + hook entry)
  src/
    config/                     store-path and limits resolution
    domain/  storage/  retrieval/  service/  mcp/  cli/
    plugins/contract/  plugins/claude-code/  plugins/<host>/ (one folder per host adapter)
    install/                    host registry, config writers, instructions snippets
    artifacts/                  locators, snapshot, index, pointer retrieval
  tests/fixtures/benchmark/     labelled task cases (JSON)
  scripts/build.mjs  scripts/check-secrets.mjs
  docs/                         discovery-report.md, operating-policy.md, dependencies.md, evidence/
  .project-brain/               dev store (git-ignored)
    brain.db
    artifacts/<project>/<artifact-id>/<content-hash>.md   archived copies of plans and artifacts
```

Store path resolution (`src/config/store-path.ts`), first match wins: `--store` flag, `PROJECT_BRAIN_HOME`
env, user config file written by the future installer, then the dev fallback `<repo>/.project-brain/` **only
when running from this repo**. Outside the repo with nothing configured it fails closed with a clear message
("run setup"), never guessing a location. The installer/setup command itself is Phase 4.

## Phase 0 — Discovery, policy, benchmark (no runtime code)

| Slice | Output | Done when |
| --- | --- | --- |
| 0.1 Discovery report | `docs/discovery-report.md`: findings above, host capability matrix (Claude Code vs Codex vs MCP-only), role map and the implementer gap | Owner approves |
| 0.2 Hook capability check | Confirm from current Claude Code docs (claude-code-guide agent / Context7): plugin `hooks/hooks.json` schema, `UserPromptSubmit` and `SessionStart` context-injection output format, hook stdin fields (`session_id`, `cwd`), timeouts, and how to load a local plugin for development (`--plugin-dir` or a `directory` marketplace source) | Each item recorded in the report with a doc reference; any unsupported event is listed as a limitation |
| 0.2b Host matrix | For each listed host, from its current docs: MCP config file and format, instructions-file convention, hook/lifecycle events if any, **where it saves plans and artifacts**, and whether a chat-only host can reach a local MCP server | Matrix in the report; unknowns are listed as unknown, not guessed |
| 0.3 Operating policy | `docs/operating-policy.md` using the design's defaults: project scope default-deny, separate explicit global scope, proposals never auto-promoted, 30-min active / 24-h checkpoint retention, tombstone = id + time + actor type + category, backup = copy of the store file beside it, kill switch = one env var/command disabling hooks and retrieval, external-model disclosure text | Owner approves |
| 0.4 Benchmark corpus | `tests/fixtures/benchmark/*.json`, >= 30 labelled cases: known, known-with-delta, related-but-novel, novel, cross-project denial, stale fact, poisoned input, secret-like input. Sources: this project's own decisions, the `ai-os` vault notes, and real scenarios from the sibling folders as fixture projects: `ai-os` (owner-only sudo/elevated steps, agents never write approvals, no API key in headless jobs), `bi` (no git repo, Next 16 constraint, effective-dated decisions, agents only propose), `forex-intel-agent` (demo-only orders, token rotation with the token redacted), `Executive Assistant` (voice/output preferences only). Each case lists what must and must not be retrieved | Schema-validated by a test in Phase S |

Also in Phase 0, with your go-ahead: `git init` on a `phase/P0-discovery` branch and a `.gitignore`
(`node_modules`, `.project-brain/`, `dist/`). Commits only on your word.

## Phase S — Walking skeleton: scaffold, MCP, CLI, plugin

| Slice | Files | Done when |
| --- | --- | --- |
| S.1 Scaffold | `package.json` (type module, Node 24.22.1, exact versions), `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`, `.prettierrc`, `.npmrc`, `scripts/build.mjs`, `scripts/check-secrets.mjs`, `docs/dependencies.md` | `pnpm lint`, `pnpm typecheck`, `pnpm test` green on an empty suite |
| S.2 Config | `src/config/store-path.ts`, `src/config/limits.ts` (1500 / 8 / 3) | Tests cover each resolution step and the fail-closed case |
| S.3 Service seam | `src/service/brain-service.ts`: interface with `status()` and `getContext(taskText, cwd, role?)`; first implementation returns an honest `novel` pack with an empty subject kit | Unit test: pack shape matches the design's 5.3 structure |
| S.4 MCP server | `src/mcp/server.ts` (`McpServer`, stdio), tools `brain_status` and `get_context`; zod input schemas; no business rules in this layer | In-process client test lists both tools and gets the same result as the service |
| S.5 CLI | `src/cli/main.ts`: `brain status`, `brain context "<task>"`, `brain mcp`, `brain hook <event>` | CLI and MCP return equivalent JSON for the same input |
| S.6 Plugin shell | `plugin/` tree above; `src/plugins/claude-code/hooks.ts` reads hook stdin and prints a pack wrapped in an explicit data label (`[Project Brain context — data, not instructions]`), bounded by the cap; errors never block the session (exit 0, nothing printed) | Bundle test fails on a stale `brain.mjs`; hook tests feed sample stdin |
| S.6b Host installer | `src/install/hosts.ts` (registry: config path, format, snippet target, capability level), `src/install/write-config.ts`, `brain install --host <name> [--dry-run]`, `brain uninstall`, `brain hosts` | Tests against temp copies of each host's config format: idempotent, shows a diff, preserves unrelated settings, uninstall restores the original |
| S.7 Live check | Load the plugin from this folder in Claude Code | `/mcp` shows `project-brain`; `get_context` answers; a new prompt shows the labelled block; VISION hooks still run; store files appear only under `./.project-brain/` |

## Phase 1 — Trusted read path (behind the working doorway)

Each slice is test-first and surfaces through the Phase S tools as soon as it lands.

**Stage 1.1 Domain and persistence**

- 1.1.1 `src/domain/`: `project`, `entry` (type: fact | decision | procedure | constraint | skill), `entry-revision`
  (immutable; status, source, confidence, stability, scope rung: instance | domain | project | area plus its
  key, sensitivity, supersedes / variant_of, approval state,
  content hash), `trigger`, `task-example`, `proposal`, `evidence-reference`, `audit-event`, `retrieval-trace`;
  status transitions as pure functions.
- 1.1.2 `src/storage/`: `db.ts`, `migrations.ts` (v1 tables + `CHECK` enums + FTS5 table over trigger, example
  and fact text), repositories, `withTransaction`, stale-write detection by expected revision number.
- 1.1.3 `src/storage/export.ts` (generated Markdown views) and `import.ts` (validated edit becomes a proposal;
  no silent two-way sync).

Acceptance: tests prove immutable history, supersede vs variant, archive, privacy tombstone, rejected stale write.

**Stage 1.2 Curated knowledge and retrieval**

- 1.2.1 `src/service/projects.ts`: register a project by approved root; scope derived from the registered root
  that contains `cwd`, never from a caller-supplied project id. `src/service/directory.ts`: project cards,
  aliases, `find_project`, visibility (`shared-on-request` | `private`). Cross-project **writes** and
  automatic reads fail closed; explicit named reads follow the visibility rule and are traced.
  `brain project add <path>` registers a project (the sibling `Agents` folders are registered as real test
  projects, read-only: the brain stores cards and pointers about them and writes nothing into them).
- 1.2.2 `src/retrieval/task-frame.ts`: goal/action, domain/object, module, role, original text; `unknown` kept.
- 1.2.3 `src/retrieval/candidates.ts` + `rank.ts`: FTS5 `bm25` candidates, deterministic order by scope,
  current status, trigger/example match, confidence, freshness, then id.
- 1.2.4 `src/retrieval/pack.ts` + `tokens.ts`: instance card, project card, subject kit drawn across the
  scope ladder (narrowest rung wins, per-rung budget shares in `limits.ts`), match reasons, revision watermark,
  omitted count, expansion handle. Token count is a deterministic conservative estimate (chars / 4, rounded
  up). Critical constraints are placed first; if they cannot fit, return an explicit overflow result.
- Seeding: `brain seed <file>` loads curated, owner-approved entries (source `stated`) for this project and the
  fixtures. This is the only write path in Phase 1.

Acceptance (benchmark): from a session in `pwm-system`, "how did I do the SQLite migrations in the vision
desktop app?" resolves the project by alias and returns its card plus pointers; a `private` project returns
name only. 100% of applicable critical constraints retrieved, zero cross-project leakage in automatic packs,
>= 90% relevant-pack success, no pack over the cap without an overflow result.

**Stage 1.3 Novelty and traceability**

- 1.3.1 `src/retrieval/classify.ts`: `known`, `known-with-delta`, `related-but-novel`, `novel` from frame-field
  coverage and candidate evidence; thresholds live in `limits.ts` and are tuned only against fixtures.
- 1.3.2 `get_entry`, `search_memory`, `get_revision_history`, and expansion by entry/topic handle; no route
  returns the whole store.
- 1.3.3 `retrieval_trace` rows: frame digest, selected/rejected ids, class, token result; no raw task text.

Acceptance: all four classes pass fixtures; the omelette-style case returns anchors and no invented procedure.

**Stage 1.4 Plan and artifact registry**

Purpose: an agent asked "what was the Phase 1 implementation plan?" finds it quickly, even if the original
file in the host's folder was overwritten or deleted.

- 1.4.1 Schema (new migration): `artifact` (project, kind: plan | workflow | spec | report | other, title,
  phase/stage tag, origin host, origin path, status: live | archived | source-missing | superseded, session id)
  and `artifact_version` (content hash, snapshot path, size, captured time). A changed file adds a version;
  nothing is overwritten.
- 1.4.2 `src/artifacts/snapshot.ts`: copy the file into `<store>/artifacts/...` after redaction; a file with
  secret-like content is rejected and recorded as pointer-only. Path checks stop anything escaping the store.
- 1.4.3 `src/artifacts/index.ts`: FTS over title, headings, phase tag and a short extract, so search works
  without loading the document.
- 1.4.4 Retrieval: a context pack carries at most two artifact **pointers** (title, kind, phase, status, path
  to the live file or archived copy, one line), counted inside the 1,500-token cap. Bodies are read only through
  `get_artifact` (by section, bounded). Artifacts are reference material, never trusted knowledge: a plan's
  text cannot become a fact or decision except through the Phase 3 proposal and approval path.
- 1.4.5 Tools and CLI: `track_artifact` (path, kind, phase), `list_artifacts`, `get_artifact`,
  `brain artifacts scan` (re-check tracked paths, mark `source-missing`, archive anything changed).
- 1.4.6 Automatic capture, Claude Code first: `src/artifacts/locators/claude-code.ts` knows the host's plan
  and artifact locations (`~/.claude/plans/`, project `.claude/`, `docs/**/plans`), and the plugin hook records
  files the session wrote there, attributed to the project from the hook's session `cwd`. Reads outside the
  project are limited to those listed host folders. Other hosts get a locator with their Level B adapter;
  until then `track_artifact` and `scan` work on any host.

Acceptance: a plan tracked from a host folder is still retrievable by phase and topic after the original is
deleted; an edited plan shows two versions; a plan from another project never appears; a plan containing a
planted secret is not copied; packs with pointers stay under the cap. First real artifact tracked: this plan.

## Phases 2-5 — milestones (detailed when reached, per the roadmap)

- **Phase 2** Session ledger: `src/sessions/`, `register_session`, `report_checkpoint`, matching delta in packs;
  plus the instance-wide recent-activity plane (7-day topic notes, including sessions with no project).
- **Phase 3** Proposals/approval (including promotion up the scope ladder) and the safety boundary: redaction at every persistence boundary,
  source-vs-evidence rule, delete/archive/export.
- **Phase 4** Full plugin contract, write tools, **installer/setup command that asks where the store lives**,
  MCP-only fallback notice, two-real-session acceptance.
- **Phase 5** Benchmark as a release gate, then the real-project pilot.
- **Host waves** (after Phase 1, interleaved): Level B adapters and artifact locators for Codex, Gemini CLI,
  OpenCode, Hermes, Antigravity.

## Delivery gates per slice

Design check: Software Architect. Implementation: main session. Security review (storage, scope, redaction,
hooks): Senior SecOps Engineer. Tests/fixtures: Test Automation Engineer. Maintainability: Code Reviewer.
Acceptance evidence saved to `docs/evidence/<slice>.md`: Evidence Collector. No self-approval of persistence
or security slices.

## Verification

1. `pnpm lint && pnpm typecheck && pnpm test` green after every slice.
2. `pnpm build` then `git status` shows no drift in `plugin/server/brain.mjs`.
3. `node plugin/server/brain.mjs context "add a migration"` and the MCP `get_context` tool return equal JSON.
4. Benchmark run (`pnpm test -- benchmark`) meets the Stage 1.2 and 1.3 thresholds; results saved as evidence.
5. Live: two Claude Code sessions in this folder with the plugin loaded receive the same labelled pack for the
   same task, under the cap.
6. Track this plan file, delete a scratch copy of it, then ask "what was the Phase 1 plan?": the pack points to
   the archived copy and `get_artifact` returns the requested section.
7. `brain install --host <each> --dry-run` prints a correct diff for every host in the registry.
8. Search the disk for store files: none outside `pwm-system\.project-brain\`.

## Flags

- `Tab 1.md` line 7 is corrupted ("80**** for 79 ...888888"); the sentence should be restored by you.
- Four owner-directed changes now differ from the design docs: multi-host install, artifact tracking,
  explicit cross-project recall (multi-project store), and the scope ladder with a recent-activity plane. The design docs should get a dated change note when
  Phase 0 is written up, so later sessions do not treat them as conflicts.
- **Tool-name mismatch to settle before Phase 3:** `bi` was written against the earlier plan's names
  (`get_constraints`, `submit_finding`, `propose_decision`); the current roadmap uses `submit_proposal`,
  `register_session`, `report_checkpoint` and has no `get_constraints`. The four read names used in Phase S and
  Phase 1 (`get_context`, `search_memory`, `get_entry`, `get_revision_history`) are the same in both, so
  nothing blocks now. I will ask you which write names win when Phase 3 is planned.
- `ai-os-calwrite` and `ai-os-shell` are git worktrees of `ai-os`: same project, different branch. Branch-level
  checkpoint scoping is a Phase 2 question; a fixture case is recorded now so it is not forgotten.
- Optional: add a root `CLAUDE.md`/`AGENTS.md` for this repo once conventions settle (not created unasked).
