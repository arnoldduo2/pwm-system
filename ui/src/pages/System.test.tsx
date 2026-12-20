import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SystemReply } from "../../../src/ui/types";
import * as api from "../api";
import { ApiError } from "../api";
import { ShellContext } from "../shell";
import { System } from "./System";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn() };
});

const get = vi.mocked(api.get);

const REPLY: SystemReply = {
  hosts: [
    {
      id: "claude-code",
      label: "Claude Code",
      seen: true,
      lastSeenAt: "2026-12-20T09:00:00.000Z",
      sessions7d: 12,
    },
    {
      id: "codex",
      label: "Codex",
      seen: true,
      lastSeenAt: "2026-12-01T09:00:00.000Z",
      sessions7d: 0,
    },
    { id: "opencode", label: "OpenCode", seen: false, lastSeenAt: null, sessions7d: 0 },
    { id: "antigravity", label: "Antigravity", seen: false, lastSeenAt: null, sessions7d: 0 },
    { id: "mcp", label: "MCP", seen: true, lastSeenAt: "2026-12-19T09:00:00.000Z", sessions7d: 3 },
  ],
  store: {
    entriesByState: { active: 31, archived: 4, superseded: 6, disputed: 2 },
    documents: 17,
    sessionRecords: 23,
    openReviewItems: 5,
    openProposals: 8,
    traces7d: 99,
  },
  out: { openHandoffs: 1, findingsMax: 7 },
  windowDays: 7,
};

function show() {
  return render(
    <MemoryRouter>
      <ShellContext
        value={{
          project: null,
          refreshKey: 0,
          report: vi.fn(),
          refresh: vi.fn(),
          announce: vi.fn(),
        }}
      >
        <System />
      </ShellContext>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue(REPLY);
});
afterEach(cleanup);

describe("system page", () => {
  it("asks /api/system and draws the flow as one named image", async () => {
    show();
    const flow = await screen.findByRole("img");
    expect(get).toHaveBeenCalledWith("/api/system");
    const name = flow.getAttribute("aria-label") ?? "";
    expect(name).toContain("Claude Code seen, 12 sessions in 7 days");
    expect(name).toContain("OpenCode not seen here");
    expect(name).toContain("31 in force");
    expect(name).toContain("up to 7 findings");
    expect(name).toContain("1 open hand-offs");
    expect(screen.getByRole("heading", { level: 1, name: "System" })).toBeTruthy();
  });

  it("repeats every host fact in a real table, saying seen or not seen and never installed", async () => {
    const { container } = show();
    const table = await screen.findByRole("table", { name: "Hosts" });
    const row = (name: string) =>
      within(table).getByRole("rowheader", { name }).closest("tr") as HTMLElement;
    expect(within(row("Claude Code")).getByText("seen")).toBeTruthy();
    expect(within(row("Claude Code")).getByText("2026-12-20")).toBeTruthy();
    expect(within(row("Claude Code")).getByText("12")).toBeTruthy();
    expect(within(row("OpenCode")).getByText("not seen here")).toBeTruthy();
    expect(within(row("OpenCode")).getByText("never")).toBeTruthy();
    expect(container.textContent).not.toMatch(/installed/i);
  });

  it("lists the store counts with links to the matching pages", async () => {
    show();
    const table = await screen.findByRole("table", { name: "Store" });
    const cell = (name: string) =>
      (within(table).getByRole("rowheader", { name }).closest("tr") as HTMLElement).lastElementChild
        ?.textContent;
    expect(cell("Entries, in force")).toBe("31");
    expect(cell("Entries, disputed")).toBe("2");
    expect(cell("Entries, superseded")).toBe("6");
    expect(cell("Entries, archived")).toBe("4");
    expect(cell("Documents")).toBe("17");
    expect(cell("Session records")).toBe("23");
    expect(cell("Review items, open")).toBe("5");
    expect(cell("Proposals, open")).toBe("8");
    expect(cell("Task traces, last 7 days")).toBe("99");
    expect(
      within(table).getByRole("link", { name: "Review items, open" }).getAttribute("href"),
    ).toBe("/review");
    expect(within(table).getByRole("link", { name: "Documents" }).getAttribute("href")).toBe(
      "/documents",
    );
  });

  it("sends each count that has one to the matching tab of its page", async () => {
    function Where() {
      const location = useLocation();
      const state: unknown = location.state;
      return <p data-testid="where">{`${location.pathname} ${JSON.stringify(state)}`}</p>;
    }
    const at = async (link: string) => {
      const view = render(
        <MemoryRouter initialEntries={["/system"]}>
          <Routes>
            <Route path="/system" element={<System />} />
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>,
      );
      fireEvent.click(await screen.findByRole("link", { name: link }));
      const where = screen.getByTestId("where").textContent;
      view.unmount();
      return where;
    };
    expect(await at("Review items, open")).toBe('/review {"tab":"items"}');
    expect(await at("Proposals, open")).toBe('/proposals {"tab":"pending"}');
    expect(await at("Notice board findings")).toBe('/review {"tab":"findings"}');
  });

  it("words the findings count as a ceiling", async () => {
    show();
    const table = await screen.findByRole("table", { name: "Out" });
    expect(within(table).getByText("up to 7")).toBeTruthy();
    expect(
      (
        within(table)
          .getByRole("rowheader", { name: "Hand-offs, open" })
          .closest("tr") as HTMLElement
      ).lastElementChild?.textContent,
    ).toBe("1");
  });

  it("marks a host never seen in the picture", async () => {
    const { container } = show();
    await screen.findByRole("img");
    expect(container.querySelectorAll(".flow-host.is-unseen").length).toBe(2);
  });

  it("shows loading, then an alert when the call fails", async () => {
    get.mockRejectedValue(new ApiError("internal"));
    show();
    expect(screen.getByRole("status").textContent).toBe("Loading the system flow…");
    expect((await screen.findByRole("alert")).textContent).toBe("The request failed (internal).");
    expect(screen.queryByRole("img")).toBeNull();
  });
});
