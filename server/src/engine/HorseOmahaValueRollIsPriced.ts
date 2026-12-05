/**
 * THE VALUE-CLASS ROLLS ARE PRICED (PLO-OWNER lead-13 worker RANDVAL, 2026-12-03; option omahaValueRollIsPriced,
 * default OFF, read `=== true`, scopable per game with horse.omahaGameScope.omahaValueRollIsPriced).
 *
 * WHY. Owner order: a Horse's decision comes from the math, never a roll. After the bluff rolls (B, L4+F, C+R) and the
 * V7 heads-up flop/turn thin-value roll (VALUE2) were priced, the census of lead-13 worker RANDVAL (memory-ON replay of
 * every PLO4/PLO5 Horse postflop decision in hands with a person, Nov 24 - Dec 1; plo-lead7-01TLQer8/l13-randval)
 * still found value-class rolls deciding actions against people every day: the V8 value-raise roll facing a wager
 * (PLO5 33 a day), the V7 thin value on the river, the V2 slowplay check, the T1/T2/T3 persona trap hashes, the V1
 * value leads, the V3 no-third-barrel checks, the V4 dangered check and the V6 river block bet. Each picked bet or
 * check (raise or call) by `fastRandom() < p` or a hash of the hand, with no price.
 *
 * WHAT IT DOES. PLO4/PLO5 cash in the priced scope (table and Lightning, one board, high only, no bomb pot), heads-up.
 * Where one of those rolls would be drawn, no roll; the engine's existing price for the spot decides:
 *   nothing to call, flop or turn   the continuing-range price (HorseOmahaThinValueContinuingRange): the check and
 *                                   every legal size on people's measured answers to a Horse's first wager (his own
 *                                   record -> people -> equilibrium) and the Horse's equity against the holdings
 *                                   that continue; a bet only on an edge over the check larger than its error.
 *   nothing to call, river          the heads-up river opening price (omahaRiverOpeningPeopleVerdict): his range by
 *                                   line cell with exact card removal, his fold per size his own record -> people's
 *                                   population -> equilibrium; the best size that beats the check by more than its
 *                                   margin, else the check.
 *   facing a wager (V8)             a raise at the middle of the roll's size band is proposed and the raise price
 *                                   answers: the flop raise price on the bettor's measured range with people's fold
 *                                   to a raise (omahaFlopRaisePricedRule: its sizes, the call, the fold); the turn and
 *                                   river priced raise rule with the owner's nut rule behind it.
 * The price picks the size; no size is filtered by a share of the pot. Where the spot cannot be priced the roll stands
 * and the receipt `omaha_value_roll_unpriced_<site>` says so. Multiway rolls are untouched (follow-up).
 * Receipts: omaha_value_roll_priced_<site>_<bet|check|raise|call|fold>; per-hand acted receipts
 * omaha_value_roll_priced_bet / _check / _raise / _call / _fold (before null: the price produced the action).
 * Off or unset: byte-identical (same decisions, same draws, no receipt).
 */
/** The value-class roll sites the option prices (HorseLogic.decidePostflop). */
export type OmahaValueRollSite =
  | 'lead'
  | 't1'
  | 't2'
  | 'v2'
  | 't3'
  | 'v3'
  | 'v4'
  | 'v6'
  | 'v7'
  | 'v8';

export const OMAHA_VALUE_ROLL_SITES: readonly OmahaValueRollSite[] = Object.freeze([
  'lead',
  't1',
  't2',
  'v2',
  't3',
  'v3',
  'v4',
  'v6',
  'v7',
  'v8',
]);
