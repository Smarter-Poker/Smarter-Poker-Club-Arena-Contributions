/**
 * useStampNotedPlayersSeen - Remember When I Last Sat With A Noted Player
 *
 * While the viewer HOLDS A SEAT at a table (watching does not count), every
 * seated opponent the viewer has a private note on gets that note's
 * `last_seen_at` stamped with now. The Notes Library reads it back as
 * "Recently Played Against" and "Last Played Dec 2".
 *
 *  - The noted map passed in is the table's gated one, so an anonymous table
 *    (empty map) stamps nothing: a stamp there would record who was sitting
 *    behind a scrubbed seat.
 *  - Every seated player is treated alike. Nothing here asks what kind of
 *    player an opponent is.
 *  - At most one write per opponent per NOTED_PLAYER_SEEN_THROTTLE_MS for the
 *    life of the page, shared by every table on the screen (a module-level
 *    map, never localStorage). While the same opponents stay seated the stamp
 *    is refreshed once per window, so a long session ends with a current date.
 *  - The effect is keyed on the sorted ids of the seated noted opponents, not
 *    on the seat array, so an engine frame or a render that leaves that set
 *    alone writes nothing.
 *  - Housekeeping only: fire and forget. A refused write never reaches React
 *    and never toasts; it is reported once per opponent and tried again after
 *    the window.
 */
import { useEffect } from 'react';
import { stampNotedPlayerSeen } from '../services/playerNoteLastSeen';
import { reportError } from '../utils/errorReporter';

export const NOTED_PLAYER_SEEN_THROTTLE_MS = 10 * 60_000;

/** `${viewerId}:${targetId}` -> when a stamp was last attempted. */
const lastAttemptAt = new Map<string, number>();
/** Opponents whose refused stamp has been reported and has not succeeded since. */
const reportedFailure = new Set<string>();

/** Test seam: forget every stamp, as a fresh page load would. */
export function __resetNotedPlayerSeenForTests(): void {
  lastAttemptAt.clear();
  reportedFailure.clear();
}

type Seat = { id?: string | null } | null | undefined;

export function useStampNotedPlayersSeen(
  viewerId: string | null | undefined,
  viewerSeated: boolean,
  seats: ReadonlyArray<Seat>,
  notedPlayerIds: ReadonlyMap<string, string>
): void {
  const signedIn = !!viewerId && viewerId !== 'guest';
  let seatedNotedKey = '';
  if (signedIn && viewerSeated && notedPlayerIds.size > 0) {
    const ids = new Set<string>();
    for (const seat of seats) {
      const id = seat?.id;
      if (id && id !== viewerId && notedPlayerIds.has(id)) ids.add(id);
    }
    seatedNotedKey = [...ids].sort().join(',');
  }

  useEffect(() => {
    if (!viewerId || !seatedNotedKey) return;
    const targets = seatedNotedKey.split(',');
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      const now = Date.now();
      let nextDueIn = NOTED_PLAYER_SEEN_THROTTLE_MS;
      for (const target of targets) {
        const key = `${viewerId}:${target}`;
        const last = lastAttemptAt.get(key);
        if (last !== undefined && now - last < NOTED_PLAYER_SEEN_THROTTLE_MS) {
          nextDueIn = Math.min(nextDueIn, last + NOTED_PLAYER_SEEN_THROTTLE_MS - now);
          continue;
        }
        lastAttemptAt.set(key, now);
        void Promise.resolve()
          .then(() => stampNotedPlayerSeen(viewerId, target, new Date(now).toISOString()))
          .then(() => {
            reportedFailure.delete(key);
          })
          .catch((error) => {
            if (reportedFailure.has(key)) return;
            reportedFailure.add(key);
            reportError(error, 'useStampNotedPlayersSeen.stamp');
          });
      }
      timer = setTimeout(run, Math.max(nextDueIn, 1000));
    };
    run();
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [viewerId, seatedNotedKey]);
}

export default useStampNotedPlayersSeen;
