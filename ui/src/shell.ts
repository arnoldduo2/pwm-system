import { createContext, useContext } from "react";

/** What every page gets from the app shell. */
export interface Shell {
  /** The project chosen in the picker; null is all projects. */
  readonly project: string | null;
  /** Changes when the owner presses Refresh: a page loads again when it changes. */
  readonly refreshKey: number;
  /** A page hands every failed call here: a state that stops the whole page is shown for it. */
  readonly report: (error: unknown) => void;
}

export const ShellContext = createContext<Shell>({
  project: null,
  refreshKey: 0,
  report: () => undefined,
});

export function useShell(): Shell {
  return useContext(ShellContext);
}
