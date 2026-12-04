/**
 * THE SMARTER HUD SHEET FRAME (2026-12-03): a full-height bottom sheet on a phone, a side sheet from
 * 900px up. It is a dialog, so it wears the console (.claude/skills/club-arena-console): one SpadeConsole,
 * whose close X sits in the upper-right corner, with the approved painted chrome "?" beside it.
 *
 * It owns the dialog behaviour once for both sheets (the player sheet and My Stats): the backdrop, Escape,
 * the focus trap and returning focus to whatever opened it.
 */
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SpadeConsole } from '../console/SpadeConsole';
import { mediaUrl } from '../../utils/mediaBase';
import './PlayerHud.css';

export interface HudSheetFrameProps {
  eyebrow: string;
  title: string;
  /** The word in the head's pill slot, for example the hand count. */
  pill?: string;
  /** Omit both and the frame has no chrome "?" (a panel with nothing to explain). */
  helpOpen?: boolean;
  onToggleHelp?: () => void;
  /** A short panel: as tall as its content, standing on the bottom edge of a phone. */
  compact?: boolean;
  onClose: () => void;
  closeLabel: string;
  children: ReactNode;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function HudSheetFrame({
  eyebrow,
  title,
  pill,
  helpOpen = false,
  onToggleHelp,
  compact = false,
  onClose,
  closeLabel,
  children,
}: HudSheetFrameProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () =>
      Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    const frame = window.requestAnimationFrame(() => {
      (focusable()[0] ?? dialogRef.current)?.focus();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const controls = focusable();
      if (controls.length === 0) {
        event.preventDefault();
        dialogRef.current?.focus();
        return;
      }
      const first = controls[0];
      const last = controls[controls.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialogRef.current?.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialogRef.current?.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown, true);
      previous?.focus?.();
    };
  }, []);

  return createPortal(
    <div
      className="hud-sheet-layer"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={compact ? 'hud-sheet hud-sheet--compact' : 'hud-sheet'}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-popup-chassis="none"
        tabIndex={-1}
      >
        <SpadeConsole
          as="div"
          className="hud-sheet__console"
          eyebrow={eyebrow}
          title={title}
          titleId={titleId}
          pill={pill}
          pillInk="blue"
          foot="foot"
          onClose={onClose}
          closeLabel={closeLabel}
        >
          {children}
        </SpadeConsole>
        {onToggleHelp && (
          <button
            type="button"
            className="hud-help-key"
            aria-pressed={helpOpen}
            aria-label={helpOpen ? 'Hide What Each Number Means' : 'Show What Each Number Means'}
            onClick={onToggleHelp}
          >
            <img
              className="hud-help-key__icon"
              src={mediaUrl('images/header-help-v4.png')}
              alt=""
              draggable={false}
            />
          </button>
        )}
      </div>
    </div>,
    document.body
  );
}

export default HudSheetFrame;
