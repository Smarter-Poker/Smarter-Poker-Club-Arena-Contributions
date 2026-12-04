/**
 * useNoteFilter - Narrow A List To The Players I Have Noted (2026-12-03).
 *
 * A viewer who tags opponents with note colours wants to find them again:
 * "show me the players I have a note on", or "show me my red ones". This is
 * the one filter behind that, for any surface that already holds player ids.
 *
 * It reads the viewer's own shared note feed (usePlayerNoteMarkers: one feed
 * per signed-in viewer, however many surfaces read it), so a surface that
 * uses it adds no query, and it asks nothing per row. Notes are private to
 * their author: the answer is always about the signed-in viewer's notes.
 *
 * `options` is EMPTY for a signed-out viewer and for a viewer with no notes
 * at all, and the surface renders no control then. A colour is offered only
 * while the viewer holds a note in it, so no option can narrow to nothing by
 * construction. A stored choice whose option has gone (the last red note was
 * deleted) reads as 'all' through `effectiveNoteFilter`.
 */

import { useCallback, useMemo } from 'react';
import { usePlayerNoteMarkers } from './usePlayerNoteMarkers';
import { useUserStore } from '../stores/useUserStore';

export type NoteFilterValue =
  | 'all'
  | 'noted'
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'blue'
  | 'purple';

export interface NoteFilterOption {
  value: NoteFilterValue;
  label: string;
}

/** The order the note editor prints its colours in (PlayerNotesService NOTE_COLORS). */
const COLOUR_OPTIONS: ReadonlyArray<NoteFilterOption> = [
  { value: 'green', label: 'Green Notes' },
  { value: 'yellow', label: 'Yellow Notes' },
  { value: 'orange', label: 'Orange Notes' },
  { value: 'red', label: 'Red Notes' },
  { value: 'blue', label: 'Blue Notes' },
  { value: 'purple', label: 'Purple Notes' },
];

/** The options a viewer with these notes is offered; empty with no notes. */
export function noteFilterOptions(noted: ReadonlyMap<string, string>): NoteFilterOption[] {
  if (noted.size === 0) return [];
  const used = new Set(noted.values());
  return [
    { value: 'all', label: 'Any Player' },
    { value: 'noted', label: 'Players I Have Noted' },
    ...COLOUR_OPTIONS.filter((option) => used.has(option.value)),
  ];
}

/** The chosen filter, or 'all' when it is no longer on offer. */
export function effectiveNoteFilter(
  chosen: NoteFilterValue,
  options: ReadonlyArray<NoteFilterOption>
): NoteFilterValue {
  return options.some((option) => option.value === chosen) ? chosen : 'all';
}

/** Does a player whose note colour is `color` (null: no note) pass `filter`? */
export function passesNoteFilter(filter: NoteFilterValue, color: string | null): boolean {
  if (filter === 'all') return true;
  if (color === null) return false;
  return filter === 'noted' || color === filter;
}

export interface NoteFilter {
  /** What to offer; empty means render no control at all. */
  options: NoteFilterOption[];
  /** The viewer's note colour on a player, or null. Never the viewer's own id. */
  colorFor: (playerId: string | null | undefined) => string | null;
  /** The shared feed's own map (opponent id -> colour label); empty signed out. */
  noted: ReadonlyMap<string, string>;
  /** The signed-in viewer, or null. */
  viewerId: string | null;
}

export function useNoteFilter(): NoteFilter {
  const storeId = useUserStore((state) => state.user?.id ?? null);
  // Only a real id opens the feed: never an empty string or the guest seat.
  const viewerId = typeof storeId === 'string' && storeId && storeId !== 'guest' ? storeId : null;
  const noted = usePlayerNoteMarkers(viewerId);
  const options = useMemo(() => (viewerId ? noteFilterOptions(noted) : []), [viewerId, noted]);
  const colorFor = useCallback(
    (playerId: string | null | undefined) => {
      if (!viewerId || !playerId || playerId === viewerId) return null;
      return noted.get(playerId) ?? null;
    },
    [viewerId, noted]
  );
  return { options, colorFor, noted, viewerId };
}

export default useNoteFilter;
