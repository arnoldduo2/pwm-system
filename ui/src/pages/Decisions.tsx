import { useState } from "react";
import { Link, useParams } from "react-router";
import { SENSITIVE_LABEL, type EntryRow } from "../../../src/ui/types";
import { EntryView } from "../components/EntryView";
import { LockIcon } from "../components/icons";
import { MoreButton } from "../components/MoreButton";
import { StatusPill, Tag } from "../components/Pill";
import { useShell } from "../shell";
import { usePaged } from "../usePaged";

type Filter = "all" | "active" | "superseded" | "disputed" | "critical";

/** Each filter is one the entry list route already has: `state`, or `critical`. */
const FILTERS: readonly { readonly value: Filter; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "active", label: "In force" },
  { value: "superseded", label: "Superseded" },
  { value: "disputed", label: "Disputed" },
  { value: "critical", label: "Critical" },
];

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** "December 2026" from an ISO date, read as written (no time-zone shift). */
function monthOf(iso: string): string {
  const name = MONTHS[Number(iso.slice(5, 7)) - 1];
  return name === undefined ? "Undated" : `${name} ${iso.slice(0, 4)}`;
}

/** Rows arrive newest first, so months come out in order and each is one run of rows. */
function byMonth(rows: readonly EntryRow[]): { month: string; rows: EntryRow[] }[] {
  const groups: { month: string; rows: EntryRow[] }[] = [];
  for (const row of rows) {
    const month = monthOf(row.updatedAt);
    const last = groups[groups.length - 1];
    if (last?.month === month) last.rows.push(row);
    else groups.push({ month, rows: [row] });
  }
  return groups;
}

const titleOf = (row: EntryRow): string => {
  if (row.sensitive || row.text === null) return SENSITIVE_LABEL;
  const line = row.text.split("\n", 1)[0] ?? "";
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
};

/** The decisions of the chosen project by month, newest first, with the open one beside them. */
export function Decisions() {
  const { project, refreshKey } = useShell();
  const { id } = useParams();
  const [filter, setFilter] = useState<Filter>("all");

  const paged = usePaged<EntryRow>(
    (page) => {
      const params = new URLSearchParams();
      if (project !== null) params.set("project", project);
      params.set("type", "decision");
      if (filter === "critical") params.set("critical", "1");
      else if (filter !== "all") params.set("state", filter);
      params.set("sort", "date");
      params.set("page", String(page));
      return `/api/entries?${params.toString()}`;
    },
    [filter],
  );

  return (
    <section className={id === undefined ? "page split" : "page split split-open split-wide"}>
      <div className="split-main">
        <header className="page-head page-head-row">
          <h1>Decisions</h1>
          {paged.status === "ready" && paged.total !== null && (
            <span className="count">
              {paged.total}
              <span className="visually-hidden"> decisions match</span>
            </span>
          )}
        </header>
        <div role="group" aria-label="Filter decisions" className="chip-row">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              className="chip-button"
              aria-pressed={filter === f.value}
              onClick={() => {
                setFilter(f.value);
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
        {paged.status === "loading" && (
          <p role="status" className="pane-note">
            Loading decisions…
          </p>
        )}
        {paged.status === "error" && (
          <p role="alert" className="pane-note pane-error">
            {paged.message}
          </p>
        )}
        {paged.status === "ready" &&
          (paged.rows.length === 0 ? (
            <p className="pane-note">No decisions matched.</p>
          ) : (
            <>
              {byMonth(paged.rows).map((group) => (
                <section key={group.month} className="month" aria-label={group.month}>
                  <div className="month-head">
                    <h2>{group.month}</h2>
                    <span className="mono muted">
                      {group.rows.length} {group.rows.length === 1 ? "decision" : "decisions"}
                      {paged.hasMore && " loaded"}
                    </span>
                  </div>
                  <ul className="timeline" aria-label={`Decisions of ${group.month}`}>
                    {group.rows.map((row) => (
                      <li key={row.id} className={row.id === id ? "is-open" : undefined}>
                        <div className="timeline-meta">
                          <span className="mono muted">{row.updatedAt.slice(0, 10)}</span>
                          <StatusPill status={row.state} />
                          {row.critical && <Tag tone="bad">critical</Tag>}
                          {row.unconfirmed && <Tag tone="wait">unconfirmed</Tag>}
                          {row.private && <Tag>private</Tag>}
                        </div>
                        <Link
                          to={`/decisions/${encodeURIComponent(row.id)}`}
                          aria-current={row.id === id ? "true" : undefined}
                          className={
                            row.state === "superseded" ? "timeline-title struck" : "timeline-title"
                          }
                        >
                          {(row.sensitive || row.text === null) && <LockIcon />}
                          {titleOf(row)}
                        </Link>
                        <span className="mono muted">{row.id}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              <MoreButton paged={paged} label="Show more decisions" />
            </>
          ))}
      </div>
      {id === undefined ? (
        <p className="visually-hidden">Open a decision from the list.</p>
      ) : (
        <div className="drawer drawer-entry">
          <EntryView key={`${id}|${String(refreshKey)}`} id={id} />
        </div>
      )}
    </section>
  );
}
