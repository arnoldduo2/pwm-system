import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TreeNode } from "../../../src/ui/types";
import * as api from "../api";
import { Tree } from "./Tree";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn() };
});

const get = vi.mocked(api.get);

const entryNode = (id: string, label: string): TreeNode => ({
  key: `entry:${id}`,
  label,
  count: 0,
  ref: { id, kind: "entry", label },
});

const TOP: TreeNode[] = [
  { key: "kind:decision", label: "Decisions", count: 2, lazy: true },
  { key: "kind:fact", label: "Facts", count: 0 },
  { key: "kind:review", label: "Review queue", count: 0 },
];

function serve(handler: (url: URL) => unknown): void {
  get.mockImplementation((path) => {
    const out = handler(new URL(path, "http://x"));
    return out instanceof Error ? Promise.reject(out) : Promise.resolve(out as never);
  });
}

function standard(url: URL): unknown {
  const node = url.searchParams.get("node");
  if (url.pathname === "/api/projects") {
    return [
      { id: "p1", name: "Shop", private: false, entries: 2, sessions: 0, documents: 0 },
      { id: "p2", name: "Diary", private: true, entries: 1, sessions: 0, documents: 0 },
    ];
  }
  if (node === null) return TOP;
  if (node === "kind:decision")
    return [entryNode("d1", "Use SQLite"), entryNode("d2", "Local only")];
  return [];
}

beforeEach(() => {
  get.mockReset();
});
afterEach(cleanup);

const items = () => screen.getAllByRole("treeitem");

describe("Tree", () => {
  it("is an ARIA tree with one tabbable item and level and expanded states", async () => {
    serve(standard);
    render(<Tree by="kind" project="p1" onOpen={vi.fn()} />);
    await screen.findByRole("treeitem", { name: "Decisions" });
    expect(screen.getByRole("tree", { name: "Vault tree" })).toBeTruthy();
    const decisions = screen.getByRole("treeitem", { name: "Decisions" });
    expect(decisions.getAttribute("aria-level")).toBe("1");
    expect(decisions.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("treeitem", { name: "Facts" }).hasAttribute("aria-expanded")).toBe(
      false,
    );
    expect(items().filter((i) => i.getAttribute("tabindex") === "0")).toHaveLength(1);
    expect(get).toHaveBeenCalledWith("/api/tree?project=p1&by=kind");
  });

  it("arrow keys move, expand and collapse; Enter opens", async () => {
    serve(standard);
    const onOpen = vi.fn();
    render(<Tree by="kind" project="p1" onOpen={onOpen} />);
    const decisions = await screen.findByRole("treeitem", { name: "Decisions" });
    act(() => {
      decisions.focus();
    });
    fireEvent.keyDown(decisions, { key: "ArrowDown" });
    const facts = screen.getByRole("treeitem", { name: "Facts" });
    expect(document.activeElement).toBe(facts);
    expect(facts.getAttribute("tabindex")).toBe("0");
    expect(decisions.getAttribute("tabindex")).toBe("-1");
    fireEvent.keyDown(facts, { key: "ArrowUp" });
    expect(document.activeElement).toBe(decisions);

    fireEvent.keyDown(decisions, { key: "ArrowRight" });
    const first = await screen.findByRole("treeitem", { name: "Use SQLite" });
    expect(decisions.getAttribute("aria-expanded")).toBe("true");
    expect(first.getAttribute("aria-level")).toBe("2");
    expect(first.closest('[role="group"]')).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/api/tree?project=p1&by=kind&node=kind%3Adecision&page=1");

    fireEvent.keyDown(decisions, { key: "ArrowRight" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: "Local only" }));
    fireEvent.keyDown(document.activeElement ?? first, { key: "Home" });
    expect(document.activeElement).toBe(decisions);
    fireEvent.keyDown(decisions, { key: "End" });
    expect(document.activeElement).toBe(screen.getByRole("treeitem", { name: "Review queue" }));

    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(decisions);
    fireEvent.keyDown(decisions, { key: "ArrowLeft" });
    expect(decisions.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: "Use SQLite" })).toBeNull();

    fireEvent.keyDown(decisions, { key: "ArrowRight" });
    const again = await screen.findByRole("treeitem", { name: "Use SQLite" });
    fireEvent.keyDown(again, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith({ id: "d1", kind: "entry", label: "Use SQLite" });
  });

  it("offers Show more when a fetch returned a full page", async () => {
    const full = Array.from({ length: 50 }, (_, i) =>
      entryNode(`d${String(i)}`, `Entry ${String(i)}`),
    );
    serve((url) => {
      const node = url.searchParams.get("node");
      if (node === null) return TOP;
      return url.searchParams.get("page") === "1" ? full : [entryNode("last", "Last entry")];
    });
    render(<Tree by="kind" project="p1" onOpen={vi.fn()} />);
    const decisions = await screen.findByRole("treeitem", { name: "Decisions" });
    fireEvent.click(decisions);
    const more = await screen.findByRole("treeitem", { name: "Show more" });
    expect(screen.queryByRole("treeitem", { name: "Last entry" })).toBeNull();
    fireEvent.click(more);
    await screen.findByRole("treeitem", { name: "Last entry" });
    expect(screen.queryByRole("treeitem", { name: "Show more" })).toBeNull();
    expect(get).toHaveBeenLastCalledWith(
      "/api/tree?project=p1&by=kind&node=kind%3Adecision&page=2",
    );
  });

  it("shows an alert when a group cannot be loaded, and a status while loading", async () => {
    serve((url) => (url.searchParams.get("node") === null ? TOP : new api.ApiError("internal")));
    render(<Tree by="kind" project="p1" onOpen={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toContain("Loading");
    const decisions = await screen.findByRole("treeitem", { name: "Decisions" });
    fireEvent.click(decisions);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("internal");
  });

  it("shows an alert when the tree itself cannot be loaded", async () => {
    serve(() => new api.ApiError("unreachable"));
    render(<Tree by="kind" project="p1" onOpen={vi.fn()} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Cannot reach");
  });

  it("lists every project when none is chosen, and marks private ones", async () => {
    serve(standard);
    render(<Tree by="kind" project={null} onOpen={vi.fn()} />);
    await screen.findByRole("treeitem", { name: /Shop/ });
    expect(screen.getByRole("treeitem", { name: /Diary/ })).toBeTruthy();
    expect(screen.getByText("private")).toBeTruthy();
    fireEvent.click(screen.getByRole("treeitem", { name: /Shop/ }));
    await screen.findByRole("treeitem", { name: "Decisions" });
    expect(get).toHaveBeenCalledWith("/api/tree?project=p1&by=kind");
  });

  it("says so when the project has nothing", async () => {
    serve(() => []);
    render(<Tree by="kind" project="p1" onOpen={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText("Nothing here yet.")).toBeTruthy();
    });
  });
});
