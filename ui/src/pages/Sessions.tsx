import { useState } from "react";
import { Link, useParams } from "react-router";
import { CloseIcon } from "../components/icons";
import { SessionList } from "../components/SessionList";
import { SessionPage } from "../components/SessionPage";
import { SessionSearch } from "../components/SessionSearch";
import { useShell } from "../shell";

export function Sessions() {
  const { project } = useShell();
  const { id } = useParams();
  const [searching, setSearching] = useState(false);
  return (
    <section className={id === undefined ? "page split" : "page split split-open"}>
      <div className="split-main">
        <header className="page-head">
          <h1>Sessions</h1>
          <p className="page-sub">Session history and summaries from every host.</p>
        </header>
        <SessionSearch project={project} onActive={setSearching} />
        <div hidden={searching}>
          <SessionList project={project} selectedId={id} />
        </div>
      </div>
      {id === undefined ? (
        <p className="visually-hidden">Open a session or a record from the list or search.</p>
      ) : (
        <div className="drawer">
          <Link to="/sessions" className="drawer-close" aria-label="Close the session">
            <CloseIcon />
          </Link>
          <SessionPage key={id} id={id} />
        </div>
      )}
    </section>
  );
}
