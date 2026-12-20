import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useLocation } from "react-router";
import { get } from "../api";
import { proposalChange, type ChangeSpec } from "../changes";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CloseIcon, LockIcon } from "../components/icons";
import { KindDot, StatusPill, Tag } from "../components/Pill";
import { RefLink } from "../components/RefLink";
import { describeError } from "../errors";
import {
  PROPOSAL_TABS,
  type ProposalReply,
  type ProposalRow,
  type ProposalTab,
} from "../proposal-types";
import { useShell } from "../shell";
import { useDrawer } from "../useDrawer";

const PLACEHOLDER = "sensitive proposal";

type Load =
  | { readonly key: string; readonly status: "ready"; readonly reply: ProposalReply }
  | { readonly key: string; readonly status: "error"; readonly message: string };

/** The tab a link asked for in the router's state (the system page's count does), or the first. */
function askedTab(state: unknown): ProposalTab {
  const tab = typeof state === "object" && state !== null && "tab" in state ? state.tab : null;
  return PROPOSAL_TABS.find((t) => t.tab === tab)?.tab ?? "pending";
}

const firstLine = (text: string): string => {
  const line = text.split("\n", 1)[0] ?? "";
  return line.length > 140 ? `${line.slice(0, 140)}…` : line;
};

function Words({ row, full }: { readonly row: ProposalRow; readonly full?: boolean }) {
  if (row.sensitive || row.text === null) {
    return (
      <span className="muted sensitive-note">
        <LockIcon /> {PLACEHOLDER}
      </span>
    );
  }
  return <>{full === true ? row.text : firstLine(row.text)}</>;
}

function Target({ row }: { readonly row: ProposalRow }) {
  return row.target === null ? <span className="muted">new</span> : <RefLink ref={row.target} />;
}

function Session({ row }: { readonly row: ProposalRow }) {
  return row.session === null ? (
    <span className="muted">owner / seed</span>
  ) : (
    <RefLink ref={row.session} />
  );
}

/**
 * What is known of one proposal, from its list row, and the owner's decisions on it. Each
 * decision opens the confirm dialog; the server may still decline (its note is shown there).
 */
function Detail({ row, onClose }: { readonly row: ProposalRow; readonly onClose: () => void }) {
  const headingId = useId();
  const [spec, setSpec] = useState<ChangeSpec | null>(null);
  const name = `proposal p${String(row.id)}`;
  const onKey = useDrawer(row.id, onClose);
  return (
    <section className="drawer" aria-labelledby={headingId} onKeyDown={onKey}>
      <button
        type="button"
        className="drawer-close btn-quiet"
        aria-label="Close the proposal"
        onClick={onClose}
      >
        <CloseIcon />
      </button>
      <div className="detail">
        <div className="badges">
          <h2 id={headingId} className="id-chip">
            Proposal p{row.id}
          </h2>
          <StatusPill status={row.status} of="proposal" />
          {row.sensitive && <Tag>sensitive</Tag>}
          {row.private && <Tag>private</Tag>}
          {row.undone && <Tag>undone</Tag>}
        </div>
        <h3>Proposal</h3>
        <p className="entry-text">
          <Words row={row} full />
        </p>
        {(row.status === "open" || row.canUndo) && (
          <div className="drawer-actions">
            {row.status === "open" && (
              <>
                <button
                  type="button"
                  aria-label={`Approve ${name}`}
                  onClick={() => {
                    setSpec(proposalChange("approve", row.id));
                  }}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="btn-bad"
                  aria-label={`Reject ${name}`}
                  onClick={() => {
                    setSpec(proposalChange("reject", row.id));
                  }}
                >
                  Reject
                </button>
              </>
            )}
            {row.canUndo && (
              <button
                type="button"
                aria-label={`Undo the decision on ${name}`}
                onClick={() => {
                  setSpec(proposalChange("undo", row.id));
                }}
              >
                Undo the decision
              </button>
            )}
          </div>
        )}
        <dl className="details">
          <dt>Kind</dt>
          <dd>
            {row.entryKind === null ? (
              <span className="muted">none</span>
            ) : (
              <>
                <KindDot kind={row.entryKind} /> {row.entryKind}
              </>
            )}
          </dd>
          <dt>Type</dt>
          <dd>{row.kind}</dd>
          <dt>Target</dt>
          <dd>
            <Target row={row} />
          </dd>
          <dt>Session</dt>
          <dd>
            <Session row={row} />
          </dd>
          <dt>Host</dt>
          <dd>{row.host ?? "owner / seed"}</dd>
          <dt>Project</dt>
          <dd className="mono">{row.projectId ?? "none"}</dd>
          <dt>Raised</dt>
          <dd className="mono">{row.createdAt}</dd>
          {row.decidedAt !== null && (
            <>
              <dt>Decided</dt>
              <dd className="mono">{row.decidedAt}</dd>
            </>
          )}
        </dl>
      </div>
      {spec !== null && (
        <ConfirmDialog
          spec={spec}
          onClose={() => {
            setSpec(null);
          }}
        />
      )}
    </section>
  );
}

/** What agents suggested and what the owner decided, with the owner's decisions on each. */
export function Proposals() {
  const { project, refreshKey, report } = useShell();
  const baseId = useId();
  const asked: unknown = useLocation().state;
  const [tab, setTab] = useState<ProposalTab>(() => askedTab(asked));
  // A page number belongs to the project it was turned in: another project starts at page 1.
  const [paging, setPaging] = useState<{ project: string | null; page: number }>({
    project,
    page: 1,
  });
  const page = paging.project === project ? paging.page : 1;
  const setPage = (next: number): void => {
    setPaging({ project, page: next });
  };
  const [openId, setOpenId] = useState<number | null>(null);
  const [load, setLoad] = useState<Load | null>(null);
  const [counts, setCounts] = useState<Readonly<Record<string, number>> | null>(null);
  const tabRefs = useRef(new Map<ProposalTab, HTMLButtonElement>());

  const status = PROPOSAL_TABS.find((t) => t.tab === tab)?.status ?? tab;
  const params = new URLSearchParams();
  if (project !== null) params.set("project", project);
  params.set("status", status);
  params.set("page", String(page));
  const url = `/api/proposals?${params.toString()}`;
  const key = `${url}|${String(refreshKey)}`;

  useEffect(() => {
    let live = true;
    get<ProposalReply>(url).then(
      (reply) => {
        if (!live) return;
        setCounts(reply.counts);
        setLoad({ key, status: "ready", reply });
      },
      (error: unknown) => {
        if (!live) return;
        report(error);
        setLoad({ key, status: "error", message: describeError(error) });
      },
    );
    return () => {
      live = false;
    };
    // `key` stands for every input of the request.
  }, [key, report]);

  const choose = (next: ProposalTab, focus = false): void => {
    setTab(next);
    setPage(1);
    setOpenId(null);
    if (focus) tabRefs.current.get(next)?.focus();
  };

  const onTabKey = (event: KeyboardEvent): void => {
    const at = PROPOSAL_TABS.findIndex((t) => t.tab === tab);
    const last = PROPOSAL_TABS.length - 1;
    const to =
      event.key === "ArrowRight"
        ? at === last
          ? 0
          : at + 1
        : event.key === "ArrowLeft"
          ? at === 0
            ? last
            : at - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : -1;
    const next = PROPOSAL_TABS[to];
    if (next === undefined) return;
    event.preventDefault();
    choose(next.tab, true);
  };

  const current = load?.key === key ? load : null;
  const rows = current?.status === "ready" ? current.reply.rows : [];
  const total = current?.status === "ready" ? current.reply.total : 0;
  const pages = current?.status === "ready" ? Math.max(1, current.reply.pages) : 1;
  // A page past the end comes back with no rows (the last row of the last page was decided, or
  // the list shrank): show the last page there is, never "no proposals" while some wait.
  if (current?.status === "ready" && rows.length === 0 && page > pages) setPage(pages);
  const open = rows.find((r) => r.id === openId) ?? null;
  const tabId = (t: ProposalTab): string => `${baseId}-tab-${t}`;

  return (
    <section className={open === null ? "page split" : "page split split-open"}>
      <div className="split-main">
        <header className="page-head">
          <h1>Proposals</h1>
          <p className="page-sub">What agents suggested, and what the owner decided.</p>
        </header>
        <div role="tablist" aria-label="Proposal status" className="tabs">
          {PROPOSAL_TABS.map((t) => {
            const n = counts?.[t.status];
            return (
              <button
                key={t.tab}
                type="button"
                role="tab"
                id={tabId(t.tab)}
                ref={(el) => {
                  if (el === null) tabRefs.current.delete(t.tab);
                  else tabRefs.current.set(t.tab, el);
                }}
                aria-selected={t.tab === tab}
                aria-controls={`${baseId}-panel`}
                tabIndex={t.tab === tab ? 0 : -1}
                onClick={() => {
                  choose(t.tab);
                }}
                onKeyDown={onTabKey}
              >
                {t.label}
                {typeof n === "number" && <span className="tab-count"> ({n})</span>}
              </button>
            );
          })}
        </div>
        <div role="tabpanel" id={`${baseId}-panel`} aria-labelledby={tabId(tab)} tabIndex={0}>
          {current === null && (
            <p role="status" className="pane-note">
              Loading proposals…
            </p>
          )}
          {current?.status === "error" && (
            <p role="alert" className="pane-note pane-error">
              {current.message}
            </p>
          )}
          {current?.status === "ready" &&
            (rows.length === 0 ? (
              <p className="pane-note">No {tab} proposals.</p>
            ) : (
              <>
                <div className="table-wrap">
                  <table aria-label="Proposals" className="grid">
                    <thead>
                      <tr>
                        <th scope="col">ID</th>
                        <th scope="col">Kind</th>
                        <th scope="col">Proposal</th>
                        <th scope="col">Target</th>
                        <th scope="col">Session</th>
                        <th scope="col">Host</th>
                        <th scope="col">Date</th>
                        <th scope="col">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.id} aria-current={row.id === openId ? "true" : undefined}>
                          <th scope="row">
                            <button
                              type="button"
                              className="link-button mono"
                              aria-label={`Open proposal p${String(row.id)}`}
                              aria-expanded={row.id === openId}
                              onClick={() => {
                                setOpenId(row.id);
                              }}
                            >
                              p{row.id}
                            </button>
                          </th>
                          <td>
                            <span className="kind-cell">
                              <KindDot kind={row.entryKind ?? row.kind} />{" "}
                              {row.entryKind ?? row.kind}
                            </span>
                          </td>
                          <td className="cell-text">
                            <Words row={row} /> {row.private && <Tag>private</Tag>}{" "}
                            {row.undone && <Tag>undone</Tag>}
                          </td>
                          <td>
                            <Target row={row} />
                          </td>
                          <td>
                            <Session row={row} />
                          </td>
                          <td>{row.host ?? <span className="muted">owner / seed</span>}</td>
                          <td className="mono">{row.createdAt.slice(0, 10)}</td>
                          <td>
                            <StatusPill status={row.status} of="proposal" />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="pager">
                  <span className="mono muted">
                    {total} {tab}
                  </span>
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => {
                      setPage(page - 1);
                      setOpenId(null);
                    }}
                  >
                    Previous page
                  </button>
                  <span className="mono">
                    Page {page} of {pages}
                  </span>
                  <button
                    type="button"
                    disabled={page >= pages}
                    onClick={() => {
                      setPage(page + 1);
                      setOpenId(null);
                    }}
                  >
                    Next page
                  </button>
                </div>
              </>
            ))}
        </div>
      </div>
      {open !== null && (
        <Detail
          row={open}
          onClose={() => {
            setOpenId(null);
          }}
        />
      )}
    </section>
  );
}
