import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordPage } from "../../../src/ui/types";
import * as api from "../api";
import { ApiError } from "../api";
import { ShellContext } from "../shell";
import { makeRecordRow } from "../test-helpers";
import { Records } from "./Records";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn() };
});

const get = vi.mocked(api.get);

const PAGE: RecordPage = {
  record: makeRecordRow({ id: "r1", title: "Wave 3 wrap-up", sessionId: "s1" }),
  body: {
    achieved: ["Built the vault page", "Fixed search order"],
    decisions: [
      { decision: "Use a tree", why: "owner asked" },
      { decision: "No sort on search", why: "" },
    ],
    questions: [{ question: "Which host?", answer: "claude-code" }],
    choices: [{ question: "Layout?", options: ["grid", "stack"], chosen: "grid" }],
    openItems: ["Wire the graph"],
    entries: [
      { id: "e1", kind: "entry", label: "sensitive entry" },
      { id: "e2", kind: "entry", label: "gone", missing: true },
    ],
    documents: [{ id: "d1", kind: "document", label: "Plan" }],
  },
};

beforeEach(() => {
  get.mockReset();
  get.mockImplementation((path) =>
    path === "/api/records/r1"
      ? Promise.resolve(PAGE as never)
      : Promise.reject(new ApiError("not-found")),
  );
});
afterEach(cleanup);

function show(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ShellContext
        value={{
          project: null,
          refreshKey: 0,
          report: vi.fn(),
          refresh: vi.fn(),
          announce: vi.fn(),
        }}
      >
        <Routes>
          <Route path="/records/:id" element={<Records />} />
        </Routes>
      </ShellContext>
    </MemoryRouter>,
  );
}

describe("Records page", () => {
  it("shows achieved, decisions with their why, questions, choices and open items", async () => {
    show("/records/r1");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    await screen.findByRole("heading", { level: 2, name: "Wave 3 wrap-up" });
    const achieved = within(screen.getByRole("list", { name: "Achieved" }));
    expect(achieved.getAllByRole("listitem")).toHaveLength(2);
    const decisions = within(screen.getByRole("list", { name: "Decisions" })).getAllByRole(
      "listitem",
    );
    expect(decisions[0]?.textContent).toContain("Use a tree");
    expect(decisions[0]?.textContent).toContain("owner asked");
    expect(decisions[1]?.textContent).toBe("No sort on search");
    expect(screen.getByText("Which host?")).toBeTruthy();
    expect(screen.getByText(/grid, stack/)).toBeTruthy();
    expect(
      within(screen.getByRole("list", { name: "Open items" })).getByText("Wire the graph"),
    ).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/api/records/r1");
  });

  it("links entries and documents through RefLink, and marks a missing entry", async () => {
    show("/records/r1");
    await screen.findByRole("heading", { level: 2, name: "Wave 3 wrap-up" });
    const entries = within(screen.getByRole("list", { name: "Entries" }));
    expect(entries.getByRole("link", { name: "sensitive entry" }).getAttribute("href")).toBe(
      "/vault/entry/e1",
    );
    expect(entries.getByText("no longer in the store")).toBeTruthy();
    const docs = within(screen.getByRole("list", { name: "Documents" }));
    expect(docs.getByRole("link", { name: "Plan" }).getAttribute("href")).toBe("/documents/d1");
    expect(screen.getByRole("link", { name: /session s1/ }).getAttribute("href")).toBe(
      "/sessions/s1",
    );
  });

  it("shows a not-found notice for an unknown record", async () => {
    show("/records/nope");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("This item is not in the store.");
  });
});
