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
}

interface PlayerNoteDialogState {
  /** The player whose note is open, or null when the dialog is closed. */
  target: PlayerNoteTarget | null;
  open: (target: PlayerNoteTarget) => void;
  close: () => void;
}

export const usePlayerNoteDialogStore = create<PlayerNoteDialogState>((set) => ({
  target: null,
  open: (target) => {
    // Never a note without a player: an empty id would open the library.
    if (!target.targetUserId) return;
    set({ target });
  },
  close: () => set({ target: null }),
}));

/** Opens the single-note editor for one player, from any surface. */
export function useOpenPlayerNote(): (target: PlayerNoteTarget) => void {
  return usePlayerNoteDialogStore((state) => state.open);
}
