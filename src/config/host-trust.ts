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

/** Audit kind marking a session record saved through such a host, whatever session it is under. */
export const UNPROVEN_RECORD = "record.unproven_host";
