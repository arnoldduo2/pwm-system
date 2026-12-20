import { useEffect, useState } from "react";
import { get } from "./api";
import { describeError } from "./errors";
import { useShell } from "./shell";

interface Reply<Row> {
  readonly rows: Row[];
  readonly page: number;
  readonly pages: number;
  readonly total?: number;
}

type State<Row> =
  | {
      readonly key: string;
      readonly status: "ready";
      readonly rows: readonly Row[];
      readonly page: number;
      readonly pages: number;
      readonly total: number | null;
      readonly moreBusy: boolean;
      readonly moreError: string | null;
    }
  | { readonly key: string; readonly status: "error"; readonly message: string };

/** What "Show more" needs, whatever the rows are. */
export interface MoreState {
  readonly hasMore: boolean;
  readonly moreBusy: boolean;
  readonly moreError: string | null;
  readonly more: () => void;
}

export interface ReadyPaged<Row> extends MoreState {
  readonly status: "ready";
  readonly rows: readonly Row[];
  /** How many rows match in all, when the server says. */
  readonly total: number | null;
}

export type Paged<Row> =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | ReadyPaged<Row>;

/**
 * A list the server pages 50 at a time. `urlFor(page)` builds the request; `inputs` is every
 * value `urlFor` reads, so a change to any of them (or to the project or Refresh) starts again
 * from page 1 and a reply for an older request is dropped.
 */
export function usePaged<Row extends { readonly id: string }>(
  urlFor: (page: number) => string,
  inputs: readonly string[],
): Paged<Row> {
  const { project, refreshKey, report } = useShell();
  const [state, setState] = useState<State<Row> | null>(null);
  const key = [...inputs, project ?? "", String(refreshKey)].join("|");

  useEffect(() => {
    let live = true;
    get<Reply<Row>>(urlFor(1)).then(
      (reply) => {
        if (!live) return;
        setState({
          key,
          status: "ready",
          rows: reply.rows,
          page: reply.page,
          pages: reply.pages,
          total: typeof reply.total === "number" ? reply.total : null,
          moreBusy: false,
          moreError: null,
        });
      },
      (error: unknown) => {
        if (!live) return;
        report(error);
        setState({ key, status: "error", message: describeError(error) });
      },
    );
    return () => {
      live = false;
    };
    // `key` stands for every input of the request.
  }, [key, report]);

  if (state?.key !== key) return { status: "loading" };
  if (state.status === "error") return state;

  const more = (): void => {
    const base = state;
    setState({ ...base, moreBusy: true, moreError: null });
    get<Reply<Row>>(urlFor(base.page + 1)).then(
      (reply) => {
        setState((now) => {
          if (now?.key !== key || now.status !== "ready") return now;
          const seen = new Set(now.rows.map((r) => r.id));
          return {
            ...now,
            rows: [...now.rows, ...reply.rows.filter((r) => !seen.has(r.id))],
            page: reply.page,
            pages: reply.pages,
            moreBusy: false,
          };
        });
      },
      (error: unknown) => {
        report(error);
        setState((now) =>
          now?.key !== key || now.status !== "ready"
            ? now
            : { ...now, moreBusy: false, moreError: describeError(error) },
        );
      },
    );
  };

  return {
    status: "ready",
    rows: state.rows,
    total: state.total,
    hasMore: state.page < state.pages,
    moreBusy: state.moreBusy,
    moreError: state.moreError,
    more,
  };
}
