/**
 * Which seat's note preview is open at this table (2026-12-03).
 *
 * One card per table, toggled by the post-it it belongs to: a tap on the
 * same post-it closes it, a tap on another seat's post-it moves it there.
 * Nothing here closes it on a timer or on a table event. `enabled` is the
 * table's anonymity gate: while it is false no target is ever reported, so
 * an anonymous table cannot show a preview even if one was open when the
 * flag arrived.
 */
import { useCallback, useState } from 'react';
import type { SeatNotePreviewTarget } from './SeatNotePreview';

export interface SeatNotePreviewControl {
  target: SeatNotePreviewTarget | null;
  toggle: (
    player: { id: string; name: string; avatar?: string | null },
    anchor: HTMLElement
  ) => void;
  close: () => void;
}

export function useSeatNotePreview(enabled: boolean): SeatNotePreviewControl {
  const [target, setTarget] = useState<SeatNotePreviewTarget | null>(null);
  const toggle = useCallback<SeatNotePreviewControl['toggle']>((player, anchor) => {
    setTarget((prev) =>
      prev?.playerId === player.id
        ? null
        : {
            playerId: player.id,
            playerName: player.name,
            playerAvatar: player.avatar ?? null,
            anchor,
          }
    );
  }, []);
  const close = useCallback(() => setTarget(null), []);
  return { target: enabled ? target : null, toggle, close };
}

export default useSeatNotePreview;
