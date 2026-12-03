/**
 * THE POST-IT BESIDE A NAME (2026-12-02).
 *
 * The seat shows a post-it when the viewer holds a private note on that
 * opponent (SeatSlot, Dan 2026-11-04). This is the same glyph drawn inline, so
 * the note is visible wherever the player's name is printed: hand review, the
 * lobby, Find A Player, a profile, a tournament list.
 *
 * Three pieces, smallest first:
 *   PlayerNoteMarker    the glyph. Presentational, never interactive.
 *   useNoteMarkerLookup one hook call per surface; answers "which colour, if
 *                       any, for this player id". A list calls it once and
 *                       asks per row. (src/hooks/useNoteMarkerLookup.ts)
 *   NotedPlayerMark     the glyph for one player id, for a surface with one
 *                       or two names on it.
 *
 * Notes are private to their author, so the lookup is always the signed-in
 * viewer's own (usePlayerNoteMarkers keeps one shared feed per viewer). It
 * never answers for the viewer's own id, and it answers nothing when the
 * surface says its table is anonymous: a marker beside "Player 4" would say
 * who Player 4 is.
 */

import type { CSSProperties } from 'react';
import { useNoteMarkerLookup, type NoteMarkerLookupOptions } from '../../hooks/useNoteMarkerLookup';
import './PlayerNoteMarker.css';

export const PLAYER_NOTE_MARKER_LABEL = 'You Have A Note On This Player';

/** The labels the stylesheet tints. Anything else wears the default brass. */
const TINTED = new Set(['red', 'orange', 'yellow', 'green', 'blue', 'purple']);

export interface PlayerNoteMarkerProps {
  /** The note's colour label ('none', 'red', ...). Unknown labels read brass. */
  color?: string | null;
  /** Rendered edge in px. */
  size?: number;
  className?: string;
}

export function PlayerNoteMarker({ color, size = 14, className }: PlayerNoteMarkerProps) {
  const tint = color && TINTED.has(color) ? ` player-note-marker--${color}` : '';
  return (
    <span
      className={`player-note-marker${tint}${className ? ` ${className}` : ''}`}
      style={
        size === 14
          ? undefined
          : ({ width: size, height: size, '--player-note-size': `${size}px` } as CSSProperties)
      }
      role="img"
      aria-label={PLAYER_NOTE_MARKER_LABEL}
      title={PLAYER_NOTE_MARKER_LABEL}
      data-testid="player-note-marker"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path
          d="M2.2 1.6h11.6c.6 0 1 .4 1 1v8.1L10.7 14.8H2.2c-.6 0-1-.4-1-1V2.6c0-.6.4-1 1-1z"
          fill="var(--sp-note-face, #d6ad52)"
        />
        <path d="M14.8 10.7l-4.1 4.1v-3.1c0-.6.4-1 1-1h3.1z" fill="var(--sp-note-fold, #8a6d2a)" />
        <path
          d="M3.8 5.2h7.4M3.8 7.6h7.4M3.8 10h4.6"
          stroke="var(--sp-note-ink, #2a2208)"
          strokeWidth="1.1"
          strokeLinecap="round"
          fill="none"
        />
      </svg>
    </span>
  );
}

export interface NotedPlayerMarkProps extends NoteMarkerLookupOptions {
  playerId: string | null | undefined;
  size?: number;
  className?: string;
}

/** The post-it for one player, or nothing. */
export function NotedPlayerMark({
  playerId,
  viewerId,
  anonymous,
  size,
  className,
}: NotedPlayerMarkProps) {
  const colorFor = useNoteMarkerLookup({ viewerId, anonymous });
  const color = colorFor(playerId);
  if (color === null) return null;
  return <PlayerNoteMarker color={color} size={size} className={className} />;
}

export default PlayerNoteMarker;
