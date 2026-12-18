# Host hook payload fixtures

Made-up examples of what Codex and Antigravity send to a hook on stdin. Every value is invented
(`demo-...`, `/workspace/demo-project`); no real project name, path, prompt or note belongs here,
because the repository is public. A payload captured from a real host is reduced to its key names
and given made-up values like these before it is committed.

`manifest.json` says which lifecycle event each fixture stands for. A host's adapter may advertise an
event as a `hook` only if it has an entry here (`tests/host-fixtures.test.ts`).

## Where each shape came from

All shapes below come from the hosts' published documentation and source (read through Context7 on
2026-12-18). None was observed on a running host: **no captured payload exists yet**. The owner's live
check (`docs/evidence/vision-wave5c.md`, Task 9) is what turns "documented" into "observed".

| Fixture | Source | Status |
| --- | --- | --- |
| `codex-session-start.json` | Codex `hooks/src/schema.rs` (`SessionStartCommandInput`) | documented, not observed |
| `codex-user-prompt-submit.json` | Codex `hooks/src/events/user_prompt_submit.rs` | documented, not observed |
| `codex-pre-tool-use-bash.json` | Codex `PreToolUseCommandInput`; shell tool is named `Bash`, input `{ "command" }` | documented, not observed |
| `codex-post-tool-use-bash.json` | Codex PostToolUse payload (`tool_input`, `tool_response`); the shape of `tool_response` is not documented, so its value here is a plain string | partly guessed |
| `antigravity-session-start.json` | Antigravity docs, hooks, "Common fields" | documented, not observed |
| `antigravity-pre-invocation.json` | Antigravity docs, hooks, `PreInvocation` | documented, not observed |
| `antigravity-post-tool-use-run-command.json` | Antigravity docs, hooks, `PostToolUse` (`toolCall.args.CommandLine`) | documented, not observed |

## Which fields say which host sent it

- Codex: `hook_event_name` plus `turn_id` and `model` (snake_case keys). `permission_mode` is present.
- Antigravity: `hookEventName` plus `conversationId`, `workspacePaths` and `modelName` (camelCase keys).
  Which of `cwd` and `workspacePaths[0]` names the project is not documented: `cwd` may be the plugin's
  folder, because command hooks run with it as their working folder. The adapter takes `workspacePaths[0]`
  only, with no `cwd` fallback, until the live check. Codex's `cwd` is likewise the only source of its folder.

Antigravity's `PreToolUse` shape is documented but has no fixture: nothing here uses it (see the evidence
note for why).
