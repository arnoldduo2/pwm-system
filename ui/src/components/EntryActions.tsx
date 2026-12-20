import { useState } from "react";
import { Link } from "react-router";
import type { EntryPage } from "../../../src/ui/types";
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

/** What the server's change route takes for an entry, by the state it is in. */
function actionsFor(state: string): readonly EntryAction[] {
  if (state === "archived" || state === "superseded") return ["reinstate"];
  return ["confirm", "contradict", "mark", "dispute", "archive"];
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
      {actionsFor(page.state).map((action) => (
        <button
          key={action}
          type="button"
          className={action === "archive" || action === "contradict" ? "btn-bad" : undefined}
          disabled={locked}
          aria-label={`${LABELS[action]} entry ${page.id}`}
          onClick={() => {
            setSpec(entryChange(action, page.id, page.sensitive ? revealHash : null));
          }}
        >
          {LABELS[action]}
        </button>
      ))}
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
