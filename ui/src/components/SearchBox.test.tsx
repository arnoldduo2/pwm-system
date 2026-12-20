import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import { ShellContext } from "../shell";
import { makeRow } from "../test-helpers";
import { SearchBox } from "./SearchBox";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn() };
});

const get = vi.mocked(api.get);

beforeEach(() => {
  get.mockReset();
});
afterEach(cleanup);

const ROWS = [
  makeRow({
    id: "a",
    type: "procedure",
    text: "alpha how-to",
    updatedAt: "2026-12-01T00:00:00Z",
    source: { host: "codex", sessionId: "s2" },
    projectId: "p2",
    snippet: "alpha …",
  }),
  makeRow({
    id: "b",
    type: "decision",
    text: "bravo choice",
    updatedAt: "2026-12-05T00:00:00Z",
    source: { host: "claude-code", sessionId: "s1" },
    projectId: "p1",
  }),
  makeRow({
    id: "c",
    type: "fact",
    text: null,
    sensitive: true,
    updatedAt: "2026-12-03T00:00:00Z",
    projectId: "p1",
  }),
];

const order = (): string[] =>
  within(screen.getByRole("list", { name: "Results" }))
    .getAllByRole("link")
    .map((a) => a.getAttribute("href") ?? "");

function show(onActive = vi.fn()) {
  return render(
    <MemoryRouter>
      <SearchBox project="p1" onActive={onActive} />
    </MemoryRouter>,
  );
}

describe("SearchBox", () => {
  it("the search box lists results and sorts lists by date, kind, host and project", async () => {
    get.mockResolvedValue({ rows: ROWS, page: 1, pages: 1 });
    const onActive = vi.fn();
    show(onActive);
    fireEvent.change(screen.getByLabelText("Search entries"), { target: { value: "alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByRole("list", { name: "Results" });
    expect(get).toHaveBeenCalledWith("/api/search/entries?q=alpha&project=p1&page=1");
    expect(onActive).toHaveBeenLastCalledWith(true);
    // relevance order is the server's
    expect(order()).toEqual(["/vault/entry/a", "/vault/entry/b", "/vault/entry/c"]);
    expect(screen.getByText("sensitive entry")).toBeTruthy();
    expect(screen.queryByText("null")).toBeNull();

    const sort = screen.getByLabelText("Sort loaded results");
    fireEvent.change(sort, { target: { value: "date" } });
    expect(order()).toEqual(["/vault/entry/b", "/vault/entry/c", "/vault/entry/a"]);
    fireEvent.change(sort, { target: { value: "kind" } });
    expect(order()).toEqual(["/vault/entry/b", "/vault/entry/c", "/vault/entry/a"]);
    fireEvent.change(sort, { target: { value: "host" } });
    expect(order()).toEqual(["/vault/entry/b", "/vault/entry/a", "/vault/entry/c"]);
    fireEvent.change(sort, { target: { value: "project" } });
    expect(order()).toEqual(["/vault/entry/b", "/vault/entry/c", "/vault/entry/a"]);
  });

  it("keeps shown rows in place across Show more, and sorts everything loaded on request", async () => {
    const early = makeRow({ id: "a", updatedAt: "2026-12-01T00:00:00Z" });
    const mid = makeRow({ id: "b", updatedAt: "2026-12-05T00:00:00Z" });
    const late = makeRow({ id: "c", updatedAt: "2026-12-03T00:00:00Z" });
    get.mockImplementation((path) =>
      Promise.resolve(
        (path.endsWith("page=1")
          ? { rows: [early, mid], page: 1, pages: 2 }
          : { rows: [late], page: 2, pages: 2 }) as never,
      ),
    );
    show();
    fireEvent.change(screen.getByLabelText("Search entries"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByRole("list", { name: "Results" });
    fireEvent.change(screen.getByLabelText("Sort loaded results"), { target: { value: "date" } });
    expect(order()).toEqual(["/vault/entry/b", "/vault/entry/a"]);
    fireEvent.click(screen.getByRole("button", { name: "Show more results" }));
    await waitFor(() => {
      expect(order()).toEqual(["/vault/entry/b", "/vault/entry/a", "/vault/entry/c"]);
    });
    fireEvent.change(screen.getByLabelText("Sort loaded results"), { target: { value: "date" } });
    expect(order()).toEqual(["/vault/entry/b", "/vault/entry/c", "/vault/entry/a"]);
  });

  it("says when nothing matched, and clears back to the tree", async () => {
    get.mockResolvedValue({ rows: [], page: 1, pages: 1 });
    const onActive = vi.fn();
    show(onActive);
    fireEvent.change(screen.getByLabelText("Search entries"), { target: { value: "zzz" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText("No entries matched.");
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onActive).toHaveBeenLastCalledWith(false);
    expect(screen.queryByText("No entries matched.")).toBeNull();
  });

  it("shows loading and an alert when the search fails", async () => {
    get.mockRejectedValue(new api.ApiError("internal"));
    show();
    fireEvent.change(screen.getByLabelText("Search entries"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(screen.getByRole("status").textContent).toContain("Searching");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("internal");
  });

  it("does nothing for an empty query", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(get).not.toHaveBeenCalled();
  });

  describe("sort stays what the picker says", () => {
    const early = makeRow({ id: "a", type: "procedure", updatedAt: "2026-12-01T00:00:00Z" });
    const mid = makeRow({ id: "b", type: "decision", updatedAt: "2026-12-05T00:00:00Z" });
    const late = makeRow({ id: "c", type: "fact", updatedAt: "2026-12-03T00:00:00Z" });
    const HITS = [early, mid, late];

    function view(project: string | null, refreshKey: number) {
      return (
        <MemoryRouter>
          <ShellContext
            value={{ project, refreshKey, report: vi.fn(), refresh: vi.fn(), announce: vi.fn() }}
          >
            <SearchBox project={project} />
          </ShellContext>
        </MemoryRouter>
      );
    }

    async function searched() {
      get.mockResolvedValue({ rows: HITS, page: 1, pages: 1 });
      const out = render(view("p1", 0));
      fireEvent.change(screen.getByLabelText("Search entries"), { target: { value: "x" } });
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
      await screen.findByRole("list", { name: "Results" });
      fireEvent.change(screen.getByLabelText("Sort loaded results"), { target: { value: "date" } });
      expect(order()).toEqual(["/vault/entry/b", "/vault/entry/c", "/vault/entry/a"]);
      return out;
    }

    it("applies the picker's sort after a Refresh", async () => {
      const out = await searched();
      out.rerender(view("p1", 1));
      await waitFor(() => {
        expect(get).toHaveBeenCalledTimes(2);
        expect(order()).toEqual(["/vault/entry/b", "/vault/entry/c", "/vault/entry/a"]);
      });
      expect(screen.getByLabelText<HTMLSelectElement>("Sort loaded results").value).toBe("date");
    });

    it("applies the picker's sort after a project change", async () => {
      const out = await searched();
      out.rerender(view("p2", 0));
      await waitFor(() => {
        expect(get).toHaveBeenLastCalledWith("/api/search/entries?q=x&project=p2&page=1");
        expect(order()).toEqual(["/vault/entry/b", "/vault/entry/c", "/vault/entry/a"]);
      });
    });

    it("Relevance restores the server order", async () => {
      await searched();
      fireEvent.change(screen.getByLabelText("Sort loaded results"), {
        target: { value: "relevance" },
      });
      expect(order()).toEqual(["/vault/entry/a", "/vault/entry/b", "/vault/entry/c"]);
    });

    it("uses the sort chosen while Show more was loading", async () => {
      const c = makeRow({ id: "c", type: "fact", updatedAt: "2026-12-06T00:00:00Z" });
      const d = makeRow({ id: "d", type: "decision", updatedAt: "2026-12-02T00:00:00Z" });
      let finish: (value: unknown) => void = () => undefined;
      get.mockImplementation((path) =>
        path.endsWith("page=1")
          ? Promise.resolve({ rows: [early, mid], page: 1, pages: 2 } as never)
          : new Promise((resolve) => {
              finish = resolve;
            }),
      );
      render(view("p1", 0));
      fireEvent.change(screen.getByLabelText("Search entries"), { target: { value: "x" } });
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
      await screen.findByRole("list", { name: "Results" });
      fireEvent.change(screen.getByLabelText("Sort loaded results"), { target: { value: "date" } });
      fireEvent.click(screen.getByRole("button", { name: "Show more results" }));
      fireEvent.change(screen.getByLabelText("Sort loaded results"), { target: { value: "kind" } });
      expect(order()).toEqual(["/vault/entry/b", "/vault/entry/a"]);
      act(() => {
        finish({ rows: [c, d], page: 2, pages: 2 });
      });
      await waitFor(() => {
        expect(order()).toEqual([
          "/vault/entry/b",
          "/vault/entry/a",
          "/vault/entry/d",
          "/vault/entry/c",
        ]);
      });
    });
  });
});
