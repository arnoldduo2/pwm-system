import type {
  GraphEdge,
  GraphEdgeKind,
  GraphNode,
  GraphNodeKind,
  GraphReply,
} from "../../../src/ui/types";

/** The colour names a node or an edge can take: the stylesheet's kind and status tokens. */
export type Tone =
  | "accent"
  | "decision"
  | "fact"
  | "procedure"
  | "constraint"
  | "session"
  | "document"
  | "wait"
  | "bad";

export type Shape =
  "round-rectangle" | "ellipse" | "diamond" | "hexagon" | "rectangle" | "triangle";

/** The node kinds, in the server's order, each with the shape that tells it apart without colour. */
export const NODE_KINDS: readonly {
  readonly kind: GraphNodeKind;
  readonly label: string;
  readonly shape: Shape;
}[] = [
  { kind: "project", label: "Projects", shape: "round-rectangle" },
  { kind: "entry", label: "Entries", shape: "ellipse" },
  { kind: "session", label: "Sessions", shape: "diamond" },
  { kind: "record", label: "Session records", shape: "hexagon" },
  { kind: "document", label: "Documents", shape: "rectangle" },
  { kind: "proposal", label: "Open proposals", shape: "triangle" },
];

export type Line = "solid" | "dashed" | "dotted";

/** The edge kinds, each with its words, line and colour. The legend and the canvas share this. */
export const EDGE_KINDS: readonly {
  readonly kind: GraphEdgeKind;
  readonly label: string;
  readonly line: Line;
  readonly tone: Tone;
}[] = [
  { kind: "replaced-by", label: "replaced by", line: "solid", tone: "constraint" },
  { kind: "variant-of", label: "variant of", line: "dashed", tone: "decision" },
  { kind: "depends-on", label: "depends on", line: "solid", tone: "procedure" },
  { kind: "disputes", label: "disputes", line: "dotted", tone: "bad" },
  { kind: "evidence", label: "evidence", line: "dashed", tone: "fact" },
  { kind: "belongs-to", label: "belongs to", line: "dotted", tone: "document" },
  { kind: "record-of", label: "record of", line: "solid", tone: "session" },
  { kind: "mentions", label: "mentions", line: "dotted", tone: "session" },
  { kind: "proposes", label: "proposes", line: "dashed", tone: "wait" },
  { kind: "produced-in", label: "produced in", line: "solid", tone: "document" },
];

export const edgeLabel = (kind: GraphEdgeKind): string =>
  EDGE_KINDS.find((e) => e.kind === kind)?.label ?? kind;

export const kindWord = (kind: GraphNodeKind): string =>
  kind === "record" ? "session record" : kind;

const ENTRY_TONES: Readonly<Record<string, Tone>> = {
  decision: "decision",
  fact: "fact",
  procedure: "procedure",
  skill: "procedure",
  constraint: "constraint",
};

/** An entry's type, read from the server's `sub` line ("<type>, <state>"); null when it says none. */
export function entryType(node: GraphNode): string | null {
  if (node.kind !== "entry" || node.sub === undefined) return null;
  const type = node.sub.split(",", 1)[0]?.trim() ?? "";
  return type in ENTRY_TONES ? type : null;
}

export function nodeTone(node: GraphNode): Tone {
  switch (node.kind) {
    case "project":
      return "accent";
    case "entry":
      return ENTRY_TONES[entryType(node) ?? ""] ?? "document";
    case "session":
    case "record":
      return "session";
    case "document":
      return "document";
    case "proposal":
      return "wait";
  }
}

/** A `missing:` id is made up for one reply: it names no row and must never be kept or linked. */
export const isSynthetic = (id: string): boolean => id.startsWith("missing:");

/** Whether a node can be chosen, centred on and put in the address. */
export const canOpen = (node: GraphNode): boolean => node.missing !== true && !isSynthetic(node.id);

/** The store id behind a node id (`<kind>:<id>`). */
export const rawId = (node: GraphNode): string => node.id.slice(node.id.indexOf(":") + 1);

/** The page of a node, or null when it has none (projects, missing rows). */
export function nodeHref(node: GraphNode): string | null {
  if (!canOpen(node)) return null;
  const id = encodeURIComponent(rawId(node));
  switch (node.kind) {
    case "entry":
      return `/vault/entry/${id}`;
    case "session":
      return `/sessions/${id}`;
    case "record":
      return `/records/${id}`;
    case "document":
      return `/documents/${id}`;
    case "proposal":
      return "/proposals";
    case "project":
      return null;
  }
}

/** The address of the graph centred on a node. */
export const centreHref = (id: string): string => `/graph/${encodeURIComponent(id)}`;

export interface GraphQuery {
  readonly project: string | null;
  readonly around: string | null;
  readonly depth: 1 | 2;
  /** The kinds asked for; every kind means no filter. */
  readonly kinds: ReadonlySet<GraphNodeKind>;
  readonly edges: ReadonlySet<GraphEdgeKind>;
}

/** The request for a view, or null when there is nothing to ask for (no project, no centre). */
export function graphUrl(q: GraphQuery): string | null {
  const params = new URLSearchParams();
  if (q.around !== null) {
    params.set("around", q.around);
    params.set("depth", String(q.depth));
  } else if (q.project !== null) params.set("project", q.project);
  else return null;
  if (q.kinds.size < NODE_KINDS.length) {
    params.set(
      "kinds",
      NODE_KINDS.filter((k) => q.kinds.has(k.kind))
        .map((k) => k.kind)
        .join(","),
    );
  }
  if (q.edges.size < EDGE_KINDS.length) {
    params.set(
      "edges",
      EDGE_KINDS.filter((e) => q.edges.has(e.kind))
        .map((e) => e.kind)
        .join(","),
    );
  }
  return `/api/graph?${params.toString()}`;
}

const LABEL_CHARS = 28;

export interface DrawNode {
  readonly id: string;
  /** Plain text for the canvas: the server's label, cut short. */
  readonly label: string;
  readonly kind: GraphNodeKind;
  readonly tone: Tone;
  readonly missing: boolean;
  /** Steps from the centre (0 is the centre); every node is 1 when there is no centre. */
  readonly ring: number;
}

export interface DrawEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly kind: GraphEdgeKind;
  readonly label: string;
}

export interface Drawing {
  readonly nodes: readonly DrawNode[];
  readonly edges: readonly DrawEdge[];
}

/** What the canvas draws for a reply. `centre` is the first node of an `around` reply. */
export function toDrawing(reply: GraphReply, centre: string | null): Drawing {
  const ids = new Set(reply.nodes.map((n) => n.id));
  const edges = reply.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  const ring = new Map<string, number>();
  if (centre !== null && ids.has(centre)) {
    ring.set(centre, 0);
    let edge = [centre];
    for (let step = 1; edge.length > 0; step++) {
      const next: string[] = [];
      for (const e of edges) {
        for (const [a, b] of [
          [e.from, e.to],
          [e.to, e.from],
        ] as const) {
          if (edge.includes(a) && !ring.has(b)) {
            ring.set(b, step);
            next.push(b);
          }
        }
      }
      edge = next;
    }
  }
  return {
    nodes: reply.nodes.map((n) => ({
      id: n.id,
      label: n.label.length > LABEL_CHARS ? `${n.label.slice(0, LABEL_CHARS - 1)}…` : n.label,
      kind: n.kind,
      tone: nodeTone(n),
      missing: n.missing === true,
      ring: ring.get(n.id) ?? (centre === null ? 1 : 3),
    })),
    edges: edges.map((e, i) => ({
      id: `e${String(i)}`,
      source: e.from,
      target: e.to,
      kind: e.kind,
      label: edgeLabel(e.kind),
    })),
  };
}

export interface Link {
  readonly kind: GraphEdgeKind;
  readonly node: GraphNode;
}

/** The links of one node, each with the node at its other end. */
export function linksOf(
  reply: GraphReply,
  id: string,
): { readonly out: readonly Link[]; readonly in: readonly Link[] } {
  const byId = new Map(reply.nodes.map((n) => [n.id, n]));
  const out: Link[] = [];
  const back: Link[] = [];
  for (const e of reply.edges) {
    const to = byId.get(e.to);
    const from = byId.get(e.from);
    if (e.from === id && to !== undefined) out.push({ kind: e.kind, node: to });
    if (e.to === id && from !== undefined) back.push({ kind: e.kind, node: from });
  }
  return { out, in: back };
}

export type { GraphEdge, GraphNode };

/** The colours the canvas draws with, read from the page's own custom properties. */
export type Palette = Readonly<Record<Tone, string>> & {
  readonly text: string;
  readonly muted: string;
  readonly panel: string;
  readonly canvas: string;
  readonly border: string;
  readonly focus: string;
};

const TOKENS: Readonly<Record<keyof Palette, readonly [string, string]>> = {
  accent: ["--accent", "#8b7cf6"],
  decision: ["--k-decision", "#8b7cf6"],
  fact: ["--k-fact", "#3dd6c6"],
  procedure: ["--k-procedure", "#5aa9ff"],
  constraint: ["--k-constraint", "#f2708a"],
  session: ["--k-session", "#f5b454"],
  document: ["--k-document", "#8a94a6"],
  wait: ["--s-wait", "#fbbf24"],
  bad: ["--s-bad", "#f87171"],
  text: ["--text", "#e6e8ec"],
  muted: ["--text-2", "#9aa2b1"],
  panel: ["--panel", "#14171d"],
  canvas: ["--bg", "#0b0d11"],
  border: ["--border-strong", "#68728a"],
  focus: ["--focus", "#b3a8ff"],
};

/** Reads the theme's colours now. Call again when the colour scheme changes. */
export function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  for (const [name, [token, fallback]] of Object.entries(TOKENS)) {
    const value = css.getPropertyValue(token).trim();
    out[name] = value === "" ? fallback : value;
  }
  return out as Palette;
}
