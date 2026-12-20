import { useState } from "react";
import { Link } from "react-router";
import type { EntryChangeAction, EntryPage } from "../../../src/ui/types";
import { entryChange, type ChangeSpec, type EntryAction } from "../changes";
import { centreHref } from "../graph/model";
import { ConfirmDialog } from "./ConfirmDialog";

const LABELS: Readonly<Record<EntryAction, string>> = {
  confirm: "Confirm",
  contradict: "Contradict",
  mark: "Mark",
  dispute: "Dispute",
  archive: "Archive",
  reinstate: "Reinstate",
};

/** The order the buttons stand in. Which of them are shown is the server's `allowed` list. */
const ORDER: readonly EntryAction[] = [
  "confirm",
  "contradict",
  "mark",
  "dispute",
  "archive",
  "reinstate",
];

/**
 * One button per change the server says it would not certainly refuse for this entry. Nothing is
 * decided here from the entry's state, and the preview stays the authority on each change.
 */
export function EntryChangeButtons({
  entryId,
  allowed,
  disabled = false,
  onChoose,
}: {
  readonly entryId: string;
  readonly allowed: readonly EntryChangeAction[];
  readonly disabled?: boolean;
  readonly onChoose: (action: EntryAction) => void;
}) {
  return (
    <>
      {ORDER.filter((action) => allowed.includes(action)).map((action) => (
        <button
          key={action}
          type="button"
          className={action === "archive" || action === "contradict" ? "btn-bad" : undefined}
          disabled={disabled}
          aria-label={`${LABELS[action]} entry ${entryId}`}
          onClick={() => {
            onChoose(action);
          }}
        >
          {LABELS[action]}
        </button>
      ))}
    </>
  );
}

/**
 * The owner's changes to one entry. Each opens the confirm dialog; nothing is changed here.
 * A sensitive entry's text must be shown first: the change is tied to the text that was shown.
 */
export function EntryActions({
  page,
  revealHash,
}: {
  readonly page: EntryPage;
  /** The hash that came with the revealed text; null until the owner has revealed it. */
  readonly revealHash: string | null;
}) {
  const [spec, setSpec] = useState<ChangeSpec | null>(null);
  const locked = page.sensitive && revealHash === null;
  return (
    <>
      <EntryChangeButtons
        entryId={page.id}
        allowed={page.allowed}
        disabled={locked}
        onChoose={(action) => {
          setSpec(entryChange(action, page.id, page.sensitive ? revealHash : null));
        }}
      />
      <Link className="btn" to={centreHref(`entry:${page.id}`)}>
        Show in graph
      </Link>
      {locked && <span className="muted actions-note">Show the text first to change it.</span>}
      {spec !== null && (
        <ConfirmDialog
          spec={spec}
          onClose={() => {
            setSpec(null);
          }}
        />
      )}
    </>
  );
}
