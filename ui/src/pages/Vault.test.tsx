import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TreeNode } from "../../../src/ui/types";
import * as api from "../api";
import { ShellContext } from "../shell";
import { makePage, makeRow } from "../test-helpers";
import { Vault } from "./Vault";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn(), post: vi.fn() };
});

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

const KIND_TOP: TreeNode[] = [{ key: "kind:decision", label: "Decisions", count: 1, lazy: true }];
const SOURCE_TOP: TreeNode[] = [{ key: "host:codex", label: "Codex", count: 1, lazy: true }];

function serve(): void {
  get.mockImplementation((path) => {
    const url = new URL(path, "http://x");
    let out: unknown = [];
    if (url.pathname === "/api/tree") {
      out = url.searchParams.get("by") === "source" ? SOURCE_TOP : KIND_TOP;
    } else if (url.pathname === "/api/entries/e1") {
      out = makePage({ id: "e1", sensitive: true, text: null, triggers: [] });
    } else if (url.pathname === "/api/entries/e2") {
      out = makePage({ id: "e2", text: "second entry text" });
    } else if (url.pathname === "/api/entries") {
      out = { rows: [makeRow({ id: "z" }), makeRow({ id: "y" })], page: 1, pages: 1, total: 2 };
    }
    return Promise.resolve(out as never);
  });
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  serve();
});
afterEach(cleanup);

function show(path: string, project: string | null = "p1") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ShellContext
        value={{ project, refreshKey: 0, report: vi.fn(), refresh: vi.fn(), announce: vi.fn() }}
      >
        <nav>
          <Link to="/vault/entry/e1">to e1</Link>
          <Link to="/vault/entry/e2">to e2</Link>
          <Link to="/sessions">away</Link>
        </nav>
        <Routes>
          <Route path="/vault/*" element={<Vault />} />
          <Route path="/sessions" element={<p>sessions page</p>} />
        </Routes>
      </ShellContext>
    </MemoryRouter>,
  );
}

describe("Vault page", () => {
  it("has one h1 and a hint before an entry is opened", async () => {
    show("/vault");
    expect(screen.getByRole("heading", { level: 1, name: "Vault" })).toBeTruthy();
    expect(screen.getByText("Open an entry from the tree or search.")).toBeTruthy();
    await screen.findByRole("treeitem", { name: "Decisions" });
  });

  it("switches the tree between By kind and By source", async () => {
    show("/vault");
    await screen.findByRole("treeitem", { name: "Decisions" });
    const kind = screen.getByRole("button", { name: "By kind" });
    const source = screen.getByRole("button", { name: "By source" });
    expect(kind.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(source);
    await screen.findByRole("treeitem", { name: "Codex" });
    expect(screen.queryByRole("treeitem", { name: "Decisions" })).toBeNull();
    expect(source.getAttribute("aria-pressed")).toBe("true");
    expect(get).toHaveBeenCalledWith("/api/tree?project=p1&by=source");
    fireEvent.click(kind);
    await screen.findByRole("treeitem", { name: "Decisions" });
  });

  it("lists all entries sorted by the chosen order", async () => {
    show("/vault");
    await screen.findByRole("treeitem", { name: "Decisions" });
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    await screen.findByRole("list", { name: "Results" });
    expect(get).toHaveBeenCalledWith("/api/entries?project=p1&sort=date&page=1");
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "host" } });
    await waitFor(() => {
      expect(get).toHaveBeenCalledWith("/api/entries?project=p1&sort=host&page=1");
    });
  });

  it("revealed text is gone after navigating away and back", async () => {
    post.mockResolvedValue({
      text: "the real words",
      triggers: ["secret trigger"],
      shownHash: "h",
    });
    show("/vault/entry/e1");
    expect(await screen.findByText("Hidden until shown.")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Show text" }));
    await screen.findByText("the real words");
    expect(screen.getByText("secret trigger")).toBeTruthy();
    expect(screen.queryByText("Hidden until shown.")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "to e2" }));
    await screen.findByText("second entry text");
    expect(screen.queryByText("the real words")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "to e1" }));
    expect(await screen.findByRole("button", { name: "Show text" })).toBeTruthy();
    expect(screen.queryByText("the real words")).toBeNull();
    expect(screen.queryByText("secret trigger")).toBeNull();
    expect(screen.getByText("Hidden until shown.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show text" }));
    await screen.findByText("the real words");
    fireEvent.click(screen.getByRole("link", { name: "away" }));
    await screen.findByText("sessions page");
    fireEvent.click(screen.getByRole("link", { name: "to e1" }));
    expect(await screen.findByRole("button", { name: "Show text" })).toBeTruthy();
    expect(screen.queryByText("the real words")).toBeNull();
    expect(screen.queryByText("secret trigger")).toBeNull();
  });

  it("opens the entry in the address when a tree leaf is chosen", async () => {
    get.mockImplementation((path) => {
      const url = new URL(path, "http://x");
      if (url.pathname === "/api/tree") {
        const leaf: TreeNode = {
          key: "entry:e2",
          label: "Second",
          count: 0,
          ref: { id: "e2", kind: "entry", label: "Second" },
        };
        return Promise.resolve(
          (url.searchParams.get("node") === null ? KIND_TOP : [leaf]) as never,
        );
      }
      return Promise.resolve(makePage({ id: "e2", text: "second entry text" }) as never);
    });
    show("/vault");
    fireEvent.click(await screen.findByRole("treeitem", { name: "Decisions" }));
    const leaf = await screen.findByRole("treeitem", { name: "Second" });
    fireEvent.click(leaf);
    await screen.findByText("second entry text");
    expect(screen.getByRole("treeitem", { name: "Second" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("shows an alert in the entry pane when the entry cannot be loaded", async () => {
    get.mockImplementation((path) =>
      new URL(path, "http://x").pathname === "/api/tree"
        ? Promise.resolve(KIND_TOP as never)
        : Promise.reject(new api.ApiError("not-found")),
    );
    show("/vault/entry/nope");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("not in the store");
  });
});
