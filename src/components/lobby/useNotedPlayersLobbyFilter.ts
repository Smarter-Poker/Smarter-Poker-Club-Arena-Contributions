/**
 * useNotedPlayersLobbyFilter - The Lobby's "Players I Have Noted" Filter
 * (2026-12-03).
 *
 * One hook holds the whole filter so the lobby page wires it in a few lines:
 * the choice, the one read, the narrowing and the row marks.
 *
 * THE READ. `table_seats` open seats for the viewer's noted opponent ids
 * (from the shared note feed, optionally one colour), in requests of at most
 * NOTED_SEATS_CHUNK ids. It is made:
 *   - never while the filter is off, signed out, or with no notes;
 *   - when the filter is switched on;
 *   - when the asked-for ids are not covered by the rows already held (a
 *     colour is a subset of "noted", so narrowing to a colour reads nothing);
 *   - when the lobby itself has refreshed its board (`boardRead` moved).
 * There is no timer here and nothing is read per row.
 *
 * A FAILED READ IS NOT "NOBODY IS SEATED". supabase-js resolves a refused
 * request as `{ data: null, error }` (a column the role has no grant on
 * refuses the whole request), so `error` is checked and a null `data` is a
 * failure too. On failure the filter switches itself off, the lobby shows
 * every game, the error is reported and the player is told once.
 *
 * Until the first answer for a choice arrives the board is not narrowed: an
 * empty lobby for half a second would read as "nobody is here".
 *
 * Which games may match at all (never an anonymous table, never a Lightning
 * pool) is decided in notedPlayersFilter.ts.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../utils/errorReporter';
import { useToast } from '../common/Toast';
import {
  effectiveNoteFilter,
  useNoteFilter,
  type NoteFilterOption,
  type NoteFilterValue,
} from '../../hooks/useNoteFilter';
import type { LobbyEntry } from './lobbyEntries';
import {
  NOTED_SEATS_SELECT,
  chunkIds,
  entryNoteKey,
  notedColoursByEntryKey,
  notedIdsFor,
  type NotedSeatRow,
} from './notedPlayersFilter';

export const NOTED_SEATS_FAILED_TOAST =
  'Could Not Check Where Your Noted Players Are Seated. Showing Every Game.';

const NO_COLOURS: readonly string[] = [];

/** Every open seat held by one of `ids`, or a throw. Never a silent empty. */
export async function readNotedSeats(ids: readonly string[]): Promise<NotedSeatRow[]> {
  const answers = await Promise.all(
    chunkIds(ids).map((chunk) =>
      supabase
        .from('table_seats')
        .select(NOTED_SEATS_SELECT)
        .in('user_id', chunk)
        .is('left_at', null)
    )
  );
  const rows: NotedSeatRow[] = [];
  for (const { data, error } of answers) {
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('The Noted Seats Read Returned No Rows Array');
    rows.push(...(data as unknown as NotedSeatRow[]));
  }
  return rows;
}

export interface NotedPlayersLobbyFilter {
  /** What the Filters sheet offers. Empty: render no control at all. */
  options: NoteFilterOption[];
  /** The choice in force ('all' when off). */
  value: NoteFilterValue;
  setValue: (next: NoteFilterValue) => void;
  /** The filter is on (whether or not its answer has arrived). */
  active: boolean;
  /** The board, narrowed when the filter is on and answered; otherwise as given. */
  narrow: (entries: LobbyEntry[]) => LobbyEntry[];
  /** Note colours of the noted players seated in this game; empty when off. */
  coloursFor: (entry: LobbyEntry) => readonly string[];
}

/**
 * @param boardRead a value that changes each time the lobby re-reads its own
 *   board; the seats are read again then, and only while the filter is on.
 */
export function useNotedPlayersLobbyFilter(boardRead: unknown): NotedPlayersLobbyFilter {
  const toast = useToast();
  const { options, noted, viewerId } = useNoteFilter();
  const [choice, setChoice] = useState<NoteFilterValue>('all');
  const value = effectiveNoteFilter(choice, options);
  const ids = useMemo(() => notedIdsFor(noted, value, viewerId), [noted, value, viewerId]);
  const idsKey = ids.join(',');
  const active = value !== 'all' && ids.length > 0;

  /** The last answer: which ids it asked about and at which board read. */
  const [answer, setAnswer] = useState<{
    viewerId: string;
    asked: ReadonlySet<string>;
    boardRead: unknown;
    rows: NotedSeatRow[];
  } | null>(null);
  const answerRef = useRef(answer);
  answerRef.current = answer;
  const idsRef = useRef(ids);
  idsRef.current = ids;

  useEffect(() => {
    if (!active || !viewerId) {
      setAnswer(null);
      return;
    }
    const asking = idsRef.current;
    const held = answerRef.current;
    if (
      held &&
      held.viewerId === viewerId &&
      held.boardRead === boardRead &&
      asking.every((id) => held.asked.has(id))
    ) {
      return;
    }
    let cancelled = false;
    readNotedSeats(asking)
      .then((rows) => {
        if (!cancelled) setAnswer({ viewerId, asked: new Set(asking), boardRead, rows });
      })
      .catch((error) => {
        if (cancelled) return;
        reportError(error, 'useNotedPlayersLobbyFilter.readNotedSeats');
        setChoice('all');
        setAnswer(null);
        toast.error(NOTED_SEATS_FAILED_TOAST);
      });
    return () => {
      cancelled = true;
    };
    // `idsKey` stands for `ids`; `toast` is stable for the life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, viewerId, idsKey, boardRead]);

  /* An answer is usable while it covers every id now asked about, even if a
     fresher one is on its way, so a board refresh never flashes the full
     list. */
  const usable =
    active && answer && answer.viewerId === viewerId && ids.every((id) => answer.asked.has(id))
      ? answer
      : null;
  const matches = useMemo(
    () => (usable ? notedColoursByEntryKey(usable.rows, ids, noted) : null),
    [usable, ids, noted]
  );

  const narrow = useCallback(
    (entries: LobbyEntry[]) => {
      if (!matches) return entries;
      return entries.filter((entry) => {
        const key = entryNoteKey(entry);
        return key !== null && matches.has(key);
      });
    },
    [matches]
  );
  const coloursFor = useCallback(
    (entry: LobbyEntry) => {
      if (!matches) return NO_COLOURS;
      const key = entryNoteKey(entry);
      return (key && matches.get(key)) || NO_COLOURS;
    },
    [matches]
  );

  return { options, value, setValue: setChoice, active, narrow, coloursFor };
}

export default useNotedPlayersLobbyFilter;
