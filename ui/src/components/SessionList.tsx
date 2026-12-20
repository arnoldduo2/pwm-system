import { useId, useState } from "react";
import type { SessionRow } from "../../../src/ui/types";
import { usePaged } from "../usePaged";
import { MoreButton } from "./MoreButton";
import { RefLink } from "./RefLink";

const STATES = ["active", "recent", "expired", "ended"] as const;

/** Every session, newest first, with filters for host, status and a range of start dates. */
export function SessionList({ project }: { readonly project: string | null }) {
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
            <ul aria-label="Sessions" className="results">
              {paged.rows.map((s) => (
                <li key={s.id}>
                  <RefLink ref={{ id: s.id, kind: "session", label: `${s.host} · ${s.id}` }} />
                  <span className="muted">
                    {" "}
                    {s.state} · {s.projectId ?? "no project"} · {s.startedAt.slice(0, 10)} ·{" "}
                    {s.records} {s.records === 1 ? "record" : "records"}
                  </span>
                  {s.latest !== null && <span className="snippet">{s.latest.summary}</span>}
                </li>
              ))}
            </ul>
            <MoreButton paged={paged} label="Show more sessions" />
          </>
        ))}
    </div>
  );
}
