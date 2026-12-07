/**
 * Which hosts cannot show that a piece of text was typed by the owner. On OpenCode a slash
 * command, another plugin or an API client produces the same message a person does, so nothing
 * from it is taken as the owner's words and nothing it submits is stored as `stated` (owner
 * decision, 2026-11-28).
 */
const NO_OWNER_WORDS: ReadonlySet<string> = new Set(["opencode"]);

export function provesOwnerWords(host: string | undefined): boolean {
  return host === undefined || !NO_OWNER_WORDS.has(host);
}

/**
 * Permission modes of Claude Code in which the pre-tool check answers `deny` instead of `ask`
 * (owner answer Q2, 2026-12-04: ask, and deny where no prompt is shown).
 *
 * `bypassPermissions` is not one: since the owner decision of 2026-12-07 it never asks either
 * (see AUTO_MODES). `dontAsk` was probed headless only, where `ask` and `deny` both blocked
 * (docs/evidence/vision-wave3.md).
 */
export const NO_PROMPT_MODES: ReadonlySet<string> = new Set(["dontAsk"]);

/**
 * Permission modes in which the pre-tool check never asks (owner decision, 2026-12-07): the owner
 * chose these modes to work unattended, and a prompt there stalls the session until answered.
 * Stored rules are still shown to the agent as context; only the ask is dropped.
 */
export const AUTO_MODES: ReadonlySet<string> = new Set(["auto", "bypassPermissions"]);

/** Audit kind marking a session record saved through such a host, whatever session it is under. */
export const UNPROVEN_RECORD = "record.unproven_host";
