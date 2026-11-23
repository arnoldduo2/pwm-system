# Phase 5, stage 5.3 — a project's memory files, found and kept current

Date: 2026-11-23. Status: **approved by the owner on 2026-11-23 and built; evidence in `docs/evidence/phase-5-memory-files.md`.**

Follows from the first pilot questions: asked for a project's status, sessions found that Project Brain
held the project's rules but nothing about where its status lives, because no document of the project was
tracked (0 artifacts). The owner's intent, restated: Project Brain should find a project's memory files
itself and keep them current the way git notices changes; `brain track` is only for folders it does not
know about.

## Owner decisions (2026-11-23)

| Topic | Decision |
| --- | --- |
| Keeping current | **Like git.** When a project is registered, and at every session start, compare each candidate file's size and change time with what is stored, and re-read only files that are new or changed. No background process |
| Which files | **It decides, the owner can correct.** Every `.md` and `.json` file is a candidate. Each is classified by where it lives, its name and its shape, with the reason recorded; obvious non-memory files are skipped. `brain files` shows the decisions; one command includes or excludes a file |
| How they are used | **Pointers plus a short summary.** Packs point at the right file (and section) with a one-line summary: a log's latest entry, a task list's counts. The session reads the file for detail. File content stays reference material, never trusted knowledge |
| Summaries of pointer-only files (2026-11-23) | **Shown, checked line by line.** A file with a secret-like line anywhere is never copied, but its one-line summary is shown when that line itself passes the secret check and redaction (both reviewers flagged the trade-off; the owner chose usefulness, since the project's main status files would otherwise show only their names) |

## What the owner will see

- `brain project add <folder> ...` registers a project and, in the same step, lists the memory files it
  found ("12 memory files: journal 7, plans 3, rules 2; 41 files skipped, see brain files").
- A new session in that project asks "what is the current status?" and its pack carries, for example:
  `status: .claude/project-journal/execution-log.md, latest entry "2026-11-22 P4.3 fix round" ` and
  `tasks: .claude/project-journal/tasks.json, 28 of 72 open (5 in progress)`.
- When a session or the owner edits a journal file, the next session start picks up the new version.
- `brain files --project <id>` shows each file, its role and why; `brain files include <path>` and
  `brain files exclude <path>` correct it. `brain track <file>` stays for a file outside the project, or
  in a folder the rules do not know.

## Stages and slices

| Slice | Work | Done when |
| --- | --- | --- |
| 5.3.1 Discovery | List candidates the way git does: in a git checkout, `git ls-files --cached --others --exclude-standard` (so `.gitignore` is honoured); otherwise a walk that skips `node_modules`, `.git`, build output and hidden tool folders other than `.claude`, `.agents` and `.github`. Only `.md`, `.markdown`, `.txt` and `.json`, at most 2 MB each, at most 2,000 candidates per project | Test on a fixture repo: ignored and dependency files are never candidates; a non-git folder works |
| 5.3.2 Classification | Each candidate gets a role, or "skipped", with a one-line reason: **rules** (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.agents/**`), **status** (execution or change logs, journals: `execution-log`, `changelog`, `log` with dated headings), **tasks** (`tasks.json` or any JSON whose items carry a status field; Markdown checklists), **plan** (plans, roadmaps, implementation plans, `docs/plans/**`), **decisions** (decision records, `plan.md` with owner Q&A, ADRs), **flags** (flags, open issues, risks, discoveries), **spec** (specs, designs), **reference** (README, other docs). Skipped: package and tool files (`package.json`, lock files, `tsconfig*`, `.eslintrc*`, `*.schema.json`), generated or vendor files, files whose JSON has no text or status content, and secret-like names (`.env*`, `*.key`, `*.pem`, `secrets*`, `credentials*`) | A table-driven test over about 40 real-looking files from this repo and vision-os-desktop gives the expected roles |
| 5.3.3 Git-like refresh | For each memory file, store size, change time and a content hash. The check at `brain project add` and at session start stats every candidate, re-reads only those whose size or time changed, and stores a new version only when the hash changed; a file that disappeared is marked archived (its copy kept). Time-boxed: it stops after 300 ms at session start and carries on at the next one; `brain files --refresh` runs it in full. Like the Read hook, it never creates or migrates a store | Tests: unchanged files are not re-read; an edit makes one new version; a deleted file is archived; the time box is respected; live check on vision-os-desktop under 300 ms |
| 5.3.4 Summaries | One line per file, kept with each version: for **status**, the latest dated heading; for **tasks**, counts by status (and the in-progress names, shortened); for **plan** and **spec**, the current phase or the first headings; for **flags**, how many are open; for **rules** and **reference**, the title. JSON is summarised, never stored as knowledge | Test per role, including `tasks.json` with 72 tasks |
| 5.3.5 Packs | Pointers chosen by role as well as by title: a question about status, progress, what is next or pending prefers **status** and **tasks**; about rules, **rules**; about a phase, **plan**. Each pointer carries its one-line summary. Still at most two pointers, inside the 1,500-token cap. Private projects are unchanged: nothing of theirs reaches another project | Benchmark cases: "what is the current status" points to the log and the task list; a coding task in the same project gets no status pointers; packs stay under the cap |
| 5.3.6 Owner control | `brain files --project <id> [--all]` (what was found, role, reason, last change), `brain files include <path> [--role <r>]`, `brain files exclude <path>`; the owner's choices are kept and win over the rules. `brain track` remains for anything outside the project | Tests: an excluded file is never re-read; an included one is |
| 5.3.7 Reviews and evidence | Security (file reading, secret-like content, size and time limits, private projects) and code review; benchmark gate; live check on vision-os-desktop by rerunning pilot question 1 | Evidence in `docs/evidence/phase-5-memory-files.md` |

## Rules that do not change

- Nothing is written into the project's folder. Files are read; copies and summaries live in the store.
- File content is reference material: it reaches a session only as labelled pointers and summaries, and
  becomes trusted knowledge only through the existing proposal and approval path.
- A file with secret-like content is kept as a pointer only, as tracked documents already are.
- Never under `D:\APPDEV\vault` or `D:\APPDEV\vaults`.

## Risks

| Risk | Handling |
| --- | --- |
| A large repo makes session start slow | The 300 ms time box; only size and time are checked for unchanged files; the full refresh is a command |
| Wrong roles send sessions to the wrong file | Every decision has a reason the owner can see and correct; benchmark cases pin the important ones |
| A summary is stale | Summaries are rebuilt with each new version, and the pointer says the file's last change |
| Status files mislead (an out-of-date `AGENTS.md`, as the pilot found) | Pointers show each file's last change, so a session can tell an old status line from a new log entry |
