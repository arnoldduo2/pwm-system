import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import { ApiError } from "../api";
import { ShellContext } from "../shell";
import { makeDocument } from "../test-helpers";
import { Documents } from "./Documents";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn() };
});

const get = vi.mocked(api.get);

const PAGE = {
  document: makeDocument({ id: "d1", title: "Build plan", path: "docs/plan.md", versions: 2 }),
  versions: [
    { version: 1, contentHash: "aaa111", size: 120, capturedAt: "2026-12-01T00:00:00Z" },
    { version: 2, contentHash: "bbb222", size: 150, capturedAt: "2026-12-09T10:00:00Z" },
  ],
  sessions: [{ id: "s1", kind: "session", label: "codex session s1" }],
  entries: [{ id: "e1", kind: "entry", label: "sensitive entry" }],
  content: "# Plan\n<b>not html</b>\n",
  truncated: false,
};

beforeEach(() => {
  get.mockReset();
  get.mockImplementation((path) => {
    const url = new URL(path, "http://x");
    let out: unknown;
    if (url.pathname === "/api/documents") {
      out = {
        rows: [
          makeDocument({ id: "d1", title: "Build plan" }),
          makeDocument({ id: "d2", title: "Notes", kind: "note" }),
        ],
        page: 1,
        pages: 2,
        total: 51,
      };
    } else if (url.pathname === "/api/documents/d1") {
      out = PAGE;
    } else if (url.pathname === "/api/documents/d4") {
      out = { ...PAGE, document: makeDocument({ id: "d4", title: "Long one" }), truncated: true };
    } else if (url.pathname === "/api/documents/d3") {
      out = { ...PAGE, document: makeDocument({ id: "d3", title: "Secretive" }), content: null };
    } else {
      return Promise.reject(new ApiError("not-found"));
    }
    return Promise.resolve(out as never);
  });
});
afterEach(cleanup);

function show(path: string, project: string | null = "p1") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ShellContext
        value={{ project, refreshKey: 0, report: vi.fn(), refresh: vi.fn(), announce: vi.fn() }}
      >
        <Routes>
          <Route path="/documents/:id?" element={<Documents />} />
        </Routes>
      </ShellContext>
    </MemoryRouter>,
  );
}

describe("Documents page", () => {
  it("has one h1 and lists documents with kind, version count and date", async () => {
    show("/documents");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const list = await screen.findByRole("table", { name: "Documents" });
    expect(within(list).getAllByRole("columnheader").length).toBeGreaterThan(4);
    const items = within(list).getAllByRole("row").slice(1);
    expect(items).toHaveLength(2);
    expect(within(list).getByRole("link", { name: "Build plan" }).getAttribute("href")).toBe(
      "/documents/d1",
    );
    expect(items[0]?.textContent).toContain("plan");
    expect(items[0]?.textContent).toContain("2026-12-09");
    expect(get).toHaveBeenCalledWith("/api/documents?project=p1&page=1");
  });

  it("pages with Show more", async () => {
    show("/documents");
    await screen.findByRole("table", { name: "Documents" });
    fireEvent.click(screen.getByRole("button", { name: "Show more documents" }));
    await screen.findAllByRole("row");
    expect(get).toHaveBeenCalledWith("/api/documents?project=p1&page=2");
  });

  it("shows versions, linked sessions and entries, and content as plain text", async () => {
    show("/documents/d1");
    await screen.findByRole("heading", { level: 2, name: "Build plan" });
    expect(screen.getByText("docs/plan.md")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Versions" });
    expect(within(table).getAllByRole("columnheader").length).toBeGreaterThan(2);
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(table.textContent).toContain("aaa111");
    expect(
      within(screen.getByRole("list", { name: "Sessions" }))
        .getByRole("link", {
          name: "codex session s1",
        })
        .getAttribute("href"),
    ).toBe("/sessions/s1");
    expect(
      within(screen.getByRole("list", { name: "Entries" }))
        .getByRole("link", {
          name: "sensitive entry",
        })
        .getAttribute("href"),
    ).toBe("/vault/entry/e1");
    const pre = document.querySelector("pre");
    expect(pre?.textContent).toBe("# Plan\n<b>not html</b>\n");
    expect(pre?.querySelector("b")).toBeNull();
    expect(get).toHaveBeenCalledWith("/api/documents/d1");
  });

  it("says the content was cut only when the server says so", async () => {
    const note = "Only the first 60,000 characters are shown: the document is longer.";
    const first = show("/documents/d1");
    await screen.findByRole("heading", { level: 2, name: "Build plan" });
    expect(screen.queryByText(note)).toBeNull();
    first.unmount();
    show("/documents/d4");
    await screen.findByRole("heading", { level: 2, name: "Long one" });
    expect(screen.getByText(note)).toBeTruthy();
    expect(document.querySelector("pre")?.textContent).toBe("# Plan\n<b>not html</b>\n");
  });

  it("says the content is not held when it is null", async () => {
    show("/documents/d3");
    await screen.findByRole("heading", { level: 2, name: "Secretive" });
    expect(screen.getByText(/content is not held or cannot be shown/i)).toBeTruthy();
    expect(document.querySelector("pre")).toBeNull();
  });

  it("shows a not-found notice for an unknown document", async () => {
    show("/documents/nope");
    expect((await screen.findByRole("alert")).textContent).toBe("This item is not in the store.");
  });
});
