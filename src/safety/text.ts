/** The payload was refused. Nothing was stored. */
export class PayloadRefusedError extends Error {
  constructor(reason: string) {
    super(`Not saved: ${reason}`);
    this.name = "PayloadRefusedError";
  }
}

/**
 * The plain form of a piece of text: look-alike characters folded to their ordinary form,
 * invisible and control characters removed (a line break is kept so it can be refused).
 * Every check runs on this form and this form is what gets stored, so what was checked is
 * exactly what is later shown.
 */
export function plain(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\t/g, " ")
    .replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\r" ? c : ""))
    .replace(/ {2,}/g, " ");
}
