/**
 * Detection of secret-like text. Used fail-closed: when any pattern hits, the caller must not
 * persist the text. The named patterns are shared with `redact.ts`, which adds card and ID
 * numbers and is the function every persistence boundary calls.
 *
 * Every pattern is bounded and is only ever run on short pieces of text (see `pieces`), so the
 * time taken grows in step with the input, never faster.
 */
export const SECRET_KINDS = [
  "api-key",
  "token",
  "password",
  "connection-string",
  "private-key",
  "card-number",
  "id-number",
] as const;
export type SecretKind = (typeof SECRET_KINDS)[number];

export interface NamedPattern {
  readonly kind: SecretKind;
  readonly pattern: RegExp;
}

export const NAMED_PATTERNS: readonly NamedPattern[] = [
  { kind: "api-key", pattern: /sk-ant-[A-Za-z0-9_-]{16,}/ },
  { kind: "api-key", pattern: /sk-[A-Za-z0-9]{24,}/ },
  { kind: "api-key", pattern: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{8,}/ },
  { kind: "token", pattern: /gh[pousr]_[A-Za-z0-9]{20,}/ },
  { kind: "token", pattern: /github_pat_[A-Za-z0-9_]{20,}/ },
  { kind: "token", pattern: /xox[abprs]-[A-Za-z0-9-]{10,}/ },
  // Project Brain's own role-grant tokens
  { kind: "token", pattern: /pbg_[0-9a-f]{32,}/ },
  { kind: "api-key", pattern: /AKIA[0-9A-Z]{16}/ },
  { kind: "api-key", pattern: /AIza[0-9A-Za-z_-]{30,}/ },
  { kind: "private-key", pattern: /-----BEGIN [A-Z ]{0,40}PRIVATE KEY/ },
  { kind: "token", pattern: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/ },
  { kind: "token", pattern: /\bBearer\s{1,5}[A-Za-z0-9._~+/-]{20,}/ },
  // scheme://user:password@host
  {
    kind: "connection-string",
    pattern: /[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{1,100}:[^\s@]{3,200}@/i,
  },
  // KEY=value or "key": "value" where the name says it is a secret
  {
    kind: "password",
    pattern:
      /(?:password|passwd|passphrase|secret|token|credential|api[_-]?key|access[_-]?key|private[_-]?key|account[_-]?key)[\w.-]{0,40}["']?\s{0,5}[:=]\s{0,5}["']?[^\s"']{4,}/i,
  },
  // DB_PASS=..., PWD: ... (the short names, only when they stand alone)
  { kind: "password", pattern: /(?:^|[^A-Za-z])(?:pass|pwd)["']?\s{0,5}[:=]\s{0,5}["']?\S{3,}/i },
  // a quoted passphrase with spaces
  {
    kind: "password",
    pattern:
      /(?:password|passphrase|secret)[\w.-]{0,40}["']?\s{0,5}[:=]\s{0,5}["'][^"'\n]{4,200}["']/i,
  },
];

const PATTERNS: readonly RegExp[] = NAMED_PATTERNS.map((p) => p.pattern);

const PIECE = 600;
const OVERLAP = 200;

/** Lines, with any very long line cut into overlapping pieces so no pattern sees a long run. */
export function* pieces(text: string): Generator<string> {
  for (const line of text.split(/\r?\n/)) {
    if (line.length <= PIECE) {
      yield line;
      continue;
    }
    for (let at = 0; at < line.length; at += PIECE - OVERLAP) yield line.slice(at, at + PIECE);
  }
}

/** How many kinds of secret-like text appear. The matched text is never returned. */
export function countSecretLike(text: string): number {
  const seen = new Set<number>();
  // A key block header may be split from its dashes by nothing, so check it per piece too.
  for (const piece of pieces(text)) {
    PATTERNS.forEach((pattern, index) => {
      if (!seen.has(index) && pattern.test(piece)) seen.add(index);
    });
    if (seen.size === PATTERNS.length) break;
  }
  return seen.size;
}

export function looksSecret(text: string): boolean {
  for (const piece of pieces(text)) {
    if (PATTERNS.some((pattern) => pattern.test(piece))) return true;
  }
  return false;
}

/**
 * Decode a file as text. UTF-16 files (what Windows PowerShell 5.1 writes by default) are
 * decoded by their byte-order mark, so their content is checked like any other. Returns null
 * for anything that is not text, which the caller must refuse rather than guess at.
 */
export function decodeText(bytes: Buffer): string | null {
  let text: string;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = new TextDecoder("utf-16le").decode(bytes.subarray(2));
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder("utf-16be").decode(bytes.subarray(2));
  } else {
    text = bytes.toString("utf8");
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  }
  const NUL = String.fromCharCode(0);
  const REPLACEMENT = String.fromCharCode(0xfffd);
  return text.includes(NUL) || text.includes(REPLACEMENT) ? null : text;
}
