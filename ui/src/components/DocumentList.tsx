import type { DocumentRow } from "../../../src/ui/types";
import { usePaged } from "../usePaged";
import { MoreButton } from "./MoreButton";
import { RefLink } from "./RefLink";

/** Every tracked document, most recently changed first. */
export function DocumentList({ project }: { readonly project: string | null }) {
  const paged = usePaged<DocumentRow>((page) => {
    const params = new URLSearchParams();
    if (project !== null) params.set("project", project);
    params.set("page", String(page));
    return `/api/documents?${params.toString()}`;
  }, []);
  if (paged.status === "loading") {
    return (
      <p role="status" className="pane-note">
        Loading documents…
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
  if (paged.rows.length === 0) return <p className="pane-note">No documents are tracked yet.</p>;
  return (
    <>
      <ul aria-label="Documents" className="results">
        {paged.rows.map((d) => (
          <li key={d.id}>
            <RefLink ref={{ id: d.id, kind: "document", label: d.title }} />
            <span className="muted">
              {" "}
              {d.kind} · {d.projectId} · {d.changedAt.slice(0, 10)} · {d.versions}{" "}
              {d.versions === 1 ? "version" : "versions"}
            </span>
          </li>
        ))}
      </ul>
      <MoreButton paged={paged} label="Show more documents" />
    </>
  );
}
