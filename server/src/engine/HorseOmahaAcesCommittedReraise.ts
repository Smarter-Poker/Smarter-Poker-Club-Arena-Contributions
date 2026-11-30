/**
 * omahaAcesReraiseWhenCommitted (default OFF; PLO-OWNER lead-11 lane ACES, 2026-11-29). PLO4/PLO5 cash (tables and
 * Lightning), high only, one board, no bomb pot, preflop.
 *
 * OWNER ORDER 2026-11-28 6:50 PM Chicago: "if horses can get there entire stack in pre flop with aces they should be,
 * I've seen them just calling 3 bets (even in position) instead of getting it all in pre."
 *
 * WHAT IT DOES. The node's final answer is a CALL of a pair of aces (two or more aces in the hand) facing two or more
 * raises (a 3-bet, a 4-bet, a 5-bet or later), the engine offers a raise, and somebody still in the hand has chips
 * behind to answer it. The pot-size re-raise is R = min(the engine's maximum raise, the pot raise, the effective
 * stack), never below the minimum raise. Where that re-raise COMMITS the stack it replaces the call (the all-in when R
 * is the Horse's whole stack). In and out of position alike; heads-up or with a field.
 *
 * THE COMMIT PRICE (no constant is tuned). Effective stack E = min(the Horse's chips + chips in front, the largest
 * total of a live opponent). After the re-raise is called the pot is P2 = pot + (R - own bet) + (R - current bet) and
 * the chips left behind are B = E - R. If the opponent then moves in, the Horse calls B to win P2 + 2B: it needs
 * equity B / (P2 + 2B). That price is at most 1/3 exactly when B <= P2 (the stack-to-pot ratio after the re-raise is
 * 1 or less). A pair of aces is never below 1/3 against the hands people show after re-raising preflop (measured:
 * lane BUILD.md, equity of every shown Horse aces hand of the measurement against OMAHA_RAISE_RANGE_COMPOSITION, the
 * people-shown 3-bet / 4-bet / 5-bet ranges), so after such a re-raise the aces never fold to the shove: the re-raise
 * puts the stack in, and the chips go in now rather than on the flop. Deeper than that (B > P2) the re-raise does not
 * commit the stack and the call stands: this option never changes it.
 *
 * MEASURED (public data only, the Horse's cards only where it showed them at showdown; lane l11-aces BUILD.md): over
 * 14 days to 2026-11-29 the Horses that later showed aces CALLED most of the time where the pot re-raise would have
 * put the effective stack all in, facing a 4-bet or more, in and out of position (table in BUILD.md, n per cell).
 *
 * Changes only a call into a raise. A decision that omahaPreflopJamFacingReraiseIsPriced priced (its receipt on the
 * decision) stands: one owner per cell. PUBLIC INFORMATION ONLY: the Horse's own hole cards, the public action
 * history, chips and seats. The same rule against every opponent. Pure: no opponent memory, no draw from the brain's
 * random stream, no equity sampling. PLO6, PLO8, hold'em and tournaments are never in scope (byte-identical).
 */
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { preflopRaiseCount } from './HorseOmahaReraisedPot.js';
import { omahaIsTournamentMode } from './HorseOmahaTournamentScope.js';

export const OMAHA_ACES_COMMITTED_VARIANTS: ReadonlySet<string> = new Set(['plo4', 'plo5']);

/**
 * The stack-to-pot ratio after the re-raise is called at or under which the re-raise commits the stack: B <= P2 makes
 * the call of the shove that follows cost at most 1/3 of the final pot (B / (P2 + 2B) <= 1/3). Derived, not tuned.
 */
export const OMAHA_ACES_COMMIT_SPR = 1;

export interface OmahaAcesCommittedSpot {
  variant: string;
  /** preflop raises the Horse faces (2 = a 3-bet) */
  raises: number;
  /** the Horse acts after the last raiser on every later street */
  inPosition: boolean;
  /** live opponents (all in or not), the Horse excluded */
  liveOpponents: number;
  /** effective stack in chips: min(own chips + own bet, the largest live opponent total) */
  effective: number;
  /** the re-raise-to the option would make */
  raiseTo: number;
  /** pot after the re-raise is called */
  potAfter: number;
  /** effective chips behind after the re-raise is called */
  behind: number;
  /** the Horse's whole stack (chips + bet): raising to it is the all-in */
  allIn: number;
  /** behind <= OMAHA_ACES_COMMIT_SPR * potAfter */
  commits: boolean;
}

function order(seat: number, dealerSeat: number | undefined): number {
  const d = seat - (dealerSeat ?? 0);
  return d <= 0 ? d + 1024 : d;
}

/** The spot, or null out of scope (not aces, fewer than two raises, no legal raise, nobody to answer). */
export function omahaAcesCommittedSpot(
  player: SeatPlayer,
  gs: HorseGameStateV2
): OmahaAcesCommittedSpot | null {
  try {
    if (String(gs.stage ?? '') !== 'preflop') return null;
    const variant = String(gs.gameVariant ?? '').toLowerCase();
    if (!OMAHA_ACES_COMMITTED_VARIANTS.has(variant)) return null;
    const hole = player.cards ?? [];
    if (hole.length !== (variant === 'plo4' ? 4 : 5)) return null;
    if (hole.filter((c) => c.rank === 'A').length < 2) return null;
    if (omahaIsTournamentMode(gs)) return null;
    if (gs.bombPot === true || gs.allInOrFold === true) return null;
    if ((gs.boardCount ?? 1) > 1 || gs.communityCards2?.length || gs.communityCards3?.length)
      return null;
    if (gs.variantRules?.splitLow8OrBetter === true) return null;
    const bb = Number(gs.bigBlind);
    if (!(bb > 0)) return null;
    const stack = Number.isFinite(player.stack) ? Math.max(0, player.stack) : 0;
    const heroBet = Number.isFinite(player.bet) ? Math.max(0, player.bet ?? 0) : 0;
    const toCall = Number.isFinite(gs.toCall)
      ? Math.max(0, gs.toCall as number)
      : Math.max(0, (gs.currentBet || 0) - heroBet);
    if (toCall <= 0.005 || stack <= toCall + 0.005) return null;
    const legal = Array.isArray(gs.legalActions) ? gs.legalActions : null;
    if (legal && !legal.includes('raise') && !legal.includes('all_in')) return null;
    // The engine names no raise range when the only re-raise left is the whole stack (it offers fold, call,
    // all_in): then the re-raise is the all-in.
    const ranged =
      Number.isFinite(gs.maxRaiseTo) &&
      Number.isFinite(gs.minRaiseTo) &&
      (gs.maxRaiseTo as number) >= (gs.minRaiseTo as number);
    if (!ranged && !(legal && legal.includes('all_in'))) return null;
    const pot = Number(gs.pot);
    if (!(pot > 0)) return null;
    const history = gs.actionHistory ?? [];
    const raises = preflopRaiseCount(history);
    if (raises < 2) return null;
    let raiserSeat = -1;
    for (const a of history) {
      if (a.stage !== 'preflop' || a.seat === player.seat) continue;
      if (a.action === 'raise' || a.action === 'bet' || a.action === 'all_in') raiserSeat = a.seat;
    }
    if (raiserSeat < 0) return null;
    const live = (gs.players ?? []).filter(
      (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
    );
    if (!live.some((p) => !p.is_all_in && Number.isFinite(p.stack) && p.stack > 0.005)) return null;
    const allIn = heroBet + stack;
    const widest = Math.max(
      ...live.map((p) => Math.max(0, p.stack ?? 0) + Math.max(0, p.bet ?? 0))
    );
    const effective = Math.min(allIn, widest);
    const currentBet = heroBet + toCall;
    const potRaiseTo = currentBet + pot + toCall;
    const raiseTo = ranged
      ? Math.max(gs.minRaiseTo as number, Math.min(gs.maxRaiseTo as number, potRaiseTo, effective))
      : allIn;
    if (!(raiseTo > currentBet + 0.005) || raiseTo > allIn + 0.005) return null;
    const potAfter =
      pot + (raiseTo - heroBet) + Math.max(0, Math.min(raiseTo, widest) - currentBet);
    const behind = Math.max(0, effective - raiseTo);
    return {
      variant,
      raises,
      inPosition: order(player.seat, gs.dealerSeat) > order(raiserSeat, gs.dealerSeat),
      liveOpponents: live.length,
      effective,
      raiseTo,
      potAfter,
      behind,
      allIn,
      commits: behind <= 0.005 || behind <= OMAHA_ACES_COMMIT_SPR * potAfter,
    };
  } catch {
    return null;
  }
}

/**
 * omahaAcesReraiseWhenCommitted: with the option on, a final call of aces facing a 3-bet or more becomes the pot-size
 * re-raise (the all-in when it is the whole stack) where that re-raise commits the stack. Everything else is returned
 * untouched (the same object).
 */
export function omahaAcesCommittedReraiseRule<D extends { action: string; amount?: number | null }>(
  decision: D,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  on: boolean
): D {
  if (!on || decision.action !== 'call') return decision;
  try {
    // one owner per cell: a call the three-way pricing judged is that option's verdict
    if ((decision as { omahaPreflopThreeWay?: unknown }).omahaPreflopThreeWay != null)
      return decision;
    const spot = omahaAcesCommittedSpot(player, gs);
    if (!spot || !spot.commits) return decision;
    const legal = Array.isArray(gs.legalActions) ? gs.legalActions : null;
    const out = { ...decision } as D;
    if (spot.raiseTo >= spot.allIn - 0.005 && (!legal || legal.includes('all_in'))) {
      out.action = 'all_in';
      delete out.amount;
    } else {
      if (legal && !legal.includes('raise')) return decision;
      out.action = 'raise';
      out.amount = Math.round(spot.raiseTo * 100) / 100;
    }
    return out;
  } catch {
    return decision;
  }
}

/**
 * omahaAcesFoldReraisesWhenCommitted (default OFF; PLO-OWNER lead-11 lane ACES-FOLDS, 2026-11-29): the FOLD twin of
 * omahaAcesReraiseWhenCommitted. Same owner order, same commit zone. The serving engine folds aces facing a 4-bet in
 * that zone on its strength-percentile bar ("raises >= 3: jam or fold on true premiums", HorsePreflop) or the V38
 * price refusal; a fold of aces whose pot re-raise commits the stack is never right when the re-raise is worth more
 * than nothing even if he always calls:
 *   heads-up only (one live opponent, the measured floor is a heads-up floor);
 *   the share of the final all-in pot the Horse still has to put in, (E - own bet) / (pot + (E - own bet) + (E - his
 *   bet)), is at most OMAHA_ACES_EQUITY_FLOOR, the lowest equity measured for a shown Horse aces hand against the
 *   people-shown re-raising ranges (0.470). Then EV(re-raise) >= floor x final pot - chips added >= 0 = EV(fold).
 * A fold that is the Horse's own VPIP-floor limp folding to a raise is never touched (owner ruling).
 */
export const OMAHA_ACES_EQUITY_FLOOR = 0.47;

export function omahaAcesFoldCommittedReraiseRule<
  D extends { action: string; amount?: number | null },
>(decision: D, player: SeatPlayer, gs: HorseGameStateV2, on: boolean): D {
  if (!on || decision.action !== 'fold') return decision;
  try {
    if ((decision as { omahaPreflopThreeWay?: unknown }).omahaPreflopThreeWay != null)
      return decision;
    if ((gs as { ownVpipFloorLimpThisHand?: unknown }).ownVpipFloorLimpThisHand === true)
      return decision;
    const spot = omahaAcesCommittedSpot(player, gs);
    if (!spot || !spot.commits || spot.liveOpponents !== 1) return decision;
    const heroBet = Number.isFinite(player.bet) ? Math.max(0, player.bet ?? 0) : 0;
    const opp = (gs.players ?? []).find(
      (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
    );
    if (!opp) return decision;
    const oppBet = Math.max(0, opp.bet ?? 0);
    const added = spot.effective - heroBet;
    const finalPot = Number(gs.pot) + added + Math.max(0, spot.effective - oppBet);
    if (!(finalPot > 0) || added / finalPot > OMAHA_ACES_EQUITY_FLOOR) return decision;
    const legal = Array.isArray(gs.legalActions) ? gs.legalActions : null;
    const out = { ...decision } as D;
    if (spot.raiseTo >= spot.allIn - 0.005 && (!legal || legal.includes('all_in'))) {
      out.action = 'all_in';
      delete out.amount;
    } else {
      if (legal && !legal.includes('raise')) return decision;
      out.action = 'raise';
      out.amount = Math.round(spot.raiseTo * 100) / 100;
    }
    return out;
  } catch {
    return decision;
  }
}
