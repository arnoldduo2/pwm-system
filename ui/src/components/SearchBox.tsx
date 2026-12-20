import { useId, useState, type SyntheticEvent } from "react";
import { EntryList } from "./EntryList";

/** A box that searches entry text; its hits are listed below it and can be sorted. */
export function SearchBox({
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
        <label htmlFor={inputId}>Search entries</label>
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
      {query !== "" && (
        <EntryList key={query} source={{ kind: "search", query }} project={project} />
      )}
    </div>
  );
}
