/**
 * Capture lines a host reports itself, for a host with no transcript file (OpenCode). Each line is
 * one JSON object carrying its message `id`; the host sends its whole active context, and the
 * brain, not the host, decides what is new: everything after the mark it stored last time.
 */

type Json = Record<string, unknown>;

function parse(line: string): Json {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null ? (value as Json) : {};
  } catch {
    return {};
  }
}

export function lastLineId(lines: readonly string[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const id = parse(lines[i] ?? "")["id"];
    if (typeof id === "string" && id !== "") return id;
  }
  return undefined;
}

export interface Slice {
  readonly lines: readonly string[];
  /** Why nothing could be taken: the caller moves its mark to the end and logs it. */
  readonly lost: "no-start" | "mark-lost" | null;
}

/**
 * The lines after the stored mark, which is located by position (message ids are not always in
 * order). Without a stored mark, the span starts at the earliest user message the host's prompt
 * hook stamped, so work from before the plugin saw the session is not taken, and a first turn that
 * failed still is. A fork carries its parent's stamped messages, so there it is the latest one. A mark that is no longer in
 * the context was compacted away: what follows the compaction is new. Otherwise nothing is taken.
 */
export function sliceAfterMark(
  lines: readonly string[],
  mark: string | null,
  options: { fork?: boolean | undefined } = {},
): Slice {
  const parsed = lines.map(parse);
  const last = (test: (line: Json) => boolean): number => {
    for (let i = parsed.length - 1; i >= 0; i -= 1) if (test(parsed[i] ?? {})) return i;
    return -1;
  };
  if (mark === null) {
    const stamped = (l: Json) => l["type"] === "user" && l["stamped"] === true;
    const start = options.fork === true ? last(stamped) : parsed.findIndex(stamped);
    return start < 0 ? { lines: [], lost: "no-start" } : { lines: lines.slice(start), lost: null };
  }
  const at = last((l) => l["id"] === mark);
  if (at >= 0) return { lines: lines.slice(at + 1), lost: null };
  const compacted = last((l) => l["type"] === "compaction");
  return compacted >= 0
    ? { lines: lines.slice(compacted + 1), lost: null }
    : { lines: [], lost: "mark-lost" };
}

/**
 * The same lines with every typed word removed: a user line keeps only its tool results. For a
 * host that cannot show the owner typed something, so none of it can become the owner's words.
 */
export function withoutTypedText(lines: readonly string[]): string[] {
  return lines.map((line) => {
    const event = parse(line);
    if (event["type"] !== "user") return line;
    const message = event["message"] as Json | undefined;
    const content = message?.["content"];
    const results = Array.isArray(content)
      ? content.filter((c) => (c as Json | null)?.["type"] === "tool_result")
      : [];
    return JSON.stringify({ ...event, message: { content: results } });
  });
}
