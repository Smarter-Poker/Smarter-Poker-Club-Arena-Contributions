/**
 * useNoteMarkerLookup - Which Colour Is My Note On This Player?
 *
 * The lookup behind the inline post-it (components/common/PlayerNoteMarker):
 * one call per surface, then one question per row. It reads the viewer's own
 * shared note feed (usePlayerNoteMarkers), so a surface adds no read of its
 * own. Notes are private to their author: the answer is always about the
 * signed-in viewer's notes, never about the viewer's own id, and nothing at
 * an anonymous table, where a marker beside "Player 4" would say who Player 4
 * is.
 */

import { useCallback } from 'react';
import { usePlayerNoteMarkers } from './usePlayerNoteMarkers';
import { useUserStore } from '../stores/useUserStore';

export interface NoteMarkerLookupOptions {
  /**
   * The signed-in viewer. Omit it and the lookup reads the user store, which
   * is right for a surface that takes no viewer of its own. A surface whose
   * "current user" prop can be somebody else (a shared replay highlights the
   * sender) must not pass that prop here.
   */
  viewerId?: string | null;
  /** The surface is showing an anonymous table: answer for nobody. */
  anonymous?: boolean;
}

/**
 * The colour label of the viewer's note on `playerId`, or null when there is
 * no note, no id, the id is the viewer's own, or the table is anonymous.
 */
export function useNoteMarkerLookup(
  options: NoteMarkerLookupOptions = {}
): (playerId: string | null | undefined) => string | null {
  const storeId = useUserStore((state) => state.user?.id ?? null);
  const given = options.viewerId === undefined ? storeId : options.viewerId;
  // Only a real id opens the feed: never an empty string or the guest seat.
  const viewerId = typeof given === 'string' && given && given !== 'guest' ? given : null;
  const anonymous = options.anonymous === true;
  const noted = usePlayerNoteMarkers(anonymous ? null : viewerId);
  return useCallback(
    (playerId: string | null | undefined) => {
      if (anonymous || !viewerId || !playerId || playerId === viewerId) return null;
      return noted.get(playerId) ?? null;
    },
    [anonymous, viewerId, noted]
  );
}

export default useNoteMarkerLookup;
