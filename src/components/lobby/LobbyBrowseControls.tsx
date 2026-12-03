import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import './LobbyBrowseControls.css';

export interface LobbyMenuProps {
  /** Closed trigger readout, e.g. "All Tables" or "Sort: Stakes". */
  label: ReactNode;
  /** Accessible group name for the dropdown options list ("<ariaLabel> Options"). */
  ariaLabel: string;
  /** Optional class name added to the trigger button. */
  triggerClassName?: string;
  /** Horizontal alignment of the dropdown panel relative to its trigger. */
  align?: 'start' | 'end';
  /** Close automatically when an option button inside the panel is clicked. */
  closeOnSelect?: boolean;
  /** Highlight the trigger when a non-default choice is active. */
  active?: boolean;
  children: ReactNode;
}

/**
 * Accessible dropdown control for the Streamlined Chrome lobby deck.
 * Keeps native option buttons in the DOM beneath the trigger so existing
 * handlers and `aria-pressed` semantics stay intact, while handling outside
 * dismissal and Escape key focus restoration cleanly.
 */
export function LobbyMenu({
  label,
  ariaLabel,
  triggerClassName = '',
  align = 'start',
  closeOnSelect = false,
  active = false,
  children,
}: LobbyMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      setOpen(false);
      rootRef.current?.querySelector<HTMLButtonElement>('.lobby-menu__trigger')?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return (
    <div className={`lobby-menu lobby-menu--${align}`} ref={rootRef} data-open={open}>
      <button
        type="button"
        className={`lobby-menu__trigger ${active ? 'is-set' : ''} ${triggerClassName}`.trim()}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((shown) => !shown)}
      >
        <span className="lobby-menu__label">{label}</span>
        <span className="lobby-menu__caret" aria-hidden="true" />
      </button>
      <div
        id={listId}
        className="lobby-menu__list"
        role="group"
        aria-label={`${ariaLabel} Options`}
        hidden={!open}
        onClick={(event) => {
          if (closeOnSelect && (event.target as HTMLElement).closest('button')) {
            setOpen(false);
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function IconFilterSliders() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        d="M3 6h9M18 6h3M3 12h3M12 12h9M3 18h11M20 18h1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <circle cx="15" cy="6" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="9" cy="12" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="17" cy="18" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

export function IconFavoriteStar({ filled }: { filled: boolean }) {
  return (
    <svg
      className="lobby-controls__favorites-star"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
    >
      <path
        d="M12 3.2l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-2.9-5.3 2.9 1.1-6L3.4 9.5l6-.8z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Compact trigger readout for the visible Sort dropdown above the game list. */
export function sortKeyShortLabel(key: string, showsCash: boolean): string {
  switch (key) {
    case 'stakes_high':
      return showsCash ? 'Stakes' : 'Buy-In';
    case 'stakes_low':
      return showsCash ? 'Stakes, Low' : 'Buy-In, Low';
    case 'players':
      return 'Players';
    case 'starting_soon':
      return 'Start Time';
    default:
      return 'Recommended';
  }
}

/** Compact trigger readout for the multi-select Status dropdown key. */
export function statusMenuSummaryLabel(
  selectedKeys: string[],
  options: { key: string; label: string }[],
  defaultLabel: string
): string {
  if (selectedKeys.length === 0) return defaultLabel;
  if (selectedKeys.length === 1) {
    return options.find((opt) => opt.key === selectedKeys[0])?.label ?? defaultLabel;
  }
  return `${selectedKeys.length} Statuses`;
}
