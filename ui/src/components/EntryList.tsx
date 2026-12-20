import { useEffect, useId, useRef, useState } from "react";
import { SENSITIVE_LABEL, type EntryRow } from "../../../src/ui/types";
import { get } from "../api";
import { describeError } from "../errors";
import { useShell } from "../shell";
import { RefLink } from "./RefLink";

type Row = EntryRow & { readonly snippet?: string | null };

interface Page {
  readonly rows: Row[];
  readonly page: number;
  readonly pages: number;
}

export type Source =
  { readonly kind: "list" } | { readonly kind: "search"; readonly query: string };

const SORTS = ["date", "kind", "host", "project"] as const;
type Sort = (typeof SORTS)[number] | "relevance";
const SORT_LABELS: Readonly<Record<Sort, string>> = {
  relevance: "Relevance",
  date: "Date",
  kind: "Kind",
  host: "Host",
  project: "Project",
};

const LAST = "\uffff";
/** The same orders the server sorts lists by; a search is ranked by the server, then sorted here. */
const COMPARE: Readonly<Record<Exclude<Sort, "relevance">, (a: Row, b: Row) => number>> = {
  date: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  kind: (a, b) => a.type.localeCompare(b.type),
  host: (a, b) => (a.source.host ?? LAST).localeCompare(b.source.host ?? LAST),
  project: (a, b) => (a.projectId ?? LAST).localeCompare(b.projectId ?? LAST),
};

/** A row with the place the server gave it (its rank), which Relevance restores. */
interface Ranked {
  readonly row: Row;
  readonly rank: number;
}

/** One place that orders rows: a search is sorted here, anything else keeps server order. */
function arrange(items: readonly Ranked[], by: Sort, search: boolean): Ranked[] {
  if (!search) return [...items];
  const compare = by === "relevance" ? undefined : COMPARE[by];
  return [...items].sort((a, b) => (compare?.(a.row, b.row) ?? 0) || a.rank - b.rank);
}

type State =
  | {
      readonly key: string;
      readonly status: "ready";
      readonly rows: readonly Ranked[];
      readonly page: number;
      readonly pages: number;
      readonly moreBusy: boolean;
      readonly moreError: string | null;
    }
  | { readonly key: string; readonly status: "error"; readonly message: string };

const labelOf = (row: Row): string => {
  if (row.sensitive || row.text === null) return SENSITIVE_LABEL;
  const line = row.text.split("\n", 1)[0] ?? "";
  return line.length > 100 ? `${line.slice(0, 100)}…` : line;
};

/** Entries as a list: all of them sorted server side, or the hits of a search sorted here. */
export function EntryList({
  source,
  project,
}: {
  readonly source: Source;
  readonly project: string | null;
}) {
  const { refreshKey, report } = useShell();
  const sortId = useId();
  const search = source.kind === "search";
  const [sort, setSort] = useState<Sort>(search ? "relevance" : "date");
  const [state, setState] = useState<State | null>(null);
  // The newest sort, for replies that arrive after the picker changed.
  const sortRef = useRef(sort);

  const urlFor = (page: number): string => {
    const params = new URLSearchParams();
    if (source.kind === "search") params.set("q", source.query);
    if (project !== null) params.set("project", project);
    if (source.kind === "list") params.set("sort", sort === "relevance" ? "date" : sort);
    params.set("page", String(page));
    return `${source.kind === "search" ? "/api/search/entries" : "/api/entries"}?${params.toString()}`;
  };

  // A search is sorted here, so changing its order does not ask again.
  const key = [
    source.kind,
    source.kind === "search" ? source.query : sort,
    project ?? "",
    String(refreshKey),
  ].join("|");

  useEffect(() => {
    let live = true;
    get<Page>(urlFor(1)).then(
      (reply) => {
        if (!live) return;
        setState({
          key,
          status: "ready",
          rows: arrange(
            reply.rows.map((row, rank) => ({ row, rank })),
            sortRef.current,
            search,
          ),
          page: reply.page,
          pages: reply.pages,
          moreBusy: false,
          moreError: null,
        });
      },
      (error: unknown) => {
        if (!live) return;
        report(error);
        setState({ key, status: "error", message: describeError(error) });
      },
    );
    return () => {
      live = false;
    };
    // `key` stands for every input of the request.
  }, [key, report]);

  const more = (): void => {
    if (state?.key !== key || state.status !== "ready") return;
    const base = state;
    setState({ ...base, moreBusy: true, moreError: null });
    get<Page>(urlFor(base.page + 1)).then(
      (reply) => {
        setState((now) => {
          if (now?.key !== key || now.status !== "ready") return now;
          const seen = new Set(now.rows.map((r) => r.row.id));
          const start = now.rows.reduce((top, r) => Math.max(top, r.rank + 1), 0);
          const fresh = reply.rows
            .filter((r) => !seen.has(r.id))
            .map((row, i) => ({ row, rank: start + i }));
          // Rows already shown keep their place; the new ones follow, in the newest sort.
          return {
            ...now,
            rows: [...now.rows, ...arrange(fresh, sortRef.current, search)],
            page: reply.page,
            pages: reply.pages,
            moreBusy: false,
          };
        });
      },
      (error: unknown) => {
        report(error);
        setState((now) =>
          now?.key !== key || now.status !== "ready"
            ? now
            : { ...now, moreBusy: false, moreError: describeError(error) },
        );
      },
    );
  };

  const options: Sort[] = search ? ["relevance", ...SORTS] : [...SORTS];
  const picker = (
    <div className="sort">
      <label htmlFor={sortId}>{search ? "Sort loaded results" : "Sort by"}</label>
      <select
        id={sortId}
        value={sort}
        onChange={(e) => {
          const next = options.find((o) => o === e.target.value);
          if (next === undefined) return;
          sortRef.current = next;
          setSort(next);
          if (search) {
            setState((now) =>
              now?.status === "ready" ? { ...now, rows: arrange(now.rows, next, true) } : now,
            );
          }
        }}
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {SORT_LABELS[o]}
          </option>
        ))}
      </select>
    </div>
  );

  if (state?.key !== key) {
    return (
      <>
        {picker}
        <p role="status" className="pane-note">
          {search ? "Searching…" : "Loading the list…"}
        </p>
      </>
    );
  }
  if (state.status === "error") {
    return (
      <>
        {picker}
        <p role="alert" className="pane-note pane-error">
          {state.message}
        </p>
      </>
    );
  }

  const rows = state.rows.map((r) => r.row);
  return (
    <>
      {picker}
      {rows.length === 0 ? (
        <p className="pane-note">{search ? "No entries matched." : "No entries yet."}</p>
      ) : (
        <ul aria-label="Results" className="results">
          {rows.map((row) => (
            <li key={row.id}>
              <RefLink
                ref={{
                  id: row.id,
                  kind: "entry",
                  label: labelOf(row),
                  ...(row.private ? { private: true as const } : {}),
                }}
              />
              <span className="muted">
                {" "}
                {row.type} · {row.source.host ?? "owner / seed"} · {row.projectId ?? "no project"} ·{" "}
                {row.updatedAt.slice(0, 10)}
              </span>
              {!row.sensitive && row.snippet !== undefined && row.snippet !== null && (
                <span className="snippet">{row.snippet}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {state.page < state.pages && (
        <button type="button" disabled={state.moreBusy} onClick={more}>
          Show more results
        </button>
      )}
      {state.moreError !== null && (
        <p role="alert" className="pane-error">
          {state.moreError}
        </p>
      )}
    </>
  );
}
