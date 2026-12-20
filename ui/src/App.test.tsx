import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    for (const name of ["Vault", "Sessions", "Documents", "Review queue", "Graph", "System"]) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toMatch(/^\//);
    }
    expect(screen.getByRole("link", { name: "Skip to main content" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    expect(await screen.findByRole("option", { name: "Diary (private)" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Vault" })).toBeTruthy();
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
