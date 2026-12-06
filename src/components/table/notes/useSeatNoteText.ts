/**
 * The viewer's note on one opponent, for the felt (2026-12-03).
 *
 * One read through playerNotesService.getNote (cached, owner-only under RLS),
 * repeated when the note changes on this device. Three outcomes, kept apart:
 * loading, ready (the note as stored) and failed. A failed read is never
 * dressed as an empty note: the surfaces that use this show nothing on
 * `failed`, and the error is reported once per player.
 */
import { useEffect, useState } from 'react';
import { playerNotesService, type PlayerNote } from '../../../services/PlayerNotesService';
import { reportError } from '../../../utils/errorReporter';

export type SeatNoteRead =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; note: PlayerNote }
  | { status: 'failed' };

const IDLE: SeatNoteRead = { status: 'idle' };
const LOADING: SeatNoteRead = { status: 'loading' };
const FAILED: SeatNoteRead = { status: 'failed' };

/** One report per player per page load: a table re-reads on every decision. */
const reported = new Set<string>();

export function useSeatNoteText(
  viewerId: string | null | undefined,
  targetId: string | null | undefined
): SeatNoteRead {
  const [read, setRead] = useState<SeatNoteRead>(IDLE);

  useEffect(() => {
    if (!viewerId || !targetId || viewerId === 'guest') {
      setRead(IDLE);
      return;
    }
    let cancelled = false;
    const load = () => {
      void playerNotesService.getNote(viewerId, targetId).then(
        (note) => {
          if (!cancelled) setRead({ status: 'ready', note });
        },
        (error) => {
          if (cancelled) return;
          setRead(FAILED);
          const key = `${viewerId}:${targetId}`;
          if (!reported.has(key)) {
            reported.add(key);
            reportError(error, 'useSeatNoteText.getNote');
          }
        }
      );
    };
    setRead(LOADING);
    load();
    // A save, a colour tag or a delete on this device: read the row again.
    // The writers refresh or clear the cache before they announce.
    const unsubscribe = playerNotesService.subscribe((change) => {
      if (cancelled || change.userId !== viewerId || change.targetUserId !== targetId) return;
      load();
    });
    const unsubscribeInvalidation = playerNotesService.subscribeInvalidation?.(
      (invUserId, invTargetId) => {
        if (cancelled || invUserId !== viewerId || invTargetId !== targetId) return;
        load();
      }
    );
    return () => {
      cancelled = true;
      unsubscribe();
      unsubscribeInvalidation?.();
    };
  }, [viewerId, targetId]);

  return read;
}
