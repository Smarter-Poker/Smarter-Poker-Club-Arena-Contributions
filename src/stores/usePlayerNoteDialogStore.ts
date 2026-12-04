/**
 * THE ONE NOTE DIALOG (2026-12-02).
 *
 * Tapping the post-it beside a noted player's name opens the viewer's note on
 * that player. Some twenty surfaces print the post-it, and none of them should
 * carry modal plumbing of its own, so they all ask this store, and one host
 * (components/common/PlayerNoteDialogHost, mounted once beside the routes)
 * renders the existing notes dialog for whichever player was asked for.
 *
 * Deliberately free of I/O: the inline marker imports this store, and the
 * marker is bundled into render fixtures that have no database.
 */

import { create } from 'zustand';

export interface PlayerNoteTarget {
  targetUserId: string;
  targetName?: string | null;
  targetAvatar?: string | null;
  /**
   * Text to start a NEW note with (2026-12-03), for a note taken from a hand:
   * the editor seeds its draft with this when no note exists on the player
   * yet, and appends it on a new line to an existing note's text. Never
   * written until the player presses Save.
   */
  prefill?: string | null;
}

interface PlayerNoteDialogState {
  /** The player whose note is open, or null when the dialog is closed. */
  target: PlayerNoteTarget | null;
  /**
   * The Notes Library is open (2026-12-03). Until this date the library had
   * one door, the hero hub, which only a SEATED player can open: somebody
   * watching a table could not read their own notes back at all. Any surface
   * may now ask for it here (the table menu does).
   */
  library: boolean;
  open: (target: PlayerNoteTarget) => void;
  openLibrary: () => void;
  close: () => void;
  closeLibrary: () => void;
}

export const usePlayerNoteDialogStore = create<PlayerNoteDialogState>((set) => ({
  target: null,
  library: false,
  open: (target) => {
    // Never a note without a player: an empty id would open the library.
    if (!target.targetUserId) return;
    set({ target });
  },
  openLibrary: () => set({ library: true }),
  // Closing a note opened from a library card leaves the library open under it.
  close: () => set({ target: null }),
  closeLibrary: () => set({ library: false, target: null }),
}));

/** Opens the viewer's Notes Library, from any surface. */
export function useOpenPlayerNotesLibrary(): () => void {
  return usePlayerNoteDialogStore((state) => state.openLibrary);
}

/** Opens the single-note editor for one player, from any surface. */
export function useOpenPlayerNote(): (target: PlayerNoteTarget) => void {
  return usePlayerNoteDialogStore((state) => state.open);
}
