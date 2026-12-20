import { Link } from "react-router";
import type { EntryRowState, SystemReply } from "../../../src/ui/types";
import { useLoad } from "../useLoad";

/** The fixed middle column: how a host reaches the store. The store counts none of these. */
const HOOKS = ["session start", "prompt", "pre-tool", "stop", "MCP tools"] as const;

const STATES: readonly { readonly state: EntryRowState; readonly label: string }[] = [
  { state: "active", label: "in force" },
  { state: "disputed", label: "disputed" },
  { state: "superseded", label: "superseded" },
  { state: "archived", label: "archived" },
];

const day = (iso: string | null): string => (iso === null ? "never" : iso.slice(0, 10));

const seenWords = (seen: boolean): string => (seen ? "seen" : "not seen here");

// The picture's fixed geometry, in the units of its viewBox.
const W = 1000;
const ROW = 92;
const TOP = 44;
const HOST = { x: 10, w: 224, h: 74 };
const HOOK = { x: 300, w: 160, h: 50 };
const STORE = { x: 530, y: 60, w: 236, h: 400 };
const OUT = { x: 830, w: 160, h: 74 };
const H = TOP + ROW * 5 + 10;

const rowY = (i: number): number => TOP + i * ROW;

/** A soft S-curve from one box edge to another. */
function curve(x1: number, y1: number, x2: number, y2: number): string {
  const mid = (x1 + x2) / 2;
  return `M${String(x1)} ${String(y1)} C${String(mid)} ${String(y1)} ${String(mid)} ${String(y2)} ${String(x2)} ${String(y2)}`;
}

function describe(data: SystemReply): string {
  const hosts = data.hosts
    .map(
      (h) =>
        `${h.label} ${seenWords(h.seen)}, ${String(h.sessions7d)} sessions in ${String(data.windowDays)} days`,
    )
    .join("; ");
  const entries = STATES.map(
    (s) => `${String(data.store.entriesByState[s.state])} ${s.label}`,
  ).join(", ");
  return (
    `System flow. Hosts: ${hosts}. They reach the store through hooks and MCP tools. ` +
    `Store: entries ${entries}; ${String(data.store.documents)} documents; ` +
    `${String(data.store.sessionRecords)} session records; ` +
    `${String(data.store.openReviewItems)} open review items; ` +
    `${String(data.store.openProposals)} open proposals; ` +
    `${String(data.store.traces7d)} traces in ${String(data.windowDays)} days. ` +
    `Out: up to ${String(data.out.findingsMax)} findings on the notice board, ` +
    `${String(data.out.openHandoffs)} open hand-offs.`
  );
}

/** The flow picture. Every fact in it is repeated in the tables below it. */
function Flow({ data }: { readonly data: SystemReply }) {
  const total = STATES.reduce((sum, s) => sum + data.store.entriesByState[s.state], 0);
  const barW = STORE.w - 32;
  const segments = STATES.reduce<
    { readonly state: EntryRowState; readonly x: number; readonly w: number }[]
  >((done, s) => {
    const x = done.reduce((sum, d) => sum + d.w, 0);
    const w = total === 0 ? 0 : (data.store.entriesByState[s.state] / total) * barW;
    return [...done, { state: s.state, x, w }];
  }, []);
  const storeRows: readonly (readonly [string, number])[] = [
    ["Documents", data.store.documents],
    ["Session records", data.store.sessionRecords],
    ["Review items open", data.store.openReviewItems],
    ["Proposals open", data.store.openProposals],
    [`Traces ${String(data.windowDays)}d`, data.store.traces7d],
  ];
  const out: readonly (readonly [string, string, boolean])[] = [
    ["Context packs", "built per task", false],
    ["Index", "built per session", false],
    ["Notice board", `up to ${String(data.out.findingsMax)} findings`, data.out.findingsMax > 0],
    ["Hand-offs", `${String(data.out.openHandoffs)} open`, data.out.openHandoffs > 0],
  ];
  const storeIn = STORE.y + STORE.h / 2;
  const outY = (i: number): number => TOP + 16 + i * 102;

  return (
    <div className="flow-wrap">
      <svg
        className="flow"
        viewBox={`0 0 ${String(W)} ${String(H)}`}
        role="img"
        aria-label={describe(data)}
      >
        <defs>
          <marker
            id="flow-arrow"
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
          >
            <path d="M0 0 8 4 0 8z" className="flow-arrowhead" />
          </marker>
        </defs>

        <text x={HOST.x} y="24" className="flow-col">
          HOSTS
        </text>
        <text x={HOOK.x} y="24" className="flow-col">
          HOOKS / MCP
        </text>
        <text x={STORE.x} y="24" className="flow-col">
          STORE
        </text>
        <text x={OUT.x} y="24" className="flow-col">
          OUT
        </text>

        {data.hosts.map((h, i) => {
          const y = rowY(i);
          const mid = y + HOST.h / 2;
          // The MCP host talks through the MCP tools; the others are drawn to their own row.
          const to = h.id === "mcp" ? HOOKS.length - 1 : Math.min(i, HOOKS.length - 2);
          return (
            <g key={h.id} className={h.seen ? "flow-host" : "flow-host is-unseen"}>
              <path
                className="flow-line"
                d={curve(HOST.x + HOST.w, mid, HOOK.x - 4, rowY(to) + 12 + HOOK.h / 2)}
                markerEnd="url(#flow-arrow)"
              />
              <rect x={HOST.x} y={y} width={HOST.w} height={HOST.h} rx="8" className="flow-box" />
              <text x={HOST.x + 14} y={y + 28} className="flow-title">
                {h.label}
              </text>
              <circle cx={HOST.x + 18} cy={y + 50} r="4" className="flow-dot" />
              <text x={HOST.x + 30} y={y + 54} className="flow-sub">
                {h.seen ? "seen" : "not seen"}
              </text>
              <text x={HOST.x + HOST.w - 14} y={y + 54} className="flow-sub flow-end">
                {`sessions ${String(data.windowDays)}d: ${String(h.sessions7d)}`}
              </text>
            </g>
          );
        })}

        {HOOKS.map((name, i) => {
          const y = rowY(i) + 12;
          return (
            <g key={name}>
              <path
                className="flow-line"
                d={curve(HOOK.x + HOOK.w, y + HOOK.h / 2, STORE.x - 4, storeIn - 40 + i * 20)}
                markerEnd="url(#flow-arrow)"
              />
              <rect x={HOOK.x} y={y} width={HOOK.w} height={HOOK.h} rx="8" className="flow-box" />
              <text x={HOOK.x + 14} y={y + 30} className="flow-title">
                {name}
              </text>
            </g>
          );
        })}

        <rect
          x={STORE.x}
          y={STORE.y}
          width={STORE.w}
          height={STORE.h}
          rx="8"
          className="flow-box flow-store"
        />
        <text x={STORE.x + 16} y={STORE.y + 30} className="flow-title">
          brain.db
        </text>
        <text x={STORE.x + 16} y={STORE.y + 64} className="flow-label">
          Entries
        </text>
        <text x={STORE.x + STORE.w - 16} y={STORE.y + 64} className="flow-num flow-end">
          {total}
        </text>
        <rect
          x={STORE.x + 16}
          y={STORE.y + 76}
          width={barW}
          height="6"
          rx="3"
          className="flow-bar"
        />
        {segments.map((s) => (
          <rect
            key={s.state}
            x={STORE.x + 16 + s.x}
            y={STORE.y + 76}
            width={s.w}
            height="6"
            className={`flow-seg flow-seg-${s.state}`}
          />
        ))}
        {STATES.map((s, i) => {
          const y = STORE.y + 108 + i * 24;
          return (
            <g key={s.state}>
              <circle
                cx={STORE.x + 20}
                cy={y - 4}
                r="4"
                className={`flow-seg flow-seg-${s.state}`}
              />
              <text x={STORE.x + 32} y={y} className="flow-sub">
                {s.label}
              </text>
              <text x={STORE.x + STORE.w - 16} y={y} className="flow-sub flow-end">
                {data.store.entriesByState[s.state]}
              </text>
            </g>
          );
        })}
        <line
          x1={STORE.x + 16}
          x2={STORE.x + STORE.w - 16}
          y1={STORE.y + 196}
          y2={STORE.y + 196}
          className="flow-rule"
        />
        {storeRows.map(([label, n], i) => {
          const y = STORE.y + 228 + i * 36;
          return (
            <g key={label}>
              <text x={STORE.x + 16} y={y} className="flow-label">
                {label}
              </text>
              <text x={STORE.x + STORE.w - 16} y={y} className="flow-num flow-end">
                {n}
              </text>
            </g>
          );
        })}

        {out.map(([title, sub, open], i) => {
          const y = outY(i);
          return (
            <g key={title}>
              <path
                className="flow-line"
                d={curve(STORE.x + STORE.w, storeIn - 30 + i * 20, OUT.x - 4, y + OUT.h / 2)}
                markerEnd="url(#flow-arrow)"
              />
              <rect x={OUT.x} y={y} width={OUT.w} height={OUT.h} rx="8" className="flow-box" />
              <text x={OUT.x + 14} y={y + 28} className="flow-title">
                {title}
              </text>
              <text x={OUT.x + 14} y={y + 54} className={open ? "flow-sub flow-open" : "flow-sub"}>
                {sub}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** The same facts as the picture, as tables: for screen readers, small screens and links. */
function Facts({ data }: { readonly data: SystemReply }) {
  const { store, out, windowDays } = data;
  const days = String(windowDays);
  return (
    <div className="facts">
      <section aria-labelledby="sys-hosts">
        <h2 id="sys-hosts">Hosts</h2>
        <div className="table-wrap">
          <table className="grid" aria-labelledby="sys-hosts">
            <thead>
              <tr>
                <th scope="col">Host</th>
                <th scope="col">Seen in this store</th>
                <th scope="col">Last seen</th>
                <th scope="col" className="num">
                  Sessions, last {days} days
                </th>
              </tr>
            </thead>
            <tbody>
              {data.hosts.map((h) => (
                <tr key={h.id}>
                  <th scope="row">{h.label}</th>
                  <td>
                    <span className={`pill tone-${h.seen ? "ok" : "idle"}`}>
                      <span className="dot" aria-hidden="true" />
                      {seenWords(h.seen)}
                    </span>
                  </td>
                  <td className="mono">{day(h.lastSeenAt)}</td>
                  <td className="mono num">{h.sessions7d}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted facts-note">
          The store records sessions, not installs: “not seen here” means no session from that host
          is in this store. <Link to="/sessions">Open sessions</Link>
        </p>
      </section>
      <section aria-labelledby="sys-store">
        <h2 id="sys-store">Store</h2>
        <div className="table-wrap">
          <table className="grid" aria-labelledby="sys-store">
            <thead>
              <tr>
                <th scope="col">What</th>
                <th scope="col" className="num">
                  Count
                </th>
              </tr>
            </thead>
            <tbody>
              {STATES.map((s) => (
                <tr key={s.state}>
                  <th scope="row">
                    <Link to="/vault">Entries, {s.label}</Link>
                  </th>
                  <td className="mono num">{store.entriesByState[s.state]}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">
                  <Link to="/documents">Documents</Link>
                </th>
                <td className="mono num">{store.documents}</td>
              </tr>
              <tr>
                <th scope="row">
                  <Link to="/sessions">Session records</Link>
                </th>
                <td className="mono num">{store.sessionRecords}</td>
              </tr>
              <tr>
                <th scope="row">
                  <Link to="/review" state={{ tab: "items" }}>
                    Review items, open
                  </Link>
                </th>
                <td className="mono num">{store.openReviewItems}</td>
              </tr>
              <tr>
                <th scope="row">
                  <Link to="/proposals" state={{ tab: "pending" }}>
                    Proposals, open
                  </Link>
                </th>
                <td className="mono num">{store.openProposals}</td>
              </tr>
              <tr>
                <th scope="row">Task traces, last {days} days</th>
                <td className="mono num">{store.traces7d}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <section aria-labelledby="sys-out">
        <h2 id="sys-out">Out</h2>
        <div className="table-wrap">
          <table className="grid" aria-labelledby="sys-out">
            <thead>
              <tr>
                <th scope="col">What</th>
                <th scope="col" className="num">
                  Count
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">
                  <Link to="/review" state={{ tab: "findings" }}>
                    Notice board findings
                  </Link>
                </th>
                <td className="mono num">up to {out.findingsMax}</td>
              </tr>
              <tr>
                <th scope="row">Hand-offs, open</th>
                <td className="mono num">{out.openHandoffs}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="muted facts-note">
          Context packs and the index are built on request and are not counted in the store.
        </p>
      </section>
    </div>
  );
}

/** How the parts of the machine connect, with the store's own numbers on it. */
export function System() {
  const load = useLoad<SystemReply>("/api/system");
  return (
    <section className="page page-plain">
      <header className="page-head">
        <h1>System</h1>
        <p className="page-sub">
          How hosts reach the store and what leaves it. Counts cover the whole store, not one
          project.
        </p>
      </header>
      {load === undefined && (
        <p role="status" className="pane-note">
          Loading the system flow…
        </p>
      )}
      {load !== undefined && "error" in load && (
        <p role="alert" className="pane-note pane-error">
          {load.error}
        </p>
      )}
      {load !== undefined && "data" in load && (
        <>
          <Flow data={load.data} />
          <Facts data={load.data} />
        </>
      )}
    </section>
  );
}
