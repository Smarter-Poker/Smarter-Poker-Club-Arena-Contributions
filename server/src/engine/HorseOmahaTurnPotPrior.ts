/**
 * THE TURN PEOPLE PRIOR BY POT TYPE (omahaTurnBetPriorIsPotTypeSplit; PLO-OWNER lead-12 worker RR-TURN 2026-12-01). Pure
 * lookup: no telemetry, no memory, no draw.
 *
 * WHY. The turn facing-bet price of a RE-RAISED pot (two or more preflop raises) reads one people cell per size that
 * pools every pot type and every flop line (HorseOmahaFacingBetPeoplePrior.data.ts heads-up; the line cell of
 * HorseOmahaTurnLinePeoplePrior multiway), while omahaPeoplePriorCountsHiddenBets stands aside in re-raised pots. People's
 * shown heads-up turn bets of 0.7 pot and over lie outside the price's value region 46.1% of the time in re-raised
 * pots (n 217) against 31.2% in single-raised pots (n 138), and by the bettor's flop line 40.5% after his own flop
 * wager (n 131), 46.2% after another player's (n 39), 61.7% after a checked flop (n 47) (30 days of the people
 * export, Oct 27 - Nov 30). The pooled cell (39.1%) under-states the non-value share of a re-raised pot's turn bet.
 * A second defect sits in the bettor's record: it is pot-blind and kept in the learner's own cells (HorseOmahaBetRead:
 * his barrels, cells2, when he made the first bet of the flop; every first turn bet otherwise; size buckets small /
 * mid / big, heads-up and multiway pooled), but #12116 compares it with people's LINE-BLIND heads-up share in the
 * PRICE's size bucket: a barreller's value-heavy barrel record is read against people's whole-turn share (big: .393
 * against .434), so it cuts the share of exactly the re-raised-pot barrellers (the #12345 family, class K4).
 *
 * WHAT. A re-raised pot's turn BET (never a raise) after a CHECKED flop (OMAHA_TURN_POT_PRIOR_LINES; the bet-flop lines keep
 * the served price: there the option over-called in PLO5), heads-up and multiway, priced on people's shown turn bets of
 * re-raised pots of this flop line and size (shrunk toward the same pot type pooled over the lines,
 * OMAHA_TURN_POT_PRIOR_POOL_BETS pseudo-bets, still people data); the caller blends toward the equilibrium anchor by
 * the evidence behind it and moves it by the bettor's own record, which is read against people's share IN THE
 * RECORD'S OWN UNIT (the same learner cell and bucket, pot-blind, shown only: re-raised pots keep the shown-only unit,
 * as omahaPeoplePriorCountsHiddenBets rules for them). Hidden bets are reported in the data and never counted.
 * PAIRED TURN. The verdict caps the realization of a non-boat hand on a paired turn facing a 40%-pot bet at 0.42, a
 * constant ("realizing equity only on river check-downs"). In a re-raised pot this option prices that branch: the
 * share of people's called heads-up turn bets on a paired turn after which the bettor made no river wager (re-raised
 * pots, shrunk toward every pot type by the same pseudo-bets). People-only bettors, shown cards only; no identity input.
 */
import { recordKeyOf, type KeyedReference } from './HorseRecordKey.js';
// omahaPeopleTablesArePerPlayer: the table comes through the one door (the per-player one inside the option's frame)
import { omahaTurnPotPairedRiverTable, omahaTurnPotTable } from './HorseOmahaPeopleTables.js';
import {
  omahaPeoplePriorFlopPotOf,
  omahaPeoplePriorTurnLineOf,
  type OmahaPeoplePriorTurnLine,
} from './HorseOmahaPeoplePriorHidden.js';
import { omahaBetReadBucketOf, omahaBetReadIsLaterBarrel } from './HorseOmahaBetRead.js';

/** Pseudo-bets of the pot type's line-pooled cell behind a line cell (and of every pot type behind the re-raised
 *  paired-turn river cell). */
export const OMAHA_TURN_POT_PRIOR_POOL_BETS = 30;

/** The flop lines the option prices (x: the flop checked through). The other lines keep the served price. */
export const OMAHA_TURN_POT_PRIOR_LINES: ReadonlyArray<OmahaPeoplePriorTurnLine> = ['x'];

type Hist = Parameters<typeof omahaPeoplePriorFlopPotOf>[0];
export interface OmahaTurnPotKey {
  /** the bettor's flop line: x the flop checked through, b he made a flop wager, c another player did */
  line: OmahaPeoplePriorTurnLine;
  /** he made the first bet of the flop: his record is his barrel cell (the learner's own key) */
  barrel: boolean;
}

/** The key of this decision: PLO4 / PLO5, the turn, a bet (not a raise), a RE-RAISED pot; else null. */
export function omahaTurnPotKeyOf(
  variant: string,
  street: string,
  isRaise: boolean,
  history: Hist,
  bettorSeat: number
): OmahaTurnPotKey | null {
  const game = String(variant ?? '').toLowerCase();
  if ((game !== 'plo4' && game !== 'plo5') || street !== 'turn' || isRaise) return null;
  if (omahaPeoplePriorFlopPotOf(history) !== 'reraised') return null;
  const line = omahaPeoplePriorTurnLineOf(history, bettorSeat);
  // the CHECKED-FLOP line only (PLO-OWNER lead-12 ruling 2026-12-01 3:16 PM CST): it is the one line where the leak is
  // measured (PLO5 heads-up 0.7-1.1 pot, zero-equity bluff +15.99 +/- 3.56 bb per bet, n 390) and the added calls win
  // (+30.31 +/- 21.01 bb, n 20); after a flop wager (his or another player's) the option pushed PLO5 below the pure-bluff
  // break-even by more than 2 SE, so those lines keep the served price
  if (!OMAHA_TURN_POT_PRIOR_LINES.includes(line)) return null;
  return {
    line,
    barrel: omahaBetReadIsLaterBarrel(
      history as Parameters<typeof omahaBetReadIsLaterBarrel>[0],
      'turn',
      bettorSeat
    ),
  };
}

/** The re-raised pot's turn cell for this line and size ('over' reads 'big'): the line cell shrunk toward the pot
 *  type pooled over the lines: share = (n_l s_l + P s_all) / (n_l + P), P = min(OMAHA_TURN_POT_PRIOR_POOL_BETS, n_all),
 *  n = n_l + P. n 0 / share null when neither is measured. */
export function omahaTurnPotCell(
  bucket: string,
  multiway: boolean,
  key: OmahaTurnPotKey
): { n: number; share: number | null } {
  const b = bucket === 'over' ? 'big' : bucket;
  const w = multiway ? 'mw' : 'hu';
  const l = omahaTurnPotTable()[`${w}|${b}|${key.line}|reraised`];
  const a = omahaTurnPotTable()[`${w}|${b}|all|reraised`];
  const nl = l && l.n > 0 && l.share !== null ? l.n : 0;
  const P = a && a.n > 0 && a.share !== null ? Math.min(OMAHA_TURN_POT_PRIOR_POOL_BETS, a.n) : 0;
  if (!(nl + P > 0)) return { n: 0, share: null };
  return {
    n: nl + P,
    share: (nl * (nl > 0 ? l!.share! : 0) + P * (P > 0 ? a!.share! : 0)) / (nl + P),
  };
}

/** People's share in the bettor RECORD's own unit: his learner cell (barrel or every first turn bet), the learner's
 *  size bucket, heads-up and multiway pooled, pot-blind, shown only. Null when not measured. */
export function omahaTurnPotRecordReference(potFrac: number, barrel: boolean): number | null {
  const c =
    omahaTurnPotTable()[`ref|${omahaBetReadBucketOf(potFrac)}|${barrel ? 'barrel' : 'all'}`];
  if (!c || !(c.n > 0) || c.nonTop20 === null || !(c.nonTop20 > 0) || !(c.nonTop20 < 1))
    return null;
  return c.nonTop20;
}

/** omahaTurnPotRecordReference with the key it was measured in (HorseRecordKey): the learner's cell and band. */
export function omahaTurnPotRecordReferenceKeyed(potFrac: number, barrel: boolean): KeyedReference {
  return {
    value: omahaTurnPotRecordReference(potFrac, barrel),
    key: recordKeyOf({
      store: 'people',
      game: 'any',
      street: 'turn',
      line: barrel ? 'barrel' : 'any',
      bands: 'learner',
      band: omahaBetReadBucketOf(potFrac),
      pot: 'any',
      field: 'any',
      counts: 'shown',
      value: 'beats80',
    }),
  };
}

/** The measured check-down share after a called heads-up turn bet on a paired turn in a re-raised pot, shrunk toward
 *  every pot type by OMAHA_TURN_POT_PRIOR_POOL_BETS pseudo-bets. Null when neither is measured. */
export function omahaTurnPotPairedRealization(): number | null {
  const r = omahaTurnPotPairedRiverTable()['paired|reraised'];
  const a = omahaTurnPotPairedRiverTable()['paired|all'];
  const nr = r && r.n > 0 && r.checkDown !== null ? r.n : 0;
  const P =
    a && a.n > 0 && a.checkDown !== null ? Math.min(OMAHA_TURN_POT_PRIOR_POOL_BETS, a.n) : 0;
  if (!(nr + P > 0)) return null;
  return (nr * (nr > 0 ? r!.checkDown! : 0) + P * (P > 0 ? a!.checkDown! : 0)) / (nr + P);
}
