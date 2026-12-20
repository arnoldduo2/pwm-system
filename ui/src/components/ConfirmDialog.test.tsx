import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import { ApiError } from "../api";
import {
  boundHash,
  closeChange,
  entryChange,
  proposalChange,
  settleChange,
  type ChangeSpec,
} from "../changes";
import { ShellContext } from "../shell";
import { ConfirmDialog } from "./ConfirmDialog";

vi.mock("../api", async (original) => {
  const real = await original<typeof import("../api")>();
  return { ...real, get: vi.fn(), post: vi.fn() };
});

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);
const refresh = vi.fn();
const announce = vi.fn();

const preview = (over: object = {}) => ({
  shown: "Approve proposal 12\n\nNew text: <b>Use cents</b> & *stars*",
  shownHash: "hash-1",
  warning: null,
  sensitive: false,
  ...over,
});

function Opener({ spec }: { readonly spec: ChangeSpec }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
      >
        opener
      </button>
      {open && (
        <ConfirmDialog
          spec={spec}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function show(spec: ChangeSpec) {
  const view = render(
    <ShellContext value={{ project: null, refreshKey: 0, report: vi.fn(), refresh, announce }}>
      <Opener spec={spec} />
    </ShellContext>,
  );
  const opener = screen.getByRole("button", { name: "opener" });
  opener.focus();
  fireEvent.click(opener);
  return { ...view, opener };
}

const confirmButton = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  refresh.mockReset();
  announce.mockReset();
  get.mockResolvedValue(preview());
  post.mockResolvedValue({
    outcome: "approved",
    proposalId: 12,
    entryId: "e12",
    revision: 1,
    note: "Approved as e12, revision 1.",
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("confirm dialog", () => {
  it("is a modal dialog named by its heading, with the focus on Cancel", async () => {
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    });
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value: showModal,
    });
    try {
      show(proposalChange("approve", 12));
      const dialog = screen.getByRole("dialog", { name: "Approve proposal p12?" });
      expect(dialog.tagName).toBe("DIALOG");
      expect(showModal).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
      await screen.findByText(/New text/);
    } finally {
      Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    }
  });

  it("keeps the confirm button off until the preview has loaded, then shows the server's text as text", async () => {
    let send: (value: unknown) => void = () => undefined;
    get.mockReturnValue(
      new Promise((resolve) => {
        send = resolve;
      }),
    );
    show(proposalChange("approve", 12));
    await waitFor(() => {
      expect(get).toHaveBeenCalledWith("/api/changes/preview?action=approve&target=12");
    });
    expect(screen.getByRole("status").textContent).toBe("Loading the exact text…");
    expect(confirmButton("Approve proposal p12").disabled).toBe(true);
    send(preview());
    const shown = await screen.findByText(/New text/);
    expect(shown.tagName).toBe("PRE");
    expect(shown.textContent).toBe("Approve proposal 12\n\nNew text: <b>Use cents</b> & *stars*");
    expect(shown.querySelector("b")).toBeNull();
    expect(confirmButton("Approve proposal p12").disabled).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it("posts exactly what was previewed with its hash, then closes, announces and refreshes", async () => {
    const { opener } = show(proposalChange("approve", 12));
    await screen.findByText(/New text/);
    fireEvent.click(confirmButton("Approve proposal p12"));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/api/changes", {
      action: "approve",
      target: "12",
      args: {},
      shownHash: "hash-1",
    });
    expect(announce).toHaveBeenCalledWith("Approved proposal p12.");
    expect(refresh).toHaveBeenCalledTimes(1);
    // The focus goes back in the effect's cleanup, which runs after the dialog has left.
    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
  });

  it("posts once when the confirm button is pressed twice before the page has drawn again", async () => {
    show(proposalChange("approve", 12));
    await screen.findByText(/New text/);
    const button = confirmButton("Approve proposal p12");
    // Two native clicks in one task: React has not drawn the busy state between them.
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("asks for the text again when the same dialog is given another target", async () => {
    get.mockImplementation((path) =>
      Promise.resolve(preview({ shown: `text for ${path}`, shownHash: `hash of ${path}` })),
    );
    const view = render(
      <ShellContext value={{ project: null, refreshKey: 0, report: vi.fn(), refresh, announce }}>
        <ConfirmDialog spec={proposalChange("undo", 12)} onClose={() => undefined} />
      </ShellContext>,
    );
    await screen.findByText("text for /api/changes/preview?action=undo&target=12");
    view.rerender(
      <ShellContext value={{ project: null, refreshKey: 0, report: vi.fn(), refresh, announce }}>
        <ConfirmDialog spec={proposalChange("undo", 13)} onClose={() => undefined} />
      </ShellContext>,
    );
    // The text of the other target is not shown as this one's, and cannot be confirmed.
    expect(screen.queryByText(/target=12/)).toBeNull();
    expect(confirmButton("Undo the decision on proposal p13").disabled).toBe(true);
    await screen.findByText("text for /api/changes/preview?action=undo&target=13");
    fireEvent.click(confirmButton("Undo the decision on proposal p13"));
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith("/api/changes", {
        action: "undo",
        target: "13",
        args: {},
        shownHash: "hash of /api/changes/preview?action=undo&target=13",
      });
    });
  });

  it("collects args first, previews again when one changes, and posts the previewed args", async () => {
    get.mockImplementation((path) =>
      Promise.resolve(
        preview({ shown: `shown for ${path}`, shownHash: `hash of ${path}` }) as never,
      ),
    );
    show(entryChange("mark", "e1", null));
    expect(screen.getByText("Fill in what is asked above to see the exact text.")).toBeTruthy();
    expect(confirmButton("Mark entry e1").disabled).toBe(true);
    expect(get).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Mark it as"), { target: { value: "helpful" } });
    const first = "/api/changes/preview?action=mark&target=e1&kind=helpful";
    await screen.findByText(`shown for ${first}`);
    // Harmful needs a severity and a reason before anything is asked of the server.
    fireEvent.change(screen.getByLabelText("Mark it as"), { target: { value: "harmful" } });
    expect(confirmButton("Mark entry e1").disabled).toBe(true);
    expect(screen.queryByText(`shown for ${first}`)).toBeNull();
    fireEvent.change(screen.getByLabelText("Severity (needed for harmful)"), {
      target: { value: "3" },
    });
    fireEvent.change(screen.getByLabelText("Reason (needed for harmful)"), {
      target: { value: "wrong file" },
    });
    const second =
      "/api/changes/preview?action=mark&target=e1&kind=harmful&severity=3&reason=wrong+file";
    await screen.findByText(`shown for ${second}`);
    expect(get).toHaveBeenCalledTimes(2);
    fireEvent.click(confirmButton("Mark entry e1"));
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith("/api/changes", {
        action: "mark",
        target: "e1",
        args: { kind: "harmful", severity: 3, reason: "wrong file" },
        shownHash: `hash of ${second}`,
      });
    });
  });

  it("on a mismatch shows the new text with a note and needs a fresh click", async () => {
    get
      .mockResolvedValueOnce(preview())
      .mockResolvedValueOnce(
        preview({ shown: "Approve proposal 12\n\nNew text: changed", shownHash: "hash-2" }),
      );
    post.mockRejectedValueOnce(new ApiError("shown-mismatch"));
    show(proposalChange("approve", 12));
    await screen.findByText(/Use cents/);
    fireEvent.click(confirmButton("Approve proposal p12"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "This changed since you opened it",
    );
    await screen.findByText(/New text: changed/);
    expect(screen.queryByText(/Use cents/)).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(confirmButton("Approve proposal p12"));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(post).toHaveBeenLastCalledWith("/api/changes", {
      action: "approve",
      target: "12",
      args: {},
      shownHash: "hash-2",
    });
  });

  it("shows the server's note when the change is refused, by 422 or inside a 200", async () => {
    post.mockRejectedValueOnce(new ApiError("refused", "Proposal 12 is not open."));
    show(proposalChange("approve", 12));
    await screen.findByText(/New text/);
    fireEvent.click(confirmButton("Approve proposal p12"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Refused: Proposal 12 is not open.",
    );
    expect(announce).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    post.mockResolvedValueOnce({ outcome: "refused", why: "not-open", note: "Still not open." });
    fireEvent.click(confirmButton("Approve proposal p12"));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe("Refused: Still not open.");
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("shows a close preview whole, with the status line it ends with", async () => {
    const shown = 'Close review item 4 as retired.\nReason: "old"\nStatus: open.';
    get.mockResolvedValue(preview({ shown, shownHash: "close-1" }));
    show(closeChange(4, null));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Close it as"), { target: { value: "retired" } });
    await screen.findByText(/Status: open\./);
    expect(document.querySelector("pre.confirm-shown")?.textContent).toBe(shown);
    fireEvent.click(confirmButton("Close review item 4"));
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith("/api/changes", {
        action: "close",
        target: "4",
        args: { outcome: "retired" },
        shownHash: "close-1",
      });
    });
  });

  it("on a stale close preview (409) shows the item's new status and needs a fresh click", async () => {
    get
      .mockResolvedValueOnce(
        preview({ shown: "Close review item 4 as retired.\nStatus: open.", shownHash: "close-1" }),
      )
      .mockResolvedValueOnce(
        preview({
          shown: "Close review item 4 as retired.\nStatus: escalated.",
          shownHash: "close-2",
        }),
      );
    post.mockRejectedValueOnce(new ApiError("shown-mismatch"));
    show(closeChange(4, null));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Close it as"), { target: { value: "retired" } });
    await screen.findByText(/Status: open\./);
    fireEvent.click(confirmButton("Close review item 4"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "This changed since you opened it",
    );
    await screen.findByText(/Status: escalated\./);
    expect(screen.queryByText(/Status: open\./)).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(confirmButton("Close review item 4"));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(post).toHaveBeenLastCalledWith("/api/changes", {
      action: "close",
      target: "4",
      args: { outcome: "retired" },
      shownHash: "close-2",
    });
  });

  it("shows the server's note as a refusal when the item to close is already closed (422)", async () => {
    get.mockResolvedValue(
      preview({ shown: "Close review item 4 as retired.\nStatus: closed.", shownHash: "close-3" }),
    );
    post.mockRejectedValueOnce(new ApiError("refused", "Review item 4 is already closed."));
    show(closeChange(4, null));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Close it as"), { target: { value: "retired" } });
    await screen.findByText(/Status: closed\./);
    fireEvent.click(confirmButton("Close review item 4"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Refused: Review item 4 is already closed.",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText(/Status: closed\./)).toBeTruthy();
    expect(announce).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("shows a failed preview as an alert and never enables the confirm button", async () => {
    get.mockRejectedValue(new ApiError("not-found"));
    show(proposalChange("undo", 12));
    expect((await screen.findByRole("alert")).textContent).toBe("This item is not in the store.");
    expect(confirmButton("Undo the decision on proposal p12").disabled).toBe(true);
  });

  it("shows the server's warning once, inside its text, and says in words when the action takes something out of use", async () => {
    const shown = "Archive e1. It leaves use.\n\nNew text\n\nWarning: 3 entries link to this one.";
    get.mockResolvedValue(preview({ shown, warning: "3 entries link to this one." }));
    show(entryChange("archive", "e1", null));
    await screen.findByText(/New text/);
    // The warning is part of `shown`: it is read there, and not drawn a second time.
    expect(document.querySelector("pre.confirm-shown")?.textContent).toBe(shown);
    expect(screen.getAllByText(/3 entries link to this one\./)).toHaveLength(1);
    expect(screen.getByText(/This takes something out of use/)).toBeTruthy();
    expect(confirmButton("Archive entry e1").className).toContain("tone-bad");
  });

  it("says a sensitive proposal is decided blind, and sends the server's hash", async () => {
    get.mockResolvedValue(
      preview({ shown: "Approve proposal 12\n\nNew text: sensitive entry", sensitive: true }),
    );
    show(proposalChange("approve", 12));
    await screen.findByText(/New text: sensitive entry/);
    expect(screen.getByText(/you decide without seeing them/)).toBeTruthy();
    fireEvent.click(confirmButton("Approve proposal p12"));
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith("/api/changes", {
        action: "approve",
        target: "12",
        args: {},
        shownHash: "hash-1",
      });
    });
  });

  it("binds a sensitive entry's change to the text the page revealed", async () => {
    const shown = "Archive e1.\n\nsensitive entry";
    get.mockResolvedValue(preview({ shown, shownHash: "", sensitive: true }));
    show(entryChange("archive", "e1", "reveal-hash"));
    await screen.findByText(/Archive e1\./);
    expect(screen.queryByRole("button", { name: "Show text" })).toBeNull();
    fireEvent.click(confirmButton("Archive entry e1"));
    const want = await boundHash(shown, "reveal-hash");
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith("/api/changes", {
        action: "archive",
        target: "e1",
        args: {},
        shownHash: want,
      });
    });
    expect(want).toMatch(/^[0-9a-f]{64}$/);
  });

  it("asks for the text to be shown first when a sensitive entry was not revealed", async () => {
    const shown = "Close review item 4 as retired.\n\nsensitive entry";
    get.mockResolvedValue(preview({ shown, shownHash: "", sensitive: true }));
    post.mockImplementation((path) =>
      Promise.resolve(
        (path === "/api/entries/e9/reveal"
          ? { text: "the secret words", shownHash: "rh-9", triggers: [] }
          : { closed: 4, outcome: "retired" }) as never,
      ),
    );
    show(closeChange(4, "e9"));
    fireEvent.change(screen.getByLabelText("Close it as"), { target: { value: "retired" } });
    await screen.findByText(/Close review item 4 as retired/);
    expect(confirmButton("Close review item 4").disabled).toBe(true);
    expect(screen.queryByText("the secret words")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show text" }));
    expect((await screen.findByText("the secret words")).tagName).toBe("PRE");
    expect(post).toHaveBeenCalledWith("/api/entries/e9/reveal");
    expect(confirmButton("Close review item 4").disabled).toBe(false);
    fireEvent.click(confirmButton("Close review item 4"));
    const want = await boundHash(shown, "rh-9");
    await waitFor(() => {
      expect(post).toHaveBeenLastCalledWith("/api/changes", {
        action: "close",
        target: "4",
        args: { outcome: "retired" },
        shownHash: want,
      });
    });
  });

  it("offers no confirm button for a dispute or settle that involves a sensitive entry", async () => {
    get.mockResolvedValue(preview({ shown: "Settle for e1", shownHash: "", sensitive: true }));
    show(settleChange("e1", "e2"));
    await screen.findByText("Settle for e1");
    expect(screen.getByText(/Do this in the terminal/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Settle for e1/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show text" })).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("closes on Cancel and on Escape without posting, and keeps nothing in storage", async () => {
    const stored = vi.spyOn(Storage.prototype, "setItem");
    const { opener } = show(proposalChange("reject", 12));
    await screen.findByText(/New text/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
    fireEvent.click(opener);
    await screen.findByText(/New text/);
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(post).not.toHaveBeenCalled();
    expect(stored).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
  });
});
