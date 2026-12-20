import { useEffect, useRef, useState, type ReactNode } from "react";
import type { EntryPage as EntryData } from "../../../src/ui/types";
import { get, post } from "../api";
import { describeError } from "../errors";
import { useShell } from "../shell";
import { Backlinks } from "./Backlinks";
import { RefLink } from "./RefLink";

export interface EntryPageProps {
  readonly id: string;
  /** The text the owner revealed for this entry in this page view; null until then. */
  readonly revealed: string | null;
  /** The triggers that came with the revealed text; null until then. */
  readonly revealedTriggers?: readonly string[] | null | undefined;
  /** Called with the revealed text, the hash of exactly that text, and its triggers. */
  readonly onRevealed: (text: string, shownHash: string, triggers: readonly string[]) => void;
  /** A slot in the page header for the change buttons. */
  readonly actions?:
    ReactNode | ((page: EntryData, revealed: string | null) => ReactNode) | undefined;
}

type Load =
  | { readonly id: string; readonly page: EntryData }
  | { readonly id: string; readonly error: string };

const PLACEHOLDER = "sensitive entry";

function Detail({ term, children }: { readonly term: string; readonly children: ReactNode }) {
  return (
    <>
      <dt>{term}</dt>
      <dd>{children}</dd>
    </>
  );
}

function RecordBlock({ title, value }: { readonly title: string; readonly value: unknown }) {
  if (value === null || value === undefined) return null;
  return (
    <details className="record">
      <summary>{title}</summary>
      <pre>{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
}

/** One entry: its words, its details, its history, and the links around it. */
export function EntryPage({
  id,
  revealed,
  revealedTriggers = null,
  onRevealed,
  actions,
}: EntryPageProps) {
  const { refreshKey, report } = useShell();
  const [load, setLoad] = useState<Load | null>(null);
  const [busy, setBusy] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    get<EntryData>(`/api/entries/${encodeURIComponent(id)}`).then(
      (page) => {
        if (live) setLoad({ id, page });
      },
      (error: unknown) => {
        if (!live) return;
        report(error);
        setLoad({ id, error: describeError(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [id, refreshKey, report]);

  const reveal = (): void => {
    setBusy(true);
    setRevealError(null);
    post<{ text: string; shownHash: string; triggers?: readonly string[] }>(
      `/api/entries/${encodeURIComponent(id)}/reveal`,
    ).then(
      (reply) => {
        if (!alive.current) return;
        setBusy(false);
        onRevealed(reply.text, reply.shownHash, reply.triggers ?? []);
      },
      (error: unknown) => {
        report(error);
        if (!alive.current) return;
        setBusy(false);
        setRevealError(describeError(error));
      },
    );
  };

  if (load?.id !== id) {
    return (
      <p role="status" className="pane-note">
        Loading the entry…
      </p>
    );
  }
  if ("error" in load) {
    return (
      <p role="alert" className="pane-note pane-error">
        {load.error}
      </p>
    );
  }

  const page = load.page;
  const hidden = page.sensitive && revealed === null;
  const triggers = page.sensitive ? (revealedTriggers ?? []) : page.triggers;
  const slot = typeof actions === "function" ? actions(page, revealed) : actions;
  return (
    <article className="entry" aria-labelledby="entry-heading">
      <header className="entry-header">
        <h2 id="entry-heading">Entry {page.id}</h2>
        <div className="badges">
          <span className="tag">{page.type}</span>
          {page.critical && <span className="tag">critical</span>}
          {page.unconfirmed && <span className="tag">unconfirmed</span>}
          {page.sensitive && <span className="tag">sensitive</span>}
          {page.private && <span className="tag tag-private">private</span>}
        </div>
        {slot !== undefined && slot !== null && <div className="entry-actions">{slot}</div>}
      </header>
      <div className="entry-columns">
        <div className="entry-main">
          {hidden ? (
            <div className="entry-hidden">
              <p className="entry-text">{PLACEHOLDER}</p>
              <button type="button" disabled={busy} onClick={reveal}>
                Show text
              </button>
              {busy && <span role="status"> Showing…</span>}
              {revealError !== null && (
                <p role="alert" className="pane-error">
                  {revealError}
                </p>
              )}
            </div>
          ) : (
            <p className="entry-text">{revealed ?? page.text ?? ""}</p>
          )}
          <dl className="details">
            <Detail term="Type">{page.type}</Detail>
            <Detail term="Scope">{page.scope}</Detail>
            <Detail term="State">{page.state}</Detail>
            <Detail term="Confidence">{String(page.confidence)}</Detail>
            <Detail term="Project">{page.projectId ?? "none"}</Detail>
            <Detail term="Source">
              {page.source.host ?? "owner / seed"}
              {page.source.sessionId !== null && (
                <>
                  {" · "}
                  <RefLink
                    ref={{
                      id: page.source.sessionId,
                      kind: "session",
                      label: `session ${page.source.sessionId}`,
                    }}
                  />
                </>
              )}
            </Detail>
            <Detail term="Updated">{page.updatedAt}</Detail>
          </dl>
          <section>
            <h3 id="entry-triggers">Triggers</h3>
            {hidden ? (
              <p className="muted">Hidden until shown.</p>
            ) : triggers.length === 0 ? (
              <p className="muted">None.</p>
            ) : (
              <ul aria-labelledby="entry-triggers" className="chips">
                {triggers.map((t, i) => (
                  <li key={`${String(i)}:${t}`}>{t}</li>
                ))}
              </ul>
            )}
          </section>
          <section>
            <h3 id="entry-history">History</h3>
            <ul aria-labelledby="entry-history">
              {page.revisions.map((r) => (
                <li key={r.revision}>
                  revision {r.revision} · {r.at}
                  {r.reason !== null && ` · ${r.reason}`}
                </li>
              ))}
            </ul>
          </section>
          {!hidden && <RecordBlock title="Decision record" value={page.decision} />}
          {!hidden && <RecordBlock title="Skill record" value={page.skill} />}
        </div>
        <Backlinks page={page} />
      </div>
    </article>
  );
}
