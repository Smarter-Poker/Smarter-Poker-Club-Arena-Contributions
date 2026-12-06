/**
 * useHudNoteTags: the viewer's own note tags on the opponents seated at one table (2026-12-05).
 *
 * The seat plate shows a small tag mark on an opponent the viewer has tagged. The tags are the viewer's
 * own `player_notes` rows (owner-only RLS), so only the note's author ever sees them, exactly like the
 * note itself. Read once when the plates may draw and again when the seated set changes: one narrow
 * query for the table (ids and tags only). A save on this device moves the mark at once through the
 * notes service's change event, which is announced only after the database has confirmed; the cache
 * the service fills on that save answers the one re-read without a query. No timer, no realtime channel.
 *
 * A failed read is reported and leaves the marks as they were: a tag mark is decoration.
 */
import { useCallback, useEffect, useState } from 'react';
import { playerNotesService } from '../../services/PlayerNotesService';
import { reportError } from '../../utils/errorReporter';

const NO_TAGS: readonly string[] = Object.freeze([]);

export function useHudNoteTags(
  viewerId: string | null,
  seatKey: string,
  enabled: boolean
): (userId: string) => readonly string[] {
  // Keyed by the viewer it was read for: after an account switch nothing of the last viewer's shows.
  const [held, setHeld] = useState<{
    viewer: string | null;
    tags: ReadonlyMap<string, readonly string[]>;
  }>(() => ({ viewer: null, tags: new Map() }));
  const setTags = useCallback(
    (
      next:
        | ReadonlyMap<string, readonly string[]>
        | ((prev: ReadonlyMap<string, readonly string[]>) => ReadonlyMap<string, readonly string[]>)
    ) =>
      setHeld((prev) => ({
        viewer: viewerId,
        tags:
          typeof next === 'function'
            ? next(prev.viewer === viewerId ? prev.tags : new Map())
            : next,
      })),
    [viewerId]
  );

  useEffect(() => {
    if (!enabled || !viewerId || !seatKey) {
      setTags(new Map());
      return undefined;
    }
    let alive = true;
    const seated = seatKey.split(',').filter((id) => id && id !== viewerId);
    void playerNotesService.getTagsForTargets(viewerId, seated).then(
      (read) => {
        if (alive) setTags(read);
      },
      (error: unknown) => {
        if (alive) reportError(error, 'useHudNoteTags.load');
      }
    );
    const stop = playerNotesService.subscribe((change) => {
      if (change.userId !== viewerId || !seated.includes(change.targetUserId)) return;
      const target = change.targetUserId;
      const apply = (next: readonly string[]) =>
        setTags((prev) => {
          const map = new Map(prev);
          if (next.length > 0) map.set(target, next);
          else map.delete(target);
          return map;
        });
      if (!change.hasNote) {
        apply([]);
        return;
      }
      void playerNotesService.getNote(viewerId, target).then(
        (note) => {
          if (alive) apply(note.tags);
        },
        (error: unknown) => {
          if (alive) reportError(error, 'useHudNoteTags.change');
        }
      );
    });
    return () => {
      alive = false;
      stop();
    };
  }, [viewerId, seatKey, enabled, setTags]);

  const tags = held.viewer === viewerId && enabled ? held.tags : null;
  return useCallback((userId: string) => tags?.get(userId) ?? NO_TAGS, [tags]);
}
