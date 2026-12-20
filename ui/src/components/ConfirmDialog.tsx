import { useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../api";
import {
  applyChange,
  argsOf,
  boundHash,
  previewChange,
  refusalNote,
  revealEntry,
  type ChangeArgs,
  type ChangeSpec,
  type Preview,
  type Values,
} from "../changes";
import { describeError } from "../errors";
import { useShell } from "../shell";
import { LockIcon, WarnIcon } from "./icons";

/** How long typing rests before the server is asked for the new confirm text. */
const SETTLE_MS = 250;

interface Shown {
  /** The args this text was made for: exactly these are posted. */
  readonly key: string;
  readonly args: ChangeArgs;
  readonly preview: Preview;
}

type Failure = { readonly kind: "error" | "refused"; readonly text: string };

/**
 * The one way an owner change is made. It asks the server for the exact text of the change,
 * shows that text as it came, and posts the same action, target and args with the text's hash.
 * Nothing is changed before the reply, and nothing is remembered after the dialog closes.
 */
export function ConfirmDialog({
  spec,
  onClose,
}: {
  readonly spec: ChangeSpec;
  readonly onClose: () => void;
}) {
  const { report, refresh, announce } = useShell();
  const headingId = useId();
  const baseId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [values, setValues] = useState<Values>({});
  const [shown, setShown] = useState<Shown | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  // The hash and text of a reveal made in this dialog. Memory only, gone when it closes.
  const [revealed, setRevealed] = useState<{ text: string; hash: string } | null>(null);
  // After a mismatch the page's own reveal may be of an older text: it is not used again.
  const [stale, setStale] = useState(false);
  const [round, setRound] = useState(0);
  const first = useRef(true);
  const busyNow = useRef(false);

  const args = argsOf(spec, values);
  // What the text on screen was made for: the action and its target as well as the args.
  const key = args === null ? null : JSON.stringify([spec.action, spec.target, args]);

  // Open as a modal: the browser traps focus and Escape cancels. Focus starts on Cancel and
  // goes back to whatever opened the dialog.
  useEffect(() => {
    const opener = document.activeElement;
    const el = dialog.current;
    if (el !== null) {
      if (typeof el.showModal === "function") el.showModal();
      else el.setAttribute("open", "");
    }
    cancel.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  // The preview: asked for once the needed args are filled, and again when any of them changes.
  useEffect(() => {
    if (key === null) return;
    let live = true;
    const [action, target, wanted] = JSON.parse(key) as [
      ChangeSpec["action"],
      ChangeSpec["target"],
      ChangeArgs,
    ];
    const timer = setTimeout(
      () => {
        previewChange({ action, target, args: wanted }).then(
          (preview) => {
            if (live) setShown({ key, args: wanted, preview });
          },
          (error: unknown) => {
            if (!live) return;
            report(error);
            setShown(null);
            setFailure({ kind: "error", text: describeError(error) });
          },
        );
      },
      first.current ? 0 : SETTLE_MS,
    );
    first.current = false;
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, round, report]);

  const current = shown !== null && shown.key === key ? shown : null;
  const preview = current?.preview ?? null;
  // A sensitive entry: the server gives no hash, and one must be bound to the revealed text.
  const needsReveal = preview !== null && preview.sensitive && preview.shownHash === "";
  const pair = spec.action === "dispute" || spec.action === "settle";
  const terminalOnly = needsReveal && (pair || spec.entry === null);
  const revealHash = !needsReveal
    ? null
    : (revealed?.hash ?? (stale ? null : (spec.entry?.revealHash ?? null)));
  const ready =
    preview !== null && !busy && (!needsReveal || (!terminalOnly && revealHash !== null));

  const set = (name: string, value: string | boolean): void => {
    setValues((now) => ({ ...now, [name]: value }));
    setFailure(null);
  };

  const close = (): void => {
    if (busyNow.current) return;
    onClose();
  };

  const reveal = (): void => {
    if (spec.entry === null) return;
    setBusy(true);
    setFailure(null);
    revealEntry(spec.entry.id).then(
      (reply) => {
        setBusy(false);
        setRevealed({ text: reply.text, hash: reply.shownHash });
      },
      (error: unknown) => {
        report(error);
        setBusy(false);
        setFailure({ kind: "error", text: describeError(error) });
      },
    );
  };

  const confirm = (): void => {
    // The ref is set at once, the `busy` state only at the next render: a second press in
    // between must not post the change twice.
    if (busyNow.current || current === null || !ready) return;
    const change = { action: spec.action, target: spec.target, args: current.args };
    busyNow.current = true;
    setBusy(true);
    setFailure(null);
    const hash =
      needsReveal && revealHash !== null
        ? boundHash(current.preview.shown, revealHash)
        : Promise.resolve(current.preview.shownHash);
    hash
      .then((shownHash) => applyChange(change, shownHash))
      .then(
        (result) => {
          busyNow.current = false;
          setBusy(false);
          const note = refusalNote(result);
          if (note !== null) {
            setFailure({ kind: "refused", text: note });
            return;
          }
          announce(spec.done);
          refresh();
          onClose();
        },
        (error: unknown) => {
          busyNow.current = false;
          setBusy(false);
          if (error instanceof ApiError && error.code === "shown-mismatch") {
            // What was shown is no longer what the store holds: show the new text, and ask again.
            setChanged(true);
            setShown(null);
            setRevealed(null);
            setStale(true);
            setRound((n) => n + 1);
            return;
          }
          report(error);
          setFailure({ kind: "error", text: describeError(error) });
        },
      );
  };

  return (
    <dialog
      ref={dialog}
      className="confirm"
      aria-labelledby={headingId}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h2 id={headingId}>{spec.title}</h2>
      <p className="muted">
        You are about to make this change as the owner. Check the exact text below.
      </p>

      {spec.fields.length > 0 && (
        <div className="confirm-fields">
          {spec.fields.map((field) => {
            const id = `${baseId}-${field.name}`;
            const value = values[field.name];
            if (field.type === "checkbox") {
              return (
                <label key={field.name} htmlFor={id} className="confirm-check">
                  <input
                    id={id}
                    type="checkbox"
                    checked={value === true}
                    disabled={busy}
                    onChange={(e) => {
                      set(field.name, e.target.checked);
                    }}
                  />
                  {field.label}
                </label>
              );
            }
            return (
              <div key={field.name} className="confirm-field">
                <label htmlFor={id}>{field.label}</label>
                {field.type === "select" ? (
                  <select
                    id={id}
                    value={typeof value === "string" ? value : ""}
                    disabled={busy}
                    onChange={(e) => {
                      set(field.name, e.target.value);
                    }}
                  >
                    {field.options.map(([option, label]) => (
                      <option key={option} value={option}>
                        {label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={id}
                    type="text"
                    maxLength={field.maxLength}
                    value={typeof value === "string" ? value : ""}
                    disabled={busy}
                    onChange={(e) => {
                      set(field.name, e.target.value);
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      <h3 id={`${baseId}-shown`}>The change, in the store’s words</h3>
      {key === null ? (
        <p className="confirm-wait">Fill in what is asked above to see the exact text.</p>
      ) : preview === null ? (
        failure === null && (
          <p role="status" className="confirm-wait">
            Loading the exact text…
          </p>
        )
      ) : (
        // The server's text, as it came: plain text in a pre, never markup. A link warning and
        // the status line are part of it, so neither is drawn again or cut.
        <pre
          className="confirm-shown"
          role="group"
          tabIndex={0}
          aria-labelledby={`${baseId}-shown`}
        >
          {preview.shown}
        </pre>
      )}

      {changed && (
        <p role="alert" className="confirm-note tone-wait">
          <WarnIcon /> This changed since you opened it. Read the new text, then confirm again.
        </p>
      )}
      {preview !== null && preview.sensitive && !needsReveal && (
        <p className="confirm-note">
          <LockIcon /> This proposal holds a sensitive entry’s words. They are not shown here: you
          decide without seeing them, as at the terminal.
        </p>
      )}
      {terminalOnly && (
        <p className="confirm-note">
          <LockIcon /> A sensitive entry is involved, and its text cannot be shown for this change
          here. Do this in the terminal.
        </p>
      )}
      {needsReveal && !terminalOnly && revealHash === null && (
        <div className="confirm-note">
          <p>
            <LockIcon /> This entry is sensitive. Show its text before you confirm: the change is
            tied to the text you were shown.
          </p>
          <button type="button" disabled={busy} onClick={reveal}>
            Show text
          </button>
        </div>
      )}
      {needsReveal && revealed !== null && (
        <>
          <h3 id={`${baseId}-revealed`}>The entry’s text</h3>
          <pre
            className="confirm-shown"
            role="group"
            tabIndex={0}
            aria-labelledby={`${baseId}-revealed`}
          >
            {revealed.text}
          </pre>
        </>
      )}
      {failure !== null && (
        <p role="alert" className="confirm-note tone-bad">
          {failure.kind === "refused" && <strong>Refused: </strong>}
          {failure.text}
        </p>
      )}

      <p className="muted confirm-audit">
        Recorded in the audit log as owner-ui.
        {spec.destructive && " This takes something out of use."}
      </p>
      <div className="confirm-actions">
        <button ref={cancel} type="button" onClick={close}>
          Cancel
        </button>
        {!terminalOnly && (
          <button
            type="button"
            className={spec.destructive ? "btn-confirm tone-bad" : "btn-confirm"}
            disabled={!ready}
            onClick={confirm}
          >
            {busy && preview !== null && ready ? "Working…" : spec.confirmLabel}
          </button>
        )}
      </div>
    </dialog>
  );
}
