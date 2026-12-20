import { useId, useState } from "react";
import { useLocation } from "react-router";
import {
  FINDINGS_LIMIT,
  REVIEW_QUEUE_LIMIT,
  type DisputeRow,
  type EntryChangeAction,
  type FindingRow,
  type FindingsReply,
  type PageReply,
  type ReviewDetailItem,
  type ReviewDetailReply,
  type ReviewKind,
  type ReviewListReply,
  type ReviewListRow,
} from "../../../src/ui/types";
import {
  closeChange,
  entryChange,
  proposalChange,
  settleChange,
  verifyChange,
  type ChangeSpec,
} from "../changes";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { EntryChangeButtons } from "../components/EntryActions";
import { CloseIcon, LockIcon } from "../components/icons";
import { KindDot, Tag } from "../components/Pill";
import { RefLink } from "../components/RefLink";
import { Tabs, tabId } from "../components/Tabs";
import { useShell } from "../shell";
import { useDrawer } from "../useDrawer";
import { useLoad, type Loaded } from "../useLoad";

type Tab = "items" | "disputes" | "findings";

/** The tab a link asked for in the router's state (the system page's counts do), or the first. */
function askedTab(state: unknown): Tab {
  const tab = typeof state === "object" && state !== null && "tab" in state ? state.tab : null;
  return tab === "disputes" || tab === "findings" ? tab : "items";
}

/** Where the two paged lists stand, and the project those page numbers were turned in. */
interface Paging {
  readonly project: string | null;
  readonly items: number;
  readonly disputes: number;
}

const KIND_WORDS: Readonly<Record<ReviewKind, string>> = {
  discovery: "proposal",
  mark: "mark",
  flag: "failed check",
};

const day = (at: string): string => at.slice(0, 10);

type Ask = (spec: ChangeSpec) => void;

/** The owner's choices for one review item: decide its proposal, or close what a mark raised. */
function ItemActions({
  item,
  ask,
}: {
  readonly item: ReviewListRow | ReviewDetailItem;
  readonly ask: Ask;
}) {
  if (item.proposalId !== null) {
    const id = item.proposalId;
    const name = `proposal p${String(id)}`;
    return (
      <div className="drawer-actions">
        <button
          type="button"
          aria-label={`Approve ${name}`}
          onClick={() => {
            ask(proposalChange("approve", id));
          }}
        >
          Approve
        </button>
        <button
          type="button"
          className="btn-bad"
          aria-label={`Reject ${name}`}
          onClick={() => {
            ask(proposalChange("reject", id));
          }}
        >
          Reject
        </button>
      </div>
    );
  }
  return (
    <div className="drawer-actions">
      <button
        type="button"
        aria-label={`Close review item ${String(item.id)}`}
        onClick={() => {
          ask(closeChange(item.id, item.sensitive ? item.entryId : null));
        }}
      >
        Close this item
      </button>
    </div>
  );
}

function ItemDrawer({
  row,
  ask,
  onClose,
}: {
  readonly row: ReviewListRow;
  readonly ask: Ask;
  readonly onClose: () => void;
}) {
  const headingId = useId();
  const detail = useLoad<ReviewDetailReply>(`/api/review/${String(row.id)}`);
  const data = detail !== undefined && "data" in detail ? detail.data : null;
  const item = data?.item ?? row;
  const proposal = data?.proposal ?? null;
  const words = proposal?.payload.entry?.text ?? proposal?.payload.patch?.text ?? "";
  const reason = proposal?.payload.reason ?? "";
  const assessments = data?.item.assessments ?? [];
  // After a change the server still serves the item, as closed; it only leaves the list. Until
  // the list has caught up and this drawer goes with its row, nothing more is offered on it.
  const closed = item.state === "closed";
  // The entry the item shows (its own, or its proposal's target) and what the server says the
  // change route would not certainly refuse for it. Known only once the details have come.
  const entryId = item.entryId ?? proposal?.targetEntryId ?? null;
  const allowed: readonly EntryChangeAction[] = data?.allowed ?? [];
  const onKey = useDrawer(row.id, onClose);
  return (
    <section className="drawer" aria-labelledby={headingId} onKeyDown={onKey}>
      <button
        type="button"
        className="drawer-close btn-quiet"
        aria-label="Close the review item"
        onClick={onClose}
      >
        <CloseIcon />
      </button>
      <div className="detail">
        <div className="badges">
          <h2 id={headingId} className="id-chip">
            Review item {item.id}
          </h2>
          <Tag>{KIND_WORDS[item.kind]}</Tag>
          {item.state === "escalated" && <Tag tone="wait">escalated to you</Tag>}
          {closed && <Tag>closed</Tag>}
          {item.sensitive && <Tag>sensitive</Tag>}
        </div>
        <p className="entry-text">{item.headline}</p>
        {closed ? (
          <p role="status" className="muted">
            This item is closed. Nothing more waits on it.
          </p>
        ) : (
          <ItemActions item={item} ask={ask} />
        )}
        {!closed && entryId !== null && allowed.length > 0 && (
          <div className="drawer-actions" role="group" aria-label={`Changes to entry ${entryId}`}>
            <EntryChangeButtons
              entryId={entryId}
              allowed={allowed}
              onChoose={(action) => {
                ask(entryChange(action, entryId, null));
              }}
            />
          </div>
        )}
        {item.sensitive && !closed && (
          <p className="muted sensitive-note">
            <LockIcon />{" "}
            {item.proposalId !== null
              ? "The proposal’s words are not shown: you decide without seeing them."
              : "The entry’s words are not shown here. Closing asks you to show them first."}
          </p>
        )}
        <dl className="details">
          <dt>Why it waits</dt>
          <dd>{item.reason}</dd>
          {item.entryId !== null && (
            <>
              <dt>Entry</dt>
              <dd>
                <RefLink ref={{ id: item.entryId, kind: "entry", label: item.entryId }} />
              </dd>
            </>
          )}
          {item.proposalId !== null && (
            <>
              <dt>Proposal</dt>
              <dd className="mono">p{item.proposalId}</dd>
            </>
          )}
          {proposal !== null && (
            <>
              <dt>Type</dt>
              <dd>{proposal.kind}</dd>
            </>
          )}
          {proposal !== null && proposal.targetEntryId !== null && (
            <>
              <dt>Target</dt>
              <dd>
                <RefLink
                  ref={{
                    id: proposal.targetEntryId,
                    kind: "entry",
                    label: proposal.targetEntryId,
                  }}
                />
              </dd>
            </>
          )}
          <dt>Project</dt>
          <dd className="mono">{item.projectId ?? "none"}</dd>
          <dt>Raised</dt>
          <dd className="mono">{item.createdAt}</dd>
        </dl>
        {detail === undefined && (
          <p role="status" className="pane-note">
            Loading the details…
          </p>
        )}
        {detail !== undefined && "error" in detail && (
          <p role="alert" className="pane-note pane-error">
            {detail.error}
          </p>
        )}
        {!item.sensitive && words !== "" && (
          <>
            <h3>Proposed text</h3>
            <p className="entry-text">{words}</p>
          </>
        )}
        {!item.sensitive && reason !== "" && (
          <>
            <h3>Reason given</h3>
            <p>{reason}</p>
          </>
        )}
        {data !== null && data.why !== null && (
          <>
            <h3>Where it came from</h3>
            <p>{data.why.origin}</p>
          </>
        )}
        {assessments.length > 0 && (
          <>
            <h3>Reviewer notes</h3>
            <ul className="notes">
              {assessments.map((a) => (
                <li key={a.id}>
                  <span className="mono">{a.verdict}</span> by {a.assessor},{" "}
                  <span className="mono">{day(a.createdAt)}</span>
                  {a.reasoning !== "" && <>: {a.reasoning}</>}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

function DisputeDrawer({
  row,
  ask,
  onClose,
}: {
  readonly row: DisputeRow;
  readonly ask: Ask;
  readonly onClose: () => void;
}) {
  const headingId = useId();
  const sides = [
    [row.a, row.b],
    [row.b, row.a],
  ] as const;
  const onKey = useDrawer(row.id, onClose);
  return (
    <section className="drawer" aria-labelledby={headingId} onKeyDown={onKey}>
      <button
        type="button"
        className="drawer-close btn-quiet"
        aria-label="Close the dispute"
        onClick={onClose}
      >
        <CloseIcon />
      </button>
      <div className="detail">
        <div className="badges">
          <h2 id={headingId} className="id-chip">
            Dispute {row.id}
          </h2>
          <Tag tone="wait">open</Tag>
        </div>
        <p>Two entries disagree. Settling keeps one in use; the other is kept as history.</p>
        <ul className="notes">
          {sides.map(([side]) => (
            <li key={side.id}>
              <RefLink ref={side} /> <span className="mono muted">{side.id}</span>
              {side.sensitive && (
                <>
                  {" "}
                  <Tag>sensitive</Tag>
                </>
              )}
            </li>
          ))}
        </ul>
        {row.terminalOnly ? (
          <p className="muted sensitive-note">
            <LockIcon /> A sensitive entry is involved, so its text cannot be shown for this change.
            Do this in the terminal.
          </p>
        ) : (
          <div className="drawer-actions">
            {sides.map(([winner, loser]) => (
              <button
                key={winner.id}
                type="button"
                onClick={() => {
                  ask(settleChange(winner.id, loser.id));
                }}
              >
                Keep {winner.id}
              </button>
            ))}
          </div>
        )}
        <dl className="details">
          <dt>Opened</dt>
          <dd className="mono">{row.openedAt}</dd>
        </dl>
      </div>
    </section>
  );
}

function FindingDrawer({
  row,
  ask,
  onClose,
}: {
  readonly row: FindingRow;
  readonly ask: Ask;
  readonly onClose: () => void;
}) {
  const headingId = useId();
  const name = `proposal p${String(row.proposalId)}`;
  const onKey = useDrawer(row.proposalId, onClose);
  return (
    <section className="drawer" aria-labelledby={headingId} onKeyDown={onKey}>
      <button
        type="button"
        className="drawer-close btn-quiet"
        aria-label="Close the finding"
        onClick={onClose}
      >
        <CloseIcon />
      </button>
      <div className="detail">
        <div className="badges">
          <h2 id={headingId} className="id-chip">
            Finding p{row.proposalId}
          </h2>
          <Tag tone={row.verified ? "plain" : "wait"}>
            {row.verified ? "checked" : "not checked"}
          </Tag>
        </div>
        <p className="entry-text">{row.text}</p>
        <div className="drawer-actions">
          {!row.verified && (
            <button
              type="button"
              aria-label={`Record a check of ${name}`}
              onClick={() => {
                ask(verifyChange(row.proposalId));
              }}
            >
              Record a check
            </button>
          )}
          <button
            type="button"
            aria-label={`Approve ${name}`}
            onClick={() => {
              ask(proposalChange("approve", row.proposalId));
            }}
          >
            Approve
          </button>
          <button
            type="button"
            className="btn-bad"
            aria-label={`Reject ${name}`}
            onClick={() => {
              ask(proposalChange("reject", row.proposalId));
            }}
          >
            Reject
          </button>
        </div>
        <dl className="details">
          <dt>Kind</dt>
          <dd>
            <KindDot kind={row.type} /> {row.type}
          </dd>
          <dt>Host</dt>
          <dd>{row.host}</dd>
          {row.contradicts !== null && (
            <>
              <dt>Disagrees with</dt>
              <dd>
                <RefLink ref={{ id: row.contradicts, kind: "entry", label: row.contradicts }} />
              </dd>
            </>
          )}
          <dt>Project</dt>
          <dd className="mono">{row.projectId}</dd>
          <dt>Reported</dt>
          <dd className="mono">{row.when}</dd>
        </dl>
      </div>
    </section>
  );
}

function Pager({
  page,
  pages,
  onPage,
}: {
  readonly page: number;
  readonly pages: number;
  readonly onPage: (page: number) => void;
}) {
  if (pages <= 1) return null;
  return (
    <div className="pager">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => {
          onPage(page - 1);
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
          onPage(page + 1);
        }}
      >
        Next page
      </button>
    </div>
  );
}

const totalOf = (load: Loaded<PageReply<unknown>> | undefined): number | null =>
  load !== undefined && "data" in load ? load.data.total : null;

/** What waits on the owner: review items, open disputes, and findings on the notice board. */
export function Review() {
  const { project } = useShell();
  const baseId = useId();
  const panelId = `${baseId}-panel`;
  const asked: unknown = useLocation().state;
  const [tab, setTab] = useState<Tab>(() => askedTab(asked));
  const [paging, setPaging] = useState<Paging>({ project, items: 1, disputes: 1 });
  // A page number belongs to the project it was turned in: another project starts at page 1.
  const pages: Paging = paging.project === project ? paging : { project, items: 1, disputes: 1 };
  const [open, setOpen] = useState<{ readonly tab: Tab; readonly id: number } | null>(null);
  const [spec, setSpec] = useState<ChangeSpec | null>(null);

  const scope = project === null ? "" : `project=${encodeURIComponent(project)}&`;
  const items = useLoad<ReviewListReply>(`/api/review?${scope}page=${String(pages.items)}`);
  const disputes = useLoad<PageReply<DisputeRow>>(
    `/api/disputes?${scope}page=${String(pages.disputes)}`,
  );
  const findings = useLoad<FindingsReply>(
    project === null ? "/api/findings" : `/api/findings?project=${encodeURIComponent(project)}`,
  );

  // A page past the end comes back with no rows (the last row of the last page was decided, or
  // the list shrank): show the last page there is, never "nothing waits" while items wait.
  const last = (load: Loaded<PageReply<unknown>> | undefined, page: number): number | null =>
    load !== undefined &&
    "data" in load &&
    load.data.rows.length === 0 &&
    load.data.pages >= 1 &&
    page > load.data.pages
      ? load.data.pages
      : null;
  const lastItems = last(items, pages.items);
  const lastDisputes = last(disputes, pages.disputes);
  if (lastItems !== null || lastDisputes !== null) {
    setPaging({
      project,
      items: lastItems ?? pages.items,
      disputes: lastDisputes ?? pages.disputes,
    });
  }

  const current = tab === "items" ? items : tab === "disputes" ? disputes : findings;
  const at = open !== null && open.tab === tab ? open.id : null;
  const openItem =
    tab === "items" && items !== undefined && "data" in items
      ? (items.data.rows.find((r) => r.id === at) ?? null)
      : null;
  const openDispute =
    tab === "disputes" && disputes !== undefined && "data" in disputes
      ? (disputes.data.rows.find((r) => r.id === at) ?? null)
      : null;
  const openFinding =
    tab === "findings" && findings !== undefined && "data" in findings
      ? (findings.data.rows.find((r) => r.proposalId === at) ?? null)
      : null;
  const anyOpen = openItem !== null || openDispute !== null || openFinding !== null;
  const close = (): void => {
    setOpen(null);
  };
  const turn = (which: "items" | "disputes", page: number): void => {
    setPaging({ ...pages, [which]: page });
    setOpen(null);
  };

  return (
    <section className={anyOpen ? "page split split-open" : "page split"}>
      <div className="split-main">
        <header className="page-head">
          <h1>Review queue</h1>
          <p className="page-sub">
            What waits on you. Every change is shown in the store’s own words before it is made.
          </p>
        </header>
        <Tabs
          label="What waits"
          baseId={baseId}
          panelId={panelId}
          current={tab}
          items={[
            { tab: "items", label: "Review items", count: totalOf(items) },
            { tab: "disputes", label: "Disputes", count: totalOf(disputes) },
            { tab: "findings", label: "Findings", count: totalOf(findings) },
          ]}
          onChoose={(next) => {
            setTab(next);
            setPaging({ project, items: 1, disputes: 1 });
            setOpen(null);
          }}
        />
        <div role="tabpanel" id={panelId} aria-labelledby={tabId(baseId, tab)} tabIndex={0}>
          {current === undefined && (
            <p role="status" className="pane-note">
              Loading…
            </p>
          )}
          {current !== undefined && "error" in current && (
            <p role="alert" className="pane-note pane-error">
              {current.error}
            </p>
          )}
          {tab === "items" &&
            items !== undefined &&
            "data" in items &&
            (items.data.rows.length === 0 ? (
              <p className="pane-note">Nothing waits for review.</p>
            ) : (
              <>
                {items.data.truncated && (
                  <p role="status" className="pane-note">
                    More items wait than the {REVIEW_QUEUE_LIMIT.toLocaleString("en")} listed here.
                  </p>
                )}
                <div className="table-wrap">
                  <table aria-label="Review items" className="grid">
                    <thead>
                      <tr>
                        <th scope="col">Item</th>
                        <th scope="col">Kind</th>
                        <th scope="col">About</th>
                        <th scope="col">Why it waits</th>
                        <th scope="col">Project</th>
                        <th scope="col">State</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.data.rows.map((row) => (
                        <tr key={row.id} aria-current={row.id === at ? "true" : undefined}>
                          <th scope="row">
                            <button
                              type="button"
                              className="link-button mono"
                              aria-label={`Open review item ${String(row.id)}`}
                              aria-expanded={row.id === at}
                              onClick={() => {
                                setOpen({ tab: "items", id: row.id });
                              }}
                            >
                              {row.id}
                            </button>
                          </th>
                          <td>{KIND_WORDS[row.kind]}</td>
                          <td className="cell-text">
                            {row.headline} {row.sensitive && <Tag>sensitive</Tag>}
                          </td>
                          <td>{row.reason}</td>
                          <td className="mono">{row.projectId ?? "none"}</td>
                          <td>
                            {row.state === "escalated" ? (
                              <Tag tone="wait">escalated to you</Tag>
                            ) : (
                              row.state
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pager
                  page={pages.items}
                  pages={items.data.pages}
                  onPage={(page) => {
                    turn("items", page);
                  }}
                />
              </>
            ))}
          {tab === "disputes" &&
            disputes !== undefined &&
            "data" in disputes &&
            (disputes.data.rows.length === 0 ? (
              <p className="pane-note">No open disputes.</p>
            ) : (
              <>
                <div className="table-wrap">
                  <table aria-label="Disputes" className="grid">
                    <thead>
                      <tr>
                        <th scope="col">Dispute</th>
                        <th scope="col">One entry</th>
                        <th scope="col">The other</th>
                        <th scope="col">Opened</th>
                      </tr>
                    </thead>
                    <tbody>
                      {disputes.data.rows.map((row) => (
                        <tr key={row.id} aria-current={row.id === at ? "true" : undefined}>
                          <th scope="row">
                            <button
                              type="button"
                              className="link-button mono"
                              aria-label={`Open dispute ${String(row.id)}`}
                              aria-expanded={row.id === at}
                              onClick={() => {
                                setOpen({ tab: "disputes", id: row.id });
                              }}
                            >
                              {row.id}
                            </button>
                          </th>
                          <td className="cell-text">
                            <RefLink ref={row.a} />
                          </td>
                          <td className="cell-text">
                            <RefLink ref={row.b} />
                          </td>
                          <td className="mono">{day(row.openedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pager
                  page={pages.disputes}
                  pages={disputes.data.pages}
                  onPage={(page) => {
                    turn("disputes", page);
                  }}
                />
              </>
            ))}
          {tab === "findings" &&
            findings !== undefined &&
            "data" in findings &&
            (findings.data.rows.length === 0 ? (
              <p className="pane-note">No findings on the notice board.</p>
            ) : (
              <>
                {findings.data.truncated && (
                  <p role="status" className="pane-note">
                    Only the first {FINDINGS_LIMIT.toLocaleString("en")} findings are shown: more
                    were left out.
                  </p>
                )}
                <div className="table-wrap">
                  <table aria-label="Findings" className="grid">
                    <thead>
                      <tr>
                        <th scope="col">Finding</th>
                        <th scope="col">Kind</th>
                        <th scope="col">Text</th>
                        <th scope="col">Host</th>
                        <th scope="col">Date</th>
                        <th scope="col">Checked</th>
                      </tr>
                    </thead>
                    <tbody>
                      {findings.data.rows.map((row) => (
                        <tr
                          key={row.proposalId}
                          aria-current={row.proposalId === at ? "true" : undefined}
                        >
                          <th scope="row">
                            <button
                              type="button"
                              className="link-button mono"
                              aria-label={`Open finding p${String(row.proposalId)}`}
                              aria-expanded={row.proposalId === at}
                              onClick={() => {
                                setOpen({ tab: "findings", id: row.proposalId });
                              }}
                            >
                              p{row.proposalId}
                            </button>
                          </th>
                          <td>
                            <span className="kind-cell">
                              <KindDot kind={row.type} /> {row.type}
                            </span>
                          </td>
                          <td className="cell-text">{row.text}</td>
                          <td>{row.host}</td>
                          <td className="mono">{day(row.when)}</td>
                          <td>{row.verified ? "checked" : "not checked"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ))}
        </div>
      </div>
      {openItem !== null && <ItemDrawer row={openItem} ask={setSpec} onClose={close} />}
      {openDispute !== null && <DisputeDrawer row={openDispute} ask={setSpec} onClose={close} />}
      {openFinding !== null && <FindingDrawer row={openFinding} ask={setSpec} onClose={close} />}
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
