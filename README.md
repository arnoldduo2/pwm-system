<p align="center">
  <img src="assets/brand/banner.png" alt="Project Brain — Local AI Memory Layer" width="100%" />
</p>

# Project Brain

**A local memory layer for AI coding agents.** It remembers a project's decisions, rules, procedures and plans, and
gives the agent the few that matter for the task at hand.

Status: early alpha ([0.1.0-alpha.3](docs/releases/v0.1.0-alpha.3.md)), used daily by its author with Claude Code on
Windows. Expect rough edges. [MIT licence](LICENSE).

## The problem

An AI agent starts each session knowing nothing about your project. So you:

- explain the same decisions and house rules again and again;
- let it read hundreds of kilobytes of notes before it starts, or paste them in yourself;
- watch it break a rule you agreed last week, because that was in another session;
- keep long instruction files that go out of date, with no record of who decided what, or when.

## What Project Brain does

- **Gives each task a small context pack.** When you send a prompt, it adds the matching decisions, rules and
  pointers to plans, up to about 1,500 tokens, instead of everything it knows.
- **Names critical rules every time.** A project rule you marked critical gets at least one short line in every pack,
  even when the task does not match it. With very many such rules, the ones that do not fit are counted instead.
- **Learns from work, with you in charge.** Agents propose what they learned, and you approve it. The one exception is a
  few everyday facts per session, saved at once but marked unconfirmed until you review them.
- **Keeps history.** Every entry has its source, its revisions and what replaced it. Session records survive when a
  long conversation is compacted.
- **Checks commands.** Before a shell command runs in Claude Code, it can point out the rules that command touches.
- **Keeps projects apart.** Automatic packs never carry another project's entries.
- **Stays on your machine.** One SQLite file, no cloud sync, and no network calls from the core. What goes into a pack
  is sent to the AI model your agent uses, like the rest of your prompt.

## What we have seen so far

From the author's own use with Claude Code on three projects, 21 November to 23 December 2026. This is one person's
use, not a controlled study.

| What | Result |
| --- | --- |
| Context packs added automatically | 2,262, the largest 1,488 tokens. The median per project was 815 to 931 |
| Packs where the project already had matching knowledge | 1,393 of 2,262 (62%) |
| Entries leaked from another project | 0 |
| Proposed knowledge approved | 402 of 497 proposals; 4 rejected, most of the rest still waiting |
| Reading at the start of a task | Median 60 KB over 11 recorded tasks, against about 335 KB that project's instructions told a session to read (82% less) |
| Recorded tasks done from the pack | 11 of 11, with none misled |

The reading figure is a median: three of the eleven tasks still read 270 to 452 KB. Those tasks all come from one
project.

On a [blind test set](docs/evidence/vision-wave5a.md) of 84 made-up cases:

- **No required critical rule goes unmentioned.** Matching alone missed 14 of 32, and the reminder lines bring that to
  0. Being mentioned does not prove that the agent obeys.
- **Matched text is 3.3% of the tokens** of loading every note.
- **It still misses a lot.** Matching finds 47.6% of all the entries a task needs. Improving this is the main open
  problem.

## Which agents it works with

| Agent | What you get |
| --- | --- |
| Claude Code | Everything: automatic packs, command checks, approval in chat |
| OpenCode | Automatic packs. A command is checked only when the model asks |
| Antigravity | Memory tools the model can call; no automatic packs |
| Codex, Cursor and other MCP clients | Memory tools through MCP. Setup varies; `brain hosts` lists them |

Only Windows has been tried. Linux and macOS are untested.

## Getting started

You need [Node.js](https://nodejs.org) 24.22.1 (the version it is built and tested on), Git and Claude Code.

1. Get the code. The built program is included, so there is nothing to compile.

   ```sh
   git clone https://github.com/arnoldduo2/pwm-system.git
   cd pwm-system
   ```

2. Choose where your memory lives. Run this in a real terminal. It shows each change first and also sets up the `brain`
   command, which runs from this folder, so keep the folder.

   ```sh
   node plugin/server/brain.mjs setup
   ```

3. Install the Claude Code plugin from GitHub:

   ```sh
   claude plugin marketplace add arnoldduo2/pwm-system
   claude plugin install project-brain@project-brain
   ```

4. Register a project, then start a new Claude Code session in its folder:

   ```sh
   brain project add "C:/path/to/project" --id my-project --name "My Project"
   ```

For OpenCode or Antigravity, run `brain install --host opencode` or `brain install --host antigravity`. Each shows its
plan first.

## Everyday use

Work as usual. When the agent proposes something worth keeping, approve or reject it. These help along the way:

| Command | What it does |
| --- | --- |
| `brain context "<task>"` | Shows the pack an agent would get for a task |
| `brain review` | Walks through what is waiting for you |
| `brain review --weekly` | Reviews what was learned, faded or is in dispute |
| `brain ui` | Opens a local web page to browse and manage the memory |
| `brain doctor` | Checks the setup, and gives the fix for each problem |
| `brain backup` | Makes a dated copy of the store |

To switch it off, set the environment variable `PROJECT_BRAIN_DISABLED=1`. Your memory stays on disk.

## How it works

```text
your prompt -> hook -> match against approved knowledge -> small pack -> agent
                                                                           |
   trusted memory <- you approve <- proposal <- what the task taught it <--+
```

Matching uses words and phrases, not an AI model, so it is quick, local and explainable. The rules on trust, privacy and
approval are in the [operating policy](docs/operating-policy.md).

| Folder | Contents |
| --- | --- |
| `src/` | The core, the MCP server, the `brain` command and the host adapters (TypeScript) |
| `ui/` | The web page (React) |
| `plugin/` | The built plugin that agents install |
| `tests/` | Tests, the benchmark and the evaluation sets |
| `docs/` | Policy, release notes, plans and test evidence |

## Known limits

- Overall matching is weak, as shown above.
- A program running as your Windows user can read or change the store. The checks prevent accidents, not attacks.
- The Codex and Antigravity hooks are built but have not been tried in the real apps.
- The alpha.3 live checks have no recorded results.

The [release note](docs/releases/v0.1.0-alpha.3.md) has the full list.

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Contributors

- [@arnoldduo2](https://github.com/arnoldduo2): creator and maintainer

Much of the code was written with [Claude Code](https://claude.com/claude-code), under the maintainer's direction.

## Licence

[MIT](LICENSE)
