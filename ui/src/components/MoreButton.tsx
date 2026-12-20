import type { MoreState } from "../usePaged";

/** The "Show more" button and its error, for a list from `usePaged`. */
export function MoreButton({
  paged,
  label,
}: {
  readonly paged: MoreState;
  readonly label: string;
}) {
  return (
    <>
      {paged.hasMore && (
        <button type="button" disabled={paged.moreBusy} onClick={paged.more}>
          {label}
        </button>
      )}
      {paged.moreError !== null && (
        <p role="alert" className="pane-error">
          {paged.moreError}
        </p>
      )}
    </>
  );
}
