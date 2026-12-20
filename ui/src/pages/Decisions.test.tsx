import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import { ApiError } from "../api";
import { ShellContext } from "../shell";
import { makePage, makeRow } from "../test-helpers";
import { Decisions } from "./Decisions";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn(), post: vi.fn() };
});

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

const decision = (id: string, over: Parameters<typeof makeRow>[0] | object = {}) =>
  makeRow({ id, type: "decision", ...over });

function serve(): void {
  get.mockImplementation((path) => {
    const url = new URL(path, "http://x");
    if (url.pathname === "/api/entries/d1") {
      return Promise.resolve(
        makePage({
          id: "d1",
          text: "Use tables for lists",
          allowed: ["mark", "confirm", "contradict", "archive", "dispute"],
        }) as never,
      );
    }
    if (url.pathname !== "/api/entries") return Promise.reject(new ApiError("not-found"));
    if (url.searchParams.get("page") === "2") {
      return Promise.resolve({
        rows: [decision("d9", { text: "Oldest", updatedAt: "2026-10-01T00:00:00Z" })],
        page: 2,
        pages: 2,
        total: 5,
      } as never);
    }
    return Promise.resolve({
      rows: [
        decision("d1", {
          text: "Use tables for lists\nmore words",
          updatedAt: "2026-12-08T10:00:00Z",
          critical: true,
        }),
        decision("d2", {
          text: "Old <b>rule</b>",
          updatedAt: "2026-12-01T10:00:00Z",
          state: "superseded",
        }),
        decision("d3", {
          text: null,
          sensitive: true,
          private: true,
          updatedAt: "2026-11-28T10:00:00Z",
          state: "disputed",
        }),
        decision("d4", { text: "November two", updatedAt: "2026-11-02T10:00:00Z" }),
      ],
      page: 1,
      pages: 2,
      total: 5,
    } as never);
  });
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  serve();
});
afterEach(cleanup);

function show(path = "/decisions", project: string | null = "p1") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ShellContext
        value={{ project, refreshKey: 0, report: vi.fn(), refresh: vi.fn(), announce: vi.fn() }}
      >
        <Routes>
          <Route path="/decisions/:id?" element={<Decisions />} />
        </Routes>
      </ShellContext>
    </MemoryRouter>,
  );
}

describe("Decisions page", () => {
  it("asks the entry list for decisions of the project, newest first", async () => {
    show();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    await screen.findByRole("list", { name: "Decisions of December 2026" });
    expect(get).toHaveBeenCalledWith("/api/entries?project=p1&type=decision&sort=date&page=1");
    expect(screen.getByText("5").textContent).toContain("decisions match");
  });

  it("groups by month, each row with its date, status in words, critical mark and id", async () => {
    show();
    const december = await screen.findByRole("list", { name: "Decisions of December 2026" });
    const november = screen.getByRole("list", { name: "Decisions of November 2026" });
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "December 2026",
      "November 2026",
    ]);
    const dec = within(december).getAllByRole("listitem");
    expect(dec).toHaveLength(2);
    expect(dec[0]?.textContent).toContain("2026-12-08");
    expect(dec[0]?.textContent).toContain("in force");
    expect(dec[0]?.textContent).toContain("critical");
    expect(dec[0]?.textContent).toContain("d1");
    expect(
      within(december).getByRole("link", { name: "Use tables for lists" }).getAttribute("href"),
    ).toBe("/decisions/d1");
    expect(dec[1]?.textContent).toContain("superseded");
    expect(dec[1]?.textContent).not.toContain("critical");
    expect(dec[1]?.textContent).toContain("Old <b>rule</b>");
    expect(december.querySelector("b")).toBeNull();
    expect(within(november).getAllByRole("listitem")).toHaveLength(2);
  });

  it("shows a sensitive decision as a placeholder, labelled private and disputed", async () => {
    show();
    const november = await screen.findByRole("list", { name: "Decisions of November 2026" });
    const item = within(november).getAllByRole("listitem")[0] as HTMLElement;
    expect(within(item).getByRole("link", { name: "sensitive entry" })).toBeTruthy();
    expect(item.textContent).toContain("disputed");
    expect(item.textContent).toContain("private");
    expect(item.textContent).not.toContain("null");
  });

  it("filters through the route's own state and critical parameters", async () => {
    show();
    await screen.findByRole("list", { name: "Decisions of December 2026" });
    const group = within(screen.getByRole("group", { name: "Filter decisions" }));
    expect(group.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(group.getByRole("button", { name: "Superseded" }));
    await waitFor(() => {
      expect(get).toHaveBeenCalledWith(
        "/api/entries?project=p1&type=decision&state=superseded&sort=date&page=1",
      );
    });
    expect(group.getByRole("button", { name: "Superseded" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(group.getByRole("button", { name: "In force" }));
    await waitFor(() => {
      expect(get).toHaveBeenCalledWith(
        "/api/entries?project=p1&type=decision&state=active&sort=date&page=1",
      );
    });
    fireEvent.click(group.getByRole("button", { name: "Critical" }));
    await waitFor(() => {
      expect(get).toHaveBeenCalledWith(
        "/api/entries?project=p1&type=decision&critical=1&sort=date&page=1",
      );
    });
  });

  it("pages with Show more and files the new rows under their month", async () => {
    show();
    await screen.findByRole("list", { name: "Decisions of December 2026" });
    fireEvent.click(screen.getByRole("button", { name: "Show more decisions" }));
    await screen.findByRole("list", { name: "Decisions of October 2026" });
    expect(get).toHaveBeenCalledWith("/api/entries?project=p1&type=decision&sort=date&page=2");
    expect(screen.queryByRole("button", { name: "Show more decisions" })).toBeNull();
  });

  it("opens the chosen decision beside the list with the entry page and its change buttons", async () => {
    show("/decisions/d1");
    await screen.findByRole("list", { name: "Decisions of December 2026" });
    const entry = await screen.findByRole("article");
    expect(within(entry).getByText("Use tables for lists")).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/api/entries/d1");
    expect(
      screen.getByRole("link", { name: "Use tables for lists" }).getAttribute("aria-current"),
    ).toBe("true");
    // The changes the server allows on this entry, each behind the confirm dialog; nothing is posted.
    for (const name of ["Confirm", "Contradict", "Mark", "Dispute", "Archive"]) {
      expect(within(entry).getByRole("button", { name: `${name} entry d1` })).toBeTruthy();
    }
    expect(
      screen.queryByRole("button", { name: /^(approve|reject|reinstate|forget|delete)\b/i }),
    ).toBeNull();
    expect(within(entry).getByRole("link", { name: "Show in graph" }).getAttribute("href")).toBe(
      "/graph/entry%3Ad1",
    );
    expect(post).not.toHaveBeenCalled();
  });

  it("says so when nothing matched, and shows an alert when the list fails", async () => {
    get.mockResolvedValue({ rows: [], page: 1, pages: 1, total: 0 });
    const view = show();
    expect(await screen.findByText("No decisions matched.")).toBeTruthy();
    view.unmount();
    get.mockRejectedValue(new ApiError("internal"));
    show();
    expect((await screen.findByRole("alert")).textContent).toBe("The request failed (internal).");
  });

  it("asks for every project when none is chosen", async () => {
    show("/decisions", null);
    await screen.findByRole("list", { name: "Decisions of December 2026" });
    expect(get).toHaveBeenCalledWith("/api/entries?type=decision&sort=date&page=1");
  });
});
