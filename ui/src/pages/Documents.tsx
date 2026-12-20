import { useParams } from "react-router";
import { DocumentList } from "../components/DocumentList";
import { DocumentPage } from "../components/DocumentPage";
import { useShell } from "../shell";

export function Documents() {
  const { project } = useShell();
  const { id } = useParams();
  return (
    <section className="vault">
      <h1>Documents</h1>
      <div className="vault-grid">
        <div className="vault-side">
          <DocumentList project={project} />
        </div>
        <div className="vault-main">
          {id === undefined ? (
            <p className="pane-note">Open a document from the list.</p>
          ) : (
            <DocumentPage key={id} id={id} />
          )}
        </div>
      </div>
    </section>
  );
}
