import type { LobbyEntry } from './lobbyEntries';

export interface LobbyRowContext {
  waitlistedIds: Set<string>;
  seatedIds: Set<string>;
  registeredIds: Set<string>;
  favoriteIds: Set<string>;
  onRegister?: (entry: LobbyEntry) => void;
  onUnregister?: (entry: LobbyEntry) => void;
  onSpinJoin?: (entry: LobbyEntry, variant: 'spin' | 'sng') => void;
  onJoinTable?: (entry: LobbyEntry) => void;
  onViewTable?: (entry: LobbyEntry) => void;
  onToggleFavorite?: (tableId: string, next: boolean, kind?: LobbyEntry['kind']) => void;
  onWaitlistToggle?: (tableId: string, joining: boolean) => void;
  onInviteFailed?: (url: string, label: string) => void;
  /** Sender's Share & Invite code for chip clubs (attached as ?i=<CODE> on row invites). */
  inviteCode?: string | null;
  spinTopTierLive?: boolean;
  actionBusy?: boolean;
  /**
   * Why a seat cannot be taken here, when that is true of the whole board
   * rather than of one table.
   *
   * Diamond Arena's ladder is live and visible while funded play is closed:
   * the tables exist, the lobby lists them, and `fn_poker_diamond_buyin`
   * refuses every buy-in with `diamond_cash_not_open` until the arena opens.
   * A Join Table button that always fails is worse than no button, so the card
   * says what is true instead and the secondary still opens the table to
   * watch. Undefined everywhere else, which leaves every chip club as it was.
   */
  seatsClosedLabel?: string;
  /**
   * Why no tournament can be entered here, when that is true of the whole
   * board. Diamond Phase 8: the arena's events are listed while its
   * tournament switch is off and every registration door refuses
   * (`diamond_tournaments_not_open`), so the card says so instead of offering
   * a Register that fails. Undefined for every chip club.
   */
  registrationClosedLabel?: string;
  /**
   * The viewer's noted opponents seated in this game, as note colours, one
   * per player (2026-12-03). Set only while the lobby's Players I Have Noted
   * filter is on, which is the only time the lobby knows who is seated; it
   * answers nothing for an anonymous table or a Lightning pool
   * (notedPlayersFilter.ts). The row prints a post-it per colour.
   */
  notedSeatColours?: (entry: LobbyEntry) => readonly string[];
  /**
   * A player the viewer has tagged in their own private notes is seated in this cash game (Smarter HUD
   * wave 3, 2026-12-06; useTaggedPlayersLobbyMarks.ts). False for a tournament, an anonymous table and a
   * Lightning pool. The row prints one small lavender tag mark; never a statistic.
   */
  taggedSeatHere?: (entry: LobbyEntry) => boolean;
}
export type LobbyPlayerState = 'seated' | 'waitlisted' | 'registered' | null;

export function lobbyPlayerStateOf(entry: LobbyEntry, ctx: LobbyRowContext): LobbyPlayerState {
  if (entry.kind === 'cash') {
    /* A must-move game's row is its Main 1 (R10), but a player in the game
       may be sitting on Main 2 or the feeder. `seatedIds` carries the GAME id
       for every cluster seat (ClubHomePage.loadMyGameStates), so a seat
       anywhere in the game reads Return To Game rather than offering a Join
       to somebody who is already playing (must-move audit, 2026-09-09). */
    if (ctx.seatedIds.has(entry.id) || (entry.game && ctx.seatedIds.has(entry.game.id)))
      return 'seated';
    if (ctx.waitlistedIds.has(entry.id)) return 'waitlisted';
    return null;
  }
  if (ctx.seatedIds.has(entry.id)) return 'seated';
  if (ctx.registeredIds.has(entry.id)) return 'registered';
  if (ctx.waitlistedIds.has(entry.id)) return 'waitlisted';
  return null;
}
