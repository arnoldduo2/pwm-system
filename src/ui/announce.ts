import type { UiEvent } from "./types.js";

/** The least time between two "refused" lines: a loop of bad codes cannot flood the terminal. */
export const REFUSED_LINE_GAP_MS = 10_000;

/** The key the owner types at the terminal, then Enter, to cut every connection off. */
export const REVOKE_KEY = "r";

const clock = (at: Date): string => `${at.toISOString().slice(11, 19)} UTC`;

/** What is said when the owner asks for a link while a browser is connected. */
export const LINK_HELP =
  "A browser is connected. Enter prints a new link, which lets another browser in; r then Enter cuts every connection off and prints a new link; Ctrl+C stops.";

/**
 * Turns what the server reports, and what the owner types, into terminal lines. Never the code and never a secret: only a
 * number, a time and what to do about it.
 */
export function createTerminal(
  ui: { link(): string; revoke(): void },
  write: (line: string) => void,
  now: () => Date = () => new Date(),
): { onEvent: (event: UiEvent) => void; onLine: (line: string) => void; close: () => void } {
  let lastRefused = Number.NEGATIVE_INFINITY;
  let held = 0;
  let connected = 0;
  let timer: NodeJS.Timeout | null = null;

  const refusedLine = (at: Date): void => {
    lastRefused = at.getTime();
    const more = held === 0 ? "" : ` ${String(held)} more were not shown.`;
    held = 0;
    write(
      `${clock(at)} A connection attempt was refused (a code that is unknown, used or out of time).${more}`,
    );
  };

  const onEvent = (event: UiEvent): void => {
    const at = now();
    if (event.kind === "connected") {
      connected += 1;
      const cancelled =
        event.cancelled > 0
          ? ` ${String(event.cancelled)} unused link(s) were cancelled by it; press Enter for a new one.`
          : "";
      write(
        `${clock(at)} Browser connection ${String(event.number)} opened. Not you? Type ${REVOKE_KEY} and press Enter to cut every connection off and print a new link.${cancelled}`,
      );
      if (connected === 1) write(LINK_HELP);
      return;
    }
    const wait = REFUSED_LINE_GAP_MS - (at.getTime() - lastRefused);
    if (wait > 0) {
      held += 1;
      // The held count is said when the gap is over, whether or not another attempt comes.
      timer ??= setTimeout(() => {
        timer = null;
        if (held > 0) refusedLine(now());
      }, wait);
      timer.unref();
      return;
    }
    refusedLine(at);
  };

  /** A line the owner typed: the one confirmation a further connection needs. */
  const onLine = (line: string): void => {
    if (line.trim().toLowerCase() === REVOKE_KEY) {
      ui.revoke();
      connected = 0;
      write("Every connection was cut off. A browser that was open must be given this new link:");
      write(ui.link());
      return;
    }
    if (connected > 0) {
      write("A browser is already connected. This link lets another browser in:");
    }
    write(ui.link());
  };

  const close = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return { onEvent, onLine, close };
}
