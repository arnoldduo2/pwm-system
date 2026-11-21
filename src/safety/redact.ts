import { NAMED_PATTERNS, SECRET_KINDS, pieces, type SecretKind } from "./secrets.js";
import { PayloadRefusedError, plain } from "./text.js";

/**
 * The one function every persistence boundary calls before text reaches the store.
 *
 * Two policies. "refuse": anything secret-like, or anything the scanner is unsure about, stops
 * the write (a rule with a hole in it is worthless). "replace": each hit becomes a named
 * placeholder, for values that are pointers or log detail rather than knowledge. Reports carry
 * counts only; a matched value is never returned, logged or stored.
 */
export { SECRET_KINDS, type SecretKind };

export interface RedactionReport {
  readonly total: number;
  readonly counts: Readonly<Partial<Record<SecretKind, number>>>;
  /** Long mixed runs that match no named pattern but could be a credential. */
  readonly uncertain: number;
}

const EMPTY: RedactionReport = { total: 0, counts: {}, uncertain: 0 };

/** The Luhn check used by payment cards and South African ID numbers. Digits only. */
export function luhn(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

// 13 to 19 digits, allowing a single space or dash between digits.
const DIGIT_RUN = /(?<![A-Za-z0-9-])\d(?:[ -]?\d){12,18}(?![A-Za-z0-9-])/g;
// Zimbabwe national ID: NN-NNNNNN[N] A NN
const ZW_ID = /\b\d{2}-\d{6,7}\s?[A-Za-z]\s?\d{2}\b/g;
// US social security number
const US_SSN = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;
// A long run that could be a key: letters, digits and the characters base64 uses.
const LONG_RUN = /[A-Za-z0-9_+/=-]{32,}/g;
const URL_OR_PATH = /^(?:[a-z][a-z0-9+.-]*:\/\/|[A-Za-z]:[\\/]|\.{0,2}[\\/]|~[\\/])/i;

/** What a run of digits is: a card number, a South African ID number, or neither. */
function digitRunKind(match: string): SecretKind | null {
  const digits = match.replace(/[ -]/g, "");
  if (/^(\d)\1+$/.test(digits) || !luhn(digits)) return null;
  if (digits.length === 13 && digits === match) {
    const month = Number(digits.slice(2, 4));
    const day = Number(digits.slice(4, 6));
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return "id-number";
  }
  return "card-number";
}

function isUncertainRun(run: string): boolean {
  if (!/[a-z]/.test(run) || !/[A-Z]/.test(run) || !/\d/.test(run)) return false;
  // Hex digests, commit hashes and UUIDs are identifiers, not credentials.
  if (/^[0-9a-fA-F-]+$/.test(run)) return false;
  return true;
}

function countUncertain(text: string): number {
  let found = 0;
  for (const word of text.split(/\s+/)) {
    if (word.length < 32) continue;
    // A path or a link without credentials (one with credentials is a named pattern).
    if (URL_OR_PATH.test(word.replace(/^["'(<[]+/, ""))) continue;
    for (const run of word.match(LONG_RUN) ?? []) if (isUncertainRun(run)) found += 1;
  }
  return found;
}

function global(pattern: RegExp): RegExp {
  return new RegExp(
    pattern.source,
    pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`,
  );
}

const NAMED_GLOBAL = NAMED_PATTERNS.map((p) => ({ kind: p.kind, pattern: global(p.pattern) }));

/** Replace every hit in one bounded piece of text, counting by kind. */
function redactPiece(piece: string, counts: Partial<Record<SecretKind, number>>): string {
  const hit = (kind: SecretKind): string => {
    counts[kind] = (counts[kind] ?? 0) + 1;
    return `[redacted:${kind}]`;
  };
  let out = piece;
  for (const { kind, pattern } of NAMED_GLOBAL) out = out.replace(pattern, () => hit(kind));
  out = out.replace(ZW_ID, () => hit("id-number"));
  out = out.replace(US_SSN, () => hit("id-number"));
  out = out.replace(DIGIT_RUN, (match) => {
    const kind = digitRunKind(match);
    return kind === null ? match : hit(kind);
  });
  return out;
}

function process(text: string): { text: string; report: RedactionReport } {
  const counts: Partial<Record<SecretKind, number>> = {};
  const lines: string[] = [];
  let uncertain = 0;
  for (const line of text.split(/(\r?\n)/)) {
    if (line === "\n" || line === "\r\n") {
      lines.push(line);
      continue;
    }
    let redacted = line;
    if (line.length <= 600) {
      redacted = redactPiece(line, counts);
    } else {
      // A very long line is checked in overlapping pieces so no pattern sees a long run. Such a
      // line is never knowledge; if anything in it hits, the whole line is withheld.
      const before = Object.values(counts).reduce((a, b) => a + b, 0);
      for (const piece of pieces(line)) redactPiece(piece, counts);
      const after = Object.values(counts).reduce((a, b) => a + b, 0);
      if (after > before) redacted = "[redacted:long-line]";
    }
    uncertain += countUncertain(redacted);
    lines.push(redacted);
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { text: lines.join(""), report: { total, counts, uncertain } };
}

/** Count what looks secret in `text`. Nothing is changed and no value is returned. */
export function scan(text: string): RedactionReport {
  return process(text).report;
}

/** Replaces each hit with "[redacted:<kind>]". Throws PayloadRefusedError when `uncertain > 0`. */
export function redact(text: string): { readonly text: string; readonly report: RedactionReport } {
  const result = process(text);
  if (result.report.uncertain > 0) {
    throw new PayloadRefusedError(
      "it contains a long random-looking value that could be a credential. Describe it without the value.",
    );
  }
  return result;
}

export function mergeReports(a: RedactionReport, b: RedactionReport): RedactionReport {
  const counts: Partial<Record<SecretKind, number>> = { ...a.counts };
  for (const kind of SECRET_KINDS) {
    const add = b.counts[kind] ?? 0;
    if (add > 0) counts[kind] = (counts[kind] ?? 0) + add;
  }
  return { total: a.total + b.total, counts, uncertain: a.uncertain + b.uncertain };
}

const MAX_DEPTH = 8;
const MAX_STRING = 20_000;

/** `scan` over every string inside a value. Counts only. */
export function scanDeep(value: unknown, depth = 0): RedactionReport {
  if (depth > MAX_DEPTH) return EMPTY;
  if (typeof value === "string") return scan(plain(value.slice(0, MAX_STRING)));
  if (Array.isArray(value)) {
    return value.reduce<RedactionReport>((r, v) => mergeReports(r, scanDeep(v, depth + 1)), EMPTY);
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).reduce<RedactionReport>(
      (r, v) => mergeReports(r, scanDeep(v, depth + 1)),
      EMPTY,
    );
  }
  return EMPTY;
}

export function isClean(report: RedactionReport): boolean {
  return report.total === 0 && report.uncertain === 0;
}

/**
 * THE boundary function: plain() every string, then refuse or replace. Deep over objects and
 * arrays; numbers, booleans and null pass through unchanged.
 */
export function persistable<T>(
  value: T,
  policy: "refuse" | "replace",
): { readonly value: T; readonly report: RedactionReport } {
  let report = EMPTY;
  const walk = (node: unknown, depth: number): unknown => {
    if (depth > MAX_DEPTH) throw new PayloadRefusedError("it is nested too deeply.");
    if (typeof node === "string") {
      if (node.length > MAX_STRING) throw new PayloadRefusedError("a field is far too long.");
      const flat = plain(node);
      if (policy === "replace") {
        const result = redact(flat);
        report = mergeReports(report, result.report);
        return result.text;
      }
      const found = scan(flat);
      report = mergeReports(report, found);
      if (found.total > 0 || found.uncertain > 0) {
        throw new PayloadRefusedError(
          "it contains text that looks like a secret, a card number or an ID number. Describe what was done without the value.",
        );
      }
      return flat;
    }
    if (Array.isArray(node)) return node.map((item) => walk(item, depth + 1));
    if (typeof node === "object" && node !== null) {
      return Object.fromEntries(
        Object.entries(node).map(([key, item]) => [key, walk(item, depth + 1)]),
      );
    }
    return node;
  };
  const out = walk(value, 0) as T;
  return { value: out, report };
}
