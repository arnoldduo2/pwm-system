---
description: Show what other sessions on this project are doing and what earlier sessions recorded
argument-hint: "[session or record id]"
---

Arguments: $ARGUMENTS

1. If the arguments contain an id starting `ses-` or `rec-`, call the `get_session` tool of the `project-brain` MCP server with that id and `cwd` set to the absolute path of the current project folder. Present a session as its latest checkpoints and the list of its records; present a record as what was achieved, the decisions with their reasons, questions answered, choices made and open items.
2. Otherwise call `list_sessions` with `cwd` set to the current project folder. For each session show its state, host, latest checkpoint and how many records it has saved, newest first.
3. Say plainly that these are sessions' own working notes and are not verified. If there are none, say so in one line.
