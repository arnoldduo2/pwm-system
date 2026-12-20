import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import { ApiError } from "../api";
import { ShellContext } from "../shell";
import { makeRecordRow, makeSession } from "../test-helpers";
import { Sessions } from "./Sessions";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn() };
});

const get = vi.mocked(api.get);

function serve(): void {
  get.mockImplementation((path) => {
    const url = new URL(path, "http://x");
    let out: unknown = {};
    if (url.pathname === "/api/sessions") {
      const page = Number(url.searchParams.get("page") ?? "1");
      out =
        page === 1
          ? {
              rows: [
                makeSession({ id: "s1", host: "claude-code", records: 2, title: "Wave 3 wrap-up" }),
                makeSession({
                  id: "s2",
                  host: "codex",
                  state: "ended",
                  title: "Codex session, 2026-12-10",
                }),
              ],
              page: 1,
              pages: 2,
              total: 3,
            }
          : { rows: [makeSession({ id: "s3", host: "gemini" })], page: 2, pages: 2, total: 3 };
    } else if (url.pathname === "/api/search/sessions") {
      out = {
        rows: [
          {
            ...makeRecordRow({
              id: "r1",
              title: "Wave 3 wrap-up",
              sessionId: "s1",
              createdAt: "2026-12-04T11:00:00Z",
            }),
            snippet: "shipped the … hand-off",
            host: "codex",
          },
        ],
        page: 1,
        pages: 1,
      };
    } else if (url.pathname === "/api/sessions/s1") {
      out = {
        session: makeSession({ id: "s1", host: "claude-code", title: "Wave 3 wrap-up" }),
        checkpoints: [
          {
            id: 1,
            kind: "start",
            area: "ui",
            summary: "began the pages",
            createdAt: "2026-12-10T08:00:00Z",
          },
          {
            id: 2,
            kind: "progress",
            area: "ui",
            summary: "list done",
            createdAt: "2026-12-10T08:30:00Z",
          },
        ],
        records: [makeRecordRow({ id: "r1", title: "Wave 3 wrap-up" })],
        truncated: false,
      };
    } else if (url.pathname === "/api/sessions/s9") {
      out = {
        session: makeSession({ id: "s9", host: "codex", title: "A long one" }),
        checkpoints: [
          { id: 7, kind: "progress", area: "", summary: "kept", createdAt: "2026-12-11T08:00:00Z" },
        ],
        records: [],
        truncated: true,
      };
    } else if (url.pathname === "/api/sessions/gone") {
      return Promise.reject(new ApiError("not-found"));
    }
    return Promise.resolve(out as never);
  });
}

beforeEach(() => {
  get.mockReset();
  serve();
});
afterEach(cleanup);

function show(path: string, project: string | null = null) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ShellContext
        value={{ project, refreshKey: 0, report: vi.fn(), refresh: vi.fn(), announce: vi.fn() }}
      >
        <Routes>
          <Route path="/sessions/:id?" element={<Sessions />} />
          <Route path="/records/:id" element={<p>record page</p>} />
        </Routes>
      </ShellContext>
    </MemoryRouter>,
  );
}

describe("Sessions page", () => {
  it("has one h1 and lists sessions with host, state and date", async () => {
    show("/sessions");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const table = await screen.findByRole("table", { name: "Sessions" });
    expect(within(table).getAllByRole("columnheader").length).toBeGreaterThan(4);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("claude-code");
    expect(
      within(rows[0] as HTMLElement)
        .getByRole("link", { name: "Wave 3 wrap-up" })
        .getAttribute("href"),
    ).toBe("/sessions/s1");
    expect(
      within(rows[1] as HTMLElement).getByRole("link", { name: "Codex session, 2026-12-10" }),
    ).toBeTruthy();
    expect(rows[1]?.textContent).toContain("ended");
    expect(rows[0]?.textContent).toContain("2026-12-10");
    expect(get).toHaveBeenCalledWith("/api/sessions?page=1");
  });

  it("asks again from page 1 when a filter changes, naming the server parameters", async () => {
    show("/sessions", "p1");
    await screen.findByRole("table", { name: "Sessions" });
    fireEvent.change(screen.getByLabelText("Host"), { target: { value: "codex" } });
    await screen.findByRole("table", { name: "Sessions" });
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "ended" } });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-31" } });
    await screen.findByRole("table", { name: "Sessions" });
    const params = new URL(String(get.mock.lastCall?.[0]), "http://x").searchParams;
    expect(params.get("host")).toBe("codex");
    expect(params.get("status")).toBe("ended");
    expect(params.get("from")).toBe("2026-12-01");
    expect(params.get("to")).toBe("2026-12-31");
    expect(params.get("project")).toBe("p1");
    expect(params.get("page")).toBe("1");
  });

  it("pages 50 at a time with Show more", async () => {
    show("/sessions");
    await screen.findByRole("table", { name: "Sessions" });
    fireEvent.click(screen.getByRole("button", { name: "Show more sessions" }));
    await screen.findByText(/gemini/);
    expect(get).toHaveBeenCalledWith("/api/sessions?page=2");
    expect(screen.queryByRole("button", { name: "Show more sessions" })).toBeNull();
  });

  it("shows record title, snippet, host and date for a search hit, with no sort picker", async () => {
    show("/sessions");
    await screen.findByRole("table", { name: "Sessions" });
    fireEvent.change(screen.getByLabelText("Search session records"), {
      target: { value: "hand-off" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const hits = await screen.findByRole("list", { name: "Search results" });
    const text = hits.textContent;
    expect(text).toContain("Wave 3 wrap-up");
    expect(text).toContain("shipped the … hand-off");
    expect(text).toContain("codex");
    expect(text).toContain("2026-12-04");
    expect(within(hits).getByRole("link", { name: "Wave 3 wrap-up" }).getAttribute("href")).toBe(
      "/records/r1",
    );
    expect(screen.queryByLabelText(/sort/i)).toBeNull();
    expect(get).toHaveBeenCalledWith("/api/search/sessions?q=hand-off&page=1");
  });

  it("shows a session with its checkpoints in time order and its records as links", async () => {
    show("/sessions/s1");
    const heading = await screen.findByRole("heading", { level: 2, name: "Wave 3 wrap-up" });
    expect(heading).toBeTruthy();
    const page = within(heading.closest("article") as HTMLElement);
    expect(page.getByText("s1")).toBeTruthy();
    const cps = within(screen.getByRole("list", { name: "Checkpoints" })).getAllByRole("listitem");
    expect(cps[0]?.textContent).toContain("began the pages");
    expect(cps[1]?.textContent).toContain("list done");
    const link = within(screen.getByRole("list", { name: "Records" })).getByRole("link", {
      name: "Wave 3 wrap-up",
    });
    expect(link.getAttribute("href")).toBe("/records/r1");
    expect(page.getByText("claude-code")).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/api/sessions/s1");
  });

  it("says older checkpoints were left out only when the server says so", async () => {
    const note = "Only the newest 1,000 checkpoints are shown: the session has more.";
    const first = show("/sessions/s1");
    await screen.findByRole("heading", { level: 2, name: "Wave 3 wrap-up" });
    expect(screen.queryByText(note)).toBeNull();
    first.unmount();
    show("/sessions/s9");
    await screen.findByRole("heading", { level: 2, name: "A long one" });
    expect(screen.getByText(note)).toBeTruthy();
  });

  it("says so when the session is not in the store", async () => {
    show("/sessions/gone");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("This item is not in the store.");
  });
});
