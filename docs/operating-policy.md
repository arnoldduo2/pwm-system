# Project Brain — operating policy

Status: **approved by the owner on 2026-11-23** (Phase 0, slice 0.3; owner decisions of 2026-11-20, 2026-11-23
recorded below). Enforced by the code and tested by the benchmark and safety suites. Changed by owner
decision on 2026-11-29: the project's position for status questions (section 8d) and unanswered dialogs
(section 8e).

## 1. Where data lives

- During the build the store is `D:\APPDEV\Agents\pwm-system\.project-brain\` (git-ignored). Nothing is written
  outside this project folder.
- The real location is chosen by the user when the product is installed (Phase 4 setup command). It is a
  setting, never a hard-coded path.
- Never store Project Brain data under `D:\APPDEV\vault` or `D:\APPDEV\vaults`: those folders are committed and
  pushed to a VPS by the VISION sync script.
- The store is local only. No cloud sync, no network calls from the core.
- The folder rules (no vault, no host plugin folder, no Windows or program folder, a full local path, no
  network share) are checked by `brain setup` and again whenever a store is resolved, whether `--store`,
  `PROJECT_BRAIN_HOME` or the config file names it. Setup also refuses temporary folders and source checkouts.
- `brain setup` records the store the owner confirmed in `~/.config/project-brain/store-history.json`. When
  the config file names another store, every session starts with "Project Brain store changed from A to B;
  confirm with brain setup at a terminal", and `brain doctor` reports it as a problem. Without a terminal,
  setup refuses to start over while any trace of an earlier setup remains (that record, the `brain` command's
  receipt, the Claude Code install receipt, or a store in the default folder).
- Honest limit: an agent or program running as the same Windows user can still edit these files, including
  the record, the receipts and the config file. These checks make a changed store visible and stop the
  one-call shell route; they do not make a change impossible. Only the owner reading the session-start line
  and `brain doctor` closes that gap.

## 2. Scope ladder and visibility

| Rung | Holds | Read by |
| --- | --- | --- |
| `instance` | User preferences, house rules, machine facts, project directory, known hosts | Every session on this instance |
| `domain` | Knowledge for a type of project (a stack or kind of work) | Projects tagged with that domain |
| `project` | Decisions, procedures, constraints, plans of one project | That project; others only by explicit named lookup |
| `area` | Module or folder knowledge inside a project | Tasks that name that area |

- A session's project is derived from the registered root that contains its working directory, never from a
  project id supplied by the agent.
- Automatic context packs contain the current project plus matching `domain` and `instance` knowledge only.
- Explicit cross-project lookup (the user asks about another project and a tool names it) is allowed,
  read-only, labelled with the source project, and recorded in the retrieval trace.
- A project may be marked `private`: it appears in the directory by name only and its content is refused to
  other projects. It is readable only from a session the host itself placed in that project (the folder the
  server was started in, or the folder a hook reports). A folder an agent names in a tool call can select an
  ordinary project but never opens a private one. This guards against accidents between sessions; it is not
  protection against a program that reads the store file directly.
- Writes never cross projects.

## 3. What may become trusted memory

Owner decisions of 2026-11-20, including the two taken after the Phase 3 reviews (in-chat approval is
limited; a grant works inside its agent only). This section replaces the earlier rule that only the owner
makes knowledge trusted.

### 3.1 The rule

- Knowledge becomes trusted through an approved proposal, with one narrow exception (owner decision of
  2026-11-30, wave 4): the session-end learning pass (3.12) may write an ordinary fact or procedure at once,
  inside hard limits, and what it writes is **unconfirmed**. Any agent may propose; nothing a proposal says
  is in a context pack, a search result or a constraint lookup until it is approved. Two things show part of a
  waiting proposal first, each marked as not approved: the notice board (3.10), and the check before a command,
  for a constraint proposed after a command was blocked (3.9, owner answer of 2026-12-04).
- An unconfirmed entry is shown as unconfirmed wherever it appears, counts for at most confidence 3, ranks
  after confirmed entries of the same match, and is never a decision, a critical constraint, a sensitive
  entry, an instance or domain entry, or something that replaces another entry. It stops being unconfirmed
  only when the owner approves it (the weekly review sets source `stated`, confidence 5), edits it or
  restates it at a terminal. An agent restating it never confirms it.
- An approval comes from the owner, or from an agent the owner has given the approver role, inside the limits
  in 3.3. A person is needed only where such an agent may not decide or is not sure.
- The owner decides at an interactive terminal (`brain review`, `brain approve`, `brain reject`). Approval in
  chat, by answering the host's own prompt, is a convenience for ordinary knowledge only (3.7).
- Nobody decides their own work: an agent never approves or rejects a proposal from its own session, and
  never reviews an item its own session raised, a mark it made or an entry it proposed.
- Sources are the user's own statements (`stated`) and the agent's own observed actions (`observed`); the
  learning pass may also keep what the agent inferred from those (`inferred`, confidence 2). File, web, email,
  transcript, RAG and tool content may be attached as evidence pointers only, and stay unverified. The same
  rule holds for a mark on an entry.
- Entries are never overwritten. Every change is a new immutable revision plus an audit event. A decision
  changes only on a new decision; the old one is superseded, never edited. Every write of the learning pass
  is logged and can be undone entry by entry (`brain undo`; 3.12).
- Rejected text is remembered by its hash and is not learned again in that scope; `brain undo` lifts that.

### 3.2 Roles

| Role | Who | May |
| --- | --- | --- |
| contributor | Any agent with no grant | Propose, mark entries it used, save session records, read what its scope allows |
| reviewer | An agent holding a reviewer grant (the plugin's `brain-reviewer` is meant to be given one) | Everything a contributor may, plus read the review queue and assess its items: settle marks, escalate |
| approver | An agent holding an approver grant | Everything a reviewer may, plus approve or reject proposals within 3.3 |
| owner | A person at an interactive terminal | Everything |

A person answering the host's own permission prompt in chat may approve or reject ordinary knowledge only
(3.7); everything else needs the terminal.

Who is acting is never taken from what an agent types. The session is the one the transport supplies; the
role is the grant the process presents; the folder is the one the host reports. Every proposal, mark and
assessment records two identities: the host session the MCP server adopted, and the server process itself.
"Your own" matches either, so a change in which host session the server adopts does not open a way round.
When a call cannot be tied to a session at all, it is treated as the caller's own and refused.

### 3.3 What an approver agent may and may not decide

May approve or reject, when the proposal is not from its own session: a new entry, a revision, a supersede
or a pitfall, where the entry is a fact, procedure, skill or non-critical constraint at `project` or `area`
scope.

Must leave to the owner (the service refuses the decision and raises a flag instead):

- any decision entry, any critical constraint, anything at `instance` or `domain` scope, and any promotion
  up the scope ladder;
- anything sensitive: a sensitive new entry, a change to an entry whose text is withheld, and any change of
  the `sensitive` setting. Sensitive text is never shown in a prompt or a review item, so whoever answered
  would be deciding blind;
- a conflict between a proposal and an existing entry;
- on an entry with an open dispute: any supersede or pitfall; a revision or import edit that changes more than
  its wording (text, triggers, examples, `fits`), such as `verify`; and any revision of a side now trusted
  below 2, since revising confirms it afresh. Each could answer the dispute, or let a check settle it;
- privacy deletion (`forget`), `undo`, and archiving an entry;
- confirming an unconfirmed entry (3.12): approving or editing one in the weekly review, or `brain confirm`.
  An approver agent may approve a proposal the learning pass queued, like any other, but nothing an agent
  does makes an entry written by the pass confirmed;
- a phase-zero batch (3.12): each decision in it is a decision, so it is the owner's, at a terminal;
- anything it is not sure about. Escalating is always available and is never counted against it.

The learning pass itself (3.12) is not an approver and decides nothing. It may write, without approval, only
what 3.12 lists. It never writes: a decision, a critical constraint, an instance, domain or area entry, a
sensitive entry, anything that replaces another entry, or anything into a project other than its session's
own; so a private project's knowledge cannot cross into another project through it.

### 3.4 Grants

- The owner creates a grant at an interactive terminal: `brain grant <approver|reviewer> <name>
  [--project <id>]`. Each grant has a name, a role and a reach: one project, or every project that is not
  private. A private project is covered only by a grant that names it.
- The command prints the grant's token once. Only its hash is stored; the token cannot be read back.
- A grant works **inside the agent it was given to, and nowhere else**. The agent presents it through the
  environment variable `PROJECT_BRAIN_GRANT` in **that agent's own MCP server configuration** (the `env` of
  the server entry its host starts). It is never set in the shell environment: from there every program the
  user runs, every other agent and every shell tool call would inherit it.
- The command line never uses a grant. `brain approve` and `brain reject` are the owner's, at an interactive
  terminal, whatever `PROJECT_BRAIN_GRANT` holds. An approver agent decides only through its own server's
  `decide_proposal`, where its session can be told; a reviewer agent assesses only through `assess_item`.
- The service looks the grant up on every call, so `brain revoke <name>` ends it at once. An unknown or
  revoked token means contributor.
- `brain grants` lists grants, never tokens. Creating, listing and revoking need the owner at a terminal.
- Every decision made under a grant records the grant's name and the deciding session, and `brain why <id>`
  shows them.

### 3.5 The review track

- One queue holds three kinds of item: a discovery (a proposal waiting for a decision), a mark (feedback on
  an entry that needs a second look) and a flag (something only the owner settles).
- A helpful mark is applied at once. A harmful mark carries a severity from 1 to 5, lowers the entry's
  standing in proportion, and opens a review item. One mark per entry per session; a session's mark on an
  entry it proposed is recorded but not counted; a mark never crosses projects.
- Harmful marks under review from three separate sessions, or one of severity 5, take an ordinary entry out
  of automatic context until they are reviewed. It stays readable on request, with a note. A critical
  constraint, a decision and a bedrock fact are never taken out: they stay in packs, shown as reported, and
  the report goes straight to the owner as a flag.
- A reviewing agent's verdict is confirm, reject or escalate, with its reasoning. On a mark it settles the
  mark. On a proposal it is advice only: the proposal stays open. A reviewing agent cannot approve, reject,
  withdraw, archive, supersede or revise anything, by any sequence of calls.
- An item goes to the owner when the reviewer escalates it, when confirming a report would keep an entry out
  of use (only the owner retires or restores an entry), when the entry is critical or protected, and when a
  second reviewer from a different session contradicts the first. In that last case a struck-out harm report
  counts again until the owner decides.
- The owner settles any item in `brain review`, and their word is final. Archiving an entry, or approving
  its replacement, closes its open items as retired.
- Every item, assessment and outcome is an audit event.

### 3.6 Honest limits

- A grant keeps agents that were not given a role from approving or reviewing. It is **not** protection
  against a hostile program running as the user: such a program can read the configuration or environment
  that holds the token, or the store file itself.
- "The owner at a terminal" means a process whose input and output are both an interactive terminal, plus a
  typed confirmation. It stops an agent's shell tool from approving, marking as the owner, archiving or
  forgetting. It does not stop a program that can drive a terminal.
- Approval in chat is **a convenience, not a security boundary** (3.7). An agent with a shell can run the
  hook command itself with made-up input and so obtain a ticket. That is why chat may decide ordinary
  knowledge only, why the ticket is bound to one host session and lasts a minute, and why such approvals are
  recorded as `owner-chat-unverified`. Where it matters, the owner decides at a terminal. The guarantee of
  the real path is that a person is asked, not that they read what they are shown.
- Reading without a terminal trusts the folder the process really runs in. `--cwd` is then only a claim: it
  can select an ordinary project, never open a private one.
- Session identity is the MCP server process (or the host session it is attached to). A chat that is
  resumed under a new identity is a different session to these rules: it could mark an entry twice, or
  review something it raised earlier. Daily caps, the weight of one mark and the reversibility of every
  outcome bound what that can do.
- Standing is worked out from marks made by agents. The review track and the owner's own marks correct it;
  it is a ranking hint and a warning, never a reason by itself to delete knowledge.
- Duplicate detection and the block list compare words in order. The same words in another order ("npm
  instead of pnpm", "pnpm instead of npm") are treated as a different statement: never counted as a
  confirmation and never blocked by the other's hash; they go to review. A rejected or forgotten text that
  comes back with its words reordered is therefore not blocked automatically, because the block list keeps
  hashes, never the text to compare against.
- `PROJECT_BRAIN_HOST` is an **unauthenticated claim**. It is read from the MCP server's own launch
  environment, and nothing proves who set it. An agent running as the same user can start its own
  `brain mcp` with `PROJECT_BRAIN_HOST=claude-code` in a folder where one Claude Code session is live, and
  that server then adopts the session: its writes are filed under it, and it may spend a chat-approval
  ticket written for it. What limits this today:
  - adoption happens only from the host the launch environment names, and never from `mcp` rows, so a
    server that names no host, or another host, adopts nothing;
  - with two or more live host sessions in the folder nothing is adopted, and chat approval refuses;
  - a chat-approval ticket is bound to the exact text the host's prompt showed, to one proposal, action and
    host session, lasts 60 seconds and is spent once, and chat may decide ordinary knowledge only (3.7).
  A per-session secret handed out by the session-start hook (a nonce the server would have to present)
  would close this; it is recorded for a later phase and not built.

### 3.7 Approval in chat

- Offered only where the host is known to put its own permission prompt in front of the approval tools
  (Claude Code with the plugin's hook). The tools carry the host's "needs the user" marker as well.
- Decides **ordinary knowledge only**: what an approver agent may decide (3.3). A decision, a critical
  constraint, a conflict, anything sensitive, anything at `instance` or `domain` scope and any promotion
  are refused in chat, before any prompt, with a note to use `brain approve` at a terminal.
- The host's hook shows the exact text and writes a ticket for that proposal, action, text and host
  session. The ticket lasts 60 seconds and is spent once. The MCP server that spends it must be attached to
  that same host session; when it cannot tell which session it belongs to (none live in the folder, or
  more than one), it refuses. The refusal says which: no live Claude Code session in the folder, several
  open on the project ("close the others"), or a server Claude Code did not start; each names the
  terminal command (`brain approve <n>`, `brain reject <n>`, or `brain review` for a conflict).
- The hook asks only in the modes where Claude Code is known to show its prompt (`default`, `acceptEdits`,
  `plan`). From a subagent, in `auto`, `bypassPermissions` or `dontAsk` mode, or when the mode is missing
  or unknown, it denies instead, says which of these applied, and names the terminal command; for a mode
  it suggests switching back to default mode. No ticket is written in any of these cases.
- Such approvals are recorded as `owner-chat-unverified`, with the host session, and `brain why` says so.

### 3.8 How memory ages

- **Effective confidence** is how far an entry is trusted now. It starts from the confidence of the current
  revision, moves with the signals sent since that revision was confirmed, and, for a drifting fact, loses
  one point for every 45 days in which nothing confirmed it. It is worked out on every read and never
  written into a revision. Bedrock facts, decisions (the type and the stability) and critical constraints
  never decay.
- Confirmed means a passed check, a confirming signal or a helpful mark. A drifting fact that nothing has
  confirmed for more than 45 days is shown as possibly stale.
- **Nothing is confirmed by an agent while it is disputed** (owner decision of 2026-12-01). A signal or a
  helpful mark that an agent (or the review agent) makes while a dispute names the entry is recorded, and a
  helpful mark still counts as praise, but it never moves the entry's effective confidence or the time it was
  last confirmed: not during the dispute, and not after it is closed or retired. This covers reports against
  the entry too. What agents report before the dispute opens or after it closes counts as usual. The owner's
  confirmations and contradictions count at any time, checks count at any time, and harmful marks hold an
  entry back exactly as before.
- Old marks count less, halving every 90 days, only on drifting entries that are not of type decision; on
  everything else they keep their full weight (owner decision of 2026-12-01). Who can be taken out of packs
  by harm reports is unchanged.
- **Signals** come only from something that happened: the user accepted a result unedited, approved it at
  review or restated it (confirming); edited it back, overrode it or rejected a proposal that rested on it
  (contradicting); or a pointer was unhelpful. An agent sends them with `report_signal`: one per entry per
  session, 30 a day, never for an entry its own session proposed, never across projects, never from content it
  only read. A confirmation adds one point up to 5. A contradiction takes one point: an agent's report step
  itself stops at 2, the owner's (`brain contradict`) at 1. The points a drifting fact has lost to age are
  subtracted afterwards, so the two add up: a report on an old fact can leave it below 2, and so out of packs
  and the index (owner decision of 2026-12-01). Signals do not move bedrock facts, for agents or the owner.
  No signal changes an entry's text.
- **Checks.** The only check Project Brain makes itself is `path-exists: <path>` in an entry's `verify`
  text: it asks whether something is at a local path, reads and runs nothing, and never looks at a network
  or device path. Any other `verify` text is a note for the reader and is never executed. At most 16 entries
  are checked per read, and looking stops after one second (a single look that hangs cannot be cut short): an
  entry not reached gets no result. A failed check is shown with the entry; a failed bedrock fact raises one flag for the
  owner. A check that cannot be written down never stops a pack.
- When the drive or volume root of a path is not there, or the project folder it stands on (the one a relative
  path belongs to, or any registered project folder an absolute path lies under), the check gives **no result**: nothing is recorded, flagged, archived or settled. One line in the pack and at
  session start says what was not found (owner decision of 2026-12-01). It names only the drive or project folder,
  and only for knowledge that may be read there; a sensitive entry never puts anything in it, and the folder
  of a private project, or one inside it, is named only to a reader in that project.
- When the owner records that an entry rests on a bedrock fact (`brain depends`) and that fact changes, the
  drifting dependents are marked to be checked again.
- **Disputes.** Two entries recorded as disagreeing (`brain dispute`, or `--dispute` when deciding a
  conflicting new entry) are offered together and marked, and the reader is told to ask the user. The owner
  answers with `brain settle <winner> <loser>`.
- **Two changes of state happen without an approval**, and no others:
  1. a drifting fact whose effective confidence has reached 0 is archived at the start of a session, unless
     its check passes;
  2. a dispute is settled when one side's check passes and the other's fails, and only if the side that gives
     way is an active drifting fact of the same scope that is not a decision, critical or sensitive.
  Neither touches an entry from which an active critical entry can be reached through variant links (either
  direction, any number of steps): it stays for the owner, and `brain aging` lists it as held back.
  Both keep the whole history, are audit events, and are undone with `brain reinstate <id>`. `brain aging`
  shows what the next sweep would archive, and the other entries (not critical, effective confidence under 2)
  that packs leave out, and changes nothing. A sweep stops archiving once about three seconds have passed,
  after at least one entry; the rest wait for the next session start.
- **Variant links move with a replacement** (owner decision of 2026-12-01). Whatever replaces an entry (a
  supersede, a pitfall, a promotion, a settled dispute; decided by the owner, an approver agent, chat or a
  check) is followed as holding the old entry's variant links, as a variant of its parent and as the parent of
  its variants, through any number of replacements. Nothing stored is rewritten: `variantOf` keeps the entry
  it was declared against (export and `brain why` show that), and the links are worked out on each read; a
  read walks each entry once, so there is no circle to follow. Scope, privacy and sensitivity are judged at
  each read as before: a link never shows an entry to a reader who may not read it.
  - `brain undo` of a replacement gives the links back to the restored entry, together with the links made
    to the replacement in the meantime. The entry that takes them is the one the approval itself replaced, not
    one the replacement took the place of later. A link the undone proposal declared for its own entry goes with
    it, until the owner reinstates that entry: from then on it keeps the link, whatever happens to it later. An
    undo made after a reinstatement counts as usual.
  - `brain reinstate` of a replaced version gives it the links again, old and new. Reinstating the loser of a
    dispute gives it its own links back; links made to the winner afterwards stay with the winner.
  - What moves is the link, not the wording that led to it. A replacement or a settlement whose wording differs
    keeps the critical rule reachable **from the replacement**, not from the tasks that matched the old wording.
  - **Where a link cannot move**, the critical rules concerned stay active, and the owner is warned, with the
    rules named, before confirming: when archiving an entry that leads to a critical rule (`brain archive`,
    or retiring in `brain review`), forgetting one (`brain forget`), or removing a project whose entries lead
    to a critical rule outside it (`brain project remove`); when an undo leaves nothing to take the links; and
    when `brain settle`,
    `brain approve`, `brain undo` or `brain reinstate` puts in an entry's place one that is sensitive, or
    that not every reader of the old one can read. In `brain review` such a step needs a further yes.
    A warning names rules by id only; a sensitive rule, or one of a private project other than the one the
    step is about, is counted and not named.
    Approver agents and chat cannot make these cases: promotions, conflicts, disputes, sensitive text, undo,
    archiving, forgetting and project removal are the owner's.
- `brain reinstate <id>` is the owner's, at a terminal. It brings back an archived entry, or puts a replaced
  version back in place of the one that replaced it, and counts as a passed check. An entry that lost a
  dispute, to a check or to the owner's answer, comes back beside the winner and retires nothing, and no
  reinstatement of an earlier version retires such a winner (owner decision of 2026-12-01). The command then
  says that both are active, and how to record the dispute again.

### 3.9 Constraints, hand-off and action tiers

- A constraint may carry a **command rule**: up to twelve commands as words (program and subcommand, never a
  pattern), one action (`hand-off`, `ask-first` or `never`) and optionally what to do instead. Changing or
  removing an existing rule is decided at a terminal.
- **Tiers** are decided from the command text; the store does not change them. Tier 2 is a fixed list of
  deletes, publishing and pushing, sending, paying and changing the system, and anything that was not fully read:
  a program named only as it runs (`$CMD`, `$(...)`, `& $tool`, `pwsh -EncodedCommand`), something unterminated,
  a shell fed by a pipe, a here-string or a here-document, more than four wrappers, a command over 20,000
  characters, or parts after the first 500. MCP tools are ranked by their name alone.
- **What is read.** Wrappers are followed to four deep, however they are written. PowerShell text that opens with
  a quote and is not called is a value; what runs inside it is read. The patterns of a bash `case` are not
  programs. A bash program whose folder alone is a variable (`"$VENV/bin/python"`) is judged by its name. In
  `cmd`, `if`, `for`, `call`, `start` and `@` are followed, and an `if` or `for` that is not understood (and any
  `for /f`) is unread. If reading, ranking or matching a command fails, the check asks (refuses where no prompt
  is shown) and does not stay silent.
- **Temporary files.** Every delete is tier 2 except when all its targets are literal paths inside the operating
  system's temporary folder (owner answer of 2026-12-04). The exception is applied by shell, and anything it does
  not know counts against it. PowerShell: only recurse, force, verbose, confirm, whatif, debug, path switches and
  `-ErrorAction` with a plain value; no `-name:value`, no leading or trailing comma, no bracket after the delete,
  nothing piped in. `cmd`: only its own delete switches, and no apostrophe, backtick, caret or exclamation mark. PowerShell
  and `cmd` targets are drive-letter paths. No `rmdir -p`, no `..`, no name ending in a dot or space, no
  `xargs`. Each target's nearest existing part is resolved through links and must still be inside; a link that
  leads nowhere, more than 200 targets, or a command line that also makes a link (`ln`, `mklink`, `New-Item` as
  a junction or symbolic link) ends the exception. A link made by an earlier command between the check and the
  delete, or by a program the check does not know, is not seen.
  A word written as `$'...'`, a `parallel` command, and a command line that also moves, copies or unpacks files
  (`mv`, `cp`, `Move-Item`, `Copy-Item`, `rsync`, `tar` and the like) end it as well, and a `New-Item` of any kind
  other than a plain file or folder, shortened names included, counts as making a link.
- The **check before a command** can only add context, ask or refuse. It has no way to answer "allow", and the
  host's own permission rules always apply. It asks for tier 2 and for an approved `ask-first` or `never` rule;
  an approved `hand-off` rule only adds context. In the Claude Code mode `dontAsk` it refuses and points to
  `request_handoff` instead of asking (`NO_PROMPT_MODES` in `src/config/host-trust.ts`). In `auto` and
  `bypassPermissions` it never asks (owner decision of 2026-12-07, `AUTO_MODES`): a prompt stalled unattended
  sessions, so stored rules are shown as context only. Not run interactively: `default`, `acceptEdits`, `plan` and
  `dontAsk`; `default`, `bypassPermissions` and `dontAsk` were run headless, where `ask` blocked the tool.
  **A command whose hook outlasts its time limit ran** in `auto` (interactive) and `bypassPermissions`
  (interactive and headless): a check that is too slow does not hold a command back there. In `auto`, a command
  the check says nothing about may be allowed by the mode without a prompt.
- A host without that hook, and a tool the hook does not match, is covered only by the agent calling
  `check_action`. Nothing forces it to.
- **A rule that asks keeps asking.** Feedback and age do not silence an approved `ask-first` or `never` rule:
  marks of harm, a fallen confidence or a change of stability leave it asking, shown "under review" where it
  would otherwise have been dropped, until the owner changes or removes it. A `hand-off` rule, which only adds
  context, is suppressed and ages as other entries do.
- **Limits, plainly.** Reading a command is not a sandbox. Out of reach: another interpreter (`python -c`,
  `node -e`, `perl`, `ruby`), a script file or package script, an alias or shell function, a git alias, a command
  sent to another machine (`ssh`), a variable that supplies arguments rather than the program, a program the
  tables do not name, and a different tool. The tier list is not complete. A command that is not asked about is
  not thereby safe or permitted.
- **When the store is not there.** If Project Brain was never set up (or its config file cannot be used), the
  hook says nothing, so nothing is asked, not even what the text alone would call for (section 11). If it is set
  up but the configured store cannot be found (an unplugged drive, a renamed or moved folder), the check still
  asks about whatever the tiers rank as a delete (the temporary-file exception included; MCP tools by name) and
  about anything that was not fully read or could not be checked (owner decision of 2026-12-04). In the modes
  without a prompt it refuses, says that the store is missing and that the owner can run it, and points to no
  hand-off, as none can be queued. No stored rule is read, so every other risky command and every rule is silent.
  `check_action` and `brain check` answer the same way and otherwise give the missing-store notice. Nothing is
  created at the missing place and nothing migrates. The failure hook never creates or migrates a store; with an
  older one it gives its advice and proposes nothing.
- **Learning from a failure.** A command refused for lack of rights, or needing a person, may queue one
  constraint proposal: fixed words for a known class, otherwise the program and subcommand, for the project
  only. No argument, output or error text is stored. Until the owner decides, the check mentions it for 30 days
  as "unconfirmed, seen to fail before"; it never asks or refuses by itself (the command's own tier may).
  A rejected one is not proposed again. A failure that runs into an approved rule is recorded and counts as one
  confirmation per session. A success against an approved `hand-off` rule opens one review item
  (`constraint-passed`) and changes nothing else.
- **Hand-off queue.** `request_handoff` stores the command as written (only Windows line endings become line
  endings) and one line of why. A command that looks like it holds a secret is refused, never redacted, and so is
  one holding control or invisible characters or spaces other than the ordinary one. Where a notice or a context
  line cannot show it exactly, it says so and points to `brain handoff` (`--json` gives it byte for byte; the
  list indents further lines). A hand-off is filed, listed, parked and marked seen under the project of the folder
  the host runs in, never a folder the caller names. At most 20 wait per project. Only the owner, at a terminal, marks
  one done or cancels it (`brain handoff`); an agent may only park its own project's, with a note. Nothing runs a
  queued command.

### 3.10 Notice board and verification

- The notice board is a view over the waiting proposals of one project: findings and pitfalls of the last 14
  days, at most three in a pack, each under the heading that says they are not approved knowledge. It is not
  indexed, matched as knowledge or carried to another project.
- With a task, only findings about that task are shown, never the caller's own, and nothing at all to a caller
  whose session is unknown. Sensitive findings, findings wider than the project, and findings whose evidence is
  content that was read (`file`, `web`, `email`, `transcript`, `rag`, `artifact`) are left to the owner.
- **Verification** records that someone checked a finding: a session other than the poster, with a file or a
  command or test result (kind `file` or `tool`), or the owner at a terminal (`brain verify`). It approves
  nothing, changes no confidence and is shown to the owner on the review item. It is a statement by that
  session, not a proof: Project Brain does not open the evidence.
- "Another session" is the session the brain knows. A second server process started by the same agent cannot be
  told apart from another agent: it can be shown that agent's own finding and can record a verification of it.
  The board is not changed for this; whether it should be is an open owner question.

### 3.11 Skills and decisions

- A skill keeps a record beside it: where it was built, how often it was used, when last, how the recent 20 runs
  went, recent notes and the owner's note. From three runs, 80% success is "proven" and under 50% is "poor". The
  record orders otherwise equal matches and labels the skill; a poor one is also flagged for review. It never
  changes, suppresses or archives the skill. A session may report five times per skill and thirty a day; a
  report on a skill the session proposed is kept and not counted. The note of a run is shown only to the project
  that wrote it, is labelled an unverified report and data, and the exported record leaves out every note that
  belongs to a project. The counts are shared.
- A decision may be approved with a date it takes effect on. Until then the pack shows the date and, for a
  replacement, names the one to follow meanwhile. The class card lists both, each with its date, and labels a
  disputed decision or constraint without naming the other side.
- An export writes over, and removes, a skill's `skill.md` or `record.md` only where the file carries the
  export's own banner; any other is left as it is.
- Only the owner, at a terminal, reverses a decision (`brain reverse <id> --reason`). It is archived with the
  reason; `brain reinstate` brings it back. Agents have no tool for it.
- A new agent can ask for a **class card** of its project (purpose, stack, where things are, decisions in force,
  constraints; at most 600 tokens, a critical constraint that does not fit is named) and, with a role, gets up to
  three more entries that role reads about. On Claude Code a subagent is also given the card as it starts
  (`SubagentStart`, shown to work with probe hooks on 2.1.332).

### 3.12 Session-end learning, the weekly review and phase-zero batches (wave 4)

Owner decisions of 2026-11-30 and 2026-12-08: learning follows the original design with safeguards; it is done
by the host agent at the end of a task, never by a background process; 5 new facts a session and 20 a day.

**`record_learning`.** At the end of a task the Stop ask may invite the agent to call it, 1 to 5 items a call.
Only Claude Code and OpenCode ask for it; other hosts wait. Each item is a `fact` or a `procedure`, with
`source` observed or inferred and a `basis`: `owner-words` (only with a pointer to a session record of this
session in which the owner said it), `own-action` or `repeated-action`. The tool takes no scope, project,
critical, sensitive, stability or entry id: a field that is not in its schema is refused, not dropped.

**What is checked before anything is written** (an item that fails is refused alone, with the reason): the
session is in a registered project; the length; a secret in the text, a trigger, an example or an evidence
pointer; wording that reads as a decision or a rule; an evidence pointer to a web page, an email or retrieved
text; a near-duplicate that is not clearly a restatement; the caps below. The wording check first folds the
text (Unicode compatibility forms, zero-width and other invisible format characters removed), then refuses
a modal or an imperative (must, shall, should, need to, required, mandatory, forbidden, do not, don't, never,
always), a policy or rule word, "decided:", "agreed", "chose", "went with", "use X, not Y" and the older
phrases ("we decided", "from now on"). A refused text is not stored: the agent is told to use
`propose_decision` (or `submit_proposal`). No fact, procedure or trigger may carry a link, a fetch command
(`curl`, `wget`, `iex`) or a pipe into a shell. A `procedure` is words only as well: a backtick, `&&` or a
line that starts with a command is refused too. Bases `own-action` and `repeated-action` need an evidence
pointer to what the agent did.

**What is written.**
- A new fact: confidence 3 (observed) or 2 (inferred), stability `drift`, scope `project` of the session's own
  project, applied at once as an ordinary proposal decided by `system`, so audit, `brain undo` and the export
  work as they do for any entry. A `learn_write` row marks it unconfirmed.
- A restatement of an ordinary entry (a project-scope fact or procedure that is not critical, sensitive,
  bedrock or disputed): one point of confidence, once per entry per session, at most 5 (3 for an inferred
  entry), and never for an entry written in the same session, by the pass or by a proposal. An entry nobody
  has confirmed is not changed at all, so a restatement cannot make it look recently confirmed. Any other
  entry (a decision, a constraint, a skill, an instance, domain or area entry, a bedrock, critical, sensitive
  or disputed one) is left to the owner and not changed.
- A contradiction of an ordinary entry (as above): the new fact is written at confidence 2 or less, the two
  are marked disputed and shown together (3.8). A contradiction of any other entry writes no entry: it
  becomes a waiting proposal with a flag, and the old entry is not disputed.
- Caps: 5 new facts a session, 20 a day, 20 restatements a session, and 20 proposals a session a day. A
  waiting proposal queued for a disagreement counts as a new fact for the first two, so a session cannot
  flood the queue. Beyond a cap the item is refused with the cap named.

**What the owner sees and can do.** An unconfirmed entry is marked wherever it appears (pack, search, entry
read, export, index), counts for at most confidence 3 and ranks after confirmed entries of the same match.
`brain learned [--week]` lists what the pass wrote. `brain undo <n>` takes a new entry back. A restatement has
no undo of its own: the entry's revision history shows it. `brain confirm` and the weekly review confirm.

**The weekly review** is `brain review --weekly`, at a terminal. It lists, since the last review (or seven
days): new entries (unconfirmed or newly approved), entries whose effective confidence has dropped, archived
entries, open disputes and agent proposals nobody has verified. For an entry the owner may approve (source
`stated`, confidence 5, no longer unconfirmed), edit (a new revision; the old wording stays in the history) or
delete (archive; `brain reinstate` brings it back). Without a terminal it changes nothing and lists only the
project of the current folder and what belongs to no project.
At session start one line says a review is due, once per session, only when more than 7 days have passed since
the last review (or the store is older than 7 days and never had one) and something waits; it is silent for an
old schema, a locked store, a disabled brain and `PROJECT_BRAIN_CAPTURE=off`.

**Phase-zero batches.** At the start of a project the agent may send the decisions the owner stated, 1 to 15,
with `submit_decision_batch` (`/project-brain:phase-zero`). Each is an ordinary decision proposal with the same
checks as `propose_decision`; the batch only groups them. The owner settles them at a terminal, all or all but
some: `brain approve --batch <id> [--except n,n]` (or `reject`). Each approval is still its own revision and
audit event. An agent cannot approve its own batch.

**Bootstrap.** `docs/bootstrap-prompt.md` and `/project-brain:bootstrap` let an agent interview the owner and
write one answers file in a temporary folder. `brain bootstrap apply <file>`, at a terminal, shows each project
folder, each allowlist root, the shell and transcript switches and each fact, and writes only what the owner
answers y to. It refuses a drive root, the user profile or a folder that holds it, a system folder (links followed), a path
that does not exist, and a fact
that looks like a credential or reads as a decision. It adds to what is there and never removes. Facts are
written as the owner's own words: source `stated`, confidence 5, project scope. The prompt never asks for a
credential, and the answers file has no place for one. A bootstrap fact has no per-write undo: it is made directly on the owner's approval, its revision
history and an audit line say it came from bootstrap, and `brain undo` does not apply to it.

**Honest limits.**
- The pass trusts the agent's own account of what it did and what the owner said. Code cannot prove that a fact
  was not read from a file, a page or a tool result; the evidence-kind check, the secret check and the cap
  limit what a mistaken or hostile account can do, and the owner's review is the check on the rest.
- The decision-wording check is a list of words and phrases, wide on purpose. A decision worded in other
  words can still pass as a fact; the limits then keep it unconfirmed, at confidence 3 at most and undoable.
  A plain fact that happens to use one of the words ("never", "rule") is refused too, and is proposed instead.
- A restatement is matched by words in order (3.6); a reworded fact is a near-duplicate or a new fact.
- A restatement's bump has no per-write undo either: it is an ordinary new revision of the entry, visible in
  its history, and only the owner's edit takes it back.
- Nothing here checks that a fact is true.

## 4. Planes that are not trusted memory

| Plane | Retention | Shown as |
| --- | --- | --- |
| Session checkpoints | Shown while the session is active (heartbeat under 30 minutes old) and for 24 hours after; removed after 30 days | "Other sessions ... (their own notes, not verified)" |
| Session records | Kept until the owner deletes the session | Pointers, "working notes, not verified"; body only on request |
| Recent-activity topic notes | 7 days, then removed | "Recent activity — unverified" |
| Proposals | Until approved or rejected | Only on explicit request, except as in 3.9 and 3.10 |
| Hand-off queue | Until the owner deletes the session that queued it, or the project | To its own project: "Commands waiting for the user to run" |
| Constraint events, skill outcomes, verifications | Kept; the session id is removed with the session | Last hit, skill record, review item |
| Tracked plans and artifacts | Kept (versions added, never overwritten) until the owner deletes them | Pointers; body only on request |
| Evidence references, audit events | Kept | Explicit inspection only |
| Retrieval traces | 90 days | Explicit inspection only |

A checkpoint, session record or topic note is a short structured summary written by the working agent. Raw
transcripts are never stored, read or sent anywhere; a session record carries only a pointer to where the
host keeps the transcript.

Rules for what a session writes:

- It is filed by the folder the host reports for that session. A folder the agent names is ignored for
  writes, so a session cannot write into a project it was not started in.
- It stays in its own scope. A project's sessions, records and notes are seen in that project; notes made
  outside any project are seen only by sessions outside any project. A private project's are readable only
  from inside it.
- It is checked before it is stored: look-alike and invisible characters are folded away first, then length,
  secret-like text and pasted conversation are refused outright, never trimmed.
- It never becomes trusted knowledge and never raises how well the store claims to know a task. A decision
  recorded in a session becomes an entry only through an owner-approved proposal.
- Each session may write a limited number of checkpoints, records and notes per day.
- The owner can remove a session and everything it wrote with `brain session delete`.
- One session is not shown another's host id, folder or transcript location.

## 5. Redaction and secrets

- Redaction runs before anything is persisted, traced or copied into the artifact archive.
- Patterns cover API keys and tokens, passwords, connection strings, private keys, card numbers (Luhn-checked)
  and ID numbers.
- When the redactor is unsure, the input is rejected, not stored. A plan or artifact with secret-like content
  is recorded as a pointer only and not copied.
- Logs record counts of redactions, never the values.

## 6. Context delivery

- Limits: 1,500 tokens per pack, at most eight durable entries of which at most five are not critical, three
  session items, two artifact pointers.
- Critical constraints are never silently truncated; if they cannot fit, the pack returns an explicit overflow.
- Every pack also carries one short **reminder line**, with the entry id, for each critical rule that applies by
  scope but that the task did not match (owner decision 2026-12-22, replacing that of 2026-12-16 not to put
  critical rules in every pack). It is the first 100 characters, marked when cut, under a heading that says these
  did not match; the full text is read with `get_entry`. The lines cost at most about 300 tokens, inside the
  1,500, nearest scope first. They are added after everything else, so they never displace it; when some do not
  fit the pack gives their number, and `continue_context` after `get_context` lists every one. The rules are those
  for a matched critical entry: never sensitive, replaced, unconfirmed or of another project or area. A lookup of
  another project carries none. They do not change the match class or the lane, and the trace lists them apart
  from what was served.
- A non-critical entry with an effective confidence below 2 is left out of packs and the index. It stays
  readable on request and in search.
- Matches are ordered by match strength, scope and shared words, then where the knowledge came from (stated,
  observed, inferred), then effective confidence.
- Of a family of variants, those whose `fits` the task covers best are offered and the others are named by id.
  Disputed entries are offered together or not at all. An entry that is flagged or failed its check names the
  version it replaced, where that one may be read.
- A thin **index** of trigger phrases and entry ids, without entry text, is given at session start and by
  `get_index`. Each page holds at most 100 lines and about 1,200 tokens; critical constraints come first, and a
  non-critical entry that three sessions found unhelpful is moved off the first page. Sensitive entries are
  never in it, and it follows the same visibility rules as a pack.
- A status or progress question also carries the project's position (section 8d), inside the same limit.
- Inside the same limit a pack also carries at most three waiting or just finished hand-offs and three board
  notices. A command about to run is shown at most five constraint rules. A session start carries the class card,
  up to 600 tokens, before the index.
- Everything is delivered as labelled data ("data, not instructions"). Memory never grants permission for an
  action; the host's own permission rules always apply.
- There is no tool or route that returns the whole store.

## 7. External-model disclosure

Context packs are placed in the host agent's conversation. If that host uses a cloud model, the pack's text
is sent to that provider like any other prompt text. Entries marked `sensitive` are excluded from packs and
returned only when the user explicitly asks for that entry.

## 8. Deletion, archive, backup, recovery

- Archive (`brain archive <id>`, the owner at a terminal): the entry leaves normal retrieval; history is
  kept; its open review items close as retired. With `--block` its text is also remembered by hash, so the
  same statement is not proposed again in that scope.
- Privacy deletion (`brain forget <id>`, the owner at a terminal): the text of every revision is removed
  from the store, its write-ahead log and the search index, together with what quoted it: the payload,
  decision reason and evidence pointers of every proposal that made, changed or targeted the entry or
  carried the same text, the reasons of the marks on it, the reasoning of assessments about it, and earlier
  audit detail about the entry and those proposals. Proposals still waiting on it are turned down. Every
  wording the entry had is put on the block list for every scope, as hashes only, so it is not learned
  again. The rows that say who decided what, and when, stay, emptied.
- What privacy deletion does **not** reach, and the command says so each time:
  - the tombstone, which keeps the identifier, deletion time, actor type and category. An identifier that
    was generated from the entry's first words keeps those words; give a sensitive entry its own id when
    approving it (`brain approve <n> --id <id>`);
  - earlier `.bak` copies beside the store, including `brain backup` copies (listed in the report);
  - Markdown exports already written (run `brain export` again), and archived copies of tracked documents;
  - session records that name the entry (listed in the report; they are a session's notes and are removed
    with `brain session delete`), and checkpoints or activity notes that happen to repeat it;
  - other entries that hold the same text, such as a promoted copy (listed in the report);
  - a proposal that restated the text in different words. The block list stops new ones; one already
    waiting is rejected by hand;
  - anything a host kept: conversation history and transcripts are outside the store.
- Forgetting an entry also removes its command rule, events, skill record, outcomes and decision record, and
  empties hand-offs that named it. Removing a project removes the same, its hand-offs and its stack.
- Project removal (`brain project remove <id>`, the owner at a terminal): shows what will go, then on a
  typed yes makes a `brain backup` copy and deletes the project with its entries (each leaves a tombstone,
  and every wording is blocked for every scope), their history, phrases and evidence; the proposals, marks,
  review items and approval tickets raised in it or about its entries; its sessions with their
  checkpoints, records and notes; its tracked documents and their archived copies; its retrieval traces;
  and grants limited to it. Audit rows about what was removed stay, emptied. It refuses, changing nothing,
  while an entry outside the project supersedes or is a variant of one inside it. Entries outside it that
  its proposals created are kept. It does not reach the backup it makes (that is the way back), earlier
  backups, Markdown exports already written, or any file in the project's own folder.
- Tracked documents: only `.md`, `.markdown` and `.txt` files are accepted. An agent may track documents of
  its own session's project or of an agent host's plans folder; the owner at the command line may track a
  document of any registered project. A document with secret-like content is recorded as a pointer only.
- Backup: a copy of the store file, named with its schema version and the time, is kept beside it before
  every schema migration. `brain backup` writes the same kind of copy on demand
  (`brain.db.v<schema>-<time>.manual.bak`). No copy is ever overwritten, and none is ever removed by Project
  Brain: the owner prunes them. Backups follow the same location rule as the store and hold everything the
  store held at that moment, including text deleted since.
- Export: generated Markdown views for reading, one file per rung owner with each entry's maturity, effective
  confidence and open disputes, and one file of session records per project (`sessions-<project>.md`, marked as
  unverified working notes). Shared knowledge is also sorted into `procedures.md`, `preferences.md` and
  `environment.md`; `index.md` and `index-<project>.md` hold the index; `log.jsonl` lists when each entry was
  changed or signalled, by whom, with ids and action names only. `constraints.md` holds the shared constraints
  with their command rule and when a command last ran into each; `skills/<id>/skill.md` and `record.md` hold the
  shared skills and their records. Project entries, with their rules, stay in the project's file.
  Sensitive entry text is never written to an export. Edits to an entry file come back only through a
  validated import that creates a proposal; a sessions file is never read back.
- Diagnostics: `brain status` reports store path, schema version, counts and the last error.

## 8b. The commit gate (development of Project Brain itself)

- Turned on per checkout with `node scripts/install-hooks.mjs` (`core.hooksPath scripts/hooks`). The
  pre-commit and pre-merge-commit hooks run `scripts/gate.mjs`; it is described in
  `docs/plans/2026-11-22-phase5-evaluation-and-pilot.md`, stage 5.1.
- What it does not stop, and what covers it instead:
  - a commit that skips the hooks: `--no-verify` and rebase or cherry-pick get the post-commit warning;
    an overridden `core.hooksPath`, `git commit-tree` or a removed setting get nothing. There is no CI
    and no remote yet; until there is, `node scripts/gate.mjs --all` before merging to `main` is the
    check;
  - a change that weakens the gate itself (`scripts/gate.mjs`, its `SAFETY_FILES` list, `scripts/hooks/`,
    the safety tests or `tests/fixtures/plugin-prose-reviewed.json`): the gate runs its own working
    copy, so such a change is gated by the weakened version. It needs a person's review;
  - prose under `docs/` (exempt from the code checks), although tracked plans reach agents as
    reference material: the gate does not review prose;
  - the post-commit stamp is a plain file and is easy to forge. It is a warning, not evidence.
- The gate shortens two latency rows of the contract test (`PB_GATE_FAST`); the full suite runs them
  whole and refuses to run with that variable set.

## 8c. Pilot measurements (Phase 5)

- **What a session read** (`session_file_event`): for each file a Claude Code session opens with the
  Read tool before its first edit of a task, a 16-character hash of the project and the path inside it
  (enough to count a file once, nothing that names it), the size, and the time. A file outside the
  project is stored as a size only. The first `Write`, `Edit`, `MultiEdit` or `NotebookEdit` of a task is
  stored the same way. Never content. At most 500 reads per task.
- **The owner's verdict** (`task_outcome`): the task in a few words, the outcome, what was missing and two
  yes-or-no answers, relayed by the session in the owner's words through `report_task_outcome`. Accepted
  only for a host session of a registered project (the one Project Brain named to the session at its
  start, or the one its server was adopted into), never for a stand-in, and only after a prompt from the
  owner has reached the session since its previous verdict. At most 15 a session a day.
- **Kept:** verdicts until their session is deleted; the reads of a session with a verdict as long as the
  verdict; other reads for 90 days, like traces. A session with a verdict is never pruned. Both are
  removed by `brain session delete` and `brain project remove`.
- **Not measured:** reading through Bash (`cat`, `sed`, `rg`), Grep or Glob, and edits made through Bash.
  "Read at start" is therefore a lower bound when a session reads through the shell, and a Read of part of
  a file counts the whole file.
- **Trust:** a session can skew its own figures (record a verdict the owner did not give, or run the hook
  by hand with made-up input); it cannot write another session's. The report says when a session's tasks
  show no reads and no packs.
- **Only where switched on:** measured only in projects listed by `brain pilot start --project <id>`
  (`~/.config/project-brain/pilot.json`; `brain pilot stop` removes one). A Read anywhere else runs only
  `plugin/server/read-hook.mjs`, which checks that list and exits: about 0.1 s on this PC, against 0.2 s
  when the event is measured.
- **Cost and upgrades:** the measurement itself never creates or migrates a store: when the store is not at
  the plugin's schema it records nothing. **Hooks can still migrate an older store:** registering, touching
  and closing a session, tracking a written document, building a context pack and the status read all open
  the store through the same path as any other use, which upgrades it (after a backup). Only observation, the
  end-of-task ask, a hook's memory-file refresh and this measurement require a store already at the current
  schema. A bundle is therefore live as soon as a hook runs it. After an update that migrates the store,
  restart open Claude Code sessions so their servers run the new code.

## 8d. A project's memory files (Phase 5, stage 5.3)

- **Candidates:** every `.md`, `.markdown`, `.txt` and `.json` file of the project's first root folder.
  In a git checkout the list comes from git (`.gitignore` honoured; the project's git config cannot run
  anything, as `core.fsmonitor` is turned off); otherwise a walk that skips dependency and build folders
  and hidden folders other than `.claude`, `.agents` and `.github`. At most 2,000 candidates, the root,
  `.claude`, `.agents`, `.github` and `docs` first. Only the first root of a project is scanned.
- **Never recorded:** a file with a secret-like name (`.env*`, `*.env.*`, keys, certificates, password
  vaults, `secrets`, `credentials`, `tokens`, `auth`, `api-keys`, `keystore`, `wallet`, service accounts),
  a link that leads outside the project, and a file of another project registered inside this one.
- **Roles:** rules, status, tasks, plan, decisions, flags, spec, reference, or skipped, each with a reason,
  by place, name (whole words) and, for JSON, shape (items with a status field are a task list). Source,
  test, editor, tool-configuration and third-party `reference/` folders are skipped.
- **Kept current like git:** at `brain project add`, at every session start (reading for at most about
  0.3 s, at least three files, the rest at the next start) and with `brain files --project <id> --refresh`.
  A file is re-read only when its size or change time differs; as with git, a change that keeps both is
  not noticed. A changed file gets a new version; a deleted one is archived with its copy kept and comes
  back if the file returns. Nothing is ever written into the project's folder.
- **What is kept:** memory files are tracked documents (versions and copies in the store). A file with
  secret-like content anywhere is kept as a pointer only and never copied; its title is its file name. A
  one-line summary (a log's latest dated entry, a task list's counts, a plan's current section) is stored
  and shown only if that line itself passes the secret check, with card and ID numbers redacted. A file
  whose document is a pointer only gets no summary, stored or shown (owner decision 2026-11-29). A summary
  stored earlier is not shown, and is blanked at the next refresh even if the file has not changed. The
  same holds for a document since archived or lost when the content summarised is not a kept version.
- **The project's position** (owner decision 2026-11-29): a status or progress question gets, from the
  project's `tasks.json`, the number of items with a status and how many have each of these words: done,
  in progress, blocked, not started, cancelled, other. Recognised spellings are mapped to those words;
  anything else is counted as other. No title, id, note, status as written, log text or other string from
  any file is part of it, so a task list kept as a pointer only is counted too. A fixed sentence points
  to the project's logs. The journal's list is used first, otherwise the most recently changed (at most
  three are tried), read as it is at that moment and only if it is still the project's own file. A list
  over 1 MB, nested deeper than 32 levels, with more than 100,000 values, or that is not valid JSON is
  reported as not countable. Excluded, missing and secret-named files are left out. It sits inside the
  labelled data block and the 1,500-token cap: when room is short, pointers and ordinary entries are
  dropped first, then the position; it never displaces a critical constraint. The project is the
  session's own, or one named in a lookup that is allowed: a private project's position is never shown
  outside it. Nothing is written, and the position is data, not knowledge.
- **In packs:** a question about the project (one that asks: what, where, how far, status of, tell me...)
  prefers files by role: status and tasks for status questions, rules, plans, flags, decisions, specs.
  A piece of work ("fix the status bar") gets no role pointers or position. At most two pointers, one kept for the best
  title match, inside the 1,500-token cap. File content is reference material and never trusted knowledge.
- **The owner's corrections:** `brain files include <file> [--role <role>]` and `brain files exclude <file>`
  stick across refreshes. An excluded or skipped file's document leaves packs and document lists. Only
  files the scan can find can be included; `brain track` remains for a document anywhere else. `brain scan`
  does not re-read `.json` memory files; the refresh does.

## 8e. Session watching (Phase 5, stage 5.4)

- **What is read:** only the session's own Claude Code transcript, a `.jsonl` file inside the host's
  `~/.claude/projects` folder, at the path the host gives in its hook input. Only the part not read before
  (the offset is kept per session), at most 4 MB a time, complete lines only. On this PC, by plain code; no
  AI reads it and nothing is sent anywhere.
- **When:** every 10 prompts, before a compaction (`PreCompact` hook) and at session end; only for sessions
  in a registered project; never from a store that is not at the plugin's schema. At a compaction it reads
  on towards the end of the transcript for at most 4 seconds and 16 readings. At session end the session is
  marked ended first, then read on for about 0.7 seconds: Claude Code gives all `SessionEnd` hooks about
  1.5 seconds together, and a plugin hook's timeout does not raise that. What is left then waits for a
  resumed session.
- **The end-of-task ask** (`Stop` hook) reads the same transcript from its own place. A `Stop` moves that
  place past what it read, whether or not it asks, so earlier work cannot make a later status question look
  like a task. A `Stop` with `stop_hook_active` set never asks, and moves the place only when an ask was made
  since the owner's latest prompt; otherwise it leaves the work for the next `Stop`. A new session is given
  its place when it is first registered (the end of what its transcript already holds). A session without
  one, or whose transcript became smaller, starts at the owner's latest prompt. Rule hints may also quote the
  owner's previous message, if no earlier task covered it; that message alone never causes an ask. With
  `PROJECT_BRAIN_CAPTURE=off` the `Stop` hook reads and moves nothing.
- **What is kept:** one **observed session record** per reading with something in it: the first line of each
  prompt the owner typed (hook, system and subagent text left out), decisions taken in dialogs (question,
  options, answer; a question the owner did not answer, which the host records with a notice in place of an
  answer, is not a decision and is not recorded: only an answer that is one of two notice texts in full is
  taken as that, so a notice worded otherwise would be recorded as an answer, and an answer typed word for
  word as a notice is dropped), files changed inside the project, commits (hash and message), tests and
  commands with pass or fail, and task ids mentioned. A failed or denied edit is not a changed file. Each item is plain
  text, secret-checked and redacted; a long one is cut with three dots, and one that looks like a secret or
  a pasted conversation is left out without holding back the rest.
- **What it is:** working notes, unverified, like every session record. It never becomes knowledge by
  itself: a record stays a working note, and only the owner (a proposal approved, or `brain promote`) or the
  agent's own `record_learning` call (3.12, limited and unconfirmed) creates an entry.
  The owner reads it with `brain session <rec-id>` and removes it with `brain session delete` (or
  `brain project remove`). It does not count against the agent's daily record cap and does not stop the
  agent being asked for its own record.
- **Status questions** get the most recent session records of the project, observed or written.
- **Kept** until the owner deletes them (owner decision 2026-11-23), like records sessions write. They are
  included in `brain export`. At most 48 observed records a session a day.
- **Only the session's own transcript:** the one the host named at session start, or, if the host moved it, a
  file in the host's folder whose real name (links followed) is the session's own id (the stored path then
  follows). Any other path is refused, so one session cannot have another's transcript recorded under it. A
  hard link cannot be told from the file itself, so this does not guard against one made under that name.
  Commands are kept as their program and subcommand only (`pnpm test`), never their arguments. A line longer
  than one reading is skipped.
- **A stopped MCP server:** its own session ends when the connection closes, or on a signal it can catch
  (`SIGINT`, `SIGTERM`, `SIGHUP`, `SIGBREAK`). A forced kill (`taskkill /F`, and any kill Node sends on
  Windows) cannot be caught: that session shows as active until its 30 minutes pass. No watchdog is run.
- **Not covered:** a session longer than its readings can hold between triggers is read in 4 MB steps and may
  lag; a tool call is matched to its result only within 1 MB before a reading, and an edit counted before
  its failure was read stays counted; a change Claude Code makes to its transcript format would need the
  extractor updated.

## 8f. The OpenCode host

For OpenCode 2.3 (its V2 plugin API; design and probe: `docs/design-notes/2026-11-28-opencode-rebuild.md`,
owner decisions at its end). Sections 8e and 3.7 describe Claude Code; this is what differs.

- **What runs where:** `brain install --host opencode` copies the built plugin, a copy of `brain.mjs` and the
  skill into `<OpenCode config>/plugins/project-brain/` (`XDG_CONFIG_HOME`, else `~/.config/opencode`). The
  plugin runs inside every OpenCode project. It reads nothing it runs or hands the model from the project
  folder, starts the Node recorded at install by absolute path with no shell, and never enables chat
  approval. It removes `NODE_OPTIONS` and `NODE_PATH` from the brain's environment (empties them for the MCP
  server). Upgrading means installing again; `brain doctor` says so when the installed `brain.mjs` differs
  from the one running it, or reads an older schema than the store's.
- **What leaves the plugin:** facts of what the agent did (files written or edited, shell commands with their
  exit code and the start of their output, dialog answers) and message ids. No message text, no attachment,
  no file content. Child (subagent) sessions send nothing. The owner's prompt is sent only to pick the
  context pack and is not stored.
- **Nothing from an agent on OpenCode is the owner's word:** a slash command, another plugin or an API client
  produces the same message a person does. So no OpenCode text becomes an owner hint, the end-of-task ask
  requests `observed`, and an agent's proposal is stored as `observed`, with a note, when it calls itself
  `stated` and either comes through an OpenCode-launched server or lifts a decision from a session record
  that came through one or belongs to an OpenCode session (whichever host the proposing agent runs on). The
  pilot question (8c) is not put to OpenCode sessions, and a task outcome from or about one is refused.
  **The owner's own `brain promote` is unchanged:** a decision the owner promotes at a terminal is `stated`,
  whichever session recorded it. A dialog answer is recorded and labelled "Dialog answer": an API client can
  answer a dialog too. All of this rests on `PROJECT_BRAIN_HOST`, an unauthenticated claim (3.6): an agent
  that starts its own server, or none of ours, is not recognised as OpenCode.
- **When it records:** at the end of each task and before a compaction it reads what is new after the stored
  message id (`capture_mark` for the ask, `observe_mark` for the record). A mark that is gone and not
  explained by a compaction takes nothing and is logged. With no stored message id the reading starts at the
  earliest prompt the plugin saw (for a fork, the latest, because it carries its parent's). A tool call
  still running holds the reading back only until a later prompt follows; then it is left out for good, even
  if it finishes afterwards. At most 48 observed records a session a day.
- **The end-of-task ask** is a reminder that arrives with the owner's next prompt and is removed when that
  turn ends. The agent is never made to continue. A turn that failed is picked up by the next one. A proposal
  the agent makes while answering the reminder counts as saved for that next task, which is then not asked.
  **A reminder can be lost:** if the next prompt is admitted while the turn end is still being judged (or the
  judging outlasts the prompt's two seconds), that prompt's model request may go without the reminder, which
  is still removed when its turn ends. The task is then recorded as asked and is not asked again.
- **Missing:** approval in chat (approve at a terminal) and a session close signal. A deleted session is
  closed; quitting OpenCode is not seen, so idle sessions expire.
- **Not covered:** the `patch` tool and writes made inside OpenCode's code mode; a compaction in the middle
  of a task hides what preceded it from that task's ask (the compaction reading still records it).
- **Uninstall and reinstall** act only on a folder carrying our `install.json`, never on a link. A changed
  file stops both and is named; files we did not install are kept. `opencode.json` is never read or written.

## 8g. Programs the brain starts

Every program is started by a full path: Node as recorded or running, `git` and other bare names resolved
from `PATH`, skipping relative entries and anything inside the project being read (or the folder it would run
in). The process also sets `NoDefaultCurrentDirectoryInExePath` at startup, so Windows does not look in the
working folder; setting it only in a child's environment has no effect. This covers what Project Brain
starts. How a host starts `node` for hooks and MCP entries (a bare `node` in Claude Code's plugin files and
in merged host configs) is the host's own lookup and is not covered.

## 8h. The observer (wave 4)

- **Allowlist only.** Observation is limited to the folders in `allowlist.json` in the configuration folder
  (beside `pilot.json`). The owner writes it by hand or through `brain bootstrap apply`; nothing else writes it.
  With no file, shell capture is off and registered projects are watched by transcript as before. Once a file
  exists, both are limited to its roots. A file that cannot be read turns observation off. A folder counts as
  inside only after `..`, case, a trailing separator and links are resolved (`D:\AppDev2` is not inside
  `D:\AppDev`). `brain allowlist show` and `check` read it and never open the store.
- **Shells.** Windows PowerShell and Git Bash. The owner runs `brain observe install --shell powershell|bash`
  at a terminal; it shows the exact block and the file it goes into, makes a backup copy, and asks for a typed
  yes. The block is marked so `brain observe uninstall` removes only it. The brain never edits a profile by any
  other path, and an agent's shell tool cannot run the install (no terminal).
- **What a line holds.** The program name, the exit code, the time and the folder, and one subcommand word only
  for a program on a short list that has subcommands (git, npm, pnpm, yarn, bun, docker, cargo, go, dotnet, pip,
  pipx, kubectl, make, gh, composer, terraform, helm, brew, winget, choco, scoop, apt); `node`, `python` and every
  other program keep their name alone, because the next word may be a name, a host or a secret. Never arguments, paths, values or assignments (`export`, `set`, `setx`, `$env:`, `name=value`
  are dropped whole). A line outside the allowlisted roots is dropped by the block before it reaches disk. The
  spool is a file the block appends to; the brain reads it at session start and at the end of a task, reduces
  every line again, checks the folder against the allowlist, runs the secret check and redaction, and drops
  what fails. A spool nobody may read (no allowlist, shell capture off) is deleted unread.
- **Kept.** Rows in the store for 30 days (`shellRetentionDays`), at most 1 MB of spool read in a step. The end
  of a task may show the agent up to 8 short lines of program words, labelled as data and not instructions.
- **Off.** `PROJECT_BRAIN_DISABLED=1` stops ingest; `PROJECT_BRAIN_CAPTURE=off` stops ingest,
  the learning tool and the reminder. In both cases the next hook empties the roots file the shell blocks read,
  so they stop writing at the source (the store is not needed). A root removed from the allowlist is taken out
  of that file by the next `brain allowlist show` or `check`, or the next ingest. Turning the shell switch off
  in the allowlist makes the next ingest delete the spool. A block adds no line once the spool holds 1 MB.
  These take effect when a hook or one of those commands runs, not at the instant of the change; capture-off is
  per process, so a session that still has capture on writes the roots file again.
- **Not covered.** A shell started without the block records nothing; a tool that replaces `PROMPT_COMMAND` or
  the PowerShell prompt after the block can switch it off (the block checks for itself each time it is sourced);
  a PowerShell function that wraps a program reports exit code 0, as `$?` does; no process watches files, and
  nothing is read except what these shells and the session's own transcript hold.

## 8i. The task trace (wave 5a)

Each task has one trace id over its retrievals, tool calls and memory writes; `brain trace list` and
`brain trace show` read it. A trace holds ids and, for a shell command or file write, the tool name, program and
subcommand word and success. It holds no prompt text, arguments, paths or values, and is pruned after 90 days.
Limits: the program word is reduced by the rule shell capture uses, so a key-like or folder-like first word can be
kept; an idle session that does not name itself can have events land on another session's trace in the same folder;
`trace show` lists what each host does not record, and its causes are hints, not proof.

## 8j. The eval gate (wave 5a)

The commit gate runs the evals: retrieval against `tests/fixtures/eval/baseline.json`, the rules each instruction
file must still hold, and the hashes of the blind set. It blocks anything worse than the baseline; the baseline is
rewritten only by hand, with the owner's yes named in the commit message (nothing enforces that). It checks that
rules are written, not that a model follows them, covers files in this repository only, and is skipped by
`--no-verify` and fast-forward merges.

## 8k. The router (wave 5b)

Each prompt's pack is given a lane, recorded on its task trace with fixed reason codes: no task text, entry id or
entry words. Agents are told nothing; the owner reads it in `brain trace show` and on one line of the weekly review.

- **reflex:** the pack's class is `known`, no task word is left unmatched, no other project is named, and a proven
  skill matched solidly with nothing wrong on it (flagged, stale, unconfirmed, disputed, failed check, fallback, or
  takes effect outside). Matching is by words, so "do not <trigger>" can still be reflex.
- **routine:** a procedure, or a skill not rated poor, matched solidly.
- **full:** everything else, and always for a novel or related-but-novel task, a lookup, a refused request,
  critical overflow or incomplete variants.

**Escalation.** A task is handed up one lane, at most once, by a failed shell command, or by a command that matches
a stored rule the task's retrievals had not returned. It is off while capture is off.

**What a route does not do.** It runs nothing (Project Brain never runs a skill script, owner 2026-11-30), changes
no model, permission or pre-tool decision, and is not permission to act: rules retrieval missed are missing from it.
Only Claude Code reports a failed command; on other hosts only an agent's `check_action` can hand a task up. A
session that reuses one trace (MCP only) records one route. A lane set too high cannot be detected.

**The switch.** `TUNING.routeShown` is off. On, it adds one advice line to the prompt's context and on a hand-up.
It may be turned on only when every bar in `tests/fixtures/route/targets.json` is met, then with the owner's yes
after two weeks of recorded routes. The commit gate holds the lanes to `tests/fixtures/route/baseline.json`; it
does not gate the bars, and nothing enforces the owner's yes.

## 8l. Hosts (wave 5c)

What Project Brain does on each host beyond the MCP server. Every hook below follows the host's documentation and
a made-up payload fixture (`tests/fixtures/hosts`); no host has been run, so none is advertised yet and every
host stays at its level (`today` in `src/install/hosts.ts`). A level is raised only by the owner's live check
(`docs/evidence/vision-wave5c.md`), in its own commit; `tests/host-levels.test.ts` fails if a hook is advertised
without a fixture or, in the registry, without a recorded "delivered".

| Host | What runs | Print-only (the owner copies it) | Missing |
| --- | --- | --- | --- |
| Codex | `brain hook <name> --host codex` for SessionStart, UserPromptSubmit, PreToolUse and PostToolUse, once the owner has added them to `hooks.json` and trusted them in Codex; the pre-tool check stays advertised as a tool, not a hook, until an ask is seen to work | the `hooks.json` snippet; `brain install --host codex` writes nothing, and `brain doctor` reports a plugin copy Codex imported | session end, artifact capture (`apply_patch` is not in our format), compaction notice, any allow, deny or ask |
| Antigravity | nothing yet: the installer puts the MCP server and skill in through `agy` and installs no hook (owner, 2026-12-18) | the `hooks.json` text (SessionStart, PreInvocation on a turn's first call, PostToolUse on `run_command`), for the owner to save after the live check; GEMINI.md and the skill are unchanged | pre-tool hook (a reply there must carry a decision), stop hook, session end, artifact capture |
| Hermes | the MCP server only; Hermes calls `get_context` itself as its pre-task tool | the config steps, with the config file path marked an open owner item | every hook; no adapter |
| Claude Desktop (chat), other MCP-only hosts | the MCP server only | the config entry | every hook; sessions appear only after `register_session` (tested: `tests/mcp-only-sessions.test.ts`) |

**Four safety points.**

1. Hooks of the new adapters only add context. They never answer allow, deny or ask: Codex's `ask` is not supported
   and Antigravity's decision format is unverified, so a hook's check reason is folded into the context text.
2. Nothing writes a host's own files. The installers print (the Codex install does not echo the owner's own
   `hooks.json`, only whether it exists); Antigravity's plugin goes in through `agy` without hooks and its shared
   `~/.gemini/config/hooks.json` is never touched; Codex's `config.toml` trust entries and `auth.json` are never
   written, and `auth.json` is never opened. Doctor only counts hook-trust headers in `config.toml` in bounded
   chunks, keeps no content, and reads the plugin cache of Project Brain.
3. The project folder comes from the payload alone, never from the hook process's own folder (Antigravity runs
   hooks in its plugin folder): Codex's `cwd`, Antigravity's `workspacePaths[0]` and no `cwd` fallback until the live
   check. With none, nothing is recorded. A hook with no text to add prints nothing.
4. A host that has not shown it delivers an event does not claim it: the pack still says "Reduced capability" on
   Codex and Antigravity until the owner's live check, so no notice promises context that may never arrive.

**Not in this wave** (owner, 2026-12-18). No public-answer cache: nothing is public, every answer comes from a local
store in about 100 ms and holds private project knowledge, so a cache adds staleness and a place for a private answer
to leak and saves nothing measurable. No identity pass-through: there is one owner and no second person to identify.
No `oc8`: it needs its own plan. `NO_OWNER_WORDS` still lists only OpenCode; whether a Codex or Antigravity prompt
proves the owner said something is unverified, so those hosts are treated as today.

## 8m. The Brain UI (wave 6)

`brain ui` serves a local web page over the store. It is a second way to do what the CLI already does: it
adds no new kind of change and no new trust.

**Starting it, and the owner proof.**

- It starts only when stdin and stdout are a real terminal, the same check the owner actions use. An
  agent's shell cannot start it.
- It listens on `127.0.0.1` only. Every request's `Host` must be the server's own address and `Origin`,
  when present, must match. No CORS headers are sent.
- The terminal prints a one-time link. The code is in the URL fragment, is exchanged once for a secret,
  and is removed from the address bar. The secret lives in the server's memory and the page's memory
  only: never on disk, in a log, a cookie, browser storage or a URL.
- Each browser connection is announced at the terminal. A successful exchange cancels every other unused
  link. A second browser needs a new link, printed when Enter is pressed at the terminal. Typing `r` and
  Enter cuts every connection off: a page that was working then gets `401 no-secret` and shows "open a
  fresh link".
- Static files carry a strict content security policy (own origin only, no inline script or style).

**What it may do.**

- Read: the vault, decisions, proposals, sessions and their records, tracked documents, the review queue,
  disputes, notice-board findings, the memory graph and the system page. Every project is shown to the
  owner; private ones are labelled private.
- Change the store only through the owner actions the CLI already has: approve, reject and undo a
  proposal; mark, confirm, contradict, archive, dispute, settle and reinstate an entry; close a review
  item; verify a finding.
- Every change is previewed first. The dialog shows the store's own text for the change, and the change
  is applied only if the hash of that shown text still matches. If the text changed in between, nothing
  is applied and the new text is shown.

**What it may not do.**

- `brain ui` never migrates the store. It refuses to start on a store that needs a migration; run a
  normal command from the terminal first.
- Forget, session delete, project removal, grants, setup, install and import are not offered. They stay
  in the CLI.
- It does not edit entry text and has no write path of its own.
- Reading writes nothing, with one exception: the reveal below.

**Sensitive items.**

- Lists, search results, the graph and the review queue never carry sensitive text. A proposal that
  touches an entry which was ever sensitive is treated as sensitive everywhere.
- A sensitive entry's page has a "show text" button. It returns that one entry's text for that page view
  only: it is not cached, not put in the URL, and gone on navigation or refresh. Each reveal writes one
  audit row (`owner-ui`, the entry id, no text).
- Change buttons on a sensitive entry stay disabled until its text has been revealed in that page view;
  the confirm hash then covers the revealed text. A sensitive proposal is decided without its text
  being shown. A dispute with a sensitive side is settled in the terminal only.

**The audit label.** Changes made through the UI write `owner-ui` as the actor of their audit rows only.
`proposal.decided_by` and `review_item.settled_by` keep `owner-cli`, so a UI decision behaves exactly as
a CLI decision does. `brain why` does not tell the two apart; the audit log does.

**Development.** The page is a separate app in `ui/` with its own lockfile, lint and tests, built to
`plugin/ui/`. Its end-to-end tests (`pnpm --dir ui e2e`) start the server on a store in a new temporary
folder and never touch the real one. `pnpm dev` forwards to a running `brain ui` only requests that come
from the dev page itself.

## 9. Kill switch

Setting `PROJECT_BRAIN_DISABLED=1` stops all hooks and retrieval immediately.
The store stays on disk untouched. Unsetting the variable reverses it.

## 10. Host installation

- The installer shows the exact change to a host's config file and waits for a yes before writing.
- It preserves everything else in that file and keeps a backup; `brain uninstall --host <name>` restores it.
- A plugin host (Claude Code, OpenCode) has its own installer; OpenCode's shows its plan and writes only
  with `--yes` (8f).
- A host without lifecycle hooks is labelled "connected, reduced capability": tools work, but nothing is
  injected automatically.

## 11. Failure behaviour

| Situation | Behaviour |
| --- | --- |
| Store missing, locked or unreadable | Hooks print nothing and exit cleanly; tools return a clear error; the session is never blocked. Exception: the check before a command. With a locked or unreadable store it still decides from the text; with a configured store that cannot be found it asks, or refuses where no prompt is shown, about deletes and what could not be read (3.9) |
| Working directory not in a registered project | Instance card only, marked "no project" |
| Malformed record | Skipped, counted in diagnostics |
| Redaction uncertainty | Reject the write |
| Stale revision write | Rejected, current revision returned |
| Host lacks a lifecycle event | Capability reported as missing; never simulated |
