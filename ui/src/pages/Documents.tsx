import { Link, useParams } from "react-router";
import { DocumentList } from "../components/DocumentList";
import { DocumentPage } from "../components/DocumentPage";
import { CloseIcon } from "../components/icons";
import { useShell } from "../shell";

export function Documents() {
  const { project } = useShell();
  const { id } = useParams();
  return (
    <section className={id === undefined ? "page split" : "page split split-open"}>
      <div className="split-main">
        <header className="page-head">
          <h1>Documents</h1>
          <p className="page-sub">Tracked plans, specs and reference files.</p>
        </header>
        <DocumentList project={project} selectedId={id} />
      </div>
      {id === undefined ? (
        <p className="visually-hidden">Open a document from the list.</p>
      ) : (
        <div className="drawer">
          <Link to="/documents" className="drawer-close" aria-label="Close the document">
            <CloseIcon />
          </Link>
          <DocumentPage key={id} id={id} />
        </div>
      )}
    </section>
  );
}
