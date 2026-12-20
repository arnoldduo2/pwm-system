import { DOCUMENT_CONTENT_LIMIT, type DocumentPageReply, type Ref } from "../../../src/ui/types";
import { useLoad } from "../useLoad";
import { RefLink } from "./RefLink";

function Refs({
  id,
  title,
  refs,
}: {
  readonly id: string;
  readonly title: string;
  readonly refs: readonly Ref[];
}) {
  return (
    <section>
      <h3 id={id}>{title}</h3>
      {refs.length === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <ul aria-labelledby={id} className="plain">
          {refs.map((r) => (
            <li key={r.id}>
              <RefLink ref={r} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One tracked document: its details, versions, what links to it, and its content as text. */
export function DocumentPage({ id }: { readonly id: string }) {
  const loaded = useLoad<DocumentPageReply>(`/api/documents/${encodeURIComponent(id)}`);
  if (loaded === undefined) {
    return (
      <p role="status" className="pane-note">
        Loading the document…
      </p>
    );
  }
  if ("error" in loaded) {
    return (
      <p role="alert" className="pane-note pane-error">
        {loaded.error}
      </p>
    );
  }
  const { document: d, versions, sessions, entries, content, truncated } = loaded.data;
  return (
    <article className="detail" aria-labelledby="document-heading">
      <h2 id="document-heading">{d.title}</h2>
      <dl className="details">
        <dt>Kind</dt>
        <dd>{d.kind}</dd>
        <dt>Project</dt>
        <dd>{d.projectId}</dd>
        <dt>Path</dt>
        <dd className="pointer">{d.path}</dd>
        <dt>Changed</dt>
        <dd>{d.changedAt}</dd>
        <dt>Versions</dt>
        <dd>{d.versions}</dd>
      </dl>
      <section>
        <h3 id="document-versions">Versions</h3>
        <table aria-labelledby="document-versions" className="grid">
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col">Captured</th>
              <th scope="col">Size</th>
              <th scope="col">Hash</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.version}>
                <th scope="row">{v.version}</th>
                <td>{v.capturedAt}</td>
                <td>{v.size}</td>
                <td className="pointer">{v.contentHash}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <Refs id="document-sessions" title="Sessions" refs={sessions} />
      <Refs id="document-entries" title="Entries" refs={entries} />
      <section>
        <h3 id="document-content">Content</h3>
        {content === null ? (
          <p className="muted">The content is not held or cannot be shown.</p>
        ) : (
          <>
            {truncated && (
              <p className="muted">
                Only the first {DOCUMENT_CONTENT_LIMIT.toLocaleString("en")} characters are shown:
                the document is longer.
              </p>
            )}
            {/* It scrolls, so the keyboard must be able to reach it. */}
            <pre
              className="doc-content"
              role="group"
              tabIndex={0}
              aria-labelledby="document-content"
            >
              {content}
            </pre>
          </>
        )}
      </section>
    </article>
  );
}
