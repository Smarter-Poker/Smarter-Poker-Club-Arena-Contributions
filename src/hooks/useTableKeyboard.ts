/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  useTableKeyboard — Keyboard Shortcuts for Power Users
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Extracted from TablePage.tsx.
 * Binds keyboard shortcuts for fast play:
 *
 *  ACTION KEYS (only when it's hero's turn):
 *    F, Q = Fold
 *    C, W = Call / Check
 *    R, E = Raise (open the sizing panel)
 *    A    = All-in
 *    1-4  = Bet presets (1/3, 1/2, 3/4, pot) — ONLY while the sizing panel is
 *           open; see `isSizingOpen` below.
 *
 *  TOGGLE KEYS (always active):
 *    M = Mute/unmute sound
 *    S = Toggle stats HUD
 *    B = Rabbit Hunt (P4, 2026-09-05: GGPoker's answer to a short window for
 *        a multi-tabler is a hotkey; ours runs the tile's own reveal, and
 *        does nothing when no offer is up)
 *    (FIX 199: H key for hand strength REMOVED — not allowed for live play)
 *
 *  LIGHTNING KEYS (Lightning Phase 12; only in a Lightning room, only when
 *  the platform row offers hotkeys). Safe modifier combinations, never a
 *  single letter (spec HOTKEYS): Shift+F folds, and every fold in a Lightning
 *  room is a Lightning fold. It runs the room's own fold handler, which the engine validates
 *  (a fold that is not available is refused there, never guessed here); they
 *  work before the player's turn too, exactly like the strip.
 *    Escape = Close any open panel or modal
 *
 * OPTIMIZATION: Uses refs for all callbacks and state to prevent
 * re-subscribing the keydown listener on every render. Only one
 * listener is registered for the lifetime of the component.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  THIS IS THE ONLY KEYBOARD SYSTEM ON THE TABLE (2026-08-28)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * TablePage carried a SECOND `window.addEventListener('keydown')` of its own,
 * handling F/Q, C/W, R/E and A through a parallel set of handlers. Both were
 * live at once, so every one of those keys ran two code paths per press; the
 * only thing standing between that and a double-submitted action was
 * `actionLockRef` happening to be taken synchronously by whichever handler got
 * there first. That effect is deleted and its Q/W/E aliases moved here.
 *
 * THE PART THAT COST MONEY, and the reason `isActive` is now REQUIRED:
 * MultiTablePage keeps up to four TablePage instances mounted, and each one
 * mounted its own copy of this listener on `window`. Nothing consulted which
 * table the player was actually looking at. Hero with action on two tables —
 * routine when multi-tabling — pressed F once and folded BOTH hands, into two
 * different pots, with two different `actionLockRef`s that cannot see each
 * other. `C` called both. `M` toggled the sound once per open table, so with an
 * even number of tables mute did nothing at all.
 *
 * `isActive` is not optional and has no default. A caller that cannot say which
 * table is in front has to answer the question rather than inherit `true`.
 */

import { useEffect, useRef } from 'react';
import { readLightningPrefs } from '../lightning/lightningPrefs';
import { lightningShortcut } from '../lightning/lightningShortcuts';

export interface UseTableKeyboardOptions {
  /**
   * Is this the table the player is actually looking at? Every key below is
   * ignored when false. Required on purpose — see the note above.
   */
  isActive: boolean;
  isHeroTurn: boolean;
  isSpectator: boolean;
  isModalOpen: boolean;
  /**
   * Is the bet-sizing panel open? The number row is shared with MultiTablePage,
   * where 1-4 SWITCH TABLES, and both listeners are on `window` — so pressing
   * "2" to move to table two also armed a half-pot raise on the table being
   * left. The presets size a bet that is already being sized; they do not start
   * one. Press R (or E) first, then 1-4.
   */
  isSizingOpen: boolean;

  // Action callbacks
  onFold?: () => void;
  onCallCheck?: () => void;
  onRaise?: () => void;
  onAllIn?: () => void;
  onBetPreset?: (preset: number) => void; // 0=1/3, 1=1/2, 2=3/4, 3=pot

  // Toggle callbacks
  onToggleSound?: () => void;
  // FIX 199: onToggleHandStrength REMOVED — not allowed for live online gameplay
  onClosePanel?: () => void;
  /**
   * P4 2026-09-05: B fires the Rabbit Hunt tile's OWN reveal (the tile hands
   * TablePage its handler through a ref) - the same single-flight, the same
   * charge, the same toasts as a tap. When no offer is up the tile has no
   * handler registered and the key does nothing; the hook never decides
   * whether a hunt is purchasable.
   */
  onRabbitHunt?: () => void;
  /**
   * LIGHTNING PHASE 12: Shift+F folds (every fold in a Lightning room is a
   * Lightning fold). Passed only in a Lightning room whose platform offers
   * hotkeys; absent, the key does nothing and Shift+F stays an ordinary F.
   */
  onLightningFold?: () => void;
  /**
   * Shift+L: log the last completed canonical hand to World Hub Personal Assistant.
   * Registered by the Table HUD quick-bookmark control only when a completed hand
   * UUID is available for the signed-in player.
   */
  onLogLastHand?: () => void;
}

/**
 * WHO OWNS THE NUMBER ROW RIGHT NOW (launch audit 2026-10-05).
 *
 * 1-4 size a bet while the sizing panel is open and switch tables otherwise.
 * Both listeners sit on `window`, and the switcher's ran regardless of what
 * this one did: with two tables open, pressing 2 for half pot also flipped to
 * table two and left the raise unconfirmed. Which listener runs first depends
 * on mount order, so `defaultPrevented` cannot settle it. The switcher asks
 * this instead, and the answer is computed from the same options, by the same
 * conditions, as the branch below that takes the key.
 */
const mountedTableKeyboards = new Set<{ current: UseTableKeyboardOptions }>();

export function tableSizingOwnsNumberRow(): boolean {
  for (const ref of mountedTableKeyboards) {
    const o = ref.current;
    if (o.isActive && o.isHeroTurn && !o.isSpectator && !o.isModalOpen && o.isSizingOpen) {
      return true;
    }
  }
  return false;
}

/** New navigation gestures respect the same active-table modal/sizing owner. */
export function tableBlocksLightningNavigation(): boolean {
  for (const ref of mountedTableKeyboards) {
    if (ref.current.isActive && (ref.current.isModalOpen || ref.current.isSizingOpen)) return true;
  }
  return false;
}

export function useTableKeyboard(options: UseTableKeyboardOptions): void {
  // Store all options in a ref — updated every render, always fresh in the listener
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    mountedTableKeyboards.add(optionsRef);
    return () => {
      mountedTableKeyboards.delete(optionsRef);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const opts = optionsRef.current;

      // NOT THIS TABLE, NOT THIS KEYPRESS. First test in the handler, before
      // anything can preventDefault or fire a callback: an inactive table has
      // no business seeing the keyboard at all, and one that does folds hands
      // the player is not looking at.
      if (!opts.isActive) return;

      // Skip if user is typing in an input/textarea/select/contenteditable
      const isEditable = (el: HTMLElement | null): boolean =>
        Boolean(
          el &&
          (el.tagName === 'INPUT' ||
            el.tagName === 'TEXTAREA' ||
            el.tagName === 'SELECT' ||
            el.isContentEditable ||
            el.getAttribute?.('contenteditable') === 'true' ||
            el.getAttribute?.('contenteditable') === '' ||
            el.closest?.('[contenteditable="true"], [contenteditable=""]'))
        );
      const target = e.target as HTMLElement | null;
      if (isEditable(target) || isEditable(document.activeElement as HTMLElement | null)) {
        return;
      }

      if (typeof e.key !== 'string') return;
      const key = e.key.toLowerCase();

      // ── Escape: always works ──
      if (key === 'escape') {
        e.preventDefault();
        opts.onClosePanel?.();
        return;
      }

      // ── Open DOM modal check (blocks Shift+L and Lightning hotkeys behind ANY modal) ──
      const domModalOpen = Boolean(document.querySelector('[aria-modal="true"], dialog[open]'));

      // ── Shift+L: Log Last Completed Hand to Personal Assistant ──
      if (
        key === 'l' &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.repeat &&
        !e.isComposing &&
        !opts.isSpectator &&
        !opts.isModalOpen &&
        !domModalOpen &&
        opts.onLogLastHand
      ) {
        e.preventDefault();
        opts.onLogLastHand();
        return;
      }

      // Any open ARIA or native modal dialog owns the keyboard across ALL tables
      // (not only Lightning).
      if (domModalOpen) return;

      // ── Lightning key: Shift+F, before the single-letter row ──
      const shortcut = lightningShortcut(e, readLightningPrefs().shortcutModifier);
      if (
        !opts.isSpectator &&
        !opts.isModalOpen &&
        (shortcut === 'fold' || shortcut === 'watch') &&
        opts.onLightningFold
      ) {
        /* A retired Fold & Watch chord does nothing; it never becomes a call. */
        if (shortcut === 'fold') {
          e.preventDefault();
          opts.onLightningFold();
        }
        return;
      }
      // Browser/OS modifier chords (Cmd/Ctrl+F Find, Cmd/Ctrl+C Copy, Cmd/Ctrl+R
      // Reload, Cmd/Ctrl+A Select All, Cmd+Q/W, Alt+key), key-repeat, and IME
      // composition must NEVER fire live fold/call/raise/all-in or toggle hotkeys
      // on any table. In Lightning rooms rejected Shift chords are also excluded.
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.repeat ||
        e.isComposing ||
        (opts.onLightningFold && e.shiftKey)
      )
        return;

      // ── Toggle keys: always active (unless spectator) ──
      if (!opts.isSpectator) {
        switch (key) {
          case 'm':
            if (opts.isModalOpen) return;
            e.preventDefault();
            opts.onToggleSound?.();
            return;
          // FIX 199: 'h' key for hand strength REMOVED — not allowed for live play
          case 'b':
            // Not while a modal owns the keyboard, and never with a modifier
            // (Cmd/Ctrl+B belongs to the browser).
            if (opts.isModalOpen || e.ctrlKey || e.metaKey || e.altKey) return;
            e.preventDefault();
            opts.onRabbitHunt?.();
            return;
        }
      }

      // ── Action keys: only when it's hero's turn ──
      // Two aliases per action (Phase 2 T1-10 / spec §5.5): the F/C/R/A
      // mnemonic row and the PokerBros-style left-hand Q/W/E row. They were in
      // TablePage's own duplicate listener until 2026-08-28; they live here now
      // so there is one place a key maps to an action.
      if (opts.isHeroTurn && !opts.isSpectator && !opts.isModalOpen) {
        switch (key) {
          case 'f':
          case 'q':
            e.preventDefault();
            opts.onFold?.();
            return;
          case 'c':
          case 'w':
            e.preventDefault();
            opts.onCallCheck?.();
            return;
          case 'r':
          case 'e':
            e.preventDefault();
            opts.onRaise?.();
            return;
          case 'a':
            e.preventDefault();
            opts.onAllIn?.();
            return;
          case '1':
          case '2':
          case '3':
          case '4':
            // Sizing only. Un-open, the number row belongs to MultiTablePage's
            // table switcher — see `isSizingOpen`. Falling through WITHOUT
            // preventDefault is the point: the switch still gets the key.
            if (!opts.isSizingOpen) return;
            e.preventDefault();
            // 0 = 1/3 pot, 1 = 1/2, 2 = 3/4, 3 = pot
            opts.onBetPreset?.(Number(key) - 1);
            return;
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []); // Empty deps — optionsRef always fresh
}
