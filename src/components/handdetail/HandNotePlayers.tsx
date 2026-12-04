/**
 * NOTE THIS PLAYER, FROM A HAND (2026-12-03).
 *
 * A player reviewing a hand sees something worth remembering about an
 * opponent, and until this date had to go back to a table to write it down.
 * This is one row per opponent in the hand with one action: Note This Player,
 * or Add To Note when the viewer already holds a note on them. It opens the
 * one app-level note editor (usePlayerNoteDialogStore) with a first line that
 * says which hand it was and what the opponent did in it
 * (lib/handNotePrefill). The editor seeds a new note with that line, appends
 * it to an existing one, and writes nothing until the player saves.
 *
 * WHY A SECTION OF ITS OWN, NOT A BUTTON ON EACH ACTION ROW. The rundown's
 * action rows are 27 pixels tall and a player has several; the showdown rows
 * clip their name cell. The tap-to-open study of 2026-12-02 measured both and
 * found neither can hold a 44 by 44 pixel target. One row per opponent, each
 * with its own full-size key, is the smallest thing that can.
 *
 * WHO IS NEVER OFFERED:
 *   - nobody on a hand from an anonymous table (the caller's flag or the
 *     model's own): a note door beside "Player 4" would be a way to find out
 *     who Player 4 is, and a seat-named row is skipped even without the flag;
 *   - the viewer's own seat;
 *   - a signed-out reader (a shared replay link opens for anybody).
 *
 * The viewer is the signed-in player from the user store, never the hand
 * view's `currentUserId`, which on a shared replay is the sender.
 */

import { useNoteMarkerLookup } from '../../hooks/useNoteMarkerLookup';
import { isAnonymousSeatName } from '../../lib/anonymousHand';
import { handNotePrefill } from '../../lib/handNotePrefill';
import { useOpenPlayerNote } from '../../stores/usePlayerNoteDialogStore';
import { useUserStore } from '../../stores/useUserStore';
import type { ReplayModel } from '../../utils/handReplay';
import { PlayerNoteMarker } from '../common/PlayerNoteMarker';
import './HandDetailView.css';
import './HandNotePlayers.css';

export interface HandNotePlayersProps {
  model: ReplayModel;
  /** The hand was dealt at an anonymous table: offer nobody. */
  anonymousTable?: boolean;
  /**
   * `detail` sits in the rundown (HandDetailView); `summary` sits in the
   * Previous Hand summary, whose sections are unframed.
   */
  variant?: 'detail' | 'summary';
}

export function HandNotePlayers({
  model,
  anonymousTable = false,
  variant = 'detail',
}: HandNotePlayersProps) {
  const storeId = useUserStore((state) => state.user?.id ?? null);
  const viewerId = typeof storeId === 'string' && storeId && storeId !== 'guest' ? storeId : null;
  const anonymous = anonymousTable || model.anonymousTable === true;
  const noteColorFor = useNoteMarkerLookup({ viewerId, anonymous });
  const openNote = useOpenPlayerNote();

  if (!viewerId || anonymous) return null;
  const opponents = model.players.filter(
    (player) =>
      !!player.userId && player.userId !== viewerId && !isAnonymousSeatName(player.username)
  );
  if (!opponents.length) return null;

  const summary = variant === 'summary';
  return (
    <section
      className={`hnp ${summary ? 'hdm-showdown' : 'hdv__showdown'}`}
      aria-label="Take A Note"
      data-testid="hand-note-players"
    >
      <header className={summary ? 'hdm-section-head' : 'hdv__section-head'}>
        <span>Take A Note</span>
        <span className="hnp__private">Private To You</span>
      </header>
      {opponents.map((player) => {
        const noteColor = noteColorFor(player.userId);
        const name = player.username || 'Player';
        const action = noteColor === null ? 'Note This Player' : 'Add To Note';
        return (
          <div className="hnp__row" key={player.userId}>
            <span className="hnp__who">
              <span className="hdv__pos">{player.position}</span>
              <span className="hnp__name">
                {noteColor !== null && <PlayerNoteMarker color={noteColor} size={12} />}
                {name}
              </span>
            </span>
            <button
              type="button"
              className="hnp__key"
              aria-label={`${action}: ${name}`}
              onClick={() =>
                openNote({
                  targetUserId: player.userId,
                  targetName: name,
                  targetAvatar: player.avatarUrl ?? null,
                  prefill: handNotePrefill(model, player.userId),
                })
              }
            >
              {action}
            </button>
          </div>
        );
      })}
    </section>
  );
}

export default HandNotePlayers;
