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
 * NOT YET PROBED. This is the setting the live probe of vision wave 3 confirms or empties
 * (docs/evidence/vision-wave3.md). Until then it holds both modes, the side that cannot let a
 * dangerous command run unasked: the host's documentation says a hook's `deny` blocks in every
 * mode, and says nothing certain about a hook's `ask` under `bypassPermissions`.
 */
export const NO_PROMPT_MODES: ReadonlySet<string> = new Set(["dontAsk", "bypassPermissions"]);

/** Audit kind marking a session record saved through such a host, whatever session it is under. */
export const UNPROVEN_RECORD = "record.unproven_host";
