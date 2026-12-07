/**
 * THE HOLD'EM TOURNAMENT FIRST BET IS PRICED ON PEOPLE (PLO-OWNER lead-14 worker MTTBET, 2026-12-04; option
 * holdemTournamentFirstBetIsPricedOnPeople, default OFF, read `=== true`).
 *
 * WHY. In NLH tournaments every first bet of a street is a fastRandom roll (v57 tournament aggression: plan intent
 * 0.50, turn continuation 0.66, river 0.42, give-up 0.65) and every priced reader of people's folds exits on
 * isTournamentMode, while people fold to a Horse's first bet far above the bettor's break-even in two independent
 * windows (plo-lead7-01TLQer8/l14-nlh-mtt/AUDIT.md item 1; docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md P24).
 *
 * WHAT IT DOES. NLH tournaments (not all-in-or-fold, not satellites), one board, two cards, heads-up in the pot,
 * flop and turn (v2; the river stays the v57 coin flip), nothing to call, the brain's FINAL answer a CHECK (the
 * option is the last owner of the wager rules node). For every legal candidate size B into pot P:
 *
 *   f(B)  his fold: odds(f) = odds(BE) x R_cell x R_own. BE = B / (P + B) is the equilibrium anchor; R_cell is the
 *         people-in-TOURNAMENTS cell (street x size band) over its own mean break-even, each cell shrunk to the
 *         anchor by HOLDEM_TOURNEY_PEOPLE_ANCHOR_OPPS pseudo-answers (an empty cell is the anchor); R_own is his own
 *         record (fold to a bet; on the river his river response) shrunk to people's pooled fold of that street by
 *         the measured between-person prior strength, over that pooled fold (no record: 1).
 *   rho   people's raise share of that cell, shrunk to the street's pooled raise share.
 *   e     the brain's own equity in this decision (decidePostflop): nothing new is read.
 *   w     his folds take the hands the Horse beats first, his raises take none: w = max(0, min(e - f, 1 - f - rho)).
 *   BF    the Horse's bubble factor where a pay jump is live (HorseLogic.postflopWagerPayoutPrice), else 1.
 *   G(B)  = f P + w (P + B) - BF (1 - f - w) B - e P   (bet minus check)
 *   err   = se(f) (P + B), se(f) by the delta method on the log-odds of the two shrunk rates.
 *
 * It bets the size with the largest G - err when that is above zero; otherwise the check stands. No draw.
 * Pure and total; the table is fitted by scripts/ops/holdem-tournament-people-fold-fit.mjs (answers by people only,
 * public actions only).
 */
import tables from './HorseHoldemTournamentPeopleFoldTables.json' with { type: 'json' };

export type HoldemTourneyStreet = 'flop' | 'turn' | 'river';

interface Cell {
  n: number;
  fold: number;
  raise: number;
  meanBe: number;
}
interface Street {
  n: number;
  fold: number;
  raise: number;
}
const T = tables as unknown as {
  version: string;
  ownPriorOpps: number;
  anchorOpps: number;
  bands: [number, number, string][];
  cells: Record<string, Cell>;
  streets: Record<string, Street>;
};
export const HOLDEM_TOURNEY_PEOPLE_FOLD_VERSION: string = T.version;
/** Pseudo-answers at the equilibrium anchor behind every people cell (an empty cell is the anchor). */
export const HOLDEM_TOURNEY_PEOPLE_ANCHOR_OPPS: number = T.anchorOpps;
/** The measured between-person prior strength his own record is shrunk by (fit window, method of moments). */
export const HOLDEM_TOURNEY_OWN_PRIOR_OPPS: number = T.ownPriorOpps;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const odds = (p: number): number => p / (1 - p);

/** The size band of a bet of `ratio` x the pot before it (the table's bands, upper edge inclusive). */
export function holdemTourneySizeBand(ratio: number): string {
  for (const [lo, hi, name] of T.bands) if (ratio <= hi && (ratio > lo || lo === 0)) return name;
  return T.bands[T.bands.length - 1]![2];
}

/** His own fold record: folds and opportunities (decayed counters), or null. */
export interface HoldemTourneyOwnRecord {
  folds: number;
  opps: number;
}

export interface HoldemTourneyFoldRead {
  fold: number;
  se: number;
  raise: number;
  be: number;
  band: string;
}

/** His fold, its standard error and people's raise share for a bet adding `bet` into `pot` (both > 0). */
export function holdemTourneyFoldRead(
  street: HoldemTourneyStreet,
  bet: number,
  pot: number,
  own: HoldemTourneyOwnRecord | null
): HoldemTourneyFoldRead | null {
  if (!fin(bet) || !fin(pot) || !(bet > 0) || !(pot > 0)) return null;
  const be = bet / (pot + bet);
  const band = holdemTourneySizeBand(bet / pot);
  const st = T.streets[street];
  const cell = T.cells[`${street}:${band}`];
  const k0 = HOLDEM_TOURNEY_PEOPLE_ANCHOR_OPPS;
  // the cell shrunk to its own mean break-even (the anchor), expressed as an odds ratio over that break-even
  const cBe = cell && cell.meanBe > 0 && cell.meanBe < 1 ? cell.meanBe : be;
  const cN = cell ? cell.n : 0;
  const cF = (cell ? cell.fold : 0) + k0 * cBe;
  const cRate = cF / (cN + k0);
  const rCell = odds(cRate) / odds(cBe);
  let rOwn = 1;
  let ownVar = 0;
  const pooled = st && st.n > 0 ? st.fold / st.n : null;
  if (
    own &&
    fin(own.folds) &&
    fin(own.opps) &&
    own.opps > 0 &&
    pooled !== null &&
    pooled > 0 &&
    pooled < 1
  ) {
    const k = HOLDEM_TOURNEY_OWN_PRIOR_OPPS;
    const o = (Math.max(0, Math.min(own.folds, own.opps)) + k * pooled) / (own.opps + k);
    rOwn = odds(o) / odds(pooled);
    ownVar = 1 / ((own.opps + k) * o * (1 - o));
  }
  const fo = odds(be) * rCell * rOwn;
  const fold = fo / (1 + fo);
  const cellVar = 1 / ((cN + k0) * cRate * (1 - cRate));
  const se = fold * (1 - fold) * Math.sqrt(cellVar + ownVar);
  const pr = st && st.n > 0 ? st.raise / st.n : 0;
  const raise = ((cell ? cell.raise : 0) + k0 * pr) / (cN + k0);
  return { fold, se, raise, be, band };
}

export interface HoldemTourneyCandidate {
  /** the legal target (chips the Horse's street wager is raised to) */
  to: number;
  /** chips at risk: what the Horse adds that he can match */
  bet: number;
}

export interface HoldemTourneyPriced {
  to: number;
  bet: number;
  fold: number;
  se: number;
  raise: number;
  be: number;
  band: string;
  gain: number;
  score: number;
}

/**
 * The priced first bet: every candidate's gain over the check and its error; the pick is the largest gain-minus-error
 * above zero, else null (the check stands). `bubbleFactor` weights losses (1 where no pay jump is live).
 */
export function holdemTourneyFirstBetPrice(
  street: HoldemTourneyStreet,
  pot: number,
  equity: number,
  candidates: readonly HoldemTourneyCandidate[],
  own: HoldemTourneyOwnRecord | null,
  bubbleFactor: number,
  parityAdjust?: {
    readonly foldTiltOf?: (bet: number, pot: number) => number;
    readonly oopRealizationDrop?: number;
  }
): { rows: HoldemTourneyPriced[]; pick: HoldemTourneyPriced | null } {
  const rows: HoldemTourneyPriced[] = [];
  if (!fin(pot) || !(pot > 0) || !fin(equity) || !fin(bubbleFactor) || !(bubbleFactor >= 1))
    return { rows, pick: null };
  const drop =
    parityAdjust && fin(parityAdjust.oopRealizationDrop) && parityAdjust.oopRealizationDrop > 0
      ? parityAdjust.oopRealizationDrop
      : 0;
  const e = Math.max(0, Math.min(1, equity * (1 - drop)));
  let pick: HoldemTourneyPriced | null = null;
  for (const c of candidates) {
    const read = holdemTourneyFoldRead(street, c.bet, pot, own);
    if (!read) continue;
    const tilt = parityAdjust?.foldTiltOf ? parityAdjust.foldTiltOf(c.bet, pot) : 1;
    const f =
      tilt !== 1 && fin(tilt) && tilt > 0
        ? Math.max(0.02, Math.min(0.95, read.fold * tilt))
        : read.fold;
    const w = Math.max(0, Math.min(e - f, 1 - f - read.raise));
    const gain = f * pot + w * (pot + c.bet) - bubbleFactor * (1 - f - w) * c.bet - e * pot;
    const score = gain - read.se * (pot + c.bet);
    const row = { to: c.to, bet: c.bet, ...read, fold: f, gain, score };
    rows.push(row);
    if (score > 1e-9 && (!pick || score > pick.score + 1e-9)) pick = row;
  }
  return { rows, pick };
}
