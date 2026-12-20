import cytoscape from "cytoscape";
import { EDGE_KINDS, NODE_KINDS, type Drawing, type Palette, type Tone } from "./model";

/**
 * The one place that touches cytoscape. The page hands it plain data and gets a small handle
 * back, so tests (jsdom has no canvas) replace this module whole.
 */
export interface GraphHandle {
  zoomBy(factor: number): void;
  fit(): void;
  /** Marks the chosen node, or none. */
  select(id: string | null): void;
  /** Applies the theme's colours again. */
  restyle(palette: Palette): void;
  destroy(): void;
}

export interface GraphMount {
  readonly container: HTMLElement;
  readonly drawing: Drawing;
  readonly palette: Palette;
  /** The node the view is centred on, or null for a whole project. */
  readonly centre: string | null;
  /** Called with a node's id when it is tapped, and with null for a tap on the background. */
  readonly onPick: (id: string | null) => void;
}

const GRID = 22;
const TONES: readonly Tone[] = [
  "accent",
  "decision",
  "fact",
  "procedure",
  "constraint",
  "session",
  "document",
  "wait",
  "bad",
];

function sheet(p: Palette): cytoscape.StylesheetJson {
  return [
    {
      selector: "node",
      style: {
        width: 16,
        height: 16,
        "background-color": p.document,
        "border-width": 1,
        "border-color": p.canvas,
        // Labels are the server's text, handed over as data: never markup.
        label: "data(label)",
        color: p.text,
        "font-size": 10,
        "font-family": "ui-monospace, Consolas, monospace",
        "text-valign": "bottom",
        "text-margin-y": 4,
        "min-zoomed-font-size": 9,
        "text-background-color": p.canvas,
        "text-background-opacity": 0.7,
        "text-background-padding": "2px",
      },
    },
    ...TONES.map((tone) => ({
      selector: `node[tone = "${tone}"]`,
      style: { "background-color": p[tone] },
    })),
    ...NODE_KINDS.map((k) => ({
      selector: `node[kind = "${k.kind}"]`,
      style: { shape: k.shape },
    })),
    { selector: 'node[kind = "project"]', style: { width: 26, height: 20 } },
    {
      selector: "node[?missing]",
      style: {
        "background-opacity": 0.15,
        "border-style": "dashed",
        "border-width": 1.5,
        "border-color": p.border,
        color: p.muted,
      },
    },
    { selector: "node[ring = 0]", style: { width: 26, height: 26 } },
    {
      selector: "edge",
      style: {
        width: 1.2,
        "curve-style": "bezier",
        "line-color": p.border,
        "target-arrow-color": p.border,
        "target-arrow-shape": "triangle",
        "arrow-scale": 0.7,
        opacity: 0.75,
        color: p.text,
        "font-size": 9,
        "font-family": "ui-monospace, Consolas, monospace",
        "text-background-color": p.panel,
        "text-background-opacity": 1,
        "text-background-padding": "2px",
      },
    },
    ...EDGE_KINDS.map((e) => ({
      selector: `edge[kind = "${e.kind}"]`,
      style: {
        "line-style": e.line,
        "line-color": p[e.tone],
        "target-arrow-color": p[e.tone],
      },
    })),
    // The words of a link are shown for the links of the chosen node only.
    { selector: "edge.near", style: { label: "data(label)", width: 2, opacity: 1 } },
    {
      selector: "node.picked",
      style: { "border-width": 3, "border-color": p.focus, "min-zoomed-font-size": 0 },
    },
  ] as cytoscape.StylesheetJson;
}

/**
 * Cytoscape adds a `<style>` element to the page unless one with this id exists, and the page's
 * Content-Security-Policy refuses inline styles. A bare marker with the id stands in for it; the
 * one rule it would have carried (the container is `position: relative`) is in styles.css.
 */
function claimStylesheetSlot(): void {
  const id = "__________cytoscape_stylesheet";
  if (document.getElementById(id) !== null) return;
  const marker = document.createElement("meta");
  marker.id = id;
  document.head.append(marker);
}

export function mountGraph(mount: GraphMount): GraphHandle {
  claimStylesheetSlot();
  const { container, drawing, centre } = mount;
  const centred = centre !== null && drawing.nodes.some((n) => n.id === centre);
  const cy = cytoscape({
    container,
    elements: [
      ...drawing.nodes.map((n) => ({ group: "nodes" as const, data: { ...n } })),
      ...drawing.edges.map((e) => ({ group: "edges" as const, data: { ...e } })),
    ],
    style: sheet(mount.palette),
    // Never animated: the picture appears laid out, whatever the motion setting.
    layout: centred
      ? {
          name: "concentric",
          animate: false,
          fit: true,
          padding: 40,
          minNodeSpacing: 90,
          levelWidth: () => 1,
          concentric: (node: { data(key: string): unknown }) => 10 - Number(node.data("ring")),
        }
      : {
          name: "cose",
          animate: false,
          randomize: true,
          fit: true,
          padding: 40,
          numIter: 800,
          nodeRepulsion: () => 600000,
          idealEdgeLength: () => 90,
          nodeOverlap: 24,
        },
    minZoom: 0.05,
    maxZoom: 4,
    boxSelectionEnabled: false,
  });

  // A handful of nodes is not blown up to fill the view.
  if (cy.zoom() > 1.5) {
    cy.zoom(1.5);
    cy.center();
  }

  // The dot grid is the container's background; it moves and scales with the graph.
  const moveGrid = (): void => {
    const pan = cy.pan();
    const size = Math.max(8, GRID * cy.zoom());
    container.style.backgroundSize = `${String(size)}px ${String(size)}px`;
    container.style.backgroundPosition = `${String(pan.x)}px ${String(pan.y)}px`;
  };
  cy.on("viewport", moveGrid);
  moveGrid();

  cy.on("tap", (event) => {
    if (event.target === cy) {
      mount.onPick(null);
      return;
    }
    const target = event.target as cytoscape.SingularElementReturnValue;
    if (target.isNode() && target.data("missing") !== true) mount.onPick(target.id());
  });

  return {
    zoomBy(factor) {
      cy.zoom({
        level: cy.zoom() * factor,
        renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
      });
    },
    fit() {
      cy.fit(undefined, 40);
    },
    select(id) {
      cy.elements().removeClass("picked near");
      if (id === null) return;
      const node = cy.getElementById(id);
      if (node.empty()) return;
      node.addClass("picked");
      node.connectedEdges().addClass("near");
    },
    restyle(palette) {
      cy.style().fromJson(sheet(palette)).update();
    },
    destroy() {
      cy.destroy();
    },
  };
}
