import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import type { Ref } from "../../../src/ui/types";
import { RefLink } from "./RefLink";

afterEach(cleanup);

const show = (ref: Ref) =>
  render(
    <MemoryRouter>
      <RefLink ref={ref} />
    </MemoryRouter>,
  );

describe("RefLink", () => {
  it("a missing Ref renders 'no longer in the store' and is not a link", () => {
    show({ id: "e1", kind: "entry", label: "Gone", missing: true });
    expect(screen.getByText("no longer in the store")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("links an entry to its encoded page", () => {
    show({ id: "a/b c", kind: "entry", label: "Odd id" });
    expect(screen.getByRole("link", { name: "Odd id" }).getAttribute("href")).toBe(
      "/vault/entry/a%2Fb%20c",
    );
  });

  it("links sessions, records and documents to their pages", () => {
    const kinds = [
      ["session", "/sessions/x1"],
      ["record", "/records/x1"],
      ["document", "/documents/x1"],
    ] as const;
    for (const [kind, href] of kinds) {
      const { unmount } = show({ id: "x1", kind, label: `a ${kind}` });
      expect(screen.getByRole("link", { name: `a ${kind}` }).getAttribute("href")).toBe(href);
      unmount();
    }
  });

  it("shows proposals as plain text", () => {
    show({ id: "7", kind: "proposal", label: "proposal p7" });
    expect(screen.getByText("proposal p7")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("labels a private Ref", () => {
    show({ id: "e2", kind: "entry", label: "Secretish", private: true });
    expect(screen.getByRole("link", { name: "Secretish" })).toBeTruthy();
    expect(screen.getByText("private")).toBeTruthy();
  });
});
