import { useEffect, useId, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import type { GraphEdgeKind, GraphNode, GraphNodeKind, GraphReply } from "../../../src/ui/types";
import { CloseIcon, FitIcon, ZoomInIcon, ZoomOutIcon } from "../components/icons";
import { Tag } from "../components/Pill";
import { Tabs, tabId } from "../components/Tabs";
import { mountGraph, type GraphHandle } from "../graph/cy";
import {
  EDGE_KINDS,
  NODE_KINDS,
  canOpen,
  centreHref,
  edgeLabel,
  graphUrl,
  isSynthetic,
  kindWord,
  linksOf,
  nodeHref,
  nodeTone,
  readPalette,
  toDrawing,
  type Line,
  type Link as NodeLink,
  type Shape,
  type Tone,
} from "../graph/model";
import { useShell } from "../shell";
import { useDrawer } from "../useDrawer";
import { useLoad } from "../useLoad";

type View = "graph" | "list";

const VIEWS: readonly { readonly tab: View; readonly label: string }[] = [
  { tab: "graph", label: "Graph" },
  { tab: "list", label: "List view" },
];

const ALL_KINDS: ReadonlySet<GraphNodeKind> = new Set(NODE_KINDS.map((k) => k.kind));
const ALL_EDGES: ReadonlySet<GraphEdgeKind> = new Set(EDGE_KINDS.map((e) => e.kind));

/** The colours an entry node takes, by its type: shown in the legend in words. */
const ENTRY_COLOURS: readonly { readonly tone: Tone; readonly label: string }[] = [
  { tone: "decision", label: "decision" },
  { tone: "fact", label: "fact" },
  { tone: "procedure", label: "procedure or skill" },
  { tone: "constraint", label: "constraint" },
  { tone: "document", label: "other or sensitive" },
];

function ShapeSwatch({ shape, tone }: { readonly shape: Shape; readonly tone: Tone }) {
  return (
    <svg
      className={`swatch swatch-${tone}`}
      viewBox="0 0 16 16"
      width="14"
      height="14"
      aria-hidden="true"
      focusable="false"
    >
      {shape === "ellipse" && <circle cx="8" cy="8" r="6" />}
      {shape === "round-rectangle" && <rect x="1" y="3" width="14" height="10" rx="3" />}
      {shape === "rectangle" && <rect x="2" y="2" width="12" height="12" />}
      {shape === "diamond" && <path d="M8 1 15 8 8 15 1 8z" />}
      {shape === "hexagon" && <path d="M4.5 2h7L15 8l-3.5 6h-7L1 8z" />}
      {shape === "triangle" && <path d="M8 2 15 14H1z" />}
    </svg>
  );
}

function LineSwatch({ line, tone }: { readonly line: Line; readonly tone: Tone }) {
  return (
    <svg
      className={`swatch swatch-${tone}`}
      viewBox="0 0 24 8"
      width="24"
      height="8"
      aria-hidden="true"
      focusable="false"
    >
      <line x1="1" y1="4" x2="23" y2="4" className={`swatch-line line-${line}`} />
    </svg>
  );
}

const KIND_TONE: Readonly<Record<GraphNodeKind, Tone>> = {
  project: "accent",
  entry: "fact",
  session: "session",
  record: "session",
  document: "document",
  proposal: "wait",
};

const shapeOf = (kind: GraphNodeKind): Shape =>
  NODE_KINDS.find((k) => k.kind === kind)?.shape ?? "ellipse";

function toggled<T>(all: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(all);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  // The last one stays on: a view of nothing is not a filter.
  return next.size === 0 ? all : next;
}

function NodeFlags({ node }: { readonly node: GraphNode }) {
  const sensitive = node.sensitive === true;
  return (
    <>
      {node.missing === true && <span className="ref-missing">no longer in the store</span>}
      {node.private === true && <Tag>private</Tag>}
      {sensitive && <Tag>sensitive</Tag>}
    </>
  );
}

function NodeName({ node }: { readonly node: GraphNode }) {
  return (
    <span className="kind-cell">
      <ShapeSwatch shape={shapeOf(node.kind)} tone={nodeTone(node)} />
      <span className="node-label">{node.label}</span>
    </span>
  );
}

/** The canvas. It is a picture for the mouse: the List view tab holds the same content. */
function Canvas({
  reply,
  centre,
  picked,
  onPick,
}: {
  readonly reply: GraphReply;
  readonly centre: string | null;
  readonly picked: string | null;
  readonly onPick: (id: string | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const handle = useRef<GraphHandle | null>(null);
  const pick = useRef(onPick);
  const chosen = useRef(picked);

  useEffect(() => {
    pick.current = onPick;
  }, [onPick]);

  useEffect(() => {
    const container = box.current;
    if (container === null) return;
    const made = mountGraph({
      container,
      drawing: toDrawing(reply, centre),
      palette: readPalette(),
      centre,
      onPick: (id) => {
        pick.current(id);
      },
    });
    handle.current = made;
    made.select(chosen.current);
    // The colours are read from the page's tokens, so a theme change is read again.
    const media =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: light)")
        : null;
    const onTheme = (): void => {
      made.restyle(readPalette());
    };
    media?.addEventListener("change", onTheme);
    return () => {
      media?.removeEventListener("change", onTheme);
      handle.current = null;
      made.destroy();
    };
  }, [reply, centre]);

  useEffect(() => {
    chosen.current = picked;
    handle.current?.select(picked);
  }, [picked]);

  return (
    <div className="graph-stage">
      <div
        ref={box}
        className="graph-canvas"
        role="img"
        aria-label={`Graph of ${String(reply.nodes.length)} nodes and ${String(reply.edges.length)} links. The List view tab holds the same content as tables.`}
      />
      <div role="group" aria-label="Zoom" className="graph-zoom">
        <button
          type="button"
          className="btn-quiet"
          aria-label="Zoom out"
          onClick={() => handle.current?.zoomBy(1 / 1.25)}
        >
          <ZoomOutIcon />
        </button>
        <button
          type="button"
          className="btn-quiet"
          aria-label="Zoom in"
          onClick={() => handle.current?.zoomBy(1.25)}
        >
          <ZoomInIcon />
        </button>
        <button
          type="button"
          className="btn-quiet"
          aria-label="Fit the graph to the view"
          onClick={() => handle.current?.fit()}
        >
          <FitIcon />
        </button>
      </div>
    </div>
  );
}

function Legend() {
  return (
    <div className="graph-legend" role="group" aria-label="Legend">
      <span className="legend-title">Entry colours</span>
      <ul className="legend-list">
        {ENTRY_COLOURS.map((c) => (
          <li key={c.label}>
            <ShapeSwatch shape="ellipse" tone={c.tone} /> {c.label}
          </li>
        ))}
        <li>
          <svg
            className="swatch swatch-missing"
            viewBox="0 0 16 16"
            width="14"
            height="14"
            aria-hidden="true"
            focusable="false"
          >
            <circle cx="8" cy="8" r="6" />
          </svg>{" "}
          dashed outline: no longer in the store
        </li>
      </ul>
      <p className="muted legend-note">
        Shapes and line styles are shown on the filter buttons above. A link’s words appear on the
        links of the chosen node.
      </p>
    </div>
  );
}

function LinkList({
  title,
  links,
  onPick,
}: {
  readonly title: string;
  readonly links: readonly NodeLink[];
  readonly onPick: (id: string) => void;
}) {
  const id = useId();
  return (
    <section className="backlink-list">
      <h3 id={id}>
        {title} ({links.length})
      </h3>
      {links.length === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <ul aria-labelledby={id} className="plain">
          {links.map((l, i) => (
            <li key={`${String(i)}:${l.node.id}`} className="link-row">
              <span className="chip">{edgeLabel(l.kind)}</span>{" "}
              {canOpen(l.node) ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    onPick(l.node.id);
                  }}
                >
                  <NodeName node={l.node} />
                </button>
              ) : (
                <NodeName node={l.node} />
              )}{" "}
              <NodeFlags node={l.node} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What is known of the chosen node, and what can be done with it. */
function NodeDrawer({
  node,
  reply,
  centre,
  focus,
  onPick,
  onClose,
}: {
  readonly node: GraphNode;
  readonly reply: GraphReply;
  readonly centre: string | null;
  readonly focus: boolean;
  readonly onPick: (id: string) => void;
  readonly onClose: () => void;
}) {
  const headingId = useId();
  // Before the heading takes focus: what is focused now is what opened the drawer.
  const onKey = useDrawer(node.id, onClose);
  const heading = useRef<HTMLHeadingElement>(null);
  const links = linksOf(reply, node.id);
  const href = nodeHref(node);

  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus, node.id]);

  return (
    <section className="drawer" aria-labelledby={headingId} onKeyDown={onKey}>
      <button
        type="button"
        className="drawer-close btn-quiet"
        aria-label="Close the node details"
        onClick={onClose}
      >
        <CloseIcon />
      </button>
      <div className="detail">
        <div className="badges">
          <span className="pill">
            <ShapeSwatch shape={shapeOf(node.kind)} tone={nodeTone(node)} />
            {kindWord(node.kind)}
          </span>
          <NodeFlags node={node} />
        </div>
        <h2 id={headingId} ref={heading} tabIndex={-1} className="node-title">
          {node.label}
        </h2>
        <dl className="details">
          <dt>Id</dt>
          <dd className="mono">{node.id}</dd>
          {node.sub !== undefined && node.sub !== "" && (
            <>
              <dt>About</dt>
              <dd>{node.sub}</dd>
            </>
          )}
        </dl>
        <div className="drawer-actions">
          {href !== null && (
            <Link to={href} className="btn">
              {node.kind === "proposal" ? "Open the proposals page" : "Open page"}
            </Link>
          )}
          {centre === node.id ? (
            <span className="muted">The graph is centred here.</span>
          ) : (
            <Link to={centreHref(node.id)} className="btn">
              Centre here
            </Link>
          )}
        </div>
        <LinkList title="Links to" links={links.out} onPick={onPick} />
        <LinkList title="Linked from" links={links.in} onPick={onPick} />
      </div>
    </section>
  );
}

/** The same nodes and links as the canvas, as tables every control of which the keyboard reaches. */
function ListView({
  reply,
  centre,
  picked,
  onPick,
}: {
  readonly reply: GraphReply;
  readonly centre: string | null;
  readonly picked: string | null;
  readonly onPick: (id: string) => void;
}) {
  const byId = new Map(reply.nodes.map((n) => [n.id, n]));
  const end = (id: string) => {
    const node = byId.get(id);
    return node === undefined ? <span className="mono">{id}</span> : <NodeName node={node} />;
  };
  return (
    <>
      <h2 id="graph-nodes" className="list-head">
        Nodes ({reply.nodes.length})
      </h2>
      <div className="table-wrap">
        <table className="grid" aria-labelledby="graph-nodes">
          <thead>
            <tr>
              <th scope="col">Node</th>
              <th scope="col">Kind</th>
              <th scope="col">About</th>
              <th scope="col">Flags</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {reply.nodes.map((node) => {
              const href = nodeHref(node);
              return (
                <tr key={node.id} aria-current={node.id === picked ? "true" : undefined}>
                  <th scope="row">
                    <NodeName node={node} />
                  </th>
                  <td>{kindWord(node.kind)}</td>
                  <td>{node.sub ?? ""}</td>
                  <td>
                    <NodeFlags node={node} />
                  </td>
                  <td className="row-actions">
                    {canOpen(node) && (
                      <>
                        <button
                          type="button"
                          className="link-button"
                          aria-label={`Details of ${node.label}`}
                          aria-expanded={node.id === picked}
                          onClick={() => {
                            onPick(node.id);
                          }}
                        >
                          Details
                        </button>
                        {href !== null && (
                          <Link to={href} aria-label={`Open page of ${node.label}`}>
                            Open page
                          </Link>
                        )}
                        {centre !== node.id && (
                          <Link
                            to={centreHref(node.id)}
                            aria-label={`Centre here on ${node.label}`}
                          >
                            Centre here
                          </Link>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <h2 id="graph-links" className="list-head">
        Links ({reply.edges.length})
      </h2>
      {reply.edges.length === 0 ? (
        <p className="pane-note">No links between these nodes.</p>
      ) : (
        <div className="table-wrap">
          <table className="grid" aria-labelledby="graph-links">
            <thead>
              <tr>
                <th scope="col">From</th>
                <th scope="col">Link</th>
                <th scope="col">To</th>
              </tr>
            </thead>
            <tbody>
              {reply.edges.map((e, i) => (
                <tr key={`${String(i)}:${e.from}:${e.kind}:${e.to}`}>
                  <td>{end(e.from)}</td>
                  <td>
                    <span className="chip">{edgeLabel(e.kind)}</span>
                  </td>
                  <td>{end(e.to)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Loaded({
  url,
  centre,
  view,
  panelId,
  labelledBy,
}: {
  readonly url: string;
  readonly centre: string | null;
  readonly view: View;
  readonly panelId: string;
  readonly labelledBy: string;
}) {
  const load = useLoad<GraphReply>(url);
  // What was chosen, for which reply: a new reply starts from its centre, or from nothing.
  const [choice, setChoice] = useState<{ url: string; id: string | null; byKey: boolean } | null>(
    null,
  );
  const reply = load !== undefined && "data" in load ? load.data : null;
  const pickedId = choice?.url === url ? choice.id : centre;
  const node = reply?.nodes.find((n) => n.id === pickedId && canOpen(n)) ?? null;
  const pick = (id: string | null, byKey: boolean): void => {
    setChoice({ url, id, byKey });
  };

  return (
    <div className={node === null ? "graph-body split" : "graph-body split split-open"}>
      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={labelledBy}
        className={view === "graph" ? "graph-panel" : "graph-panel graph-panel-list"}
      >
        {load === undefined && (
          <p role="status" className="pane-note">
            Loading the graph…
          </p>
        )}
        {load !== undefined && "error" in load && (
          <p role="alert" className="pane-note pane-error">
            {load.error}
          </p>
        )}
        {reply !== null && reply.truncated && (
          <p role="status" className="graph-cut">
            Showing {reply.nodes.length} of {reply.total.nodes} nodes and {reply.edges.length} of{" "}
            {reply.total.edges} links: one view holds at most {reply.limit.nodes} nodes and{" "}
            {reply.limit.edges} links. Narrow the filters, or centre on a node.
          </p>
        )}
        {reply !== null && reply.nodes.length === 0 && (
          <p className="pane-note">Nothing matches these filters.</p>
        )}
        {reply !== null &&
          reply.nodes.length > 0 &&
          (view === "graph" ? (
            <>
              <Canvas
                reply={reply}
                centre={centre}
                picked={node?.id ?? null}
                onPick={(id) => {
                  pick(id, false);
                }}
              />
              <Legend />
            </>
          ) : (
            <ListView
              reply={reply}
              centre={centre}
              picked={node?.id ?? null}
              onPick={(id) => {
                pick(id, true);
              }}
            />
          ))}
      </div>
      {reply !== null && node !== null && (
        <NodeDrawer
          node={node}
          reply={reply}
          centre={centre}
          focus={choice?.url === url && choice.byKey}
          onPick={(id) => {
            pick(id, true);
          }}
          onClose={() => {
            pick(null, false);
          }}
        />
      )}
    </div>
  );
}

/** How the things in the store connect: one project, or the neighbourhood of one node. */
export function Graph() {
  const { project } = useShell();
  const { nodeId } = useParams();
  const baseId = useId();
  const [view, setView] = useState<View>("graph");
  const [depth, setDepth] = useState<1 | 2>(1);
  const [kinds, setKinds] = useState<ReadonlySet<GraphNodeKind>>(ALL_KINDS);
  const [edges, setEdges] = useState<ReadonlySet<GraphEdgeKind>>(ALL_EDGES);

  // A made-up id of a missing row names nothing: it is never asked for.
  const bad = nodeId !== undefined && isSynthetic(nodeId);
  const centre = nodeId === undefined || bad ? null : nodeId;
  const url = bad ? null : graphUrl({ project, around: centre, depth, kinds, edges });
  const panelId = `${baseId}-panel`;

  return (
    <section className="page graph-page">
      <header className="page-head graph-head">
        <h1>Graph</h1>
        <p className="page-sub">
          {centre !== null ? (
            <>
              The neighbourhood of <span className="mono">{centre}</span>.{" "}
              <Link to="/graph">Back to the project graph</Link>
            </>
          ) : project !== null ? (
            <>
              Everything in project <span className="mono">{project}</span> and how it connects.
            </>
          ) : (
            "How the things in the store connect."
          )}
        </p>
        {centre !== null && (
          <div role="group" aria-label="Steps from the centre" className="view-switch">
            {([1, 2] as const).map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={depth === d}
                onClick={() => {
                  setDepth(d);
                }}
              >
                {d === 1 ? "1 step" : "2 steps"}
              </button>
            ))}
          </div>
        )}
        <div role="group" aria-label="Node kinds" className="chip-row">
          {NODE_KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              className="chip-button"
              aria-pressed={kinds.has(k.kind)}
              onClick={() => {
                setKinds((now) => toggled(now, k.kind));
              }}
            >
              <ShapeSwatch shape={k.shape} tone={KIND_TONE[k.kind]} /> {k.label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Link kinds" className="chip-row">
          {EDGE_KINDS.map((e) => (
            <button
              key={e.kind}
              type="button"
              className="chip-button"
              aria-pressed={edges.has(e.kind)}
              onClick={() => {
                setEdges((now) => toggled(now, e.kind));
              }}
            >
              <LineSwatch line={e.line} tone={e.tone} /> {e.label}
            </button>
          ))}
        </div>
        <Tabs
          label="Graph or list"
          items={VIEWS}
          current={view}
          baseId={baseId}
          panelId={panelId}
          onChoose={setView}
        />
      </header>
      {bad ? (
        <p role="alert" className="pane-note pane-error graph-note">
          This address names a missing item, which has no graph of its own.{" "}
          <Link to="/graph">Open the project graph</Link>
        </p>
      ) : url === null ? (
        <p
          className="pane-note graph-note"
          id={panelId}
          role="tabpanel"
          aria-labelledby={tabId(baseId, view)}
        >
          Choose a project in the picker at the top to draw its graph. The whole store is not drawn
          at once.
        </p>
      ) : (
        <Loaded
          url={url}
          centre={centre}
          view={view}
          panelId={panelId}
          labelledBy={tabId(baseId, view)}
        />
      )}
    </section>
  );
}
