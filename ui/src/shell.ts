import { createContext, useContext } from "react";

/** What every page gets from the app shell. */
export interface Shell {
  /** The project chosen in the picker; null is all projects. */
  readonly project: string | null;
  /** Changes when the owner presses Refresh: a page loads again when it changes. */
  readonly refreshKey: number;
  /** A page hands every failed call here: a state that stops the whole page is shown for it. */
  readonly report: (error: unknown) => void;
  /** Loads every view again: called after a change, and by the Refresh button. */
  readonly refresh: () => void;
  /** Says what just happened, in the page's polite live region. */
  readonly announce: (message: string) => void;
}

export const ShellContext = createContext<Shell>({
  project: null,
  refreshKey: 0,
  report: () => undefined,
  refresh: () => undefined,
  announce: () => undefined,
});

export function useShell(): Shell {
  return useContext(ShellContext);
}
