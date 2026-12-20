import { useState } from "react";
import { EntryActions } from "./EntryActions";
import { EntryPage } from "./EntryPage";

/**
 * The open entry. The revealed text lives here and nowhere else: a new id or a refresh gives
 * this component a new key, so the text is dropped. `shownHash` is kept for the change buttons.
 */
export function EntryView({ id }: { readonly id: string }) {
  const [revealed, setRevealed] = useState<{
    text: string;
    shownHash: string;
    triggers: readonly string[];
  } | null>(null);
  return (
    <EntryPage
      id={id}
      revealed={revealed?.text ?? null}
      revealedTriggers={revealed?.triggers ?? null}
      onRevealed={(text, shownHash, triggers) => {
        setRevealed({ text, shownHash, triggers });
      }}
      actions={(page) => <EntryActions page={page} revealHash={revealed?.shownHash ?? null} />}
    />
  );
}
