import { ApiError } from "./api";

/** What a pane says when its call failed: short, and never the server's own text. */
export function describeError(error: unknown): string {
  const code = error instanceof ApiError ? error.code : "internal";
  if (code === "not-found") return "This item is not in the store.";
  if (code === "unreachable") return "Cannot reach brain ui. Check that it is still running.";
  return `The request failed (${code}).`;
}
