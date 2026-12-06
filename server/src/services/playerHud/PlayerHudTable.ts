/**
 * THE SMARTER HUD: WHAT THE READ PATH KNOWS ABOUT A TABLE (2026-12-03, lane ENGINE-READ).
 *
 * The record GameServer.playerHudTable hands to handlers/playerHud.ts, made only of what the engine already holds
 * in memory (no database read): the ruleset being dealt, whether it is a tournament table and the public category
 * fields of that tournament's row, the user ids in the chairs, and the count of hands this engine has dealt at the
 * table. It carries user ids and nothing else about a player: no kind of player, no name, no stack, no hand.
 *
 * playerHudFormatOf below is THE ONE CLASSIFIER of a table's format: the read path calls it on this record and the
 * recorder (PlayerHudFormatStore.ts playerHudGroupForTournamentRow) calls it on the same tournament row, so a hand
 * is always counted under the format the handler will ask for (review M6).
 */
import type { PlayerHudFormat } from './PlayerHudContract.js';

/** The category fields of a tournament row (tournaments.format_contract, variant, tournament_type, satellite
 *  target). Read from the tournament manager's loaded row. */
export interface PlayerHudTournamentRow {
  format_contract?: unknown;
  variant?: unknown;
  tournament_type?: unknown;
  satellite_target_id?: unknown;
  satellite_target?: unknown;
}

export interface PlayerHudTableRecord {
  /** the ruleset in play ('nlh', 'plo4', 'plo5', ...) */
  variant: string;
  tournament: boolean;
  /** null for a cash table, and for a tournament table whose manager has not loaded its row yet */
  tournamentRow: PlayerHudTournamentRow | null;
  /**
   * the user ids that HOLD A SEAT at the table (ServerTableEngineBase.playerHudSeatHolderIds): every chair of the
   * roster, sitting out included, less a tournament chair with no chips that is not in the hand being dealt (a
   * busted player not yet stood up). Observers, waiting-list players and players moved to another table are never
   * in it. For a Lightning room: the players of the hand the room is shown.
   */
  seatedUserIds: string[];
  /**
   * the key the club's HUD off switch is stored under (PlayerHudTableSwitch.ts): the table's cash game id
   * (`tables.cluster_id`) when it has one, else the table id; for a Lightning room, its cluster's game id.
   */
  hudSwitchKey?: string | null;
  /** hands dealt at this table by this engine (a count, used only to tell one hand from the next) */
  handCount: number;
  /**
   * a Lightning room: the id of the hand it is being shown now (a room is dealt a new hand, with other players,
   * every time; there is no hand count). Used only to tell one hand from the next.
   */
  handId?: string;
  /**
   * true when the table or Lightning cluster deals anonymous seats (`is_anonymous === true`); `/hud/table` and
   * `/hud/player` refuse with `HUD Is Off At This Table` before entitlement so seat masks are never deanonymized.
   */
  anonymous?: boolean;
}

const text = (x: unknown): string => (typeof x === 'string' ? x.trim() : '');

/**
 * The format of a table.
 * - not a tournament table: 'cash';
 * - format_contract 'spin-v1' (or, for a row without a recorded contract, variant 'spin' or type 'SPIN'): 'spin';
 * - a satellite: variant = 'satellite' OR upper(tournament_type) = 'SATELLITE' OR a satellite target is set
 *   (CLAUDE.md's rule), or the recorded contract 'seat-first-satellite-v1': 'satellite';
 * - format_contract 'sng-v1' (or variant 'sng' / type 'SNG' without a contract): 'sng';
 * - anything else, including a tournament table whose row is not loaded yet: 'tournament'.
 * A spin is tested first because a spin is never a satellite (TournamentBrainContext keeps the same order).
 */
export function playerHudFormatOf(record: {
  tournament: boolean;
  tournamentRow: PlayerHudTournamentRow | null;
}): PlayerHudFormat {
  if (!record.tournament) return 'cash';
  const row = record.tournamentRow;
  if (!row) return 'tournament';
  const contract = text(row.format_contract);
  const variant = text(row.variant).toLowerCase();
  const type = text(row.tournament_type).toUpperCase();
  if (contract === 'spin-v1' || (!contract && (variant === 'spin' || type === 'SPIN')))
    return 'spin';
  if (
    variant === 'satellite' ||
    type === 'SATELLITE' ||
    (row.satellite_target_id !== null && row.satellite_target_id !== undefined) ||
    text(row.satellite_target) !== '' ||
    contract === 'seat-first-satellite-v1'
  )
    return 'satellite';
  if (contract === 'sng-v1' || (!contract && (variant === 'sng' || type === 'SNG'))) return 'sng';
  return 'tournament';
}
