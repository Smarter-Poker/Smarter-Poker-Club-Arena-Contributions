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

import { lazy, Suspense, useEffect } from 'react';
import { usePlayerNoteDialogStore } from '../../stores/usePlayerNoteDialogStore';
import { useUserStore } from '../../stores/useUserStore';

// Loaded the first time a note is opened, so the app's first load carries no
// editor.
const PlayerNotesDialog = lazy(() =>
  import('../gameplay/PlayerNotesDialog').then((module) => ({ default: module.PlayerNotesDialog }))
);

export function PlayerNoteDialogHost() {
  const target = usePlayerNoteDialogStore((state) => state.target);
  const close = usePlayerNoteDialogStore((state) => state.close);
  const viewerId = useUserStore((state) => state.user?.id ?? null);

  // A note asked for before sign-out never reopens for the next account.
  useEffect(() => {
    if (!viewerId && target) close();
  }, [viewerId, target, close]);

  if (!target || !viewerId || target.targetUserId === viewerId) return null;
  return (
    <Suspense fallback={null}>
      <PlayerNotesDialog
        key={target.targetUserId}
        targetUserId={target.targetUserId}
        targetName={target.targetName ?? undefined}
        targetAvatar={target.targetAvatar ?? undefined}
        onClose={close}
        aboveDialogs
      />
    </Suspense>
  );
}

export default PlayerNoteDialogHost;
