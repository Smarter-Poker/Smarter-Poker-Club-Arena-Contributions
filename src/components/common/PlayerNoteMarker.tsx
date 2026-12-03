/**
 * THE POST-IT BESIDE A NAME (2026-12-02).
 *
 * The seat shows a post-it when the viewer holds a private note on that
 * opponent (SeatSlot, Dan 2026-11-04). This is the same glyph drawn inline, so
 * the note is visible wherever the player's name is printed: hand review, the
 * lobby, Find A Player, a profile, a tournament list.
 *
 * Three pieces, smallest first:
 *   PlayerNoteMarker    the glyph. Presentational unless given `onOpen`.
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
 *
 * TAP TO OPEN (2026-12-02). Given `onOpen` (or `opensNote` on
 * NotedPlayerMark), the post-it carries a real button that opens the
 * viewer's note on that player in the one app-level note dialog
 * (PlayerNoteDialogHost). The glyph and its inline box are unchanged: the
 * button is laid over them, absolutely positioned and 44 by 44 pixels, so it
 * adds a tap target and no layout. A surface whose row is itself a button or
 * a link never passes `onOpen`: a button may not sit inside another, and the
 * tap there belongs to the row. The table seat's post-it is a different
 * element (SeatSlot) and stays non-interactive.
 */

import { useCallback } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { useNoteMarkerLookup, type NoteMarkerLookupOptions } from '../../hooks/useNoteMarkerLookup';
import { useOpenPlayerNote } from '../../stores/usePlayerNoteDialogStore';
import './PlayerNoteMarker.css';

export const PLAYER_NOTE_MARKER_LABEL = 'You Have A Note On This Player';

/** The tappable post-it's name: "Open Your Note On <name>". */
export function openNoteLabel(name?: string | null): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  return trimmed ? `Open Your Note On ${trimmed}` : 'Open Your Note On This Player';
}

/** The row's own handlers never see a tap meant for the post-it. */
const keepToMarker = (event: MouseEvent | PointerEvent | KeyboardEvent) => {
  event.stopPropagation();
};

/** The labels the stylesheet tints. Anything else wears the default brass. */
const TINTED = new Set(['red', 'orange', 'yellow', 'green', 'blue', 'purple']);

export interface PlayerNoteMarkerProps {
  /** The note's colour label ('none', 'red', ...). Unknown labels read brass. */
  color?: string | null;
  /** Rendered edge in px. */
  size?: number;
  className?: string;
  /**
   * Makes the post-it a button that opens the note. Leave it out wherever the
   * row is itself a button or a link: never a button inside another.
   */
  onOpen?: () => void;
  /** The noted player's name, for the button's label. */
  playerName?: string | null;
}

export function PlayerNoteMarker({
  color,
  size = 14,
  className,
  onOpen,
  playerName,
}: PlayerNoteMarkerProps) {
  const tint = color && TINTED.has(color) ? ` player-note-marker--${color}` : '';
  const interactive = typeof onOpen === 'function';
  return (
    <span
      className={`player-note-marker${tint}${interactive ? ' player-note-marker--opens' : ''}${
        className ? ` ${className}` : ''
      }`}
      style={
        size === 14
          ? undefined
          : ({ width: size, height: size, '--player-note-size': `${size}px` } as CSSProperties)
      }
      // An image has no interactive children, so the button carries the name.
      role={interactive ? undefined : 'img'}
      aria-label={interactive ? undefined : PLAYER_NOTE_MARKER_LABEL}
      title={interactive ? undefined : PLAYER_NOTE_MARKER_LABEL}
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
      {/* Centred on the glyph and positioned against it, so it scrolls and
          moves with it on every surface. A name cell that clips (an ellipsis)
          clips this too, which is why only surfaces measured to leave the
          whole 44 by 44 square tappable pass `onOpen` (the render spec
          tests/e2e/css/note-markers-fit-their-rows.spec.ts holds them to it). */}
      {interactive && (
        <button
          type="button"
          className="player-note-marker__open"
          aria-label={openNoteLabel(playerName)}
          title={openNoteLabel(playerName)}
          data-testid="player-note-marker-open"
          onPointerDown={keepToMarker}
          onMouseDown={keepToMarker}
          onKeyDown={keepToMarker}
          onClick={(event) => {
            event.stopPropagation();
            event.preventDefault();
            onOpen();
          }}
        />
      )}
    </span>
  );
}

export interface NotedPlayerMarkProps extends NoteMarkerLookupOptions {
  playerId: string | null | undefined;
  size?: number;
  className?: string;
  /**
   * Tap the post-it to open the note. Only where the row is not itself a
   * button or a link (see PlayerNoteMarker's `onOpen`).
   */
  opensNote?: boolean;
  /** The noted player's name and portrait, for the button and the editor. */
  playerName?: string | null;
  playerAvatar?: string | null;
}

/** The post-it for one player, or nothing. */
export function NotedPlayerMark({
  playerId,
  viewerId,
  anonymous,
  size,
  className,
  opensNote = false,
  playerName,
  playerAvatar,
}: NotedPlayerMarkProps) {
  const colorFor = useNoteMarkerLookup({ viewerId, anonymous });
  const openNote = useOpenPlayerNote();
  const color = colorFor(playerId);
  if (color === null || !playerId) return null;
  return (
    <PlayerNoteMarker
      color={color}
      size={size}
      className={className}
      playerName={playerName}
      onOpen={
        opensNote
          ? () =>
              openNote({
                targetUserId: playerId,
                targetName: playerName,
                targetAvatar: playerAvatar,
              })
          : undefined
      }
    />
  );
}

/**
 * For a list that asks the lookup per row: returns the `onOpen` for one
 * player, to pass to PlayerNoteMarker.
 */
export function useNoteMarkerOpener(): (
  playerId: string | null | undefined,
  playerName?: string | null,
  playerAvatar?: string | null
) => (() => void) | undefined {
  const openNote = useOpenPlayerNote();
  return useCallback(
    (playerId, playerName, playerAvatar) =>
      playerId
        ? () =>
            openNote({ targetUserId: playerId, targetName: playerName, targetAvatar: playerAvatar })
        : undefined,
    [openNote]
  );
}

export default PlayerNoteMarker;
