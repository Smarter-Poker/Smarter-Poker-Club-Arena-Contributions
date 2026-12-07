/**
 * THE SMARTER HUD SEAT BOX (owner request, December 7, 2026).
 *
 * Dan, verbatim: "when a player has the 'HUD ON' IT REPLACES THE AVATAR, WITH A BOX ABOVE THE NAME AND TOTALS ...
 * WITH THE NEW BOX BEING THE HUD AND LISTING ALL CRITICAL INFO AND DATA, INSTEAD OF JUST 2 DATA POINTS". He
 * approved the mockup without a portrait inside the box ("remove the avatar"), with every number in a fixed cell
 * ("numbers should never ever appear outside the box/frame"), taller boxes with larger type ("height only, not
 * width"), and then: "publish this, but again, only turn it on for me until I approve it for others to use".
 *
 * So the box is shown ONLY to the viewers on HUD_SEAT_BOX_VIEWERS. Everyone else keeps the seat plate exactly as
 * it was. Approving it for others is adding their user id here, or replacing this list with a wider rule.
 *
 * WHAT IT SHOWS. A player type (NIT, TAG, LAG, FISH, or NEW while the sample is thin), the hand count, and up to
 * six statistics in fixed cells: VPIP, PFR, 3-Bet, Aggression, Flop C-Bet and Went To Showdown where the game
 * keeps them (the engine accepts a six-statistic plate since the same day; an engine that does not yet refuses
 * it, and the table then shows the default four). Rates only, never advice (contract rule 3): the type is a
 * name for what the numbers already say.
 */
import { hudStatBand } from './hudStatRanges';
import type { PlayerHudSeat, PlayerHudStat, PlayerHudTone } from './playerHudTypes';

/** The viewers who see the seat box instead of the plate. Owner order 2026-12-07: his account only. */
export const HUD_SEAT_BOX_VIEWERS: ReadonlySet<string> = new Set([
  // kingfish: the owner's playing account, the only account on the Smarter HUD beta list.
  '47965354-0e56-43ef-931c-ddaab82af765',
]);

export function hudSeatBoxFor(viewerId: string | null | undefined): boolean {
  return !!viewerId && HUD_SEAT_BOX_VIEWERS.has(viewerId);
}

/** The engine's ceiling on one plate (server PlayerHudFormatBuilder.PLAYER_HUD_PLATE_MAX). */
export const HUD_SEAT_BOX_MAX = 6;

/** The statistics the box asks for, in the order it prints them: top row, then bottom row. */
export const HUD_SEAT_BOX_IDS = ['vpip', 'pfr', 'threeBet', 'af', 'cbetFlop', 'wtsd'] as const;

/** The box's ids for one game: the six where the game keeps them, then the game's own list to fill. */
export function hudSeatBoxIdsFrom(allowed: readonly string[]): string[] | undefined {
  if (allowed.length === 0) return undefined;
  const ids: string[] = HUD_SEAT_BOX_IDS.filter((id) => allowed.includes(id));
  for (const id of allowed) {
    if (ids.length >= HUD_SEAT_BOX_MAX) break;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The cell names. Four characters at most, so every name fits its cell with its arrow (2026-12-07 measure). */
const BOX_LABEL: Record<string, string> = {
  vpip: 'VPIP',
  pfr: 'PFR',
  threeBet: '3BET',
  af: 'AGG',
  cbetFlop: 'CBET',
  wtsd: 'WTSD',
  wsd: 'WSD',
  foldTo3Bet: 'F3B',
  fourBet: '4BET',
  open: 'OPEN',
  limp: 'LIMP',
  coldCall: 'CC',
  blindFoldToRaise: 'BFR',
  foldToCbetFlop: 'FCB',
  shove: 'SHOV',
  callShove: 'CSHV',
  restealShove: 'RSHV',
  foldBbToRaise: 'FBB',
};

export function hudSeatBoxLabel(stat: Pick<PlayerHudStat, 'id' | 'label'>): string {
  const own = BOX_LABEL[stat.id];
  if (own) return own;
  return stat.label
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 4);
}

export type HudSeatBoxType = 'NIT' | 'TAG' | 'LAG' | 'FISH' | 'NEW';

/** Under this many hands the box calls the player NEW and prints its numbers grey (the engine's "fair" sample). */
export const HUD_SEAT_BOX_FAIR_HANDS = 100;

/**
 * The player type, from the same bands that colour the numbers (hudStatRanges.ts), so the label can never
 * disagree with the arrows beside it. Tight or loose is VPIP; passive is PFR below its band without Aggression
 * above its band.
 */
export function hudSeatBoxType(seat: Pick<PlayerHudSeat, 'hands' | 'plate'>): HudSeatBoxType {
  if (!(seat.hands >= HUD_SEAT_BOX_FAIR_HANDS)) return 'NEW';
  const tone = (id: string): PlayerHudTone | null => {
    const stat = seat.plate.find((s) => s.id === id);
    return stat ? hudStatBand(stat).tone : null;
  };
  const vpip = tone('vpip');
  if (!vpip) return 'NEW';
  const pfr = tone('pfr');
  const agg = tone('af');
  const passive = pfr === 'low' && agg !== 'high';
  if (vpip === 'high') return passive ? 'FISH' : 'LAG';
  if (vpip === 'low') return passive ? 'NIT' : 'TAG';
  return passive ? 'FISH' : 'TAG';
}
