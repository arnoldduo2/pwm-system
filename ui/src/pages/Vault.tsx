import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { Ref } from "../../../src/ui/types";
import { EntryList } from "../components/EntryList";
import { EntryPage } from "../components/EntryPage";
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

/**
 * The open entry. The revealed text lives here and nowhere else: a new id or a refresh gives
 * this component a new key, so the text is dropped. `shownHash` is kept for the change buttons.
 */
function EntryView({ id }: { readonly id: string }) {
  const [revealed, setRevealed] = useState<{
    text: string;
    shownHash: string;
    triggers: readonly string[];
  } | null>(null);
  return (
    <EntryPage
      id={id}
      revealed={revealed?.text ?? null}
      revealedTriggers={revealed?.triggers ?? null}
      onRevealed={(text, shownHash, triggers) => {
        setRevealed({ text, shownHash, triggers });
      }}
    />
  );
}

export function Vault() {
  const { project, refreshKey } = useShell();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const id = entryIdOf(pathname);
  const [view, setView] = useState<View>("kind");
  const [searching, setSearching] = useState(false);

  const open = (ref: Ref): void => {
    const href = refHref(ref);
    if (href !== null) void navigate(href);
  };

  return (
    <section className="vault">
      <h1>Vault</h1>
      <div className="vault-grid">
        <div className="vault-side">
          <SearchBox project={project} onActive={setSearching} />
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
