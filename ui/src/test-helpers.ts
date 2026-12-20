import type {
  DocumentRow,
  EntryPage,
  EntryRow,
  RecordRow,
  Ref,
  SessionRow,
} from "../../src/ui/types";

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
    allowed: [],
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

/** A session as `/api/sessions` sends it. */
export function makeSession(over: Partial<SessionRow> & { id: string }): SessionRow {
  return {
    title: `Session ${over.id}`,
    host: "claude-code",
    projectId: "p1",
    role: "main",
    startedAt: "2026-12-10T08:00:00Z",
    lastSeenAt: "2026-12-10T09:00:00Z",
    endedAt: null,
    state: "recent",
    records: 1,
    latest: null,
    ...over,
  };
}

/** A session record row. */
export function makeRecordRow(over: Partial<RecordRow> & { id: string }): RecordRow {
  return {
    sessionId: "s1",
    projectId: "p1",
    trigger: "end",
    status: "saved",
    title: `title of ${over.id}`,
    createdAt: "2026-12-10T09:30:00Z",
    ...over,
  };
}

/** A document row. */
export function makeDocument(over: Partial<DocumentRow> & { id: string }): DocumentRow {
  return {
    projectId: "p1",
    kind: "plan",
    title: `title of ${over.id}`,
    path: `docs/${over.id}.md`,
    changedAt: "2026-12-09T10:00:00Z",
    versions: 2,
    ...over,
  };
}
