import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphReply } from "../../../src/ui/types";
import * as api from "../api";
import { ApiError } from "../api";
import * as cy from "../graph/cy";
import { ShellContext } from "../shell";
import { Graph } from "./Graph";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn() };
});
// jsdom has no canvas: the cytoscape module is replaced whole.
vi.mock("../graph/cy", () => ({ mountGraph: vi.fn() }));

const get = vi.mocked(api.get);
const mountGraph = vi.mocked(cy.mountGraph);

const handle = {
  zoomBy: vi.fn(),
  fit: vi.fn(),
  select: vi.fn(),
  restyle: vi.fn(),
  destroy: vi.fn(),
};

const REPLY: GraphReply = {
  nodes: [
    { id: "project:p1", kind: "project", label: "Shop" },
    {
      id: "entry:e1",
      kind: "entry",
      label: "Use <b>cents</b> for totals",
      sub: "decision, active",
      entryType: "decision",
      state: "active",
    },
    {
      id: "entry:e2",
      kind: "entry",
      label: "sensitive entry",
      sub: "sensitive entry",
      private: true,
      sensitive: true,
    },
    { id: "session:s1", kind: "session", label: "Wave 3 wrap-up", sub: "Claude Code" },
    { id: "proposal:7", kind: "proposal", label: "proposal p7", sub: "revision", sensitive: true },
    { id: "entry:gone", kind: "entry", label: "gone", missing: true },
    { id: "missing:document:1", kind: "document", label: "missing document", missing: true },
  ],
  edges: [
    { from: "entry:e1", to: "entry:e2", kind: "depends-on" },
    { from: "entry:e1", to: "project:p1", kind: "belongs-to" },
    { from: "session:s1", to: "entry:e1", kind: "evidence" },
    { from: "entry:e1", to: "entry:gone", kind: "replaced-by" },
    { from: "entry:e1", to: "missing:document:1", kind: "evidence" },
  ],
  truncated: false,
  total: { nodes: 7, edges: 5 },
  limit: { nodes: 500, edges: 2000 },
};

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function show(path = "/graph", project: string | null = "p1") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ShellContext
        value={{ project, refreshKey: 0, report: vi.fn(), refresh: vi.fn(), announce: vi.fn() }}
      >
        <Routes>
          <Route path="/graph/:nodeId?" element={<Graph />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
        <Where />
      </ShellContext>
    </MemoryRouter>,
  );
}

const lastMount = () => {
  const call = mountGraph.mock.calls.at(-1);
  if (call === undefined) throw new Error("the graph was not mounted");
  return call[0];
};

/** The canvas is mounted in an effect, after the picture is on the page: wait for it. */
const mounted = async () => {
  await waitFor(() => {
    expect(mountGraph).toHaveBeenCalled();
  });
  return lastMount();
};

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue(REPLY);
  mountGraph.mockReset();
  mountGraph.mockReturnValue(handle);
  for (const fn of Object.values(handle)) fn.mockReset();
});
afterEach(cleanup);

describe("graph page", () => {
  it("opens on the chosen project's graph and hands the mapped data to the canvas module", async () => {
    show();
    await waitFor(() => {
      expect(mountGraph).toHaveBeenCalledTimes(1);
    });
    expect(get).toHaveBeenCalledWith("/api/graph?project=p1");
    const mount = lastMount();
    expect(mount.centre).toBeNull();
    expect(mount.drawing.nodes.map((n) => n.id)).toEqual(REPLY.nodes.map((n) => n.id));
    expect(mount.drawing.nodes.find((n) => n.id === "entry:e1")).toMatchObject({
      label: "Use <b>cents</b> for totals",
      tone: "decision",
      missing: false,
    });
    expect(mount.drawing.edges).toHaveLength(5);
    expect(screen.getByRole("heading", { level: 1, name: "Graph" })).toBeTruthy();
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("7 nodes and 5 links");
  });

  it("asks the user to pick a project when all projects are chosen, and loads nothing", () => {
    show("/graph", null);
    expect(screen.getByText(/Choose a project in the picker/)).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
    expect(mountGraph).not.toHaveBeenCalled();
  });

  it("re-queries with the kinds and links left on, and keeps the last one on", async () => {
    show();
    await screen.findByRole("img");
    const kinds = within(screen.getByRole("group", { name: "Node kinds" }));
    const links = within(screen.getByRole("group", { name: "Link kinds" }));
    expect(kinds.getAllByRole("button")).toHaveLength(6);
    expect(links.getAllByRole("button")).toHaveLength(10);
    fireEvent.click(kinds.getByRole("button", { name: "Documents" }));
    await waitFor(() => {
      expect(get).toHaveBeenLastCalledWith(
        "/api/graph?project=p1&kinds=project%2Centry%2Csession%2Crecord%2Cproposal",
      );
    });
    expect(kinds.getByRole("button", { name: "Documents" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    fireEvent.click(links.getByRole("button", { name: "belongs to" }));
    await waitFor(() => {
      expect(get).toHaveBeenLastCalledWith(
        "/api/graph?project=p1&kinds=project%2Centry%2Csession%2Crecord%2Cproposal&edges=replaced-by%2Cvariant-of%2Cdepends-on%2Cdisputes%2Cevidence%2Crecord-of%2Cmentions%2Cproposes%2Cproduced-in",
      );
    });
    for (const name of ["Projects", "Sessions", "Session records", "Open proposals"]) {
      fireEvent.click(kinds.getByRole("button", { name }));
    }
    const entries = kinds.getByRole("button", { name: "Entries" });
    fireEvent.click(entries);
    expect(entries.getAttribute("aria-pressed")).toBe("true");
  });

  it("opens a details drawer for a node picked on the canvas, with its page and links", async () => {
    show();
    await screen.findByRole("img");
    (await mounted()).onPick("entry:e1");
    const drawer = await screen.findByRole("region", { name: "Use <b>cents</b> for totals" });
    expect(drawer.querySelector("b")).toBeNull();
    expect(within(drawer).getByText("entry:e1")).toBeTruthy();
    expect(within(drawer).getByText("decision, active")).toBeTruthy();
    expect(within(drawer).getByRole("link", { name: "Open page" }).getAttribute("href")).toBe(
      "/vault/entry/e1",
    );
    expect(within(drawer).getByRole("link", { name: "Centre here" }).getAttribute("href")).toBe(
      "/graph/entry%3Ae1",
    );
    const out = within(within(drawer).getByRole("list", { name: "Links to (4)" }));
    expect(out.getByRole("button", { name: "sensitive entry" })).toBeTruthy();
    // A missing row is named, never a button: it has no page and no graph of its own.
    expect(out.queryByRole("button", { name: "gone" })).toBeNull();
    expect(out.queryByRole("button", { name: "missing document" })).toBeNull();
    expect(out.getAllByText("no longer in the store")).toHaveLength(2);
    expect(within(drawer).getByRole("list", { name: "Linked from (1)" })).toBeTruthy();
    await waitFor(() => {
      expect(handle.select).toHaveBeenLastCalledWith("entry:e1");
    });
    fireEvent.click(out.getByRole("button", { name: "sensitive entry" }));
    const next = await screen.findByRole("region", { name: "sensitive entry" });
    expect(within(next).getByText("private")).toBeTruthy();
    expect(within(next).getByText("sensitive")).toBeTruthy();
    fireEvent.click(within(next).getByRole("button", { name: "Close the node details" }));
    expect(screen.queryByRole("region", { name: "sensitive entry" })).toBeNull();
  });

  it("ignores a pick of a missing node", async () => {
    show();
    await screen.findByRole("img");
    (await mounted()).onPick("missing:document:1");
    lastMount().onPick("entry:gone");
    await waitFor(() => {
      expect(handle.select).toHaveBeenCalled();
    });
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("zooms and fits through the canvas module, and destroys it on leaving", async () => {
    const { unmount } = show();
    await screen.findByRole("img");
    const zoom = within(screen.getByRole("group", { name: "Zoom" }));
    fireEvent.click(zoom.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(zoom.getByRole("button", { name: "Zoom out" }));
    fireEvent.click(zoom.getByRole("button", { name: "Fit the graph to the view" }));
    expect(handle.zoomBy).toHaveBeenCalledTimes(2);
    expect(handle.fit).toHaveBeenCalledTimes(1);
    unmount();
    expect(handle.destroy).toHaveBeenCalledTimes(1);
  });

  it("shows a legend of node kinds, link kinds and entry colours in words", async () => {
    show();
    await screen.findByRole("img");
    const legend = within(screen.getByRole("group", { name: "Legend" }));
    for (const word of ["decision", "fact", "procedure or skill", "constraint"]) {
      expect(legend.getByText(word)).toBeTruthy();
    }
    expect(legend.getByText(/no longer in the store/)).toBeTruthy();
    const links = within(screen.getByRole("group", { name: "Link kinds" }));
    for (const word of ["replaced by", "variant of", "depends on", "disputes", "evidence"]) {
      expect(links.getByRole("button", { name: word })).toBeTruthy();
    }
  });

  it("holds the same nodes and links as tables in the List view, with every action", async () => {
    show();
    await screen.findByRole("img");
    const tabs = screen.getByRole("tablist", { name: "Graph or list" });
    fireEvent.click(within(tabs).getByRole("tab", { name: "List view" }));
    expect(screen.queryByRole("img")).toBeNull();
    const nodes = within(screen.getByRole("table", { name: "Nodes (7)" }));
    expect(nodes.getAllByRole("row")).toHaveLength(8);
    const row = (name: string) =>
      nodes.getByRole("rowheader", { name }).closest("tr") as HTMLElement;
    const e1 = within(row("Use <b>cents</b> for totals"));
    expect(e1.getByText("decision, active")).toBeTruthy();
    expect(
      e1
        .getByRole("link", { name: "Open page of Use <b>cents</b> for totals" })
        .getAttribute("href"),
    ).toBe("/vault/entry/e1");
    expect(
      e1
        .getByRole("link", { name: "Centre here on Use <b>cents</b> for totals" })
        .getAttribute("href"),
    ).toBe("/graph/entry%3Ae1");
    // Missing rows: named, with no action and no address.
    expect(within(row("gone")).getByText("no longer in the store")).toBeTruthy();
    expect(within(row("gone")).queryByRole("button")).toBeNull();
    expect(within(row("missing document")).queryByRole("link")).toBeNull();
    expect(within(row("proposal p7")).getByText("sensitive")).toBeTruthy();
    expect(within(row("Shop")).queryByRole("link", { name: /Open the page/ })).toBeNull();
    const links = within(screen.getByRole("table", { name: "Links (5)" }));
    expect(links.getAllByRole("row")).toHaveLength(6);
    expect(links.getAllByText("evidence")).toHaveLength(2);
    // The drawer opens from the list, and takes the focus.
    fireEvent.click(e1.getByRole("button", { name: "Details of Use <b>cents</b> for totals" }));
    const drawer = await screen.findByRole("region", { name: "Use <b>cents</b> for totals" });
    expect(document.activeElement).toBe(within(drawer).getByRole("heading", { level: 2 }));
    expect(within(drawer).getByRole("link", { name: "Centre here" })).toBeTruthy();
  });

  it("moves between the tabs with the arrow keys", async () => {
    show();
    await screen.findByRole("img");
    const graphTab = screen.getByRole("tab", { name: "Graph" });
    fireEvent.keyDown(graphTab, { key: "ArrowRight" });
    const listTab = screen.getByRole("tab", { name: "List view" });
    expect(listTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(listTab);
    expect(screen.getByRole("table", { name: "Nodes (7)" })).toBeTruthy();
  });

  it("centres on the node in the address at one step, and switches to two", async () => {
    show("/graph/entry%3Ae1", null);
    await screen.findByRole("img");
    expect(get).toHaveBeenCalledWith("/api/graph?around=entry%3Ae1&depth=1");
    expect((await mounted()).centre).toBe("entry:e1");
    // The centre's details are open, and it does not offer to centre on itself.
    const drawer = await screen.findByRole("region", { name: "Use <b>cents</b> for totals" });
    expect(within(drawer).queryByRole("link", { name: "Centre here" })).toBeNull();
    expect(within(drawer).getByText("The graph is centred here.")).toBeTruthy();
    const steps = within(screen.getByRole("group", { name: "Steps from the centre" }));
    expect(steps.getByRole("button", { name: "1 step" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(steps.getByRole("button", { name: "2 steps" }));
    await waitFor(() => {
      expect(get).toHaveBeenLastCalledWith("/api/graph?around=entry%3Ae1&depth=2");
    });
    expect(
      screen.getByRole("link", { name: "Back to the project graph" }).getAttribute("href"),
    ).toBe("/graph");
  });

  it("follows Centre here to the node's address", async () => {
    show();
    await screen.findByRole("img");
    (await mounted()).onPick("session:s1");
    const drawer = await screen.findByRole("region", { name: "Wave 3 wrap-up" });
    fireEvent.click(within(drawer).getByRole("link", { name: "Centre here" }));
    expect(screen.getByTestId("where").textContent).toBe("/graph/session%3As1");
    await waitFor(() => {
      expect(get).toHaveBeenLastCalledWith("/api/graph?around=session%3As1&depth=1");
    });
  });

  it("never asks for a made-up missing id from the address", () => {
    show("/graph/missing%3Adocument%3A1");
    expect(screen.getByRole("alert").textContent).toContain("names a missing item");
    expect(get).not.toHaveBeenCalled();
  });

  it("says so with the real totals when the reply was cut", async () => {
    get.mockResolvedValue({
      ...REPLY,
      truncated: true,
      total: { nodes: 812, edges: 2415 },
    });
    show();
    const note = await screen.findByText(/Showing 7 of 812 nodes and 5 of 2415 links/);
    expect(note.textContent).toContain("at most 500 nodes and 2000 links");
  });

  it("says when nothing matches, and mounts no canvas", async () => {
    get.mockResolvedValue({ ...REPLY, nodes: [], edges: [], total: { nodes: 0, edges: 0 } });
    show();
    expect(await screen.findByText("Nothing matches these filters.")).toBeTruthy();
    expect(mountGraph).not.toHaveBeenCalled();
  });

  it("shows loading, then an alert for an unknown centre or a failed call", async () => {
    get.mockRejectedValue(new ApiError("not-found"));
    show("/graph/entry%3Anope");
    expect(screen.getByRole("status").textContent).toBe("Loading the graph…");
    expect((await screen.findByRole("alert")).textContent).toBe("This item is not in the store.");
    cleanup();
    get.mockRejectedValue(new ApiError("bad-request"));
    show();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The request failed (bad-request).",
    );
    expect(mountGraph).not.toHaveBeenCalled();
  });
});
