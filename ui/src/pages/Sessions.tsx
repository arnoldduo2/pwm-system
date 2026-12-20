import { useState } from "react";
import { useParams } from "react-router";
import { SessionList } from "../components/SessionList";
import { SessionPage } from "../components/SessionPage";
import { SessionSearch } from "../components/SessionSearch";
import { useShell } from "../shell";

export function Sessions() {
  const { project } = useShell();
  const { id } = useParams();
  const [searching, setSearching] = useState(false);
  return (
    <section className="vault">
      <h1>Sessions</h1>
      <div className="vault-grid">
        <div className="vault-side">
          <SessionSearch project={project} onActive={setSearching} />
          <div hidden={searching}>
            <SessionList project={project} />
          </div>
        </div>
        <div className="vault-main">
          {id === undefined ? (
            <p className="pane-note">Open a session or a record from the list or search.</p>
          ) : (
            <SessionPage key={id} id={id} />
          )}
        </div>
      </div>
    </section>
  );
}
