import { useId, useState, type SyntheticEvent } from "react";
import type { RecordRow } from "../../../src/ui/types";
import { usePaged } from "../usePaged";
import { MoreButton } from "./MoreButton";
import { RefLink } from "./RefLink";

type Hit = RecordRow & { readonly snippet: string; readonly host: string };

function Hits({ query, project }: { readonly query: string; readonly project: string | null }) {
  const paged = usePaged<Hit>(
    (page) => {
      const params = new URLSearchParams({ q: query });
      if (project !== null) params.set("project", project);
      params.set("page", String(page));
      return `/api/search/sessions?${params.toString()}`;
    },
    [query],
  );
  if (paged.status === "loading") {
    return (
      <p role="status" className="pane-note">
        Searching…
      </p>
    );
  }
  if (paged.status === "error") {
    return (
      <p role="alert" className="pane-note pane-error">
        {paged.message}
      </p>
    );
  }
  if (paged.rows.length === 0) return <p className="pane-note">No session records matched.</p>;
  return (
    <>
      {/* The server ranks these; there is no client sort. */}
      <ul aria-label="Search results" className="results">
        {paged.rows.map((r) => (
          <li key={r.id}>
            <RefLink ref={{ id: r.id, kind: "record", label: r.title }} />
            <span className="muted">
              {" "}
              {r.host} · {r.projectId ?? "no project"} · {r.createdAt.slice(0, 10)}
            </span>
            <span className="snippet">{r.snippet}</span>
          </li>
        ))}
      </ul>
      <MoreButton paged={paged} label="Show more results" />
    </>
  );
}

/** A box that searches session records; hits come back ranked and stay in that order. */
export function SessionSearch({
  project,
  onActive,
}: {
  readonly project: string | null;
  /** Called with true when hits are shown and false when the search is cleared. */
  readonly onActive?: ((active: boolean) => void) | undefined;
}) {
  const inputId = useId();
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    const next = draft.trim();
    if (next === "") return;
    setQuery(next);
    onActive?.(true);
  };
  const clear = (): void => {
    setDraft("");
    setQuery("");
    onActive?.(false);
  };

  return (
    <div className="search">
      <form role="search" onSubmit={submit}>
        <label htmlFor={inputId}>Search session records</label>
        <div className="search-controls">
          <input
            id={inputId}
            type="search"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
            }}
          />
          <button type="submit">Search</button>
          {query !== "" && (
            <button type="button" onClick={clear}>
              Clear search
            </button>
          )}
        </div>
      </form>
      {query !== "" && <Hits key={query} query={query} project={project} />}
    </div>
  );
}
