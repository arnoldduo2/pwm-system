import type { RecordRow, SessionRow } from "../../../src/ui/types";
import { useLoad } from "../useLoad";
import { StatusPill } from "./Pill";
import { RefLink } from "./RefLink";

interface SessionData {
  readonly session: SessionRow;
  readonly checkpoints: readonly {
    id: number;
    kind: string;
    area: string;
    summary: string;
    createdAt: string;
  }[];
  readonly records: readonly RecordRow[];
  /** The session has more checkpoints than are listed: the newest are kept. */
  readonly truncated: boolean;
}

/** One session: its details, its checkpoints in time order, and its records. */
export function SessionPage({ id }: { readonly id: string }) {
  const loaded = useLoad<SessionData>(`/api/sessions/${encodeURIComponent(id)}`);
  if (loaded === undefined) {
    return (
      <p role="status" className="pane-note">
        Loading the session…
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
  const { session: s, records } = loaded.data;
  const checkpoints = [...loaded.data.checkpoints].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id,
  );
  return (
    <article className="detail" aria-labelledby="session-heading">
      <h2 id="session-heading">{s.title}</h2>
      <dl className="details">
        <dt>Id</dt>
        <dd className="mono">{s.id}</dd>
        <dt>Host</dt>
        <dd>{s.host}</dd>
        <dt>Project</dt>
        <dd>{s.projectId ?? "none"}</dd>
        <dt>State</dt>
        <dd>
          <StatusPill status={s.state} of="session" />
        </dd>
        <dt>Started</dt>
        <dd>{s.startedAt}</dd>
        <dt>Updated</dt>
        <dd>{s.lastSeenAt}</dd>
        {s.endedAt !== null && (
          <>
            <dt>Ended</dt>
            <dd>{s.endedAt}</dd>
          </>
        )}
      </dl>
      <section>
        <h3 id="session-checkpoints">Checkpoints</h3>
        {loaded.data.truncated && (
          <p className="muted">Only the newest checkpoints are shown: the session has more.</p>
        )}
        {checkpoints.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <ol aria-labelledby="session-checkpoints" className="plain">
            {checkpoints.map((c) => (
              <li key={c.id}>
                <span className="muted">
                  {c.createdAt} · {c.kind}
                  {c.area !== "" && ` · ${c.area}`}
                </span>
                <span className="snippet">{c.summary}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
      <section>
        <h3>Records</h3>
        {records.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <ul aria-label="Records" className="plain">
            {records.map((r) => (
              <li key={r.id}>
                <RefLink ref={{ id: r.id, kind: "record", label: r.title }} />
                <span className="muted">
                  {" "}
                  {r.status} · {r.createdAt.slice(0, 10)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}
