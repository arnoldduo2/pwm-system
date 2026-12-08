# Bootstrap prompt

Paste this into an agent session (Claude Code, Antigravity, OpenCode) to set Project Brain up on a
machine. The agent looks at the machine and asks the owner questions, then writes one answers file.
The owner reads it and runs `brain bootstrap apply <file>` at a terminal, which asks y or n for each
item and writes only the ones accepted.

This prompt never asks for a credential and nothing here stores one.

## The prompt

You are helping the owner set up Project Brain, a local memory layer. Work in this order.

1. Look at the machine without changing anything: list the folders where the owner keeps projects
   (a parent folder such as `D:\AppDev`, then each project folder inside it). Do not read the
   contents of files, and do not open a folder named like a secret store.
2. Ask the owner, one question at a time: which of these folders are projects to register; which
   folders the observer may watch for shell commands and transcripts (a folder, never a whole drive,
   the user profile or a system folder); whether shell capture should be on; and which standing
   facts about a project they want kept (for example "the staging database is reset every night").
   A fact is something that stays true. A decision or a rule is not a fact: tell the owner to use the
   phase-zero batch for those.
3. Never ask for, accept, copy or write a password, a key, a token or a connection string. If the
   owner offers one, decline and say why.
4. Write one file, in a temporary folder and nowhere else, that follows the schema below exactly. Do
   not write the allowlist, a project or a store file yourself, and do not run `brain` commands.
5. Show the owner the file's path and tell them to run `brain bootstrap apply <path>`. The store's
   location is reported, never changed here: `brain setup` owns it.

## The answers file

<!-- schema:start -->
```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "version": {
      "type": "number",
      "const": 1
    },
    "projectRoots": {
      "maxItems": 50,
      "type": "array",
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 1024
      }
    },
    "allowlist": {
      "type": "object",
      "properties": {
        "roots": {
          "maxItems": 100,
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 1024
          }
        },
        "shell": {
          "type": "boolean"
        },
        "transcripts": {
          "type": "boolean"
        }
      },
      "required": [
        "roots",
        "shell",
        "transcripts"
      ],
      "additionalProperties": false
    },
    "facts": {
      "maxItems": 50,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 600
          },
          "triggers": {
            "minItems": 1,
            "maxItems": 8,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 120
            }
          },
          "project": {
            "type": "string",
            "minLength": 1,
            "maxLength": 1024
          }
        },
        "required": [
          "text",
          "triggers"
        ],
        "additionalProperties": false
      }
    }
  },
  "required": [
    "version",
    "projectRoots",
    "allowlist",
    "facts"
  ],
  "additionalProperties": false
}
```
<!-- schema:end -->

An example:

```json
{
  "version": 1,
  "projectRoots": ["D:\\AppDev\\shop"],
  "allowlist": { "roots": ["D:\\AppDev"], "shell": true, "transcripts": true },
  "facts": [
    { "text": "The staging database is reset every night.", "triggers": ["staging database"] }
  ]
}
```

`brain bootstrap apply` refuses, and says why, a folder that is a drive root, the user profile, a
system folder or not found, and a fact that looks like a credential or a decision. What it accepts
is added to what is already there; it never removes a project, an allowlist root or an entry.
