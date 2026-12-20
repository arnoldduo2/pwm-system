import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import { ShellContext } from "../shell";
import { makePage } from "../test-helpers";
import { EntryActions } from "./EntryActions";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn(), post: vi.fn() };
});

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

function show(page = makePage(), revealHash: string | null = null) {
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
        <EntryActions page={page} revealHash={revealHash} />
      </ShellContext>
    </MemoryRouter>,
  );
}

const names = () => screen.getAllByRole("button").map((b) => b.textContent);

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  get.mockResolvedValue({ shown: "Confirm e1", shownHash: "h", warning: null, sensitive: false });
});
afterEach(cleanup);

describe("entry actions", () => {
  it("offers the changes the server takes for an entry in use, and never forget or delete", () => {
    show();
    expect(names()).toEqual(["Confirm", "Contradict", "Mark", "Dispute", "Archive"]);
    expect(screen.getByRole("button", { name: "Archive entry e1" }).className).toBe("btn-bad");
    expect(screen.queryByRole("button", { name: /forget|delete/i })).toBeNull();
    expect(screen.getByRole("link", { name: "Show in graph" }).getAttribute("href")).toBe(
      "/graph/entry%3Ae1",
    );
  });

  it("offers only reinstate for an entry that is out of use", () => {
    show(makePage({ state: "archived" }));
    expect(names()).toEqual(["Reinstate"]);
    cleanup();
    show(makePage({ state: "superseded" }));
    expect(names()).toEqual(["Reinstate"]);
    cleanup();
    show(makePage({ state: "disputed" }));
    expect(names()).toEqual(["Confirm", "Contradict", "Mark", "Dispute", "Archive"]);
  });

  it("keeps a sensitive entry's buttons off until its text has been shown", () => {
    show(makePage({ sensitive: true }));
    for (const button of screen.getAllByRole<HTMLButtonElement>("button")) {
      expect(button.disabled).toBe(true);
    }
    expect(screen.getByText("Show the text first to change it.")).toBeTruthy();
    cleanup();
    show(makePage({ sensitive: true }), "reveal-hash");
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Confirm entry e1" }).disabled,
    ).toBe(false);
    expect(screen.queryByText("Show the text first to change it.")).toBeNull();
  });

  it("opens the confirm dialog for the chosen change and posts nothing by itself", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Confirm entry e1" }));
    expect(screen.getByRole("dialog", { name: "Confirm entry e1?" })).toBeTruthy();
    expect(await screen.findByText("Confirm e1")).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/api/changes/preview?action=confirm&target=e1");
    expect(post).not.toHaveBeenCalled();
  });
});
