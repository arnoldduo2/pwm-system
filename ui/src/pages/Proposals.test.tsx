import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import { ApiError } from "../api";
import type { ProposalReply, ProposalRow } from "../proposal-types";
import { ShellContext } from "../shell";
import { Proposals } from "./Proposals";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn(), post: vi.fn() };
});

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

function makeProposal(over: Partial<ProposalRow> & { id: number }): ProposalRow {
  return {
    kind: "new-entry",
    entryKind: "decision",
    status: "open",
    sensitive: false,
    private: false,
    text: `text of p${String(over.id)}`,
    target: null,
    session: { id: "s1", kind: "session", label: "Wave 3 wrap-up" },
    host: "claude-code",
    projectId: "p1",
    createdAt: "2026-12-10T08:00:00Z",
    decidedAt: null,
    undone: false,
    canUndo: false,
    ...over,
  };
}

const COUNTS = { open: 60, approved: 2, rejected: 1, withdrawn: 0 };

function reply(url: URL): ProposalReply {
  const status = url.searchParams.get("status") ?? "";
  const page = Number(url.searchParams.get("page") ?? "1");
  if (status === "approved") {
    return {
      rows: [
        makeProposal({
          id: 9,
          status: "approved",
          decidedAt: "2026-12-11T09:00:00Z",
          canUndo: true,
        }),
        // Approved and not undone, but its entry has moved on: the server says undo is refused.
        makeProposal({ id: 10, status: "approved", decidedAt: "2026-12-11T09:05:00Z" }),
      ],
      page,
      pages: 1,
      total: 2,
      counts: COUNTS,
    };
  }
  if (page === 2) {
    return { rows: [makeProposal({ id: 50 })], page, pages: 2, total: 60, counts: COUNTS };
  }
  return {
    rows: [
      makeProposal({
        id: 1,
        text: "Use <b>tables</b> for lists",
        target: { id: "e7", kind: "entry", label: "Old rule" },
      }),
      makeProposal({ id: 2, entryKind: "fact", sensitive: true, text: null, private: true }),
      makeProposal({
        id: 3,
        kind: "revision",
        entryKind: null,
        target: { id: "e8", kind: "entry", label: "gone", missing: true },
        session: null,
        host: null,
      }),
    ],
    page,
    pages: 2,
    total: 60,
    counts: COUNTS,
  };
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  get.mockImplementation((path) => Promise.resolve(reply(new URL(path, "http://x")) as never));
});
afterEach(cleanup);

function show(project: string | null = "p1") {
  return render(
    <MemoryRouter initialEntries={["/proposals"]}>
      <ShellContext
        value={{ project, refreshKey: 0, report: vi.fn(), refresh: vi.fn(), announce: vi.fn() }}
      >
        <Proposals />
      </ShellContext>
    </MemoryRouter>,
  );
}

/** The page under a shell whose project and refresh key can change, as in the app. */
function live() {
  function Live() {
    const [project, setProject] = useState("p1");
    const [refreshKey, setKey] = useState(0);
    const refresh = (): void => {
      setKey((n) => n + 1);
    };
    return (
      <ShellContext value={{ project, refreshKey, report: vi.fn(), refresh, announce: vi.fn() }}>
        <button
          type="button"
          onClick={() => {
            setProject("p2");
          }}
        >
          other project
        </button>
        <button type="button" onClick={refresh}>
          load again
        </button>
        <Proposals />
      </ShellContext>
    );
  }
  return render(
    <MemoryRouter initialEntries={["/proposals"]}>
      <Live />
    </MemoryRouter>,
  );
}

describe("Proposals page", () => {
  it("has one h1, four tabs with the server's counts, and asks for pending first", async () => {
    show();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    await screen.findByRole("table", { name: "Proposals" });
    const tabs = within(screen.getByRole("tablist", { name: "Proposal status" })).getAllByRole(
      "tab",
    );
    expect(tabs.map((t) => t.textContent)).toEqual([
      "Pending (60)",
      "Approved (2)",
      "Rejected (1)",
      "Withdrawn (0)",
    ]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(get).toHaveBeenCalledWith("/api/proposals?project=p1&status=open&page=1");
  });

  it("lists id, kind, text, target, session, host, date and status in a real table", async () => {
    show();
    const table = await screen.findByRole("table", { name: "Proposals" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["ID", "Kind", "Proposal", "Target", "Session", "Host", "Date", "Status"]);
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(4);
    const first = rows[1] as HTMLElement;
    expect(first.textContent).toContain("p1");
    expect(first.textContent).toContain("decision");
    expect(first.textContent).toContain("Use <b>tables</b> for lists");
    expect(first.querySelector("b")).toBeNull();
    expect(within(first).getByRole("link", { name: "Old rule" }).getAttribute("href")).toBe(
      "/vault/entry/e7",
    );
    expect(within(first).getByRole("link", { name: "Wave 3 wrap-up" }).getAttribute("href")).toBe(
      "/sessions/s1",
    );
    expect(first.textContent).toContain("claude-code");
    expect(first.textContent).toContain("2026-12-10");
    expect(first.textContent).toContain("pending");
  });

  it("shows a sensitive proposal as a placeholder with id and kind, and a private label", async () => {
    show();
    const table = await screen.findByRole("table", { name: "Proposals" });
    const row = within(table).getAllByRole("row")[2] as HTMLElement;
    expect(row.textContent).toContain("p2");
    expect(row.textContent).toContain("fact");
    expect(row.textContent).toContain("sensitive proposal");
    expect(row.textContent).toContain("private");
    expect(row.textContent).not.toContain("null");
  });

  it("labels a proposal whose decision was undone", async () => {
    get.mockResolvedValue({
      rows: [makeProposal({ id: 1 }), makeProposal({ id: 2, undone: true })],
      page: 1,
      pages: 1,
      total: 2,
      counts: COUNTS,
    });
    show();
    const table = await screen.findByRole("table", { name: "Proposals" });
    const rows = within(table).getAllByRole("row");
    expect((rows[1] as HTMLElement).textContent).not.toContain("undone");
    expect((rows[2] as HTMLElement).textContent).toContain("undone");
  });

  it("marks a dangling target as missing and a proposal with no session as owner / seed", async () => {
    show();
    const table = await screen.findByRole("table", { name: "Proposals" });
    const row = within(table).getAllByRole("row")[3] as HTMLElement;
    expect(row.textContent).toContain("no longer in the store");
    expect(row.textContent).toContain("owner / seed");
    expect(within(row).queryByRole("link")).toBeNull();
  });

  it("switches tab by click and by arrow key, asking for that status from page 1", async () => {
    show();
    await screen.findByRole("table", { name: "Proposals" });
    fireEvent.click(screen.getByRole("tab", { name: /Approved/ }));
    await screen.findByText("text of p9");
    expect(get).toHaveBeenCalledWith("/api/proposals?project=p1&status=approved&page=1");
    expect(screen.getByRole("tab", { name: /Approved/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(
      screen.getByRole("tab", { name: /Approved/ }).id,
    );
    fireEvent.keyDown(screen.getByRole("tab", { name: /Approved/ }), { key: "ArrowRight" });
    const rejected = screen.getByRole("tab", { name: /Rejected/ });
    expect(rejected.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(rejected);
    expect(get).toHaveBeenCalledWith("/api/proposals?project=p1&status=rejected&page=1");
  });

  it("pages 50 at a time", async () => {
    show();
    await screen.findByRole("table", { name: "Proposals" });
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Previous page" }).hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await screen.findByText("text of p50");
    expect(get).toHaveBeenCalledWith("/api/proposals?project=p1&status=open&page=2");
    expect(screen.getByRole("button", { name: "Next page" }).hasAttribute("disabled")).toBe(true);
  });

  it("opens a detail panel for the chosen proposal and closes it", async () => {
    show();
    await screen.findByRole("table", { name: "Proposals" });
    fireEvent.click(screen.getByRole("button", { name: "Open proposal p1" }));
    const panel = screen.getByRole("region", { name: "Proposal p1" });
    expect(panel.textContent).toContain("Use <b>tables</b> for lists");
    expect(within(panel).getByRole("link", { name: "Old rule" })).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Wave 3 wrap-up" })).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Close the proposal" }));
    expect(screen.queryByRole("region", { name: "Proposal p1" })).toBeNull();
  });

  it("never shows sensitive text in the detail panel either", async () => {
    show();
    await screen.findByRole("table", { name: "Proposals" });
    fireEvent.click(screen.getByRole("button", { name: "Open proposal p2" }));
    const panel = screen.getByRole("region", { name: "Proposal p2" });
    expect(panel.textContent).toContain("sensitive proposal");
    expect(within(panel).getByText("sensitive")).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: /show text/i })).toBeNull();
  });

  it("offers approve and reject on an open proposal, and posts nothing before a confirmation", async () => {
    show();
    await screen.findByRole("table", { name: "Proposals" });
    fireEvent.click(screen.getByRole("button", { name: "Open proposal p1" }));
    const panel = within(screen.getByRole("region", { name: "Proposal p1" }));
    expect(panel.getByRole("button", { name: "Approve proposal p1" })).toBeTruthy();
    expect(panel.getByRole("button", { name: "Reject proposal p1" }).className).toContain(
      "btn-bad",
    );
    expect(panel.queryByRole("button", { name: /undo/i })).toBeNull();
    // Only what the change route takes for a proposal; never a withdraw, forget or delete.
    expect(
      screen.queryByRole("button", {
        name: /^(confirm|contradict|archive|mark|dispute|withdraw|forget|delete)\b/i,
      }),
    ).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("opens the confirm dialog for a decision, with the server's text, and still posts nothing", async () => {
    get.mockImplementation((path) => {
      const url = new URL(path, "http://x");
      return Promise.resolve(
        (url.pathname === "/api/changes/preview"
          ? {
              shown: "Reject proposal 1\n<b>as sent</b>",
              shownHash: "h1",
              warning: null,
              sensitive: false,
            }
          : reply(url)) as never,
      );
    });
    show();
    await screen.findByRole("table", { name: "Proposals" });
    fireEvent.click(screen.getByRole("button", { name: "Open proposal p1" }));
    fireEvent.click(screen.getByRole("button", { name: "Reject proposal p1" }));
    const dialog = within(screen.getByRole("dialog", { name: "Reject proposal p1?" }));
    expect(await dialog.findByText(/<b>as sent<\/b>/)).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/api/changes/preview?action=reject&target=1");
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("offers undo only where the server says it would be accepted", async () => {
    show();
    await screen.findByRole("table", { name: "Proposals" });
    fireEvent.click(screen.getByRole("tab", { name: /Approved/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Open proposal p9" }));
    const panel = within(screen.getByRole("region", { name: "Proposal p9" }));
    expect(panel.getByRole("button", { name: "Undo the decision on proposal p9" })).toBeTruthy();
    expect(panel.queryByRole("button", { name: /^(approve|reject)/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open proposal p10" }));
    const moved = within(screen.getByRole("region", { name: "Proposal p10" }));
    expect(moved.queryByRole("button")?.getAttribute("aria-label")).toBe("Close the proposal");
    expect(moved.queryByRole("button", { name: /undo/i })).toBeNull();
  });

  it("does not offer undo on an open proposal, and follows the flag over the status", async () => {
    get.mockResolvedValue({
      rows: [
        makeProposal({ id: 1 }),
        makeProposal({ id: 2, status: "rejected", undone: true, canUndo: true }),
      ],
      page: 1,
      pages: 1,
      total: 2,
      counts: COUNTS,
    });
    show();
    await screen.findByRole("table", { name: "Proposals" });
    fireEvent.click(screen.getByRole("button", { name: "Open proposal p1" }));
    const open = within(screen.getByRole("region", { name: "Proposal p1" }));
    expect(open.getByRole("button", { name: "Approve proposal p1" })).toBeTruthy();
    expect(open.queryByRole("button", { name: /undo/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open proposal p2" }));
    const flagged = within(screen.getByRole("region", { name: "Proposal p2" }));
    expect(flagged.getByRole("button", { name: "Undo the decision on proposal p2" })).toBeTruthy();
  });

  it("asks for every project when none is chosen", async () => {
    show(null);
    await screen.findByRole("table", { name: "Proposals" });
    expect(get).toHaveBeenCalledWith("/api/proposals?status=open&page=1");
  });

  it("shows a 404 as the failure it is: an unknown project is not an empty or missing list", async () => {
    get.mockRejectedValue(new ApiError("not-found"));
    show();
    expect((await screen.findByRole("alert")).textContent).toBe("This item is not in the store.");
    expect(screen.queryByText(/not available/i)).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(4);
  });

  it("starts again from page 1 when the project changes", async () => {
    live();
    await screen.findByRole("table", { name: "Proposals" });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await screen.findByText("text of p50");
    fireEvent.click(screen.getByRole("button", { name: "other project" }));
    await waitFor(() => {
      expect(get).toHaveBeenCalledWith("/api/proposals?project=p2&status=open&page=1");
    });
    expect(await screen.findByText("Page 1 of 2")).toBeTruthy();
    expect(get).not.toHaveBeenCalledWith("/api/proposals?project=p2&status=open&page=2");
  });

  it("goes to the last page there is when the last row of the last page was decided", async () => {
    let decided = false;
    get.mockImplementation((path) => {
      const url = new URL(path, "http://x");
      const page = Number(url.searchParams.get("page") ?? "1");
      // The real server: page 2 no longer exists, and asking for it gives no rows.
      if (decided && page === 2) {
        return Promise.resolve({ rows: [], page, pages: 1, total: 50, counts: COUNTS } as never);
      }
      return Promise.resolve(reply(url) as never);
    });
    live();
    await screen.findByRole("table", { name: "Proposals" });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await screen.findByText("text of p50");
    decided = true;
    fireEvent.click(screen.getByRole("button", { name: "load again" }));
    await waitFor(() => {
      expect(screen.queryByText("text of p50")).toBeNull();
    });
    expect(await screen.findByRole("button", { name: "Open proposal p1" })).toBeTruthy();
    expect(screen.queryByText("No pending proposals.")).toBeNull();
    expect(get).toHaveBeenLastCalledWith("/api/proposals?project=p1&status=open&page=1");
  });

  it("opens on the tab a link asked for", async () => {
    render(
      <MemoryRouter initialEntries={[{ pathname: "/proposals", state: { tab: "approved" } }]}>
        <Proposals />
      </MemoryRouter>,
    );
    await screen.findByRole("table", { name: "Proposals" });
    expect(screen.getByRole("tab", { name: /Approved/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(get).toHaveBeenCalledWith("/api/proposals?status=approved&page=1");
  });

  it("shows an alert for any other failure", async () => {
    get.mockRejectedValue(new ApiError("internal"));
    show();
    expect((await screen.findByRole("alert")).textContent).toBe("The request failed (internal).");
  });

  it("says so when a tab is empty", async () => {
    get.mockResolvedValue({ rows: [], page: 1, pages: 1, total: 0, counts: COUNTS });
    show();
    expect(await screen.findByText("No pending proposals.")).toBeTruthy();
  });
});
