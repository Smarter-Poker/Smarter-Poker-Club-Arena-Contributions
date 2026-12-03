import { useEffect, useState } from 'react';
import { playerNotesService } from '../services/PlayerNotesService';

/**
 * Whether the signed-in player holds a note on anybody.
 *
 * Three answers, never two: `true`, `false`, and `null` for "not read yet or
 * could not be read". The first-use hint in the opponent menu prints only on
 * a confirmed `false`, so a failed read never tells a player with a library of
 * notes that they have never written one.
 *
 * One narrow read per mount (ids and colour labels), then it follows the
 * service's own change announcements: the first note saved from this device
 * turns the answer to `true` without a second read.
 */
export function useHasAnyPlayerNote(userId: string | null | undefined): boolean | null {
  const [state, setState] = useState<{ userId: string; value: boolean } | null>(null);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    playerNotesService
      .getNotedTargets(userId)
      .then((targets) => {
        if (!cancelled) {
          setState((prev) =>
            prev?.userId === userId && prev.value ? prev : { userId, value: targets.size > 0 }
          );
        }
      })
      .catch(() => {
        /* unknown stays unknown */
      });
    const unsubscribe = playerNotesService.subscribe((change) => {
      if (change.userId === userId && change.hasNote) setState({ userId, value: true });
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [userId]);

  return userId && state?.userId === userId ? state.value : null;
}
