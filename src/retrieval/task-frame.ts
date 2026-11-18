import type { TaskFrame } from "../domain/pack.js";
import { isActionWord, stem, tokenize, topicTokens, words } from "../text/tokens.js";

export interface FrameInput {
  readonly task: string;
  readonly role?: string | undefined;
  readonly area?: string | undefined;
}

const PATH_LIKE = /(?:[\w.-]+[\\/])+[\w.-]+/;

function clean(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? "unknown" : trimmed;
}

/**
 * Read a task into a frame without guessing. The goal is the first action word, the object is
 * what the task is about, and the area is a path the caller gave or the task itself names.
 * Anything that cannot be read off the text stays "unknown".
 */
export function buildTaskFrame(input: FrameInput): TaskFrame {
  const text = input.task.trim();
  const raw = words(text);
  const goal = raw.find((w) => isActionWord(stem(w)));
  const topical = new Set(topicTokens(tokenize(text)));
  const object = raw.filter((w) => topical.has(stem(w)) && !isActionWord(stem(w))).slice(0, 4);
  const named = PATH_LIKE.exec(text)?.[0];
  return {
    goal: clean(goal),
    object: clean(object.join(" ")),
    area: clean(input.area ?? named),
    role: clean(input.role),
    text,
  };
}
