import { useEffect, useState } from "react";
import { get } from "./api";
import { describeError } from "./errors";
import { useShell } from "./shell";

type Load<T> =
  { readonly path: string; readonly data: T } | { readonly path: string; readonly error: string };

/** One page of data from `path`; undefined while it loads. A stale reply is dropped. */
export type Loaded<T> = { readonly data: T } | { readonly error: string };

export function useLoad<T>(path: string): Loaded<T> | undefined {
  const { refreshKey, report } = useShell();
  const [load, setLoad] = useState<Load<T> | null>(null);
  useEffect(() => {
    let live = true;
    get<T>(path).then(
      (data) => {
        if (live) setLoad({ path, data });
      },
      (error: unknown) => {
        if (!live) return;
        report(error);
        setLoad({ path, error: describeError(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [path, refreshKey, report]);
  if (load?.path !== path) return undefined;
  return "error" in load ? { error: load.error } : { data: load.data };
}
