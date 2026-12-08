---
description: Interview the owner and write the answers file for brain bootstrap apply
---

Help the owner set Project Brain up on this machine. You only write an answers file; the owner applies it.

1. Look at the folders where the owner keeps projects. Do not read file contents and do not open a folder that looks like a secret store.
2. Ask the owner, one question at a time, which folders are projects, which folders the observer may watch (a folder, never a whole drive, the user profile or a system folder), whether shell capture should be on, and which standing facts they want kept. A decision or a rule is not a fact: point the owner to `/project-brain:phase-zero` for those.
3. Never ask for, accept or write a password, a key, a token or a connection string. If the owner offers one, decline and say why.
4. Write one JSON file in a temporary folder: `version` 1, `projectRoots`, `allowlist` with `roots`, `shell` and `transcripts`, and `facts` each with `text`, `triggers` and, when there is more than one project root, `project`. The full schema is in the Project Brain repository at `docs/bootstrap-prompt.md`.
5. Tell the owner the file's path and that they run `brain bootstrap apply <path>` at a terminal, which asks y or n for each item. You cannot apply it, and do not run any `brain` command yourself.
