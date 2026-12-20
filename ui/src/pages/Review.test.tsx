import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import { ApiError } from "../api";
import type { DisputeRow, FindingRow, ReviewItem } from "../review-types";
import { ShellContext } from "../shell";
import { Review } from "./Review";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn(), post: vi.fn() };
});

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);
const refresh = vi.fn();
const announce = vi.fn();

const item = (over: Partial<ReviewItem> & { id: number }): ReviewItem => ({
  kind: "discovery",
  reason: "proposal",
  state: "open",
  escalation: null,
  projectId: "p1",
  entryId: null,
  proposalId: null,
  headline: `headline of ${String(over.id)}`,
  createdAt: "2026-12-19T08:00:00Z",
  sensitive: false,
  ...over,
});

const ITEMS: ReviewItem[] = [
  item({
    id: 11,
    proposalId: 377,
    state: "escalated",
    headline: "new-entry proposal 377: Use <b>mono</b> ids",
  }),
  item({
    id: 13,
    kind: "mark",
    reason: "harmful-mark",
    entryId: "e5",
    headline: "harmful-mark on e5",
  }),
  item({ id: 14, proposalId: 370, sensitive: true, headline: "proposal sensitive entry" }),
  item({
    id: 15,
    kind: "flag",
    reason: "constraint-passed",
    entryId: "e8",
    sensitive: true,
    headline: "constraint-passed sensitive entry",
  }),
];

const DISPUTES: DisputeRow[] = [
  {
    id: 3,
    a: { id: "e1", kind: "entry", label: "Compact after 120k tokens" },
    b: { id: "e2", kind: "entry", label: "Compact after 80k tokens" },
    openedAt: "2026-12-15T10:00:00Z",
  },
  {
    id: 4,
    a: { id: "e3", kind: "entry", label: "sensitive entry" },
    b: { id: "e4", kind: "entry", label: "WAL mode is on" },
    openedAt: "2026-12-16T10:00:00Z",
  },
];

const FINDINGS: FindingRow[] = [
  {
    proposalId: 377,
    type: "decision",
    text: "Use mono ids",
    host: "Claude Code",
    when: "2026-12-20T08:00:00Z",
    verified: false,
    contradicts: null,
    projectId: "p1",
  },
  {
    proposalId: 365,
    type: "procedure",
    text: "Compact every 500 edges",
    host: null,
    when: "2026-12-18T08:00:00Z",
    verified: true,
    contradicts: "e1",
    projectId: "p1",
  },
];

const PREVIEW = {
  shown: "The change as the store words it",
  shownHash: "h1",
  warning: null,
  sensitive: false,
};

function serve(): void {
  get.mockImplementation((path) => {
    const url = new URL(path, "http://x");
    const rows = (list: readonly unknown[], pages = 1) =>
      Promise.resolve({ rows: list, page: 1, pages, total: list.length } as never);
    if (url.pathname === "/api/review") {
      return url.searchParams.get("page") === "2" ? rows([item({ id: 99 })], 2) : rows(ITEMS, 2);
    }
    if (url.pathname === "/api/review/11") {
      return Promise.resolve({
        item: {
          ...ITEMS[0],
          assessments: [
            {
              id: 1,
              verdict: "escalate",
              reasoning: "Touches a critical decision",
              assessor: "review-agent",
              createdAt: "2026-12-20T08:30:00Z",
            },
          ],
        },
        why: { origin: "Proposed by an agent in session s1." },
        proposal: {
          kind: "new-entry",
          status: "open",
          targetEntryId: null,
          payload: {
            reason: "Seen twice",
            entry: { type: "decision", text: "Use <b>mono</b> ids" },
          },
        },
      } as never);
    }
    if (url.pathname.startsWith("/api/review/")) {
      const found = ITEMS.find((i) => `/api/review/${String(i.id)}` === url.pathname);
      return Promise.resolve({
        item: { ...found, assessments: [] },
        why: null,
        proposal: null,
      } as never);
    }
    if (url.pathname === "/api/disputes") return rows(DISPUTES);
    if (url.pathname === "/api/findings") return rows(FINDINGS);
    if (url.pathname === "/api/changes/preview") return Promise.resolve(PREVIEW as never);
    return Promise.reject(new ApiError("not-found"));
  });
}

function show(project: string | null = "p1") {
  return render(
    <MemoryRouter initialEntries={["/review"]}>
      <ShellContext value={{ project, refreshKey: 0, report: vi.fn(), refresh, announce }}>
        <Review />
      </ShellContext>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  refresh.mockReset();
  announce.mockReset();
  serve();
  post.mockResolvedValue({ outcome: "approved" });
});
afterEach(cleanup);

describe("review queue page", () => {
  it("has one h1, three tabs with their counts, and asks for the project's lists", async () => {
    show();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    await screen.findByRole("table", { name: "Review items" });
    await waitFor(() => {
      expect(
        within(screen.getByRole("tablist", { name: "What waits" }))
          .getAllByRole("tab")
          .map((t) => t.textContent),
      ).toEqual(["Review items (4)", "Disputes (2)", "Findings (2)"]);
    });
    expect(get).toHaveBeenCalledWith("/api/review?project=p1&page=1");
    expect(get).toHaveBeenCalledWith("/api/disputes?project=p1&page=1");
    expect(get).toHaveBeenCalledWith("/api/findings?project=p1");
    expect(post).not.toHaveBeenCalled();
  });

  it("asks for every project when none is chosen", async () => {
    show(null);
    await screen.findByRole("table", { name: "Review items" });
    expect(get).toHaveBeenCalledWith("/api/review?page=1");
    expect(get).toHaveBeenCalledWith("/api/disputes?page=1");
    expect(get).toHaveBeenCalledWith("/api/findings");
  });

  it("lists the items in a real table, as text, and pages them", async () => {
    show();
    const table = await screen.findByRole("table", { name: "Review items" });
    expect(within(table).getAllByRole("row")).toHaveLength(5);
    expect(table.querySelector("b")).toBeNull();
    expect(within(table).getByText(/Use <b>mono<\/b> ids/)).toBeTruthy();
    expect(within(table).getByText("failed check")).toBeTruthy();
    expect(within(table).getAllByText("sensitive")).toHaveLength(2);
    expect(within(table).getByText("escalated to you")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await screen.findByRole("button", { name: "Open review item 99" });
    expect(get).toHaveBeenCalledWith("/api/review?project=p1&page=2");
  });

  it("opens an item's details, with what the proposal says and the reviewer's note", async () => {
    show();
    await screen.findByRole("table", { name: "Review items" });
    fireEvent.click(screen.getByRole("button", { name: "Open review item 11" }));
    const drawer = screen.getByRole("region", { name: "Review item 11" });
    expect(await within(drawer).findByText("Seen twice")).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/api/review/11");
    expect(drawer.querySelector("b")).toBeNull();
    expect(within(drawer).getByText("Proposed by an agent in session s1.")).toBeTruthy();
    expect(within(drawer).getByText(/Touches a critical decision/)).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "Close the review item" }));
    expect(screen.queryByRole("region", { name: "Review item 11" })).toBeNull();
  });

  it("offers approve and reject for an item a proposal waits on, through the confirm dialog", async () => {
    show();
    await screen.findByRole("table", { name: "Review items" });
    fireEvent.click(screen.getByRole("button", { name: "Open review item 11" }));
    const drawer = within(screen.getByRole("region", { name: "Review item 11" }));
    expect(drawer.getByRole("button", { name: "Reject proposal p377" }).className).toBe("btn-bad");
    expect(drawer.queryByRole("button", { name: /Close review item/ })).toBeNull();
    fireEvent.click(drawer.getByRole("button", { name: "Approve proposal p377" }));
    const dialog = within(screen.getByRole("dialog", { name: "Approve proposal p377?" }));
    await dialog.findByText("The change as the store words it");
    expect(get).toHaveBeenCalledWith("/api/changes/preview?action=approve&target=377");
    expect(post).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByLabelText("If it conflicts with an entry"), {
      target: { value: "keep-both" },
    });
    await waitFor(() => {
      expect(get).toHaveBeenCalledWith(
        "/api/changes/preview?action=approve&target=377&onConflict=keep-both",
      );
    });
    await waitFor(() => {
      expect(
        dialog.getByRole<HTMLButtonElement>("button", { name: "Approve proposal p377" }).disabled,
      ).toBe(false);
    });
    fireEvent.click(dialog.getByRole("button", { name: "Approve proposal p377" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(post).toHaveBeenCalledWith("/api/changes", {
      action: "approve",
      target: "377",
      args: { onConflict: "keep-both" },
      shownHash: "h1",
    });
    expect(announce).toHaveBeenCalledWith("Approved proposal p377.");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("offers only closing for an item a mark raised, with an outcome the server takes", async () => {
    show();
    await screen.findByRole("table", { name: "Review items" });
    fireEvent.click(screen.getByRole("button", { name: "Open review item 13" }));
    const drawer = within(screen.getByRole("region", { name: "Review item 13" }));
    expect(drawer.queryByRole("button", { name: /^(Approve|Reject)/ })).toBeNull();
    expect(drawer.getByRole("link", { name: "e5" }).getAttribute("href")).toBe("/vault/entry/e5");
    fireEvent.click(drawer.getByRole("button", { name: "Close review item 13" }));
    const dialog = within(screen.getByRole("dialog", { name: "Close review item 13?" }));
    const outcome = dialog.getByLabelText<HTMLSelectElement>("Close it as");
    expect(Array.from(outcome.options, (o) => o.value)).toEqual([
      "",
      "confirmed",
      "rejected",
      "restored",
      "retired",
    ]);
    fireEvent.change(outcome, { target: { value: "confirmed" } });
    await dialog.findByText("The change as the store words it");
    expect(get).toHaveBeenCalledWith(
      "/api/changes/preview?action=close&target=13&outcome=confirmed",
    );
  });

  it("says a sensitive item's words are not shown, and never prints them", async () => {
    show();
    await screen.findByRole("table", { name: "Review items" });
    fireEvent.click(screen.getByRole("button", { name: "Open review item 14" }));
    expect(
      within(screen.getByRole("region", { name: "Review item 14" })).getByText(
        /you decide without seeing them/,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open review item 15" }));
    const drawer = within(screen.getByRole("region", { name: "Review item 15" }));
    expect(drawer.getByText(/Closing asks you to show them first/)).toBeTruthy();
    expect(drawer.queryByRole("heading", { name: "Proposed text" })).toBeNull();
  });

  it("lists disputes, settles one for the entry kept, and sends a sensitive one to the terminal", async () => {
    show();
    await screen.findByRole("table", { name: "Review items" });
    fireEvent.click(screen.getByRole("tab", { name: /Disputes/ }));
    const table = await screen.findByRole("table", { name: "Disputes" });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Open dispute 3" }));
    const drawer = within(screen.getByRole("region", { name: "Dispute 3" }));
    fireEvent.click(drawer.getByRole("button", { name: "Keep e2" }));
    const dialog = within(screen.getByRole("dialog", { name: "Settle for entry e2?" }));
    await dialog.findByText("The change as the store words it");
    expect(get).toHaveBeenCalledWith("/api/changes/preview?action=settle&target=e2&loser=e1");
    expect(dialog.getByRole("button", { name: "Settle for e2, replacing e1" })).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Open dispute 4" }));
    const hidden = within(screen.getByRole("region", { name: "Dispute 4" }));
    expect(hidden.getByText(/Do this in the terminal/)).toBeTruthy();
    expect(hidden.queryByRole("button", { name: /^Keep/ })).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("lists findings and offers a check only on one not yet checked", async () => {
    show();
    await screen.findByRole("table", { name: "Review items" });
    fireEvent.click(screen.getByRole("tab", { name: /Findings/ }));
    const table = await screen.findByRole("table", { name: "Findings" });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Open finding p365" }));
    const checked = within(screen.getByRole("region", { name: "Finding p365" }));
    expect(checked.queryByRole("button", { name: /Record a check/ })).toBeNull();
    expect(checked.getByRole("link", { name: "e1" }).getAttribute("href")).toBe("/vault/entry/e1");
    fireEvent.click(screen.getByRole("button", { name: "Open finding p377" }));
    const drawer = within(screen.getByRole("region", { name: "Finding p377" }));
    expect(drawer.getByRole("button", { name: "Approve proposal p377" })).toBeTruthy();
    fireEvent.click(drawer.getByRole("button", { name: "Record a check of proposal p377" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Checked against"), { target: { value: "file" } });
    fireEvent.change(dialog.getByLabelText(/^Where/), { target: { value: "docs/a.md" } });
    await dialog.findByText("The change as the store words it");
    expect(get).toHaveBeenCalledWith(
      "/api/changes/preview?action=verify&target=377&evidenceKind=file&evidencePointer=docs%2Fa.md",
    );
  });

  it("offers no bulk action, no forget and no delete anywhere", async () => {
    show();
    await screen.findByRole("table", { name: "Review items" });
    fireEvent.click(screen.getByRole("button", { name: "Open review item 11" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /forget|delete|all\b/i })).toBeNull();
  });

  it("says so when nothing waits, and shows an alert when a list fails", async () => {
    get.mockResolvedValue({ rows: [], page: 1, pages: 1, total: 0 });
    const view = show();
    expect(await screen.findByText("Nothing waits for review.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Disputes/ }));
    expect(await screen.findByText("No open disputes.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Findings/ }));
    expect(await screen.findByText("No findings on the notice board.")).toBeTruthy();
    view.unmount();
    get.mockRejectedValue(new ApiError("internal"));
    show();
    expect((await screen.findByRole("alert")).textContent).toBe("The request failed (internal).");
  });
});
