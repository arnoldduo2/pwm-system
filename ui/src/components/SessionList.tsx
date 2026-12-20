import { useId, useState } from "react";
import type { SessionRow } from "../../../src/ui/types";
import { usePaged } from "../usePaged";
import { MoreButton } from "./MoreButton";
import { StatusPill } from "./Pill";
import { RefLink } from "./RefLink";

const STATES = ["active", "recent", "expired", "ended"] as const;

/** Every session, newest first, with filters for host, status and a range of start dates. */
export function SessionList({
  project,
  selectedId,
}: {
  readonly project: string | null;
  /** The session open beside the table, if any. */
  readonly selectedId?: string | undefined;
}) {
  const ids = [useId(), useId(), useId(), useId()] as const;
  const [host, setHost] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const paged = usePaged<SessionRow>(
    (page) => {
      const params = new URLSearchParams();
      if (project !== null) params.set("project", project);
      if (host.trim() !== "") params.set("host", host.trim());
      if (status !== "") params.set("status", status);
      if (from !== "") params.set("from", from);
      if (to !== "") params.set("to", to);
      params.set("page", String(page));
      return `/api/sessions?${params.toString()}`;
    },
    [host.trim(), status, from, to],
  );

  return (
    <div className="session-list">
      <div className="filters" role="group" aria-label="Filter sessions">
        <div>
          <label htmlFor={ids[0]}>Host</label>
          <input
            id={ids[0]}
            type="text"
            value={host}
            onChange={(e) => {
              setHost(e.target.value);
            }}
          />
        </div>
        <div>
          <label htmlFor={ids[1]}>Status</label>
          <select
            id={ids[1]}
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
            }}
          >
            <option value="">Any</option>
            {STATES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={ids[2]}>From</label>
          <input
            id={ids[2]}
            type="date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
            }}
          />
        </div>
        <div>
          <label htmlFor={ids[3]}>To</label>
          <input
            id={ids[3]}
            type="date"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
            }}
          />
        </div>
      </div>
      {paged.status === "loading" && (
        <p role="status" className="pane-note">
          Loading sessions…
        </p>
      )}
      {paged.status === "error" && (
        <p role="alert" className="pane-note pane-error">
          {paged.message}
        </p>
      )}
      {paged.status === "ready" &&
        (paged.rows.length === 0 ? (
          <p className="pane-note">No sessions matched.</p>
        ) : (
          <>
            <div className="table-wrap">
              <table aria-label="Sessions" className="grid">
                <thead>
                  <tr>
                    <th scope="col">Session</th>
                    <th scope="col">Title</th>
                    <th scope="col">Host</th>
                    <th scope="col">Project</th>
                    <th scope="col">Status</th>
                    <th scope="col">Started</th>
                    <th scope="col" className="num">
                      Records
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {paged.rows.map((s) => (
                    <tr key={s.id} aria-current={s.id === selectedId ? "true" : undefined}>
                      <td className="mono muted">{s.id}</td>
                      <th scope="row">
                        <RefLink ref={{ id: s.id, kind: "session", label: s.title }} />
                        {s.latest !== null && <span className="snippet">{s.latest.summary}</span>}
                      </th>
                      <td>
                        <span className="chip">{s.host}</span>
                      </td>
                      <td className="mono">{s.projectId ?? "no project"}</td>
                      <td>
                        <StatusPill status={s.state} of="session" />
                      </td>
                      <td className="mono">{s.startedAt.slice(0, 10)}</td>
                      <td className="mono num">{s.records}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <MoreButton paged={paged} label="Show more sessions" />
          </>
        ))}
    </div>
  );
}
