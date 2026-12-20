/**
 * Kind and status marks. Each is a coloured dot plus its name in words: colour never carries the
 * meaning alone. Class names come from fixed lists here, never from store text.
 */

const KIND_TONE: Readonly<Record<string, string>> = {
  decision: "decision",
  fact: "fact",
  procedure: "procedure",
  skill: "procedure",
  constraint: "constraint",
  session: "session",
  record: "session",
  document: "document",
};

const STATUS: Readonly<Record<string, { readonly tone: string; readonly label: string }>> = {
  // entries
  active: { tone: "ok", label: "in force" },
  superseded: { tone: "idle", label: "superseded" },
  archived: { tone: "idle", label: "archived" },
  disputed: { tone: "wait", label: "disputed" },
  // proposals
  pending: { tone: "wait", label: "pending" },
  open: { tone: "wait", label: "pending" },
  approved: { tone: "ok", label: "approved" },
  rejected: { tone: "bad", label: "rejected" },
  withdrawn: { tone: "idle", label: "withdrawn" },
  // sessions
  recent: { tone: "ok", label: "recent" },
  ended: { tone: "idle", label: "ended" },
  expired: { tone: "idle", label: "expired" },
};

/** `active` means two things: an entry in force, and a session still running. */
const SESSION_ACTIVE = { tone: "wait", label: "active" } as const;

export function kindTone(kind: string): string {
  return KIND_TONE[kind] ?? "document";
}

/** A dot in the colour of a kind; the name must be written beside it by the caller. */
export function KindDot({ kind }: { readonly kind: string }) {
  return <span className={`dot tone-${kindTone(kind)}`} aria-hidden="true" />;
}

export function KindPill({ kind }: { readonly kind: string }) {
  return (
    <span className={`pill tone-${kindTone(kind)}`}>
      <span className="dot" aria-hidden="true" />
      {kind}
    </span>
  );
}

export function StatusPill({
  status,
  of = "entry",
}: {
  readonly status: string;
  readonly of?: "entry" | "proposal" | "session";
}) {
  const found =
    of === "session" && status === "active"
      ? SESSION_ACTIVE
      : (STATUS[status] ?? { tone: "idle", label: status });
  return (
    <span className={`pill tone-${found.tone}`}>
      <span className="dot" aria-hidden="true" />
      {found.label}
    </span>
  );
}

/** A plain labelled pill: critical, private, sensitive, unconfirmed, a scope. */
export function Tag({
  children,
  tone = "plain",
}: {
  readonly children: string;
  readonly tone?: "plain" | "bad" | "wait";
}) {
  return <span className={`pill tone-${tone}`}>{children}</span>;
}
