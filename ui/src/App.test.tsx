import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import * as api from "./api";

vi.mock("./api", async (original) => {
  const real = await original<typeof import("./api")>();
  return { ...real, connect: vi.fn(), get: vi.fn(), post: vi.fn() };
});

const connect = vi.mocked(api.connect);
const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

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
  post.mockReset();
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

  it("asks for a fresh link when a working page is cut off: on a read, a preview or a change", async () => {
    const FRESH = "Open a fresh link: press Enter in the terminal running brain ui.";
    const proposals = {
      rows: [
        {
          id: 7,
          kind: "new-entry",
          entryKind: "fact",
          status: "open",
          sensitive: false,
          private: false,
          text: "Keep the audit log",
          target: null,
          session: null,
          host: null,
          projectId: "p1",
          createdAt: "2026-12-10T08:00:00Z",
          decidedAt: null,
          undone: false,
          canUndo: false,
        },
      ],
      page: 1,
      pages: 1,
      total: 1,
      counts: { open: 1, approved: 0, rejected: 0, withdrawn: 0 },
    };
    const preview = {
      shown: "Reject proposal 7",
      shownHash: "h7",
      warning: null,
      sensitive: false,
    };
    // What the server answers once the terminal has revoked: 401 no-secret, for the named call.
    let revoked: "list" | "preview" | "change" | null = null;
    const cutOff = () => Promise.reject(new api.ApiError("no-secret"));
    connect.mockResolvedValue();
    get.mockImplementation((path) => {
      if (path.startsWith("/api/proposals")) {
        return revoked === "list" ? cutOff() : Promise.resolve(proposals as never);
      }
      if (path.startsWith("/api/changes/preview")) {
        return revoked === "preview" ? cutOff() : Promise.resolve(preview as never);
      }
      return Promise.resolve([] as never);
    });
    post.mockImplementation(() => cutOff());
    const open = () =>
      render(
        <MemoryRouter initialEntries={["/proposals"]}>
          <App />
        </MemoryRouter>,
      );
    const cut = async (): Promise<void> => {
      await waitFor(() => {
        expect(screen.getByRole("alert").textContent).toBe(FRESH);
      });
      expect(screen.queryByRole("navigation")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    };

    // A page's own read.
    let view = open();
    await screen.findByRole("button", { name: "Open proposal p7" });
    revoked = "list";
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await cut();
    view.unmount();

    // The dialog's preview.
    revoked = "preview";
    view = open();
    fireEvent.click(await screen.findByRole("button", { name: "Open proposal p7" }));
    fireEvent.click(screen.getByRole("button", { name: "Reject proposal p7" }));
    await cut();
    view.unmount();

    // The dialog's change.
    revoked = "change";
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Open proposal p7" }));
    fireEvent.click(screen.getByRole("button", { name: "Reject proposal p7" }));
    const dialog = within(screen.getByRole("dialog", { name: "Reject proposal p7?" }));
    await dialog.findByText("Reject proposal 7");
    fireEvent.click(dialog.getByRole("button", { name: "Reject proposal p7" }));
    await cut();
    expect(post).toHaveBeenCalledWith("/api/changes", {
      action: "reject",
      target: "7",
      args: {},
      shownHash: "h7",
    });
  });

  it("announces store-changed when a call reports it", async () => {
    connect.mockResolvedValue();
    get.mockRejectedValue(new api.ApiError("store-changed"));
    show();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The store changed. Restart brain ui.");
  });

  it("says store-busy in the pane, keeps the page, and loads again on Retry", async () => {
    connect.mockResolvedValue();
    get.mockRejectedValueOnce(new api.ApiError("store-busy")).mockResolvedValue([]);
    show();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The store is busy.");
    // The page is still there: the notice sits inside it.
    expect(screen.getByRole("navigation", { name: "Pages" })).toBeTruthy();
    expect(alert.closest("main")?.id).toBe("main");
    const calls = get.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
    });
    expect(get.mock.calls.length).toBeGreaterThan(calls);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("keeps an open dialog and what was typed in it when a call finds the store busy", async () => {
    connect.mockResolvedValue();
    let busy = false;
    get.mockImplementation((path) => {
      if (path.startsWith("/api/proposals")) {
        return Promise.resolve({
          rows: [
            {
              id: 7,
              kind: "new-entry",
              entryKind: "fact",
              status: "open",
              sensitive: false,
              private: false,
              text: "Keep the audit log",
              target: null,
              session: null,
              host: null,
              projectId: "p1",
              createdAt: "2026-12-10T08:00:00Z",
              decidedAt: null,
              undone: false,
              canUndo: false,
            },
          ],
          page: 1,
          pages: 1,
          total: 1,
          counts: { open: 1, approved: 0, rejected: 0, withdrawn: 0 },
        } as never);
      }
      if (path.startsWith("/api/changes/preview")) {
        if (busy) return Promise.reject(new api.ApiError("store-busy"));
        return Promise.resolve({
          shown: "Reject proposal 7",
          shownHash: "h7",
          warning: null,
          sensitive: false,
        } as never);
      }
      return Promise.resolve([] as never);
    });
    render(
      <MemoryRouter initialEntries={["/proposals"]}>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Open proposal p7" }));
    fireEvent.click(screen.getByRole("button", { name: "Reject proposal p7" }));
    const dialog = within(screen.getByRole("dialog", { name: "Reject proposal p7?" }));
    await dialog.findByText("Reject proposal 7");
    // The next call the dialog makes (the text for what was typed) finds the store busy.
    busy = true;
    const reason = dialog.getByLabelText<HTMLInputElement>("Reason (optional)");
    fireEvent.change(reason, { target: { value: "seen before" } });
    await waitFor(() => {
      expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
        "The store is busy.",
        "The request failed (store-busy).",
      ]);
    });
    // Nothing was replaced: the page, the dialog and the typed reason are all still there.
    expect(screen.getByRole("navigation", { name: "Pages" })).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Reject proposal p7?" })).toBeTruthy();
    expect(dialog.getByLabelText<HTMLInputElement>("Reason (optional)").value).toBe("seen before");
  });
});
