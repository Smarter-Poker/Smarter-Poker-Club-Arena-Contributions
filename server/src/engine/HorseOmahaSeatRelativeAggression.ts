/**
 * SEAT-RELATIVE IN-POSITION AGGRESSOR ADJUSTMENT (omahaSeatRelativeAggressionIsPriced, default OFF; 2026-12-06).
 *
 * Pure arithmetic: zero extra Monte Carlo, zero wall-clock reads, zero identity, zero random draw.
 *
 * WHY. In 6-max PLO4/PLO5 cash, having a loose-aggressive human seated immediately on hero's LEFT (acting in position
 * on hero every street) vs on hero's RIGHT dramatically changes profitable preflop open/call thresholds and OOP flop
 * c-bet realization. Previously only a binary `lagBullyIpBehind` flag existed for EP/MP opens.
 *
 * WHAT. Computes continuous shrunk aggression excess from already-shipped `eff` HUD stats (`pf.3bet`, `f.stab.hu`,
 * `f.rBet.hu`) across live opponents who will hold postflop position on hero:
 *   1. Preflop unopened: tightens EP/MP/CO opens smoothly (`openBump` in `[0, 0.06]`) when aggressive IP seats act
 *      behind hero.
 *   2. Preflop facing 1 raise OOP: tightens passive flatting of dominated hands (`callBump` in `[0, 0.035]`) against
 *      aggressive IP openers or IP squeezers waiting behind.
 *   3. Postflop OOP flop c-bet: discounts equity realization (`realizationDrop` in `[0, 0.08]`) and c-bet frequency
 *      (`cbetFreqMult` in `[0.75, 1.0]`) against IP players who frequently raise/stab flops.
 * Unread opponents yield 0 excess (exact identity with OFF).
 */

export interface OmahaIpAggressorStats {
  /** Shrunk 3-bet rate `p` and prior (e.g. `hudStat(uid, fam, 'pf.3bet', 0.08, false)`). */
  readonly threeBetP?: number | null;
  readonly threeBetPrior?: number | null;
  /** Shrunk HU flop stab rate `p` and prior (`f.stab.hu`, prior 0.42). */
  readonly flopStabP?: number | null;
  readonly flopStabPrior?: number | null;
  /** Shrunk HU flop raise-vs-bet rate `p` and prior (`f.rBet.hu`, prior 0.14). */
  readonly flopRaiseBetP?: number | null;
  readonly flopRaiseBetPrior?: number | null;
}

export interface OmahaSeatRelativeAdjustment {
  readonly pfExcess: number;
  readonly postExcess: number;
  /** Excess IP flop stab aggression (`f.stab.hu` over Omaha prior, in `[0, 1]`). */
  readonly stabExcess: number;
  /** Excess IP flop raise-vs-bet aggression (`f.rBet.hu` over Omaha prior, in `[0, 1]`). */
  readonly raiseExcess: number;
  /** Additive open threshold bump for non-elite preflop opens with IP aggressor behind (`[0, 0.06]`). */
  readonly openBump: number;
  /** Additive OOP preflop call threshold bump facing a raise with IP aggression (`[0, 0.035]`). */
  readonly oopCallBump: number;
  /** Realization discount tied solely to IP check-back/stab pressure (`f.stab.hu`, `[0, 0.08]`). */
  readonly oopFlopRealizationDrop: number;
  /** Bet-branch penalty derived solely from excess IP flop raise-vs-bet aggression (`f.rBet.hu`, `[0, 0.14]`). */
  readonly oopFlopRaiseBackPenalty: number;
  /** @deprecated Use `oopFlopRaiseBackPenalty` strictly on the bet branch; retained for backwards compatibility (`[0.75, 1.0]`). */
  readonly oopFlopCbetMult: number;
}

export const OMAHA_SEAT_REL_PRIOR_3BET = 0.08;
export const OMAHA_SEAT_REL_PRIOR_FLOP_STAB = 0.42;
export const OMAHA_SEAT_REL_PRIOR_FLOP_RAISE = 0.14;
export const OMAHA_SEAT_REL_MAX_OPEN_BUMP = 0.06;
export const OMAHA_SEAT_REL_MAX_OOP_CALL_BUMP = 0.035;
export const OMAHA_SEAT_REL_MAX_REALIZATION_DROP = 0.08;
export const OMAHA_SEAT_REL_MAX_RAISE_BACK_PENALTY = 0.14;
export const OMAHA_SEAT_REL_MAX_CBET_TRIM = 0.25;

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

function relExcess(
  p: number | null | undefined,
  prior: number | null | undefined,
  defPrior: number
): number {
  const pr = typeof prior === 'number' && Number.isFinite(prior) && prior > 0.01 ? prior : defPrior;
  if (typeof p !== 'number' || !Number.isFinite(p)) return 0;
  return (p - pr) / pr;
}

/** Compute seat-relative adjustment from the maximum aggression excess across all in-position opponents. */
export function omahaSeatRelativeAdjustment(
  ipOpponents: readonly OmahaIpAggressorStats[]
): OmahaSeatRelativeAdjustment {
  let maxPf = 0;
  let maxStab = 0;
  let maxRaise = 0;
  let maxPost = 0;
  for (const opp of ipOpponents) {
    const e3b = relExcess(opp.threeBetP, opp.threeBetPrior, OMAHA_SEAT_REL_PRIOR_3BET);
    const eStab = relExcess(opp.flopStabP, opp.flopStabPrior, OMAHA_SEAT_REL_PRIOR_FLOP_STAB);
    const eRaise = relExcess(
      opp.flopRaiseBetP,
      opp.flopRaiseBetPrior,
      OMAHA_SEAT_REL_PRIOR_FLOP_RAISE
    );
    const pf = clamp(0.55 * e3b + 0.45 * eStab, 0, 1);
    const stab = clamp(eStab, 0, 1);
    const raise = clamp(eRaise, 0, 1);
    const post = clamp(0.6 * eRaise + 0.4 * eStab, 0, 1);
    if (pf > maxPf) maxPf = pf;
    if (stab > maxStab) maxStab = stab;
    if (raise > maxRaise) maxRaise = raise;
    if (post > maxPost) maxPost = post;
  }
  return {
    pfExcess: maxPf,
    postExcess: maxPost,
    stabExcess: maxStab,
    raiseExcess: maxRaise,
    openBump: clamp(maxPf * OMAHA_SEAT_REL_MAX_OPEN_BUMP, 0, OMAHA_SEAT_REL_MAX_OPEN_BUMP),
    oopCallBump: clamp(
      maxPf * OMAHA_SEAT_REL_MAX_OOP_CALL_BUMP,
      0,
      OMAHA_SEAT_REL_MAX_OOP_CALL_BUMP
    ),
    oopFlopRealizationDrop: clamp(
      maxStab * OMAHA_SEAT_REL_MAX_REALIZATION_DROP,
      0,
      OMAHA_SEAT_REL_MAX_REALIZATION_DROP
    ),
    oopFlopRaiseBackPenalty: clamp(
      maxRaise * OMAHA_SEAT_REL_MAX_RAISE_BACK_PENALTY,
      0,
      OMAHA_SEAT_REL_MAX_RAISE_BACK_PENALTY
    ),
    oopFlopCbetMult: clamp(
      1 - OMAHA_SEAT_REL_MAX_CBET_TRIM * maxRaise,
      1 - OMAHA_SEAT_REL_MAX_CBET_TRIM,
      1
    ),
  };
}
