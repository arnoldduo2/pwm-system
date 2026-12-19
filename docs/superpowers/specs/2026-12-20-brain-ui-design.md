# Project Brain UI — design

Date: 2026-12-20. Status: waiting for the owner's approval. Nothing is built.

## Intent

Project Brain holds 333 entries, 294 tracked documents and the session history of 4 projects, and the
only way to see any of it is one CLI command at a time. The owner wants to see what the brain holds and
how its parts connect, find past sessions, and do the routine review work without the terminal.

The owner's words: "a ui that show how things work together, a visual representation, a vault system
like obsidian vault"; "data management of the sqlite store. what memory currently have and may consider
edit, review with the gui too. limited though, searchable session history summary etc."

Neither a UI nor a vault exists in the build today. The roadmap lists "web UI" only as a later item
(`Project Brain - Phased Build Roadmap.md`, Phase 6).

## What the owner decided (2026-12-20)

1. **Vault** means a vault-style view inside the UI that reads the SQLite store. No markdown files are
   written. The store stays the only source of truth. (The rule that Project Brain data never goes under
   `D:/APPDEV/vault` or `D:/APPDEV/vaults` is untouched.)
2. **Changes** from the UI are limited to owner actions the CLI already has. No new write paths. No
   editing of entry text.
3. **Forget and session delete stay CLI-only**, because they cannot be undone.
4. **Visual map**: both pictures, the memory graph first, the system flow second.
5. **Surface**: a local web page on 127.0.0.1, started by a `brain ui` command.
6. **Front-end**: a separate React app in its own `ui/` folder, talking to a local API in the brain
   package.
7. **Owner proof**: `brain ui` starts only from a real terminal, prints a one-time link, and keeps its
   secret in memory. Each change shows a confirm dialog with the exact text.
8. **Audit label**: UI changes say `owner-ui` in the audit log only. The `proposal.decided_by` and
   `review_item.settled_by` columns keep `owner-cli`. No store migration.
9. **Private projects**: the UI is owner-proven, so it shows every project, private ones labelled
   "private".
10. **Tree by source**: the vault tree can also be arranged by where data came from, "like a VS Code
    directory tree": project, then the host and session that supplied it.
11. **Sensitive items**: a "show text" button reveals a sensitive item's text for that page view; after
    that, changes to it are allowed.

## Goals

- Browse everything the store holds, laid out like a vault: a folder tree, a page per item, backlinks.
- See how items connect in a graph, and how the system's parts connect in a flow diagram.
- Search entries and session history by text.
- Do routine review from the page: the review queue, proposals, marks, disputes, archive.

## Non-goals

- Writing markdown or any other files (export stays the existing `brain export`).
- Editing entry text, creating entries, or any write the CLI does not already have.
- Forget, session delete, project removal, grants, setup, install, import: all stay in the CLI.
- Remote access, accounts, more than one user, a desktop app, a Vision OS panel. The page may be
  embedded by Vision OS later; nothing here is built for that.
- Live push updates. The page refetches when a view is opened and when the owner presses refresh.

## Anti-goals (would make this a failure even if it works)

- Opening the UI migrates or otherwise alters the real store.
- An agent, another local program or another web page can make an owner change through the UI server.
- The UI shows text the CLI would hide (sensitive entries, private projects, host ids, paths, transcript
  pointers).
- The UI becomes a second implementation of a store rule, so the CLI and the UI can disagree.

## Constraints found in the code

- **Every ordinary service read can migrate the store and writes trace rows.** `read()` and `write()`
  in `src/service/brain-service.ts` both go through `openDb`, which runs pending migrations, and reads
  add `retrieval_trace` rows. There is no read-only service mode. `readIfCurrent` and `agingPreview`
  are the existing patterns for a guarded or read-only open.
- **`pnpm build` goes live at once.** Claude Code reads `plugin/` in place from this working tree, and
  `plugin/server/brain.mjs` is tracked in git. So the work is done in a worktree and tested against a
  copy of the store, as in earlier waves.
- **Nothing proves an HTTP caller is the owner.** Owner identity today is the CLI transport plus a real
  terminal (`ownerAtTerminal()`, `src/cli/main.ts`) plus a typed `yes`. Owner methods write the actor
  `owner-cli`.
- **Session text search does not exist.** `session_record_fts` is filled on save but nothing queries
  it. `brain search` covers entries only, at most 8 hits. `listSessions` returns at most 20 sessions of
  one project.
- **No list methods** exist for disputes, skills, or proposals on their own.
- **Output is not redacted at print time.** Text is cleaned when it is written. On output the code
  honours the `sensitive` flag, checks private-project access (`assertReadable`), and strips host
  session id, cwd and transcript pointer from sessions (`publicView`).
- The root `tsconfig.json`, `vitest.config.ts` and `eslint.config.mjs` do not cover a `ui/` folder
  correctly as they stand; there is no pnpm workspace file.
- The repo pins exact dependency versions and has two runtime dependencies.

## Approaches considered

1. **Built into the brain package.** Plain TypeScript front-end bundled by the existing esbuild step,
   one small graph library. One build and almost no new dependencies; plainer components.
2. **Separate React app (chosen by the owner).** The same local server and API, with a React + Vite
   front-end in `ui/`. Richer components and easier to grow. Costs a second build, a second lockfile
   and many new development dependencies.
3. **Static snapshot file.** One self-contained HTML file. Nothing to attack, but read-only and stale
   at once, so the owner actions would have stayed in the CLI.

The owner picked 2. To keep its cost down: the React app's dependencies are build-time only, the built
files are static, and the brain bundle gains no runtime dependency (the server uses `node:http`).

## Design

### Parts

```
browser (React app, static files)
   |  fetch, same origin, secret header
   v
brain ui server (node:http, 127.0.0.1, inside brain.mjs)
   |-- read side:  UI queries, read-only connection      --> brain.db
   |-- write side: existing owner service methods        --> brain.db
```

- `src/ui/` (new, in the brain package): the HTTP server, the routes, the read queries, the owner
  check. Bundled into `plugin/server/brain.mjs` like everything else.
- `ui/` (new, its own `package.json`): the React app. Its build output goes to `plugin/ui/`, which the
  server serves. `plugin/ui/` is tracked in git on the same terms as `plugin/server/brain.mjs`.

### Starting it

`brain ui [--port N] [--no-open]`

- Refuses unless stdin and stdout are a real terminal, with the same check the owner actions use. An
  agent's shell cannot start it. (my call: there is no read-only mode for non-terminal starts in this
  version; one rule is easier to reason about.)
- Refuses if the store's schema is not the schema this build expects, and says to run any `brain`
  command from the terminal first. **`brain ui` never migrates.**
- Binds `127.0.0.1` only, on a free port unless `--port` is given.
- Makes a random secret, kept in memory only, never written to disk or logs. Prints one link holding a
  one-time code and opens the browser unless `--no-open`.
- Runs until Ctrl+C. One server per store; a second start says the first is running. (my call)

### Owner proof and request checks

- The one-time code in the printed link is exchanged once for the session secret, which the page keeps
  in memory (not in local storage, not in a cookie). Reloading the page needs a fresh link from the
  terminal (`brain ui` prints a new one when Enter is pressed). (my call: memory only, so a second tab
  or another page on the machine cannot pick it up.)
- Every API request must carry the secret in a header. Compared in constant time.
- Every request's `Host` must be `127.0.0.1:<port>` or `localhost:<port>`, and `Origin`, when present,
  must match. This stops other web pages and DNS rebinding.
- No CORS headers are sent. Static files get a strict content security policy: own origin only, no
  inline script.
- Changes are `POST` with a JSON body. Each change's body carries the hash of the text the owner was
  shown in the confirm dialog; the server recomputes it from the store and refuses on a mismatch, so a
  change cannot land on something other than what was shown. This mirrors the chat approval tickets.
- Changes made through the UI write `owner-ui` as the actor of their `audit_event` rows only. The
  `decided_by` and `settled_by` columns have fixed `CHECK` lists and several code paths branch on the
  literal `owner-cli` (`src/learning/proposals.ts`, `src/learning/why.ts`), so those keep receiving
  `owner-cli` and behave exactly as a CLI decision does. No migration. The owner methods gain an
  optional audit-actor argument and nothing else. `brain why` will not tell a UI decision from a CLI
  one; the audit log will. (owner's decision)

### Read side

A new module of read-only queries for the UI, on a connection opened read-only. It does not go through
the service's `read()`, so it cannot migrate and writes no trace rows.

It must apply the same visibility rules as the CLI, by calling the existing functions, not by copying
them:

- sensitive entries, and proposals whose text or target is sensitive, appear in every list, search
  result, graph and page as a placeholder with id and type, never their text. The one exception is the
  reveal route below;
- private projects are shown in full, as the CLI's owner paths (`ownerQueue`, `why`) show them, with a
  "private" label on the project and its items. The folder rule of `assertReadable` is not applied,
  because every UI request is owner-proven;
- sessions go through `publicView`;
- deleted (tombstoned) entries do not appear.

Text from the store is always rendered as text, never as HTML.

**Reveal.** A sensitive item's page has a "show text" button. It calls one route that returns that one
item's text, as `brain entry` does at the terminal. The text is held for that page view only: it is not
cached, not put in the URL, and gone on navigation or refresh. Each reveal writes an audit row
(`owner-ui`, the item id, no text); this audit row is the one write the read side makes. Search
snippets, lists and graph labels never carry sensitive text, revealed or not. Change buttons on a
sensitive item are disabled until its text has been revealed in that page view, and the confirm hash is
then taken over the revealed text. (owner's decision; the audit row and the page-view limit are my
calls.)

Queries the UI needs, beyond what exists:

- list entries with filters (project, type, scope, state, critical, unconfirmed), paged;
- list proposals, disputes, skills, handoffs, findings;
- list sessions without the 20 cap, paged, with filters (project, host, date range, status);
- **session search**: a `MATCH` query on `session_record_fts`, returning record id, title, a short
  snippet, session, project and date;
- entry search without the 8-hit cap, paged (same `entry_fts` and ranking);
- graph data (below);
- system-flow counts (below).

### Write side

Each UI change is a thin route over one existing owner method. No rule is reimplemented.

| UI action | Existing method |
|---|---|
| Approve / reject a proposal (incl. conflict choice) | `ownerDecide` |
| Undo a decision | `ownerUndo` |
| Mark helpful / harmful | `ownerMark` |
| Confirm / contradict an entry | `ownerSignal` |
| Archive an entry | `archiveEntry` |
| Open / settle a dispute | `openDispute`, `settleDispute` |
| Reinstate an entry | `reinstate` |
| Close a review item | `ownerCloseItem` |
| Verify a finding | `ownerVerifyFinding` |

The link warning the CLI shows before a change (`linkWarning`) is shown in the confirm dialog.
Batch approval, weekly review, dependency edits, promote, skill notes and hand-off state are left out
of this version. (my call: the table covers the daily review loop; the rest can follow.)

These writes use the service's normal `write()`. The start-up schema check means that path has nothing
to migrate.

### Pages

Left: the vault tree. Centre: the page. Right: backlinks and details. Top: search, project filter.

```
+----------------------+--------------------------------------+--------------------+
| Project Brain    [v] |  search...                 [Refresh] |                    |
+----------------------+--------------------------------------+ Linked from (4)    |
| > Decisions    (61)  |  decision · project · critical       |  rec-3a15..-4      |
| > Facts        (140) |  Owner 2026-12-04: vision wave 3 ... |  pwm-..-12-04-8    |
| > Procedures   (38)  |                                      | Links to (2)       |
| > Constraints  (22)  |  confidence 4 · revision 2 · aged no | Evidence (1)       |
| > Skills       (9)   |  triggers: wave 3 go live, ...       | History (2 revs)   |
| > Sessions           |                                      |                    |
| > Documents    (294) |  [Confirm] [Contradict] [Archive]    |                    |
| > Review queue (7)   |  [Mark...] [Dispute...]              |                    |
| -------------------- |                                      |                    |
|   Graph              |                                      |                    |
|   System             |                                      |                    |
+----------------------+--------------------------------------+--------------------+
```

1. **Vault** (home). The tree has two arrangements, switched at its top, and behaves like a VS Code
   folder tree (expand, collapse, keyboard arrows):
   - **By kind** (shown above): project, then decisions, facts, procedures and so on.
   - **By source**: project, then host (Claude Code, Codex, OpenCode, Antigravity, MCP, owner), then
     session, then what that session supplied: its records, the proposals and entries that came from
     it (`proposal.session_id`, `learn_write.session_id`, `result_entry_id`), and its documents
     (`artifact.session_id`). Items with no session (seeded, imported, owner-entered) sit under
     "owner / seed". The store records the host of a session but not the model, so there is no model
     level; adding one would need the hosts to report it and is out of this version. (my call)

   Lists and the tree can be sorted by date, kind, host and project.

   A page shows one entry and names its source (host, session, date). A page shows one entry: text, type,
   scope, state, confidence, triggers, revision history, evidence pointers, what it replaced, what it
   disputes, its decision or skill record, and the buttons for the changes above.
2. **Sessions.** A list by date with host, project, status and title; a text search box over session
   records; a session page with its checkpoints and records (achieved, decisions, open items, linked
   entries and documents).
3. **Documents.** Tracked artifacts with versions and the sessions and entries that point at them.
   Content is shown through the existing `getArtifact` rules.
4. **Review queue.** Open items with the proposal text, the "why" report, and approve / reject / close.
5. **Graph.** The memory graph (below).
6. **System.** The flow diagram (below).

### Memory graph

Nodes: projects, entries, sessions, session records, documents, open proposals.

Edges, all from data already stored:

| Edge | From |
|---|---|
| replaced by | `entry.superseded_by` |
| variant of | `entry.variant_of`, via `variantLinks` |
| depends on | `entry_depends` |
| disputes | `dispute` |
| evidence | `evidence_reference` (kinds entry, artifact, session-record) |
| belongs to | `project_id` on entry, session, document |
| record of | `session_record.session_id` |
| mentions | `session_record.body` lists of entries and documents |
| proposes | `proposal.target_entry_id`, `result_entry_id` |
| produced in | `artifact.session_id` |

Default view is one project. Filters by node kind and edge kind. Clicking a node opens its page; a
page has a "show in graph" link that opens its neighbourhood (two steps). The whole-store graph is not
loaded at once: the server returns one project or one neighbourhood per request. (my call)

### System flow

A fixed diagram of the machine, with live numbers on it:

```
hosts                      hooks / MCP           store                 out
Claude Code  ─┐
Codex        ─┤   session start, prompt,     entries, sessions,    context packs,
OpenCode     ─┼─> pre-tool, stop, MCP    ─>  documents, review ─>  index, notice
Antigravity  ─┤   tools                      queue, traces         board, hand-offs
Hermes (MCP) ─┘
```

Each box shows counts from the store (sessions per host in the last 7 days, entries by state, open
review items, open hand-offs, traces in the last 7 days) and links to the matching list. Which hosts
are installed comes from what `brain hosts` already reports. The diagram's shape is drawn by hand in
the app, not generated. (my call)

### Front-end stack (my calls; the owner chose React + Vite)

- React, Vite, TypeScript, a router, one graph library for the memory graph. The system flow is plain
  SVG.
- No component kit and no CSS framework in this version: a small hand-written stylesheet, light and
  dark by the browser's setting.
- Exact pinned versions, as in the root package. Library versions and APIs are to be checked against
  current documentation when the plan is written.
- `ui/` has its own `package.json`, lockfile, `tsconfig.json`, lint and test setup. The root lint,
  type-check and format commands must keep passing; the builder decides between a pnpm workspace and
  excluding `ui/` from the root configs.
- Keyboard use and screen-reader labels are part of done for every page; the graph has a list view of
  the same nodes and edges as its accessible alternative.

## Testing

- Server: unit tests on a temp store (`testBrain()`): start refused without a terminal; start refused
  on an old schema and the store file unchanged afterwards; requests refused without the secret, with
  a wrong `Host`, with a foreign `Origin`; one-time code works once; change refused on a shown-text
  hash mismatch; each change route calls its owner method and the audit row says `owner-ui`.
- Read side: sensitive text and deleted items never appear in any list, page, search result or graph
  response; private projects appear with their label; a full read pass leaves the store file and its
  trace tables unchanged.
- Reveal: returns the text of one sensitive item, writes one audit row without the text, and is
  refused without the secret; a change to a sensitive item is refused unless its hash matches the
  revealed text.
- Tree by source: an entry approved from a session's proposal appears under that session; a seeded
  entry appears under "owner / seed".
- Session search: finds a record by a word in its title and in its body.
- Front-end: component tests for the tree, a page, the confirm dialog; one end-to-end run against a
  server on a seeded temp store.
- Before going live: the whole UI run against a copy of the real store, then the owner's go, as with
  earlier waves.

## Delivery

One wave, built in a worktree, in this order, each step usable on its own:

1. Server, owner proof, read queries, and the Vault, Sessions (with search) and Documents pages:
   read-only.
2. Review queue and the entry-page changes.
3. Memory graph.
4. System flow.

The owner sees it after step 1 and again at the end, before it is merged.

## Left to the builder

- The graph library and router, and whether `ui/` is a pnpm workspace member.
- Route names and response shapes.
- Page layout details, colours and type.
- How the read queries are split into modules.
- Paging sizes.
