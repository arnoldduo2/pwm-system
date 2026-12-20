import { Link } from "react-router";
import type { DisputeSide, Ref } from "../../../src/ui/types";

/** Where a pointer leads, or null when there is no page for it (proposals, projects). */
export function refHref(ref: Ref | DisputeSide): string | null {
  const id = encodeURIComponent(ref.id);
  switch (ref.kind) {
    case "entry":
      return `/vault/entry/${id}`;
    case "session":
      return `/sessions/${id}`;
    case "record":
      return `/records/${id}`;
    case "document":
      return `/documents/${id}`;
    case "proposal":
    case "project":
      return null;
  }
}

/** A pointer to something in the store: a link, or text when it cannot be followed. */
export function RefLink({ ref }: { readonly ref: Ref | DisputeSide }) {
  const href = ref.missing === true ? null : refHref(ref);
  return (
    <span className="ref">
      {ref.missing === true ? (
        <span className="ref-missing">no longer in the store</span>
      ) : href === null ? (
        <span>{ref.label}</span>
      ) : (
        <Link to={href}>{ref.label}</Link>
      )}
      {ref.private === true && <span className="tag tag-private">private</span>}
    </span>
  );
}
