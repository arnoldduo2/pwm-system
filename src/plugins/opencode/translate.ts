/**
 * Pure translation from OpenCode's shapes to what the brain reads. Bundled into the plugin, so it
 * imports only Node.
 *
 * Trust: only facts of what the agent did leave this file. No message text (typed, synthetic,
 * subagent, system, skill, compaction summary or the agent's own), no attachment and no file
 * content is ever sent. Every message still gives one line carrying its id, so the brain can find
 * its mark by position.
 */
import path from "node:path";

/** The most sent to the brain in one call: the newest messages, whole. */
export const MAX_LINES_BYTES = 4 * 1024 * 1024;
const MAX_COMMAND = 4000;
const MAX_OUTPUT = 8000;
const MAX_ANSWER = 600;

type Json = Record<string, unknown>;

export const asRecord = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
export const asText = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const EDIT_NAMES: Readonly<Record<string, "Write" | "Edit">> = { write: "Write", edit: "Edit" };

/** The file a completed `write` or `edit` call changed, or null. */
export function toolWrite(
  event: unknown,
  directory: string,
): { tool: "Write" | "Edit"; file: string } | null {
  const call = asRecord(event);
  const tool = EDIT_NAMES[asText(call["tool"]) ?? ""];
  const file = asText(asRecord(call["input"])["path"]);
  if (tool === undefined || file === undefined || call["status"] !== "completed") return null;
  return { tool, file: path.resolve(directory, file) };
}

interface Call {
  readonly name: string;
  readonly input: Json;
  readonly failed: boolean;
  readonly output: string;
}

function outputText(content: unknown): string {
  if (typeof content === "string") return content;
  return asList(content)
    .map((part) => asText(asRecord(part)["text"]) ?? "")
    .filter((part) => part !== "")
    .join("\n");
}

/** One finished tool call as the transcript call it corresponds to, or null for nothing. */
function translateCall(name: string, state: Json, directory: string): Call | null {
  const input = asRecord(state["input"]);
  const metadata = asRecord(state["metadata"]);
  const completed = state["status"] === "completed";
  const edit = EDIT_NAMES[name];
  if (edit !== undefined) {
    const file = asText(input["path"]);
    if (file === undefined) return null;
    const resolved = path.resolve(directory, file);
    return { name: edit, input: { file_path: resolved }, failed: !completed, output: "" };
  }
  if (name === "shell") {
    const command = asText(input["command"]);
    const exit = metadata["exit"];
    // A finished command without an exit code (a background one) is not claimed either way.
    if (command === undefined || (completed && typeof exit !== "number")) return null;
    return {
      name: "Bash",
      input: { command: command.slice(0, MAX_COMMAND) },
      failed: !completed || exit !== 0,
      output: outputText(state["content"]).slice(0, MAX_OUTPUT),
    };
  }
  if (name === "question" && completed) {
    // The reader matches "question"="answer", so neither may hold a double quote.
    const clean = (value: string) => value.replaceAll('"', "'").slice(0, MAX_ANSWER);
    const answers = asList(metadata["answers"]);
    const questions = asList(input["questions"]).map(asRecord);
    const pairs: string[] = [];
    const asked = questions.map((q, i) => {
      const question = clean(asText(q["question"]) ?? "");
      const answer = asList(answers[i])
        .filter((a) => typeof a === "string")
        .join(", ");
      if (question !== "" && answer !== "") pairs.push(`"${question}"="${clean(answer)}"`);
      const options = asList(q["options"]).map((o) => ({
        label: asText(asRecord(o)["label"]) ?? "",
      }));
      return { question, options };
    });
    if (pairs.length === 0) return null;
    return {
      name: "AskUserQuestion",
      input: { questions: asked },
      failed: false,
      output: pairs.join(", "),
    };
  }
  return null;
}

/**
 * The lines of one message, or null when a tool call in it has not finished and may still: the
 * mark must not pass it. Once a later user message exists (`over`), an unfinished call is left out
 * instead, so it cannot hold capture back for good. A message without an id gives no lines.
 */
function messageLines(message: Json, directory: string, over: boolean): string[] | null {
  const id = asText(message["id"]);
  const type = asText(message["type"]);
  if (id === undefined || type === undefined) return [];
  if (type === "user") {
    const stamped = asRecord(message["metadata"])["projectBrain"] === true;
    return [JSON.stringify({ type, id, stamped })];
  }
  if (type !== "assistant") return [JSON.stringify({ type, id })];
  const uses: Json[] = [];
  const results: Json[] = [];
  for (const part of asList(message["content"]).map(asRecord)) {
    if (part["type"] !== "tool") continue;
    const state = asRecord(part["state"]);
    if (state["status"] !== "completed" && state["status"] !== "error") {
      if (over) continue;
      return null;
    }
    const call = translateCall(asText(part["name"]) ?? "", state, directory);
    if (call === null) continue;
    const use = `${id}:${asText(part["id"]) ?? String(uses.length)}`;
    uses.push({ type: "tool_use", id: use, name: call.name, input: call.input });
    results.push({
      type: "tool_result",
      tool_use_id: use,
      is_error: call.failed,
      content: call.output,
    });
  }
  const line = JSON.stringify({ type, id, message: { content: uses } });
  return results.length === 0
    ? [line]
    : [line, JSON.stringify({ type: "user", id, message: { content: results } })];
}

/**
 * `ctx.session.context()` as capture lines, oldest first, with the id of the last message sent
 * (the mark). Only the newest whole messages within `limit` bytes are kept.
 */
export function toLines(
  messages: unknown,
  directory: string,
  limit: number = MAX_LINES_BYTES,
): { lines: string[]; mark: string | undefined } {
  const groups: { id: string; lines: string[] }[] = [];
  const all = asList(messages).map(asRecord);
  const lastUser = all.findLastIndex((message) => message["type"] === "user");
  for (const [index, message] of all.entries()) {
    const lines = messageLines(message, directory, index < lastUser);
    if (lines === null) break;
    if (lines.length > 0) groups.push({ id: String(message["id"]), lines });
  }
  let size = 0;
  let from = groups.length;
  while (from > 0) {
    const group = groups[from - 1];
    const bytes = Buffer.byteLength((group?.lines ?? []).join("\n")) + 1;
    if (size + bytes > limit) break;
    size += bytes;
    from -= 1;
  }
  const kept = groups.slice(from);
  return { lines: kept.flatMap((g) => g.lines), mark: kept.at(-1)?.id };
}
