/**
 * THE SMARTER HUD IS FOR SEATED PLAYERS ONLY (2026-12-03, lane ENGINE-GAMES).
 *
 * Owner, December 3, 2026: "AUDIENCE NEVER GETS TO SEE THAT STATS, ITS FOR INGAME USE ONLY."
 *
 * /hud/table and /hud/player send another player's statistics ONLY to a caller who HOLDS A SEAT AT THAT TABLE at
 * the moment he asks. The rule is decided here, from the engine's own memory of the table
 * (PlayerHudTable.ts seatedUserIds, filled by ServerTableEngineBase.playerHudSeatHolderIds), never from the client:
 *
 *   caller                                               answer
 *   seated at the table, in a hand or between hands      served
 *   seated and SITTING OUT (still holds the chair)       served: the seat is his until he leaves or is evicted
 *   seated with no chips at a CASH table (rebuy window)  served: the chair is still his
 *   all-in at a tournament table, in the hand dealt      served
 *   an OBSERVER (watching, never seated)                 refused, 403 PLAYER_HUD_NOT_SEATED
 *   a player SEATED AT ANOTHER TABLE                     refused (a seat at one table opens no other)
 *   a WAITING-LIST player                                refused (a list is not a chair)
 *   a BUSTED tournament player not yet stood up          refused (a tournament chair with no chips outside the hand
 *                                                        being dealt is not held)
 *   a tournament player MOVED to another table           refused here (the move takes him out of this roster); he
 *                                                        is served at his new table
 *   beta-listed players who are not seated               refused, at every rollout stage
 *
 * A refused caller is told nothing about the table: not its game, not whether its HUD is off, not its players. The
 * seated check is the first thing tried after the request is admitted and the table is found.
 */
import type { PlayerHudTableRecord } from './PlayerHudTable.js';

export const PLAYER_HUD_NOT_SEATED = 'Only Seated Players Can See This' as const;
export const PLAYER_HUD_NOT_SEATED_STATUS = 403 as const;

/** Does this caller hold a seat at this table right now. */
export function playerHudCallerIsSeated(
  record: Pick<PlayerHudTableRecord, 'seatedUserIds'>,
  userId: string
): boolean {
  return (
    typeof userId === 'string' &&
    userId !== '' &&
    Array.isArray(record.seatedUserIds) &&
    record.seatedUserIds.includes(userId)
  );
}
