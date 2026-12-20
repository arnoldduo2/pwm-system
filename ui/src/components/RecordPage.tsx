import type { ReactNode } from "react";
import type { RecordPage as RecordData, Ref } from "../../../src/ui/types";
import { useLoad } from "../useLoad";
import { RefLink } from "./RefLink";

function Section({
  id,
  title,
  show,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly show: boolean;
  readonly children: ReactNode;
}) {
  if (!show) return null;
  return (
    <section>
      <h3 id={id}>{title}</h3>
      {children}
    </section>
  );
}

function RefList({ id, refs }: { readonly id: string; readonly refs: readonly Ref[] }) {
  return (
    <ul aria-labelledby={id} className="plain">
      {refs.map((r) => (
        <li key={`${r.kind}:${r.id}`}>
          <RefLink ref={r} />
        </li>
      ))}
    </ul>
  );
}

/** One session record: what was achieved and decided, what is open, and what it points to. */
export function RecordPage({ id }: { readonly id: string }) {
  const loaded = useLoad<RecordData>(`/api/records/${encodeURIComponent(id)}`);
  if (loaded === undefined) {
    return (
      <p role="status" className="pane-note">
        Loading the record…
      </p>
    );
  }
  if ("error" in loaded) {
    return (
      <p role="alert" className="pane-note pane-error">
        {loaded.error}
      </p>
    );
  }
  const { record, body } = loaded.data;
  return (
    <article className="detail" aria-labelledby="record-heading">
      <h2 id="record-heading">{record.title}</h2>
      <dl className="details">
        <dt>Session</dt>
        <dd>
          <RefLink
            ref={{ id: record.sessionId, kind: "session", label: `session ${record.sessionId}` }}
          />
        </dd>
        <dt>Project</dt>
        <dd>{record.projectId ?? "none"}</dd>
        <dt>Saved</dt>
        <dd>{record.createdAt}</dd>
        <dt>Trigger</dt>
        <dd>{record.trigger}</dd>
        <dt>Status</dt>
        <dd>{record.status}</dd>
      </dl>
      <Section id="rec-achieved" title="Achieved" show={body.achieved.length > 0}>
        <ul aria-labelledby="rec-achieved" className="plain">
          {body.achieved.map((a, i) => (
            <li key={`${String(i)}:${a}`}>{a}</li>
          ))}
        </ul>
      </Section>
      <Section id="rec-decisions" title="Decisions" show={body.decisions.length > 0}>
        <ul aria-labelledby="rec-decisions" className="plain">
          {body.decisions.map((d, i) => (
            <li key={`${String(i)}:${d.decision}`}>
              {d.decision}
              {d.why !== "" && <span className="snippet">Why: {d.why}</span>}
            </li>
          ))}
        </ul>
      </Section>
      <Section id="rec-questions" title="Questions" show={body.questions.length > 0}>
        <ul aria-labelledby="rec-questions" className="plain">
          {body.questions.map((q, i) => (
            <li key={`${String(i)}:${q.question}`}>
              {q.question}
              <span className="snippet">Answer: {q.answer}</span>
            </li>
          ))}
        </ul>
      </Section>
      <Section id="rec-choices" title="Choices" show={body.choices.length > 0}>
        <ul aria-labelledby="rec-choices" className="plain">
          {body.choices.map((c, i) => (
            <li key={`${String(i)}:${c.question}`}>
              {c.question}
              <span className="snippet">Options: {c.options.join(", ")}</span>
              <span className="snippet">Chosen: {c.chosen}</span>
            </li>
          ))}
        </ul>
      </Section>
      <Section id="rec-open" title="Open items" show={body.openItems.length > 0}>
        <ul aria-labelledby="rec-open" className="plain">
          {body.openItems.map((o, i) => (
            <li key={`${String(i)}:${o}`}>{o}</li>
          ))}
        </ul>
      </Section>
      <Section id="rec-entries" title="Entries" show={body.entries.length > 0}>
        <RefList id="rec-entries" refs={body.entries} />
      </Section>
      <Section id="rec-documents" title="Documents" show={body.documents.length > 0}>
        <RefList id="rec-documents" refs={body.documents} />
      </Section>
    </article>
  );
}
