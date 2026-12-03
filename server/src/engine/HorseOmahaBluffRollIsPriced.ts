/**
 * omahaRiverBluffRollIsPriced and omahaFlopTurnBluffRollIsPriced (PLO-OWNER lead-11 lane bluff 2026-11-29, each
 * default OFF, read `=== true`, switched and judged apart).
 *
 * Owner order (Dan, 2:12 PM CST Nov 29): "CHECK, VERIFY AND IF NECESSARY UPGRADE ENHANCE AND OPTIMIZE THE HORSE BLUFFS
 * IN PLO4 AND PLO5 (IN QUALIFIED SPOTS, IT SHOULD NEVER BE RANDOM)".
 *
 * In PLO4/PLO5 cash (one board, high only, no bomb pot, pot limit) with nothing to call, a Horse whose hand is not
 * betting for value can still reach a bet through an UNPRICED draw: a fixed frequency table rolled against a random
 * number (the flop/turn semi-bluff table HorseFlopTurnBluffRange, the heads-up river table HorseRiverBluffRange with
 * its river leads, the multiway river table HorseMultiwayRiverBluff), a persona dial hashed against the spot (the V86
 * range probe, scare-card blocker probe and nut combo-draw pump), the V7 barrel-plan continuation roll and its
 * give-up roll, and the V17 river probe / generic river ladder. None of them reads his folds against the break-even,
 * the equity when called or the cards removed, and the priced rules downstream (the river bluff priced on blockers,
 * on range advantage, the three-way river bluff, all in the wager_rules node) change only a final CHECK into a bet:
 * a rolled bet never meets a price.
 *
 * With an option on, inside that scope, its rolls YIELD: they do not roll. omahaFlopTurnBluffRollIsPriced owns the
 * flop and turn sites, heads-up only: the decision falls through to the V38 EV engine, which prices every bet size against the check with the equity
 * when called, the realization and the fold model (mixing only inside its EV indifference window). omahaRiverBluffRollIsPriced owns the river sites: the
 * Horse checks at that point, and the final check is decided by the priced river rules (his record -> people ->
 * equilibrium fold share, exact card removal, range advantage; three-way the field's measured folds). Off: nothing
 * here is evaluated. Never a raise, never facing a bet, never a value hand (every value ladder runs before these
 * sites), no identity input, no unshown card.
 */
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { omahaNoCategoricalRulesInScope } from './HorseOmahaNoCategoricalRules.js';

/** The sites whose roll yields, as named in the receipts `omaha_bluff_roll_priced_<site>`. */
export const OMAHA_BLUFF_ROLL_SITES = Object.freeze([
  'flop_turn_table',
  'river_table',
  'multiway_river_table',
  'v86_probe',
  'combo_draw_pump',
  'barrel_plan',
  'river_ladder',
] as const);
export type OmahaBluffRollSite = (typeof OMAHA_BLUFF_ROLL_SITES)[number];

/**
 * omahaBarrelPlanRollIsPriced (PLO-OWNER lead-12 lane random 2026-12-01, default OFF, read `=== true`): the persona and
 * plan sites alone, without the flop/turn frequency table: the V86 persona probes, the V86 nut combo-draw pump and the
 * V7 barrel-plan continuation and give-up rolls on the flop and turn yield to the V38 EV engine, heads-up, exactly as
 * under omahaFlopTurnBluffRollIsPriced; the frequency table (flop_turn_table) is not this option's. Off: false.
 */
export const OMAHA_BARREL_PLAN_ROLL_SITES: ReadonlySet<OmahaBluffRollSite> =
  new Set<OmahaBluffRollSite>(['v86_probe', 'combo_draw_pump', 'barrel_plan']);

/** Which option owns a site on this street: the river sites and the river barrel plan are the river option's. */
export function omahaBluffRollSiteIsOn(
  opts: {
    omahaRiverBluffRollIsPriced?: boolean;
    omahaFlopTurnBluffRollIsPriced?: boolean;
    omahaRiverBluffIsPricedOnPeopleFolds?: boolean;
    omahaBarrelPlanRollIsPriced?: boolean;
  },
  site: OmahaBluffRollSite,
  street: string | undefined
): boolean {
  const river =
    site === 'river_table' ||
    site === 'multiway_river_table' ||
    site === 'river_ladder' ||
    (site === 'barrel_plan' && street === 'river');
  // PAIR (PLO-OWNER lead-12 ruling 2026-12-01): the river roll option acts only with its math leg
  // omahaRiverBluffIsPricedOnPeopleFolds on (graded as a pair; R alone FAILED its cards: "never R without C").
  if (river)
    return (
      opts.omahaRiverBluffRollIsPriced === true &&
      opts.omahaRiverBluffIsPricedOnPeopleFolds === true
    );
  return (
    opts.omahaFlopTurnBluffRollIsPriced === true ||
    (opts.omahaBarrelPlanRollIsPriced === true && OMAHA_BARREL_PLAN_ROLL_SITES.has(site))
  );
}

/**
 * PER-HAND OPTION RECEIPTS (PLO-OWNER lead-13 worker RECEIPTS 2026-12-03, telemetry only): the options a yielded site
 * belongs to, as bits of HorseLogic's per-decision pending mask (OMAHA_PRICED_IN_PLACE_*): the river roll option owns
 * the river sites and the river barrel plan; on the flop and turn every option that is on and owns the site (the
 * flop/turn roll option owns them all, the barrel-plan option its three). No decision reads it.
 */
export const OMAHA_PRICED_IN_PLACE_LINE = 1;
export const OMAHA_PRICED_IN_PLACE_RIVER_ROLL = 2;
export const OMAHA_PRICED_IN_PLACE_FLOP_TURN_ROLL = 4;
export const OMAHA_PRICED_IN_PLACE_BARREL_PLAN_ROLL = 8;
export function omahaBluffRollReceiptBits(
  opts: { omahaFlopTurnBluffRollIsPriced?: boolean; omahaBarrelPlanRollIsPriced?: boolean },
  site: OmahaBluffRollSite,
  street: string | undefined
): number {
  if (!omahaBluffRollSiteNeedsHeadsUp(site, street)) return OMAHA_PRICED_IN_PLACE_RIVER_ROLL;
  return (
    (opts.omahaFlopTurnBluffRollIsPriced === true ? OMAHA_PRICED_IN_PLACE_FLOP_TURN_ROLL : 0) |
    (opts.omahaBarrelPlanRollIsPriced === true && OMAHA_BARREL_PLAN_ROLL_SITES.has(site)
      ? OMAHA_PRICED_IN_PLACE_BARREL_PLAN_ROLL
      : 0)
  );
}

/** The flop/turn option acts heads-up only: multiway its price (V38) would add multiway flop/turn bets, which the
 *  people data measure as losing (lead-9 lane UB: -3 to -7 bb a bet), so the multiway roll is left as it is. */
export function omahaBluffRollSiteNeedsHeadsUp(
  site: OmahaBluffRollSite,
  street: string | undefined
): boolean {
  return !(
    site === 'river_table' ||
    site === 'multiway_river_table' ||
    site === 'river_ladder' ||
    (site === 'barrel_plan' && street === 'river')
  );
}

/** Live opponents who have not folded (the Horse excluded). */
export function omahaBluffRollOpponents(player: SeatPlayer, gs: HorseGameStateV2): number {
  return (gs.players ?? []).filter(
    (p) => p.seat !== player.seat && !p.is_folded && !p.is_sitting_out
  ).length;
}

/** PLO4/PLO5 cash, one board, high only, no bomb pot, pot limit, not all-in-or-fold, nothing to call. */
export function omahaBluffRollIsPricedApplies(player: SeatPlayer, gs: HorseGameStateV2): boolean {
  try {
    if (!omahaNoCategoricalRulesInScope(player, gs)) return false;
    if (gs.bettingStructure === 'fixed_limit') return false;
    if (gs.allInOrFold === true) return false;
    const bet = Number.isFinite(player.bet) ? player.bet : 0;
    const toCall = (Number.isFinite(gs.currentBet) ? gs.currentBet : 0) - bet;
    return !(toCall > 0.005);
  } catch {
    return false;
  }
}
