/**
 * useTaggedPlayersLobbyMarks - "A Player You Tagged Is Seated Here" On The Cash Lobby (2026-12-06,
 * Smarter HUD wave 3).
 *
 * The viewer tags opponents in their own private notes (the HUD Notes tab, the table's note dialog). The
 * cash lobby marks a game where one of those tagged players is seated now, with the same small lavender
 * tag mark the HUD seat plate wears. No statistic is read or shown in the lobby.
 *
 * THE READS. One narrow read of the viewer's own tagged ids (`player_notes`, ids only, rows whose tags are
 * not empty; owner-only row security), then one read of open seats for those ids through the noted-players
 * filter's reader and its two anonymity gates (notedPlayersFilter.ts: never an anonymous table, never a
 * Lightning pool). They are made when the lobby mounts for a signed-in viewer, when the viewer's notes
 * change on this device, and when the lobby re-reads its board, at most once a minute. No timer.
 *
 * A failed read is reported and leaves no marks: a mark is decoration, and "could not tell" is never
 * shown as "nobody is here" or as "somebody is here".
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../utils/errorReporter';
import { useUserStore } from '../../stores/useUserStore';
import { playerNotesService } from '../../services/PlayerNotesService';
import type { LobbyEntry } from './lobbyEntries';
import { entryNoteKey, seatNoteKey } from './notedPlayersFilter';
import { readNotedSeats } from './useNotedPlayersLobbyFilter';

/** The same ceiling as the seat markers' note read. */
export const TAGGED_IDS_CEILING = 5000;
/** A board refresh re-reads the seats no more often than this. */
export const TAGGED_SEATS_MIN_GAP_MS = 60_000;

/** The viewer's own opponents with at least one tag: ids only. A failed read throws. */
export async function readTaggedTargetIds(viewerId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('player_notes')
    .select('target_user_id')
    .eq('user_id', viewerId)
    .not('target_user_id', 'is', null)
    .not('tags', 'is', null)
    .neq('tags', '{}')
    .limit(TAGGED_IDS_CEILING);
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error('The Tagged Players Read Returned No Rows Array');
  return [
    ...new Set(
      data
        .map((row) => (row as { target_user_id?: string | null }).target_user_id)
        .filter((id): id is string => typeof id === 'string' && !!id && id !== viewerId)
    ),
  ].sort();
}

export interface TaggedPlayersLobbyMarksDeps {
  readIds?: (viewerId: string) => Promise<string[]>;
  readSeats?: typeof readNotedSeats;
  now?: () => number;
}

/**
 * @param boardRead a value that changes each time the lobby re-reads its board.
 * @returns whether a cash entry has a player the viewer tagged seated in it.
 */
export function useTaggedPlayersLobbyMarks(
  boardRead: unknown,
  deps: TaggedPlayersLobbyMarksDeps = {}
): (entry: LobbyEntry) => boolean {
  const storeId = useUserStore((state) => state.user?.id ?? null);
  const viewerId = typeof storeId === 'string' && storeId && storeId !== 'guest' ? storeId : null;
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const [notesSeq, setNotesSeq] = useState(0);
  const [held, setHeld] = useState<{ viewer: string; keys: ReadonlySet<string> } | null>(null);
  const lastRead = useRef<{ viewer: string; at: number; notesSeq: number } | null>(null);
  /** The newest read started; an older answer arriving late is dropped. */
  const readSeq = useRef(0);
  const viewerRef = useRef(viewerId);
  viewerRef.current = viewerId;

  // A tag saved or cleared on this device moves the marks at the next read, not a page later.
  useEffect(() => {
    if (!viewerId) return undefined;
    return playerNotesService.subscribe((change) => {
      if (change.userId === viewerId) setNotesSeq((n) => n + 1);
    });
  }, [viewerId]);

  useEffect(() => {
    if (!viewerId) {
      setHeld(null);
      return undefined;
    }
    const now = (depsRef.current.now ?? Date.now)();
    const last = lastRead.current;
    if (
      last &&
      last.viewer === viewerId &&
      last.notesSeq === notesSeq &&
      now - last.at < TAGGED_SEATS_MIN_GAP_MS
    ) {
      return undefined;
    }
    lastRead.current = { viewer: viewerId, at: now, notesSeq };
    const seq = ++readSeq.current;
    // A board refresh inside the gap must not cancel the read in flight, so staleness is judged by
    // sequence and viewer, not by effect cleanup.
    const stale = () => seq !== readSeq.current || viewerRef.current !== viewerId;
    void (async () => {
      try {
        const ids = await (depsRef.current.readIds ?? readTaggedTargetIds)(viewerId);
        const rows = ids.length ? await (depsRef.current.readSeats ?? readNotedSeats)(ids) : [];
        if (stale()) return;
        const wanted = new Set(ids);
        const keys = new Set<string>();
        for (const row of rows) {
          const key = seatNoteKey(row);
          if (key && row.user_id && wanted.has(row.user_id)) keys.add(key);
        }
        setHeld({ viewer: viewerId, keys });
      } catch (error) {
        if (stale()) return;
        reportError(error, 'useTaggedPlayersLobbyMarks.read');
        // Ask again at the next board read rather than waiting out the gap.
        lastRead.current = null;
        setHeld(null);
      }
    })();
    return undefined;
  }, [viewerId, boardRead, notesSeq]);

  const keys = held && held.viewer === viewerId ? held.keys : null;
  const taggedHere = useCallback(
    (entry: LobbyEntry) => {
      if (!keys || keys.size === 0 || entry.kind !== 'cash') return false;
      const key = entryNoteKey(entry);
      return key !== null && keys.has(key);
    },
    [keys]
  );
  return useMemo(() => taggedHere, [taggedHere]);
}

export default useTaggedPlayersLobbyMarks;
