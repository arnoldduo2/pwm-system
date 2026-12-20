import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { Ref } from "../../../src/ui/types";
import { EntryList } from "../components/EntryList";
import { EntryView } from "../components/EntryView";
import { refHref } from "../components/RefLink";
import { SearchBox } from "../components/SearchBox";
import { Tree } from "../components/Tree";
import { useShell } from "../shell";

type View = "kind" | "source" | "list";

const VIEWS: readonly (readonly [View, string])[] = [
  ["kind", "By kind"],
  ["source", "By source"],
  ["list", "List"],
];

/** The id in `/vault/entry/<id>`, or null on any other address. */
function entryIdOf(pathname: string): string | null {
  const found = /^\/vault\/entry\/([^/]+)\/?$/.exec(pathname);
  if (found?.[1] === undefined) return null;
  try {
    return decodeURIComponent(found[1]);
  } catch {
    return null;
  }
}

function askedOf(state: unknown): string {
  if (typeof state !== "object" || state === null || !("q" in state)) return "";
  return typeof state.q === "string" ? state.q.trim() : "";
}

export function Vault() {
  const { project, refreshKey } = useShell();
  const navigate = useNavigate();
  const location = useLocation();
  const { pathname } = location;
  const state: unknown = location.state;
  const id = entryIdOf(pathname);
  const [view, setView] = useState<View>("kind");
  const [searching, setSearching] = useState(false);
  // Words sent from the top bar's search field arrive in the router's state.
  const asked = askedOf(state);
  const [seed, setSeed] = useState(asked);
  if (asked !== "" && asked !== seed) setSeed(asked);

  const open = (ref: Ref): void => {
    const href = refHref(ref);
    if (href !== null) void navigate(href);
  };

  return (
    <section className="page vault">
      <h1 className="visually-hidden">Vault</h1>
      <div className="vault-grid">
        <div className="vault-side">
          <SearchBox key={seed} initialQuery={seed} project={project} onActive={setSearching} />
          <div hidden={searching}>
            <div role="group" aria-label="Arrange the vault" className="view-switch">
              {VIEWS.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={view === value}
                  onClick={() => {
                    setView(value);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {view === "list" ? (
              <EntryList source={{ kind: "list" }} project={project} />
            ) : (
              <Tree by={view} project={project} selectedId={id ?? undefined} onOpen={open} />
            )}
          </div>
        </div>
        <div className="vault-main">
          {id === null ? (
            <p className="pane-note">Open an entry from the tree or search.</p>
          ) : (
            <EntryView key={`${id}|${String(refreshKey)}`} id={id} />
          )}
        </div>
      </div>
    </section>
  );
}
