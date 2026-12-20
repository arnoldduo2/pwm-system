import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import { makePage } from "../test-helpers";
import { EntryPage } from "./EntryPage";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn(), post: vi.fn() };
});

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

beforeEach(() => {
  get.mockReset();
  post.mockReset();
});
afterEach(cleanup);

/** Holds the revealed text the way the page that owns an EntryPage does. */
function Holder({ id, onRevealed }: { readonly id: string; readonly onRevealed?: () => void }) {
  const [revealed, setRevealed] = useState<string | null>(null);
  const [triggers, setTriggers] = useState<readonly string[] | null>(null);
  return (
    <MemoryRouter>
      <EntryPage
        id={id}
        revealed={revealed}
        revealedTriggers={triggers}
        onRevealed={(text, hash, found) => {
          setRevealed(text);
          setTriggers(found);
          onRevealed?.();
          expect(hash).toBe("hash-1");
        }}
        actions={<button type="button">Slot button</button>}
      />
    </MemoryRouter>
  );
}

const field = (term: string): string => {
  const dt = screen.getAllByText(term).find((el) => el.tagName === "DT");
  return dt?.nextElementSibling?.textContent ?? "";
};

describe("EntryPage", () => {
  it("an entry page shows text, type, scope, state, confidence, triggers, source, revisions and the three backlink lists", async () => {
    get.mockResolvedValue(makePage());
    render(<Holder id="e1" />);
    await screen.findByText("Use SQLite for the store");
    expect(get).toHaveBeenCalledWith("/api/entries/e1");
    expect(field("Type")).toBe("decision");
    expect(field("Scope")).toBe("project");
    expect(field("State")).toBe("active");
    expect(field("Confidence")).toBe("4");
    expect(field("Source")).toContain("claude-code");
    expect(field("Source")).toContain("s1");
    const triggers = screen.getByRole("list", { name: "Triggers" });
    expect(
      within(triggers)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["store choice", "sqlite"]);
    const history = screen.getByRole("list", { name: "History" });
    expect(within(history).getAllByRole("listitem")).toHaveLength(2);
    expect(history.textContent).toContain("clarified");
    const from = screen.getByRole("list", { name: "Linked from (2)" });
    expect(within(from).getByRole("link", { name: "Wave 3 record" }).getAttribute("href")).toBe(
      "/records/r1",
    );
    const to = screen.getByRole("list", { name: "Links to (1)" });
    expect(within(to).getByRole("link", { name: "Old decision" })).toBeTruthy();
    const evidence = screen.getByRole("list", { name: "Evidence (2)" });
    expect(evidence.textContent).toContain("docs/plan.md");
    expect(within(evidence).getByRole("link", { name: "Older fact" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Slot button" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show text" })).toBeNull();
  });

  it("a sensitive entry shows the placeholder and a Show text button; clicking it shows the text", async () => {
    get.mockResolvedValue(
      makePage({
        sensitive: true,
        text: null,
        triggers: [],
        decision: null,
        evidence: [{ kind: "file", pointer: null }],
      }),
    );
    post.mockResolvedValue({ text: "the real words", triggers: ["t-one"], shownHash: "hash-1" });
    const seen = vi.fn();
    render(<Holder id="e1" onRevealed={seen} />);
    expect(await screen.findByText("sensitive entry")).toBeTruthy();
    expect(screen.queryByText("the real words")).toBeNull();
    expect(screen.getByText("Hidden until shown.")).toBeTruthy();
    expect(screen.queryByText("None.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show text" }));
    expect(await screen.findByText("the real words")).toBeTruthy();
    expect(screen.getByText("t-one")).toBeTruthy();
    expect(screen.queryByText("Hidden until shown.")).toBeNull();
    expect(post).toHaveBeenCalledWith("/api/entries/e1/reveal");
    expect(seen).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Show text" })).toBeNull();
  });

  it("says hidden for the evidence of an entry that was once sensitive, with no empty link", async () => {
    // Such an entry is ordinary now, and the server sends its pointers empty and its notes blank.
    get.mockResolvedValue(
      makePage({
        type: "skill",
        evidence: [
          { kind: "file", pointer: "" },
          { kind: "entry", pointer: "" },
          { kind: "tool", pointer: null },
        ],
        skill: { uses: 3, recentNotes: [], ownerNote: "", origin: "" },
      }),
    );
    render(<Holder id="e1" />);
    const evidence = await screen.findByRole("list", { name: "Evidence (3)" });
    expect(
      within(evidence)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["file hidden", "entry hidden", "tool hidden"]);
    expect(within(evidence).queryByRole("link")).toBeNull();
    expect(screen.getByText("Use SQLite for the store")).toBeTruthy();
    expect(screen.getByText("Skill record")).toBeTruthy();
  });

  it("shows an alert when the reveal fails", async () => {
    get.mockResolvedValue(makePage({ sensitive: true, text: null }));
    post.mockRejectedValue(new api.ApiError("not-found"));
    render(<Holder id="e1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Show text" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("not in the store");
    expect(screen.getByRole("button", { name: "Show text" })).toBeTruthy();
  });

  it("entry text '<img src=x onerror=alert(1)>' is rendered as text", async () => {
    const hostile = "<img src=x onerror=alert(1)>";
    get.mockResolvedValue(makePage({ text: hostile, triggers: [hostile] }));
    const { container } = render(<Holder id="e1" />);
    await screen.findAllByText(hostile);
    expect(container.querySelector("img")).toBeNull();
  });

  it("shows loading, then an alert for a failed load", async () => {
    get.mockRejectedValue(new api.ApiError("not-found"));
    render(<Holder id="gone" />);
    expect(screen.getByRole("status").textContent).toContain("Loading");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("not in the store");
  });

  it("loads again when the id changes", async () => {
    get.mockImplementation((path) =>
      Promise.resolve(
        makePage({ id: path.endsWith("e2") ? "e2" : "e1", text: `text of ${path}` }) as never,
      ),
    );
    const view = render(<Holder id="e1" />);
    await screen.findByText("text of /api/entries/e1");
    view.rerender(<Holder id="e2" />);
    await waitFor(() => {
      expect(screen.getByText("text of /api/entries/e2")).toBeTruthy();
    });
  });
});
