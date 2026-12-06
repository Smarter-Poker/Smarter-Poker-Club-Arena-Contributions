/**
 * THE ONE NOTE DIALOG HOST (2026-12-02).
 *
 * Mounted once beside the routes. Any surface that prints the post-it beside
 * a noted player's name opens the viewer's note on that player through
 * usePlayerNoteDialogStore; this renders the existing notes dialog (the same
 * PlayerNotesDialog and single-note PlayerNotesPanel the table opens) for
 * that player. There is no second editor.
 *
 * It renders nothing for a signed-out visitor: notes are private to their
 * author, so there is nobody whose note could open.
 */

import { lazy, Suspense, useEffect, useRef } from 'react';
import { usePlayerNoteDialogStore } from '../../stores/usePlayerNoteDialogStore';
import { useUserStore } from '../../stores/useUserStore';

// Loaded the first time a note is opened, so the app's first load carries no
// editor.
const PlayerNotesDialog = lazy(() =>
  import('../gameplay/PlayerNotesDialog').then((module) => ({ default: module.PlayerNotesDialog }))
);

export function PlayerNoteDialogHost() {
  const target = usePlayerNoteDialogStore((state) => state.target);
  const library = usePlayerNoteDialogStore((state) => state.library);
  const close = usePlayerNoteDialogStore((state) => state.close);
  const closeLibrary = usePlayerNoteDialogStore((state) => state.closeLibrary);
  const viewerId = useUserStore((state) => state.user?.id ?? null);
  const prevViewerIdRef = useRef<string | null>(viewerId);

  // A note asked for before sign-out or an account switch never stays open for
  // the next account.
  useEffect(() => {
    const switchedAccount =
      prevViewerIdRef.current !== null && prevViewerIdRef.current !== viewerId;
    prevViewerIdRef.current = viewerId;
    if ((!viewerId || switchedAccount) && (target || library)) closeLibrary();
  }, [viewerId, target, library, closeLibrary]);

  if (!viewerId) return null;
  const note = target && target.targetUserId !== viewerId ? target : null;
  if (!note && !library) return null;
  return (
    <Suspense fallback={null}>
      {/* The library first, so a note opened from one of its cards is the
          later sibling and paints above it. No target means library mode. */}
      {library && <PlayerNotesDialog key="library" onClose={closeLibrary} aboveDialogs />}
      {note && (
        <PlayerNotesDialog
          key={note.targetUserId}
          targetUserId={note.targetUserId}
          targetName={note.targetName ?? undefined}
          targetAvatar={note.targetAvatar ?? undefined}
          initialDraft={note.prefill ?? undefined}
          onClose={close}
          aboveDialogs
        />
      )}
    </Suspense>
  );
}

export default PlayerNoteDialogHost;
