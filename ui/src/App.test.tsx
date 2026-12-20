import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import * as api from "./api";

vi.mock("./api", async (original) => {
  const real = await original<typeof import("./api")>();
  return { ...real, connect: vi.fn(), get: vi.fn() };
});

const connect = vi.mocked(api.connect);
const get = vi.mocked(api.get);

function show() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <App />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  connect.mockReset();
  get.mockReset();
});
afterEach(cleanup);

describe("app shell", () => {
  it("shows the links, the picker and Refresh once connected", async () => {
    connect.mockResolvedValue();
    get.mockResolvedValue([
      { id: "p1", name: "Shop", private: false, entries: 0, sessions: 0, documents: 0 },
      { id: "p2", name: "Diary", private: true, entries: 0, sessions: 0, documents: 0 },
    ]);
    show();
    await screen.findByRole("navigation", { name: "Pages" });
    for (const name of [
      "Graph",
      "Vault",
      "Decisions",
      "Proposals",
      "Sessions",
      "Documents",
      "Review queue",
      "System",
    ]) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toMatch(/^\//);
    }
    expect(screen.getByRole("link", { name: "Skip to main content" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    expect(await screen.findByRole("option", { name: "Diary (private)" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Vault" })).toBeTruthy();
  });

  it("shows open counts from /api/status as badges, and none when the count is zero", async () => {
    connect.mockResolvedValue();
    get.mockImplementation((path) =>
      Promise.resolve(
        (path === "/api/status"
          ? { schema: 1, knowledge: {}, learning: { openProposals: 3, reviewItems: 0 } }
          : []) as never,
      ),
    );
    show();
    expect(await screen.findByRole("link", { name: "Proposals, 3 open" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Review queue" })).toBeTruthy();
  });

  it("has every page of the rail built: none is marked, and the review queue opens", async () => {
    connect.mockResolvedValue();
    get.mockImplementation((path) =>
      Promise.resolve(
        (/^\/api\/(review|disputes|findings)/.test(path)
          ? { rows: [], page: 1, pages: 1, total: 0 }
          : []) as never,
      ),
    );
    show();
    const nav = await screen.findByRole("navigation", { name: "Pages" });
    const links = within(nav).getAllByRole("link");
    expect(links).toHaveLength(8);
    expect(links.some((link) => link.hasAttribute("aria-describedby"))).toBe(false);
    expect(screen.queryByText(/not built/)).toBeNull();
    fireEvent.click(within(nav).getByRole("link", { name: "Review queue" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Review queue" })).toBeTruthy();
    expect(await screen.findByText("Nothing waits for review.")).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/api/review?page=1");
  });

  it("focuses the search field on Ctrl K and opens the vault with the words searched", async () => {
    connect.mockResolvedValue();
    get.mockImplementation((path) =>
      Promise.resolve(
        (path.startsWith("/api/search/entries") ? { rows: [], page: 1, pages: 1 } : []) as never,
      ),
    );
    show();
    const field = await screen.findByRole("searchbox", { name: "Search memory" });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "sqlite" } });
    fireEvent.submit(field.closest("form") as HTMLFormElement);
    await waitFor(() => {
      expect(get).toHaveBeenCalledWith("/api/search/entries?q=sqlite&page=1");
    });
    expect(await screen.findByText("No entries matched.")).toBeTruthy();
  });

  it("announces no-secret as an alert and shows no page", async () => {
    connect.mockRejectedValue(new api.ApiError("no-secret"));
    show();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Open a fresh link: press Enter in the terminal running brain ui.",
    );
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("announces store-changed when a call reports it", async () => {
    connect.mockResolvedValue();
    get.mockRejectedValue(new api.ApiError("store-changed"));
    show();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The store changed. Restart brain ui.");
  });

  it("offers Retry on store-busy and loads again when pressed", async () => {
    connect.mockResolvedValue();
    get.mockRejectedValueOnce(new api.ApiError("store-busy")).mockResolvedValue([]);
    show();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The store is busy. Retry.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(screen.getByRole("navigation", { name: "Pages" })).toBeTruthy();
    });
  });
});
