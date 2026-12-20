import type { DocumentRow } from "../../../src/ui/types";
import { usePaged } from "../usePaged";
import { MoreButton } from "./MoreButton";
import { RefLink } from "./RefLink";

/** Every tracked document, most recently changed first. */
export function DocumentList({
  project,
  selectedId,
}: {
  readonly project: string | null;
  /** The document open beside the table, if any. */
  readonly selectedId?: string | undefined;
}) {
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
      <div className="table-wrap">
        <table aria-label="Documents" className="grid">
          <thead>
            <tr>
              <th scope="col">Document</th>
              <th scope="col">Title</th>
              <th scope="col">Kind</th>
              <th scope="col">Path</th>
              <th scope="col">Project</th>
              <th scope="col">Changed</th>
              <th scope="col" className="num">
                Versions
              </th>
            </tr>
          </thead>
          <tbody>
            {paged.rows.map((d) => (
              <tr key={d.id} aria-current={d.id === selectedId ? "true" : undefined}>
                <td className="mono muted">{d.id}</td>
                <th scope="row">
                  <RefLink ref={{ id: d.id, kind: "document", label: d.title }} />
                </th>
                <td>
                  <span className="chip">{d.kind}</span>
                </td>
                <td className="mono muted path">{d.path}</td>
                <td className="mono">{d.projectId}</td>
                <td className="mono">{d.changedAt.slice(0, 10)}</td>
                <td className="mono num">{d.versions}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <MoreButton paged={paged} label="Show more documents" />
    </>
  );
}
