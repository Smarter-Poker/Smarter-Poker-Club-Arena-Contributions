/**
 * THE CLUB MESSAGE, ONE EDITOR AND ONE COPY (Dan 2026-12-06).
 *
 * "Under the Player Wallet Balance should be a space for the Club Message",
 * and a Club Message door under the profile in the menu for union and club
 * owners, co-owners and admins, who "can change this message at any time".
 *
 * The lobby row and the menu door both ask this store, and one host
 * (components/club/ClubMessageEditorHost, mounted once beside the routes)
 * draws the editor, so there is no second editor and no second length cap.
 * A save is recorded here, which is how the lobby row shows the new words
 * without a reload.
 *
 * Deliberately free of I/O, like usePlayerNoteDialogStore: the lobby row
 * imports it and is bundled into render fixtures that have no database.
 */

import { create } from 'zustand';

export interface ClubMessageEditorTarget {
  clubId: string;
  clubName?: string | null;
}

interface ClubMessageState {
  /** The club whose message is being edited, or null when the editor is closed. */
  editor: ClubMessageEditorTarget | null;
  /** The latest message saved in this session, by club. Null means cleared. */
  saved: Record<string, string | null>;
  /**
   * What the server said about who may write a club's message, by
   * `viewer:club`. Only the server knows about union oversight, so this is
   * never guessed from a role label.
   */
  access: Record<string, boolean>;
  openEditor: (target: ClubMessageEditorTarget) => void;
  closeEditor: () => void;
  recordSaved: (clubId: string, message: string | null) => void;
  recordAccess: (viewerId: string, clubId: string, canManage: boolean) => void;
}

export const clubMessageAccessKey = (viewerId: string, clubId: string) => `${viewerId}:${clubId}`;

export const useClubMessageStore = create<ClubMessageState>((set) => ({
  editor: null,
  saved: {},
  access: {},
  openEditor: (target) => {
    // Never an editor without a club: there would be nothing to save to.
    if (!target.clubId) return;
    set({ editor: target });
  },
  closeEditor: () => set({ editor: null }),
  recordSaved: (clubId, message) =>
    set((state) => ({ saved: { ...state.saved, [clubId]: message } })),
  recordAccess: (viewerId, clubId, canManage) =>
    set((state) => ({
      access: { ...state.access, [clubMessageAccessKey(viewerId, clubId)]: canManage },
    })),
}));

/** Opens the Club Message editor for one club, from any surface. */
export function useOpenClubMessageEditor(): (target: ClubMessageEditorTarget) => void {
  return useClubMessageStore((state) => state.openEditor);
}
