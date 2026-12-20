import { useRef, type KeyboardEvent } from "react";

export interface TabItem<T extends string> {
  readonly tab: T;
  readonly label: string;
  /** Shown after the label when it is a number. */
  readonly count?: number | null | undefined;
}

/**
 * A row of tabs: one is in the tab order, arrows, Home and End move between them. The panel is
 * the caller's: give it `role="tabpanel"`, the id `panelId` and `aria-labelledby={tabId(tab)}`.
 */
export function Tabs<T extends string>({
  label,
  items,
  current,
  baseId,
  panelId,
  onChoose,
}: {
  readonly label: string;
  readonly items: readonly TabItem<T>[];
  readonly current: T;
  readonly baseId: string;
  readonly panelId: string;
  readonly onChoose: (tab: T) => void;
}) {
  const refs = useRef(new Map<T, HTMLButtonElement>());

  const onKey = (event: KeyboardEvent): void => {
    const at = items.findIndex((t) => t.tab === current);
    const last = items.length - 1;
    const to =
      event.key === "ArrowRight"
        ? at === last
          ? 0
          : at + 1
        : event.key === "ArrowLeft"
          ? at === 0
            ? last
            : at - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : -1;
    const next = items[to];
    if (next === undefined) return;
    event.preventDefault();
    onChoose(next.tab);
    refs.current.get(next.tab)?.focus();
  };

  return (
    <div role="tablist" aria-label={label} className="tabs">
      {items.map((t) => (
        <button
          key={t.tab}
          type="button"
          role="tab"
          id={tabId(baseId, t.tab)}
          ref={(el) => {
            if (el === null) refs.current.delete(t.tab);
            else refs.current.set(t.tab, el);
          }}
          aria-selected={t.tab === current}
          aria-controls={panelId}
          tabIndex={t.tab === current ? 0 : -1}
          onClick={() => {
            onChoose(t.tab);
          }}
          onKeyDown={onKey}
        >
          {t.label}
          {typeof t.count === "number" && <span className="tab-count"> ({t.count})</span>}
        </button>
      ))}
    </div>
  );
}

export const tabId = (baseId: string, tab: string): string => `${baseId}-tab-${tab}`;
