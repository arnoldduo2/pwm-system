import type { EntryPage, EntryRow, Ref } from "../../src/ui/types";

/** A full entry page; tests override what they care about. */
export function makePage(over: Partial<EntryPage> = {}): EntryPage {
  return {
    id: "e1",
    type: "decision",
    scope: "project",
    projectId: "p1",
    state: "active",
    critical: true,
    unconfirmed: false,
    sensitive: false,
    private: false,
    text: "Use SQLite for the store",
    confidence: 4,
    updatedAt: "2026-12-04T10:00:00Z",
    source: { host: "claude-code", sessionId: "s1" },
    triggers: ["store choice", "sqlite"],
    revisions: [
      { revision: 1, at: "2026-12-01T09:00:00Z", reason: null },
      { revision: 2, at: "2026-12-04T10:00:00Z", reason: "clarified" },
    ],
    evidence: [
      { kind: "file", pointer: "docs/plan.md" },
      { kind: "entry", pointer: "e9", ref: { id: "e9", kind: "entry", label: "Older fact" } },
    ],
    replaces: [{ id: "e0", kind: "entry", label: "Old decision" }],
    replacedBy: null,
    variantOf: null,
    dependsOn: [],
    disputes: [],
    linkedFrom: [
      { id: "r1", kind: "record", label: "Wave 3 record" },
      { id: "e5", kind: "entry", label: "Linked fact" },
    ],
    decision: null,
    skill: null,
    ...over,
  };
}

/** A list row, as `/api/entries` and `/api/search/entries` send it. */
export function makeRow(
  over: Partial<EntryRow & { snippet: string | null }> & { id: string },
): EntryRow & {
  snippet: string | null;
} {
  return {
    type: "fact",
    scope: "project",
    projectId: "p1",
    state: "active",
    critical: false,
    unconfirmed: false,
    sensitive: false,
    private: false,
    text: `text of ${over.id}`,
    confidence: 3,
    updatedAt: "2026-12-01T00:00:00Z",
    source: { host: null, sessionId: null },
    snippet: null,
    ...over,
  };
}

export const entryRef = (id: string, label: string): Ref => ({ id, kind: "entry", label });
