import { useId, type ReactNode } from "react";
import type { EntryPage, Ref } from "../../../src/ui/types";
import { RefLink } from "./RefLink";

interface Related {
  readonly relation: string;
  readonly ref: Ref;
}

/** What this entry points at, each with how. */
function linksTo(page: EntryPage): Related[] {
  const found: Related[] = [];
  for (const ref of page.replaces) found.push({ relation: "replaces", ref });
  if (page.replacedBy !== null) found.push({ relation: "replaced by", ref: page.replacedBy });
  if (page.variantOf !== null) found.push({ relation: "variant of", ref: page.variantOf });
  for (const ref of page.dependsOn) found.push({ relation: "depends on", ref });
  for (const ref of page.disputes) found.push({ relation: "disputes", ref });
  return found;
}

function Section({
  title,
  count,
  children,
}: {
  readonly title: string;
  readonly count: number;
  readonly children: ReactNode;
}) {
  const id = useId();
  const heading = `${title} (${String(count)})`;
  return (
    <section className="backlink-list">
      <h3 id={id}>{heading}</h3>
      {count === 0 ? <p className="muted">None.</p> : <ul aria-labelledby={id}>{children}</ul>}
    </section>
  );
}

/** Beside an entry: what points at it, what it points at, its evidence and its revisions. */
export function Backlinks({ page }: { readonly page: EntryPage }) {
  const to = linksTo(page);
  return (
    <aside className="backlinks" aria-label="Links and history">
      <Section title="Linked from" count={page.linkedFrom.length}>
        {page.linkedFrom.map((ref) => (
          <li key={`${ref.kind}:${ref.id}`}>
            <RefLink ref={ref} />
          </li>
        ))}
      </Section>
      <Section title="Links to" count={to.length}>
        {to.map((item) => (
          <li key={`${item.relation}:${item.ref.id}`}>
            <span className="muted">{item.relation} </span>
            <RefLink ref={item.ref} />
          </li>
        ))}
      </Section>
      <Section title="Evidence" count={page.evidence.length}>
        {page.evidence.map((item, index) => (
          <li key={`${item.kind}:${String(index)}`}>
            <span className="muted">{item.kind} </span>
            {item.ref !== undefined ? (
              <RefLink ref={item.ref} />
            ) : (
              // No pointer (a sensitive entry) or an empty one (an entry that once was): hidden.
              <span className="pointer">
                {item.pointer === null || item.pointer === "" ? "hidden" : item.pointer}
              </span>
            )}
          </li>
        ))}
      </Section>
      <section className="backlink-list">
        <h3 id="entry-history">History</h3>
        <ul aria-labelledby="entry-history" className="history">
          {page.revisions.map((r) => (
            <li key={r.revision}>
              <span className="mono">rev {r.revision}</span>
              <span className="mono muted">{r.at.slice(0, 10)}</span>
              {r.reason !== null && <span className="history-reason">{r.reason}</span>}
            </li>
          ))}
        </ul>
      </section>
    </aside>
  );
}
