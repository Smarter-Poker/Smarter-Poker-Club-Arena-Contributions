import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import PlayerNotesPanel from './PlayerNotesPanel';
import styles from './PlayerNotesPanel.module.css';

export function PlayerNotesDialog({
  targetUserId,
  targetName,
  targetAvatar,
  initialDraft,
  onClose,
  aboveDialogs = false,
}: {
  targetUserId?: string;
  targetName?: string;
  targetAvatar?: string;
  /** Text a new note starts with, or that is added to an existing one. */
  initialDraft?: string;
  onClose: () => void;
  /**
   * Opened from a post-it beside a name, which can sit inside another dialog
   * (Find A Player, a tournament's Watch dialog): stack above every dialog.
   */
  aboveDialogs?: boolean;
}) {
  const ref = useFocusTrap<HTMLDivElement>(true);
  /* Above another dialog the note owns the keyboard. The hand review and the
     hand history panel keep their own document-level focus traps and Escape
     handlers, which saw focus outside themselves and pulled it back on every
     Tab, and closed themselves on Escape under the open note. So here a key
     never leaves the note: Escape closes the note, and Tab cycles inside it
     (the shared trap listens on the document too, so it is done here). */
  const ownKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!aboveDialogs) return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'Tab' || !ref.current) return;
    const focusable = Array.from(
      ref.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement as HTMLElement | null;
    const inside = !!active && focusable.includes(active);
    if (!inside || (event.shiftKey ? active === first : active === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };
  return createPortal(
    <div
      className={aboveDialogs ? `${styles.overlay} ${styles.overlayAboveDialogs}` : styles.overlay}
      onClick={onClose}
    >
      <div
        ref={ref}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Player Notes"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={ownKeyboard}
      >
        <PlayerNotesPanel
          targetUserId={targetUserId}
          targetName={targetName}
          targetAvatar={targetAvatar}
          initialDraft={initialDraft}
          onClose={onClose}
        />
      </div>
    </div>,
    document.body
  );
}
