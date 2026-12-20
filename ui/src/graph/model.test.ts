import { describe, expect, it } from "vitest";
import type { GraphNode, GraphReply } from "../../../src/ui/types";
import {
  EDGE_KINDS,
  NODE_KINDS,
  canOpen,
  centreHref,
  entryType,
  graphUrl,
  linksOf,
  nodeHref,
  nodeTone,
  toDrawing,
} from "./model";

const REPLY: GraphReply = {
  nodes: [
    {
      id: "entry:a",
      kind: "entry",
      label: "A decision that is long enough to be cut short",
      sub: "decision, active",
      entryType: "decision",
      state: "active",
    },
    {
      id: "entry:b",
      kind: "entry",
      label: "sensitive entry",
      sub: "sensitive entry",
      sensitive: true,
    },
    { id: "session:s1", kind: "session", label: "Session one", sub: "Claude Code" },
    { id: "entry:gone", kind: "entry", label: "gone", missing: true },
    { id: "missing:document:1", kind: "document", label: "missing document", missing: true },
    { id: "project:p1", kind: "project", label: "Shop" },
  ],
  edges: [
    { from: "entry:a", to: "entry:b", kind: "depends-on" },
    { from: "entry:b", to: "session:s1", kind: "evidence" },
    { from: "entry:a", to: "entry:gone", kind: "replaced-by" },
    { from: "entry:a", to: "entry:nowhere", kind: "disputes" },
  ],
  truncated: false,
  total: { nodes: 6, edges: 4 },
  limit: { nodes: 500, edges: 2000 },
};

const all = <T>(rows: readonly { readonly kind: T }[]): ReadonlySet<T> =>
  new Set(rows.map((r) => r.kind));

describe("graph model", () => {
  it("builds the project request with no filter when every kind is on", () => {
    expect(
      graphUrl({
        project: "p 1",
        around: null,
        depth: 1,
        kinds: all(NODE_KINDS),
        edges: all(EDGE_KINDS),
      }),
    ).toBe("/api/graph?project=p+1");
  });

  it("names the kinds and links asked for, in the server's order", () => {
    expect(
      graphUrl({
        project: "p1",
        around: null,
        depth: 1,
        kinds: new Set(["session", "entry"]),
        edges: new Set(["evidence", "replaced-by"]),
      }),
    ).toBe("/api/graph?project=p1&kinds=entry%2Csession&edges=replaced-by%2Cevidence");
  });

  it("asks for a neighbourhood with its depth, and for nothing when no project is chosen", () => {
    const base = { kinds: all(NODE_KINDS), edges: all(EDGE_KINDS) };
    expect(graphUrl({ ...base, project: "p1", around: "entry:a", depth: 2 })).toBe(
      "/api/graph?around=entry%3Aa&depth=2",
    );
    expect(graphUrl({ ...base, project: null, around: null, depth: 1 })).toBeNull();
  });

  it("colours an entry by its entryType field, never its sub line, and a sensitive one as other", () => {
    const [a, b, s] = REPLY.nodes;
    expect(a && entryType(a)).toBe("decision");
    expect(a && nodeTone(a)).toBe("decision");
    expect(b && entryType(b)).toBeNull();
    expect(b && nodeTone(b)).toBe("document");
    // The words of `sub` are for reading: a type is taken from the field alone.
    const worded: GraphNode = { id: "entry:c", kind: "entry", label: "c", sub: "fact, active" };
    expect(entryType(worded)).toBeNull();
    expect(nodeTone({ ...worded, entryType: "fact", state: "active" })).toBe("fact");
    expect(nodeTone({ ...worded, entryType: "toString" })).toBe("document");
    expect(s && nodeTone(s)).toBe("session");
  });

  it("maps a reply to what is drawn: cut labels, rings from the centre, no dangling link", () => {
    const drawing = toDrawing(REPLY, "entry:a");
    const node = (id: string) => drawing.nodes.find((n) => n.id === id);
    expect(node("entry:a")?.label).toBe("A decision that is long eno…");
    expect(node("entry:a")?.ring).toBe(0);
    expect(node("entry:b")?.ring).toBe(1);
    expect(node("session:s1")?.ring).toBe(2);
    expect(node("project:p1")?.ring).toBe(3);
    expect(node("entry:gone")?.missing).toBe(true);
    expect(drawing.edges.map((e) => `${e.source}>${e.target}:${e.label}`)).toEqual([
      "entry:a>entry:b:depends on",
      "entry:b>session:s1:evidence",
      "entry:a>entry:gone:replaced by",
    ]);
    expect(toDrawing(REPLY, null).nodes.every((n) => n.ring === 1)).toBe(true);
  });

  it("gives a page to rows that have one and none to projects or missing rows", () => {
    const href = (id: string) => {
      const node = REPLY.nodes.find((n) => n.id === id);
      return node === undefined ? undefined : nodeHref(node);
    };
    expect(href("entry:a")).toBe("/vault/entry/a");
    expect(href("session:s1")).toBe("/sessions/s1");
    expect(href("project:p1")).toBeNull();
    expect(href("entry:gone")).toBeNull();
    expect(href("missing:document:1")).toBeNull();
    expect(nodeHref({ id: "proposal:7", kind: "proposal", label: "proposal p7" })).toBe(
      "/proposals",
    );
    expect(nodeHref({ id: "record:r/1", kind: "record", label: "r" })).toBe("/records/r%2F1");
    expect(REPLY.nodes.filter(canOpen).map((n) => n.id)).toEqual([
      "entry:a",
      "entry:b",
      "session:s1",
      "project:p1",
    ]);
    expect(centreHref("entry:a b")).toBe("/graph/entry%3Aa%20b");
  });

  it("lists the links of a node in both directions", () => {
    const links = linksOf(REPLY, "entry:b");
    expect(links.out.map((l) => `${l.kind}>${l.node.id}`)).toEqual(["evidence>session:s1"]);
    expect(links.in.map((l) => `${l.kind}<${l.node.id}`)).toEqual(["depends-on<entry:a"]);
  });
});
