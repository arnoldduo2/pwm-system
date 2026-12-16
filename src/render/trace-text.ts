import type { TraceReport, TraceSummary } from "../service/trace-ops.js";

/** The text form of `brain trace`. */

const count = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? "" : "s"}`;

export function traceList(traces: readonly TraceSummary[]): string {
  if (traces.length === 0) return "No traces.";
  return traces
    .map((t) => {
      const failed = t.failedTools === 0 ? "" : ` (${String(t.failedTools)} failed)`;
      const retrievals = t.retrievals === 1 ? "1 retrieval" : `${String(t.retrievals)} retrievals`;
      return (
        `${t.id}  ${t.openedAt}  ${t.host}  ${t.sessionId ?? "-"}  ${t.projectId ?? "-"}  ` +
        `${retrievals}, ${count(t.tools, "tool")}${failed}, ${count(t.writes, "write")}`
      );
    })
    .join("\n");
}

export function traceReport(t: TraceReport): string {
  const lines = [
    `Trace ${t.id}, opened ${t.openedAt}`,
    `Host ${t.host}, session ${t.sessionId ?? "-"}, project ${t.projectId ?? "-"}, ` +
      `instructions ${t.instructions}`,
    "",
    ...(t.steps.length === 0
      ? ["Nothing was recorded on it."]
      : t.steps.map((s) => `${s.at}  ${s.text}`)),
  ];
  if (t.hidden > 0) {
    lines.push(`${count(t.hidden, "record")} not shown: not readable from this folder.`);
  }
  lines.push(
    "",
    `Likely cause: ${t.cause.kind === "prompt-or-model" ? "prompt or model" : t.cause.kind}`,
    ...t.cause.reasons.map((r) => `  ${r}`),
    ...t.notes.map((n) => `Note: ${n}.`),
    "These are hints, not proof. Sub-agents work in their parent's session, so their calls are " +
      "on the same trace. A session idle for 30 minutes beside another in the same folder can " +
      "have its get_context filed on the other's trace unless it names its session.",
  );
  return lines.join("\n");
}
