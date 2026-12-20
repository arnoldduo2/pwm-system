import { useEffect, type KeyboardEvent } from "react";

/**
 * What a drawer owes the keyboard: Escape closes it, and when it closes while focus was inside
 * it, focus goes back to whatever opened it instead of being dropped at the top of the page.
 * `key` names what the drawer shows: a drawer that moves to another row takes that row's opener.
 */
export function useDrawer(
  key: string | number,
  onClose: () => void,
): (event: KeyboardEvent) => void {
  useEffect(() => {
    const opener = document.activeElement;
    return () => {
      // Focus is given back only when it would be lost: something else focused keeps it.
      const lost = document.activeElement === null || document.activeElement === document.body;
      if (lost && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [key]);

  return (event) => {
    // Escape inside the confirm dialog cancels the dialog, not the drawer under it.
    if (event.key !== "Escape") return;
    if (event.target instanceof Element && event.target.closest("dialog") !== null) return;
    onClose();
  };
}
