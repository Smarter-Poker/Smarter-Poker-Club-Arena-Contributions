/**
 * NO-LIMIT HOLD'EM CASH WAVE-2 ADAPTATION PARITY
 * (holdemCashAdaptationParityIsPriced, default OFF; 2026-12-06).
 *
 * Pure arithmetic: zero store access, zero opponentHud import, zero Date.now(),
 * zero fastRandom/Math.random(), zero player-identity logic, zero unshown cards.
 *
 * Brings full Wave-2 Omaha adaptation parity + Burls/TAG NLH Cash fixes to NLH Cash:
 *   1. Turn-Bluff All Lines (agg, vsAgg, chk) with lifetime + 7-day recency (`eff`) + live-session
 *      (`ss.st`) turn fold blending over people's measured line-specific priors (punishing high turn
 *      folders like 61% while preserving people's lower `agg`/`vsAgg` no-record priors).
 *   2. Deterministic EV-priced preflop light 3-bet & squeeze (replaces hard `!tightOpener` veto,
 *      `f3bScale <= 1.45` cap, and random coin flips in HorsePreflop for NLH cash).
 *   3. Sizing-elasticity curve: independent small (`<= 0.70` pot) vs big (`> 0.70` pot) fold records
 *      with smooth linear interpolation and relative elasticity tilt (`relativeTilt = m(frac) / mPooled`).
 *   4. Small-bet range protection: protects against `< 0.40`-pot value-tell / stab exploitation on
 *      deep stacks (Leg 1: up-size exposed weak small bets; Leg 2: protect small bets with strong
 *      non-vulnerable hands against aggressive small-bet raisers; never traps passive stations).
 *   5. Deep-stack dynamic turn realization: SPR-scaled turn equity realization with NLH draw/redraw
 *      shield and opponent river aggression adjustment.
 *   6. Seat-relative IP/OOP aggression: continuous shrunk preflop & OOP flop adjustments from live
 *      opponents acting strictly after hero postflop.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { scoreHoldem } from './HorseEval.js';
import {
  HOLDEM_PEOPLE_TURN_RECORD_BIG_ABOVE,
  holdemPeopleTurnFold,
  holdemPeopleTurnFoldMultiplier,
  holdemTurnFoldMultiplierOnPeople,
  type HoldemPeopleTurnLine,
} from './HorseHoldemPeopleTurnFold.js';
import { realizationFactor } from './GtoFacingDefenseV32.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const clamp01 = (x: number): number => clamp(x, 0, 1);
const round2 = (x: number): number => Math.round(x * 100) / 100;

const RANK_VAL: Readonly<Record<string, number>> = Object.freeze({
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
});

// ───────────────────────── 1. Turn-Bluff All Lines & Recency Fold Blend ─────────────────────────

export interface HoldemFoldBucketRecord {
  readonly folds: number;
  readonly opps: number;
}

/**
 * Blend lifetime/7-day recency (`eff`) fold counts with live-session (`ss.st`) fold counts using
 * sample size + Laplace-smoothed two-proportion divergence z^2 (same shift math as Wave 2 Omaha).
 * Falls back cleanly to `life` when `eff` is absent. Pure O(1) arithmetic; zero Date.now().
 */
export function holdemBlendFoldRecencyRecord(
  life: HoldemFoldBucketRecord | null | undefined,
  eff: HoldemFoldBucketRecord | null | undefined,
  session?: HoldemFoldBucketRecord | null | undefined
): HoldemFoldBucketRecord | null {
  const base =
    eff && fin(eff.opps) && eff.opps > 0
      ? { folds: clamp(fin(eff.folds) ? eff.folds : 0, 0, eff.opps), opps: eff.opps }
      : life && fin(life.opps) && life.opps > 0
        ? { folds: clamp(fin(life.folds) ? life.folds : 0, 0, life.opps), opps: life.opps }
        : null;
  if (!base) {
    if (session && fin(session.opps) && session.opps > 0) {
      return {
        folds: clamp(fin(session.folds) ? session.folds : 0, 0, session.opps),
        opps: session.opps,
      };
    }
    return null;
  }
  if (!session || !fin(session.opps) || !(session.opps > 0)) return base;
  const rN = base.opps;
  const rF = base.folds;
  const sN = Math.min(rN, session.opps);
  const sF = clamp(fin(session.folds) ? session.folds : 0, 0, sN);
  const oldN = rN - sN;
  if (sN < 4 - 1e-9 || oldN < 4 - 1e-9) return base;
  const oldF = clamp(rF - sF, 0, oldN);
  const pRec = rF / rN;
  const pSes = sF / sN;
  const pOld = oldF / oldN;
  const pPool = (rF + 1) / (rN + 2);
  const se2 = pPool * (1 - pPool) * (1 / sN + 1 / oldN);
  const diff = pSes - pOld;
  const z2 = se2 > 1e-12 ? (diff * diff) / se2 : 0;
  const wBase = Math.min(0.5, sN / (sN + 12));
  const wShift = z2 > 1 ? z2 / (z2 + 4) : 0;
  const alpha = clamp01(Math.max(wBase, wShift));
  if (!(alpha > 0)) return base;
  const pEff = clamp01(alpha * pSes + (1 - alpha) * pRec);
  const nEff = Math.max(sN, alpha * sN + (1 - alpha) * rN);
  return { folds: nEff * pEff, opps: nEff };
}

/**
 * Turn fold rate for ANY turn line (`agg`, `vsAgg`, `chk`):
 *   - No-record prior stays anchored to people's measured line-and-size cell (`holdemPeopleTurnFoldMultiplier`),
 *     keeping people's lower `agg` (barrel) and `vsAgg` (probe) cells intact when unread.
 *   - Opponent's own recency-blended turn fold record (`t.fb.sm.hu` / `t.fb.bg.hu`, or unsized recent fallback)
 *     scales people's cell smoothly so a high turn folder (e.g. 61% turn fold) unlocks profitable barrel/probe bluffs.
 */
export function holdemTurnBluffAllLinesFold(params: {
  readonly line: HoldemPeopleTurnLine;
  readonly matched: number;
  readonly into: number;
  readonly foldSmall: HoldemFoldBucketRecord | null | undefined;
  readonly foldBig: HoldemFoldBucketRecord | null | undefined;
  readonly unsizedFallback?: HoldemFoldBucketRecord | null | undefined;
}): {
  readonly fold: number;
  readonly n: number;
  readonly multiplier: number;
  readonly hasOwnRecord: boolean;
} {
  const ratio = params.into > 0 ? params.matched / params.into : 0;
  const ppl = holdemPeopleTurnFoldMultiplier(params.line, ratio);
  const sized = ratio > HOLDEM_PEOPLE_TURN_RECORD_BIG_ABOVE ? params.foldBig : params.foldSmall;
  const hasAnySized =
    (params.foldSmall != null && params.foldSmall.opps > 0) ||
    (params.foldBig != null && params.foldBig.opps > 0);
  const own = hasAnySized
    ? holdemTurnFoldMultiplierOnPeople(sized, ratio, ppl.m, false)
    : holdemTurnFoldMultiplierOnPeople(params.unsizedFallback, ratio, ppl.m, true);
  return {
    fold: holdemPeopleTurnFold(own.m, params.matched, params.into),
    n: ppl.n + own.n,
    multiplier: own.m,
    hasOwnRecord: own.n > 0,
  };
}

// ───────────────────────── 2. Deterministic EV-Priced Preflop Light 3-Bet / Squeeze ─────────────────────────

export const HOLDEM_PREFLOP_F3B_ANCHOR = 0.5;
export const HOLDEM_PREFLOP_F3B_PRIOR_K = 16;
export const HOLDEM_PREFLOP_4BET_ANCHOR = 0.08;
export const HOLDEM_PREFLOP_4BET_PRIOR_K = 20;
export const HOLDEM_PREFLOP_SQUEEZE_CALLER_FOLD = 0.55;

export interface HoldemPreflopLightThreeBetInput {
  /** Pot currently in the middle before hero acts (chips). */
  readonly pot: number;
  /** Chips hero must add to call the open. */
  readonly toCall: number;
  /** Chips hero already invested preflop this hand. */
  readonly heroInvested: number;
  /** Planned 3-bet raise-to amount (total street commitment, chips). */
  readonly threeBetTo: number;
  /** Effective remaining stack behind (chips). */
  readonly effectiveStack: number;
  /** Number of flat-callers between the opener and hero (0 = HU 3-bet, >=1 = squeeze). */
  readonly callers: number;
  /** True when hero will act in position postflop against the opener. */
  readonly inPosition: boolean;
  /** Hero preflop strength on the HorsePreflop scale (0..1). */
  readonly handStrength: number;
  /** True when hero holds an Ace or King blocker. */
  readonly hasBlocker: boolean;
  /** Opener's measured fold-to-3-bet rate (0..1), null/undefined if unread. */
  readonly raiserFoldTo3Bet?: number | null;
  /** Effective sample count behind `raiserFoldTo3Bet` (0 if unread). */
  readonly raiserFoldTo3BetOpps?: number | null;
  /** Opener's measured 4-bet rate (0..1), null/undefined if unread. */
  readonly raiserFourBetRate?: number | null;
  /** Effective sample count behind `raiserFourBetRate` (0 if unread). */
  readonly raiserFourBetOpps?: number | null;
  /** True when the opener is classified as a tight opener (shades called equity instead of boolean veto!). */
  readonly tightOpener?: boolean;
  /** Estimated call EV edge over folding (0 when hero would otherwise fold). */
  readonly callBaselineEv?: number;
}

export interface HoldemPreflopLightThreeBetResult {
  readonly shouldRaise: boolean;
  readonly ev: number;
  readonly margin: number;
  readonly f3bShrunk: number;
  readonly fAllFold: number;
  readonly threeBetTo: number;
  /** Effective fold-to-3-bet sample size observed for the opener (0 when unread). */
  readonly f3bN: number;
  /** True when the opener has evidenced low fold-to-3-bet frequency (f3bN >= 4 and villain calls too much). */
  readonly evidencedLowFoldVeto: boolean;
}

/**
 * Deterministic EV-priced preflop light 3-bet & squeeze for NLH cash (ZERO random draws).
 * Replaces the hard `!tightOpener` veto and `f3bScale <= 1.45` cap:
 *   - Against a tight opener who folds 60-75% to 3-bets, the immediate fold EV clears the risk,
 *     called-range equity shortfall (shaded for tight opening range), and 1-SE uncertainty margin.
 *   - Against a tight opener who rarely folds to 3-bets (<= 45%), EV stays negative and never bluffs.
 *   - Against an unread opener (`opps = 0`), shrinks to the 0.50 anchor where SE keeps light bluffs disciplined.
 */
export function holdemPreflopLightThreeBetEv(
  input: HoldemPreflopLightThreeBetInput
): HoldemPreflopLightThreeBetResult {
  const f3bN =
    fin(input.raiserFoldTo3BetOpps) && (input.raiserFoldTo3BetOpps as number) > 0
      ? (input.raiserFoldTo3BetOpps as number)
      : fin(input.raiserFoldTo3Bet)
        ? 12
        : 0;
  const f3bRaw = fin(input.raiserFoldTo3Bet)
    ? clamp01(input.raiserFoldTo3Bet as number)
    : HOLDEM_PREFLOP_F3B_ANCHOR;
  const kF3b = HOLDEM_PREFLOP_F3B_PRIOR_K;
  const f3bShrunk =
    f3bN > 0
      ? (f3bRaw * f3bN + kF3b * HOLDEM_PREFLOP_F3B_ANCHOR) / (f3bN + kF3b)
      : HOLDEM_PREFLOP_F3B_ANCHOR;
  const evidencedLowFoldVeto = f3bN >= 4 && f3bShrunk < HOLDEM_PREFLOP_F3B_ANCHOR - 0.05;

  const zero: HoldemPreflopLightThreeBetResult = {
    shouldRaise: false,
    ev: 0,
    margin: 0,
    f3bShrunk,
    fAllFold: 0,
    threeBetTo: input.threeBetTo,
    f3bN,
    evidencedLowFoldVeto,
  };
  const pot = fin(input.pot) && input.pot > 0 ? input.pot : 0;
  const heroInvested = Math.max(0, fin(input.heroInvested) ? input.heroInvested : 0);
  const toCall = Math.max(0, fin(input.toCall) ? input.toCall : 0);
  const currentBet = heroInvested + toCall;
  const threeBetTo = fin(input.threeBetTo) ? input.threeBetTo : 0;
  const risk = Math.max(0, threeBetTo - heroInvested);
  // N-C10: villain's additional call amount is (threeBetTo - currentBet), NOT risk (avoids double-counting opener's bet).
  const callAdd = Math.max(0, threeBetTo - currentBet);
  const effStack = fin(input.effectiveStack) && input.effectiveStack > 0 ? input.effectiveStack : 0;
  if (!(pot > 0) || !(risk > 0) || !(effStack > risk * 1.4)) return zero;

  const strength = clamp01(fin(input.handStrength) ? input.handStrength : 0);
  // Playability floor: even against high fold-to-3-bet, light 3-bets require playable equity/blockers.
  const minStrength = (input.inPosition ? 0.44 : 0.48) - (input.hasBlocker ? 0.03 : 0);
  if (strength < minStrength) return zero;

  const seF3b = Math.sqrt((f3bShrunk * (1 - f3bShrunk)) / (f3bN + kF3b));

  const callers = Math.max(0, Math.floor(fin(input.callers) ? input.callers : 0));
  const callerFoldJoint = callers > 0 ? Math.pow(HOLDEM_PREFLOP_SQUEEZE_CALLER_FOLD, callers) : 1;
  const fAllFold = clamp01(f3bShrunk * callerFoldJoint);
  const fAllSe = seF3b * callerFoldJoint;

  const fb4Base = input.tightOpener === true ? 0.1 : HOLDEM_PREFLOP_4BET_ANCHOR;
  const fb4N =
    fin(input.raiserFourBetOpps) && (input.raiserFourBetOpps as number) > 0
      ? (input.raiserFourBetOpps as number)
      : 0;
  const fb4Raw = fin(input.raiserFourBetRate)
    ? clamp01(input.raiserFourBetRate as number)
    : fb4Base;
  const k4b = HOLDEM_PREFLOP_4BET_PRIOR_K;
  const p4bCond = fb4N > 0 ? (fb4Raw * fb4N + k4b * fb4Base) / (fb4N + k4b) : fb4Base;
  const p4b = Math.min(1 - fAllFold, p4bCond);
  const pCall = Math.max(0, 1 - fAllFold - p4b);

  // Continuous equity vs calling range (tight opener shades called equity rather than boolean veto).
  const eqBase = clamp(0.28 + (strength - 0.42) * 0.42, 0.25, 0.44);
  const eqCalled = clamp(
    eqBase +
      (input.hasBlocker ? 0.025 : 0) +
      (input.inPosition ? 0.02 : -0.01) -
      (input.tightOpener === true ? 0.035 : 0) -
      Math.min(0.06, callers * 0.03),
    0.2,
    0.46
  );
  const real = clamp((input.inPosition ? 0.92 : 0.78) - Math.min(0.12, callers * 0.06), 0.6, 0.96);

  const evFold = pot;
  const evCall = real * eqCalled * (pot + risk + callAdd) - risk;
  const ev4bet = -risk;
  const ev = fAllFold * evFold + pCall * evCall + p4b * ev4bet;
  const slope = Math.max(0, evFold - evCall);
  const margin = fAllSe * slope;
  const baseline = Math.max(0, fin(input.callBaselineEv) ? (input.callBaselineEv as number) : 0);

  // Must genuinely have evidenced fold-to-3-bet edge and beat baseline by more than 1-SE margin.
  const shouldRaise = f3bN >= 4 && f3bShrunk > 0.53 && ev - margin > baseline;
  return {
    shouldRaise,
    ev,
    margin,
    f3bShrunk,
    fAllFold,
    threeBetTo: input.threeBetTo,
    f3bN,
    evidencedLowFoldVeto: !shouldRaise && evidencedLowFoldVeto,
  };
}

// ───────────────────────── 3. NLH Cash Sizing-Elasticity Curve ─────────────────────────

export interface HoldemElasticityResult {
  readonly multiplier: number;
  readonly nEff: number;
  readonly mSmall: number;
  readonly mBig: number;
  readonly mPooled: number;
  readonly relativeTilt: number;
  readonly hasRecord: boolean;
}

export const HOLDEM_ELASTICITY_PRIOR_K = 20;
export const HOLDEM_ELASTICITY_SMALL_FRAC = 0.45;
export const HOLDEM_ELASTICITY_BIG_FRAC = 0.95;
export const HOLDEM_ELASTICITY_MIN_MULT = 0.45;
export const HOLDEM_ELASTICITY_MAX_MULT = 1.65;

/** NLH MDF-anchored baseline fold shares by street for small (<= 0.70 pot) and big (> 0.70 pot) bets. */
export const HOLDEM_ELASTICITY_BASE_FOLD: Readonly<
  Record<'flop' | 'turn' | 'river', Readonly<{ small: number; big: number }>>
> = Object.freeze({
  flop: Object.freeze({ small: 0.34, big: 0.5 }),
  turn: Object.freeze({ small: 0.34, big: 0.5 }),
  river: Object.freeze({ small: 0.33, big: 0.49 }),
});

function elasticityBucketMult(
  rec: HoldemFoldBucketRecord | null | undefined,
  baseRate: number,
  k: number
): { mult: number; n: number } {
  if (!rec || !fin(rec.opps) || !(rec.opps > 0)) return { mult: 1, n: 0 };
  const n = rec.opps;
  const f = clamp(fin(rec.folds) ? rec.folds : 0, 0, n);
  const g = clamp(baseRate, 0.05, 0.9);
  const shrunkRate = (f + k * g) / (n + k);
  return {
    mult: clamp(shrunkRate / g, HOLDEM_ELASTICITY_MIN_MULT, HOLDEM_ELASTICITY_MAX_MULT),
    n,
  };
}

/**
 * Compute size-specific fold multiplier `m(potFrac)` and `relativeTilt = multiplier / mPooled` from
 * independent small (`<= 0.70` pot) and big (`> 0.70` pot) NLH opponent fold records.
 * Exact identity (`multiplier = 1`, `relativeTilt = 1`) when unread.
 */
export function holdemSizingFoldElasticity(params: {
  readonly street: 'flop' | 'turn' | 'river';
  readonly potFrac: number;
  readonly foldSmall: HoldemFoldBucketRecord | null | undefined;
  readonly foldBig: HoldemFoldBucketRecord | null | undefined;
  readonly smallPrior?: number;
  readonly bigPrior?: number;
  readonly k?: number;
}): HoldemElasticityResult {
  const base = HOLDEM_ELASTICITY_BASE_FOLD[params.street];
  const k =
    fin(params.k) && (params.k as number) > 0 ? (params.k as number) : HOLDEM_ELASTICITY_PRIOR_K;
  const sm = elasticityBucketMult(params.foldSmall, params.smallPrior ?? base.small, k);
  const bg = elasticityBucketMult(params.foldBig, params.bigPrior ?? base.big, k);
  const hasRecord = sm.n > 0 || bg.n > 0;
  if (!hasRecord) {
    return {
      multiplier: 1,
      nEff: 0,
      mSmall: 1,
      mBig: 1,
      mPooled: 1,
      relativeTilt: 1,
      hasRecord: false,
    };
  }
  const frac = fin(params.potFrac) && params.potFrac > 0 ? params.potFrac : 0.5;
  const t = clamp01(
    (frac - HOLDEM_ELASTICITY_SMALL_FRAC) /
      (HOLDEM_ELASTICITY_BIG_FRAC - HOLDEM_ELASTICITY_SMALL_FRAC)
  );
  const multiplier = clamp(
    (1 - t) * sm.mult + t * bg.mult,
    HOLDEM_ELASTICITY_MIN_MULT,
    HOLDEM_ELASTICITY_MAX_MULT
  );
  const nEff = (1 - t) * sm.n + t * bg.n;
  const mPooled = clamp(
    (sm.n * sm.mult + bg.n * bg.mult) / Math.max(1e-9, sm.n + bg.n),
    HOLDEM_ELASTICITY_MIN_MULT,
    HOLDEM_ELASTICITY_MAX_MULT
  );
  const relativeTilt = clamp(
    multiplier / mPooled,
    HOLDEM_ELASTICITY_MIN_MULT,
    HOLDEM_ELASTICITY_MAX_MULT
  );
  return {
    multiplier,
    nEff,
    mSmall: sm.mult,
    mBig: bg.mult,
    mPooled,
    relativeTilt,
    hasRecord: true,
  };
}

// ───────────────────────── 4. NLH Cash Small-Bet Range Protection ─────────────────────────

export type HoldemSmallBetBand = 's' | 'm' | 'l';

export interface HoldemSmallBetProtectHud {
  stat: (
    opponentId: string,
    stat: string,
    prior?: number | null,
    receipt?: boolean
  ) => { p: number | null; n: number; k: number };
}

export interface HoldemSmallBetProtectDeps {
  readonly hud: HoldemSmallBetProtectHud;
  readonly rake: number;
  readonly inPosition: boolean;
  readonly mindOn: boolean;
  readonly snapLegal: (amount: number) => { action: string; amount?: number } | null;
}

export interface HoldemSmallBetProtectResult {
  readonly decision: HorseDecision;
  readonly changed?: 'upsized' | 'trapped';
  readonly failed?: true;
}

export interface HoldemSmallBetBandShares {
  readonly f: number;
  readonly c: number;
  readonly r: number;
  readonly foldSe: number;
  readonly raiseSe: number;
}

const NLH_EQ_FOLD_ANCHOR: Readonly<Record<HoldemSmallBetBand, number>> = Object.freeze({
  s: 0.28,
  m: 0.38,
  l: 0.5,
});
const NLH_EQ_RAISE_ANCHOR: Readonly<Record<HoldemSmallBetBand, number>> = Object.freeze({
  s: 0.11,
  m: 0.08,
  l: 0.05,
});
const NLH_BAND_PRIOR_K = 20;

export function holdemSmallBetBandOf(potFrac: number): HoldemSmallBetBand {
  return potFrac < 0.4 ? 's' : potFrac < 0.75 ? 'm' : 'l';
}

export function holdemSmallBetBandShares(params: {
  readonly street: 'flop' | 'turn';
  readonly band: HoldemSmallBetBand;
  readonly opponentId: string | null;
  readonly hud: HoldemSmallBetProtectHud;
  readonly mindOn: boolean;
}): HoldemSmallBetBandShares {
  const popF = NLH_EQ_FOLD_ANCHOR[params.band];
  const popR = NLH_EQ_RAISE_ANCHOR[params.band];
  const popFSe = Math.sqrt((popF * (1 - popF)) / (NLH_BAND_PRIOR_K * 2));
  const popRSe = Math.sqrt((popR * (1 - popR)) / (NLH_BAND_PRIOR_K * 2));
  let f = popF;
  let r = popR;
  let foldSe = popFSe;
  let raiseSe = popRSe;
  const sk = params.street === 'flop' ? 'f' : 't';
  if (params.mindOn && params.opponentId) {
    const hf = params.hud.stat(params.opponentId, `${sk}.fBet.${params.band}`, popF, false);
    if (fin(hf.p)) {
      f = clamp(hf.p, 0.02, 0.92);
      const n = fin(hf.n) ? Math.max(0, hf.n) : 0;
      const k = fin(hf.k) && hf.k > 0 ? hf.k : NLH_BAND_PRIOR_K;
      const wP = k / (n + k);
      const ownSe = n > 0 ? Math.sqrt((f * (1 - f)) / (n + k)) : 0;
      foldSe = Math.hypot(ownSe, wP * popFSe);
    }
    const hr = params.hud.stat(params.opponentId, `${sk}.rBet.${params.band}`, popR, false);
    if (fin(hr.p)) {
      r = clamp(hr.p, 0.01, 0.55);
      const n = fin(hr.n) ? Math.max(0, hr.n) : 0;
      const k = fin(hr.k) && hr.k > 0 ? hr.k : NLH_BAND_PRIOR_K;
      const wP = k / (n + k);
      const ownSe = n > 0 ? Math.sqrt((r * (1 - r)) / (n + k)) : 0;
      raiseSe = Math.hypot(ownSe, wP * popRSe);
    }
  }
  const sum = f + r;
  if (sum > 0.96) {
    const scale = 0.96 / sum;
    f *= scale;
    r *= scale;
  }
  const c = Math.max(0.04, 1 - f - r);
  return { f, c, r, foldSe, raiseSe };
}

export function holdemSmallBetWeakEv(
  pot: number,
  B: number,
  rake: number,
  eqCall: number,
  realization: number,
  sh: HoldemSmallBetBandShares
): { ev: number; se: number } {
  const keep = 1 - clamp(rake, 0, 0.25);
  const evFold = pot * keep;
  const evCall = realization * eqCall * (pot + 2 * B) * keep - B;
  const evRaise = -B;
  const ev = sh.f * evFold + sh.c * evCall + sh.r * evRaise;
  const dF = (evFold - evCall) * sh.foldSe;
  const dR = (evRaise - evCall) * sh.raiseSe;
  return { ev, se: Math.hypot(dF, dR) };
}

export function holdemSmallBetStrongEv(
  pot: number,
  B: number,
  effStack: number,
  rake: number,
  eqCall: number,
  eqRaise: number,
  sh: HoldemSmallBetBandShares
): { ev: number; se: number } {
  const keep = 1 - clamp(rake, 0, 0.25);
  // Typical NLH raise facing a bet is ~3x bet (capped by effective stack).
  const raiseTo = Math.min(effStack, Math.max(B * 3, B + pot * 0.75));
  const evFold = pot * keep;
  const evCall = eqCall * (pot + 2 * B) * keep - B;
  const evRaise = eqRaise * (pot + 2 * raiseTo) * keep - raiseTo;
  const ev = sh.f * evFold + sh.c * evCall + sh.r * evRaise;
  const dF = (evFold - evCall) * sh.foldSe;
  const dR = (evRaise - evCall) * sh.raiseSe;
  return { ev, se: Math.hypot(dF, dR) };
}

function holdemBoardIsThreatening(board: readonly Card[]): boolean {
  const suitCounts = new Map<string, number>();
  const ranks: number[] = [];
  for (const c of board) {
    suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
    const rv = RANK_VAL[c.rank] ?? 0;
    if (rv > 0) ranks.push(rv);
  }
  for (const cnt of suitCounts.values()) if (cnt >= 3) return true;
  const uniq = [...new Set(ranks)].sort((a, b) => a - b);
  if (uniq.length >= 3) {
    for (let i = 0; i + 2 < uniq.length; i++) {
      if ((uniq[i + 2] as number) - (uniq[i] as number) <= 3) return true;
    }
  }
  return false;
}

/**
 * Exact 1-based board rank-multiplicity category (matching `Math.floor(scoreHoldem(...) / 0x100000)`):
 * 1=HC, 2=1P, 3=2P, 4=Trips, 7=FH, 8=Quads (N-C7: works on 3- and 4-card boards, never treating air
 * on `7-7-7` or `7-7-7-7` as hero trips/quads).
 */
export function holdemBoardCategory1Based(board: readonly Card[]): number {
  const rankCounts = new Map<string, number>();
  for (const c of board) rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
  let maxMult = 0;
  let pairs = 0;
  for (const cnt of rankCounts.values()) {
    if (cnt > maxMult) maxMult = cnt;
    if (cnt === 2) pairs++;
  }
  const multCat =
    maxMult >= 4
      ? 8
      : maxMult === 3 && pairs >= 1
        ? 7
        : maxMult === 3
          ? 4
          : pairs >= 2
            ? 3
            : maxMult === 2
              ? 2
              : 1;
  if (board.length >= 5) {
    return Math.max(multCat, Math.floor(scoreHoldem([...board], board.length, false) / 0x100000));
  }
  return multCat;
}

/** Strip stale `amount` whenever a snapped decision transitions to `'all_in'` (N-m6). */
export function applySnappedHoldemBetDecision(
  base: HorseDecision,
  snappedAction: string,
  snappedAmount?: number
): HorseDecision {
  if (snappedAction === 'all_in') {
    const out: HorseDecision = { ...base, action: 'all_in' };
    delete out.amount;
    return out;
  }
  return {
    ...base,
    action: snappedAction as HorseDecision['action'],
    ...(snappedAmount !== undefined ? { amount: snappedAmount } : {}),
  };
}

/**
 * Small-bet size-tell protection for NLH cash (guarded by `effStack` and `deps.mindOn`):
 *   - Leg 1: Up-sizes exposed weak small bets (< 0.40 pot, below two pair) to half-pot when facing
 *     aggressive small-bet raising & low small-bet fold equity makes half-pot strictly higher EV.
 *   - Leg 2: Protects small bets (0.33 pot) with non-vulnerable strong hands (set/trips+ on dry
 *     boards or full house+, SPR >= 2.0) when inducing a raise is strictly higher EV than betting large.
 */
export function holdemSmallBetRangeProtectionRule(
  decision: HorseDecision,
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  deps: HoldemSmallBetProtectDeps
): HoldemSmallBetProtectResult {
  const same: HoldemSmallBetProtectResult = { decision };
  if (!deps.mindOn) return same;
  if (decision.action !== 'bet' || !fin(decision.amount) || !(decision.amount > 0)) return same;
  try {
    const variant = String(gs.gameVariant ?? '').toLowerCase();
    if (variant !== 'nlh') return same;
    const hole = hero.cards ?? [];
    if (hole.length !== 2) return same;
    if (gs.gameMode !== undefined && gs.gameMode !== 'cash') return same;
    if (gs.tournament != null) return same;
    if (gs.bombPot === true) return same;
    if (
      (gs.boardCount ?? 1) > 1 ||
      (gs.communityCards2?.length ?? 0) > 0 ||
      (gs.communityCards3?.length ?? 0) > 0
    )
      return same;
    if (
      gs.bettingStructure === 'fixed_limit' ||
      gs.allInOrFold === true ||
      gs.wagersCapped === true
    )
      return same;
    const street = gs.stage === 'flop' ? 'flop' : gs.stage === 'turn' ? 'turn' : null;
    if (!street) return same;
    const board = gs.communityCards ?? [];
    if (board.length !== (street === 'flop' ? 3 : 4)) return same;
    const toCall = Math.max(0, (gs.currentBet ?? 0) - (hero.bet ?? 0));
    if (toCall > 0.005) return same;
    const pot = gs.pot ?? 0;
    if (!(pot > 0.005)) return same;
    const live = (gs.players ?? []).filter((p) => !p.is_folded && !p.is_sitting_out);
    if (live.length !== 2) return same;
    const opp = live.find((p) => p.seat !== hero.seat);
    if (!opp) return same;

    const bOrig = decision.amount;
    const effStack = Math.min(hero.stack, opp.stack);
    if (!(effStack > 0.005)) return same;
    if (bOrig >= effStack - 0.005) return same;
    const fracOrig = bOrig / pot;
    const spr = effStack / pot;

    const all = [...hole, ...board];
    const score = scoreHoldem(all, all.length, false);
    const cat = Math.floor(score / 0x100000);
    // N-C7: exact board rank-multiplicity category (1-based) on 3- and 4-card boards so hero must
    // strictly beat the board's own trips/quads to qualify as strong / very strong.
    const boardCat = holdemBoardCategory1Based(board);
    const isStrong = cat >= 4 && cat > boardCat;
    const isVeryStrong =
      cat > boardCat && (cat >= 7 || (cat >= 4 && !holdemBoardIsThreatening(board)));

    const sharesOf = (band: HoldemSmallBetBand) =>
      holdemSmallBetBandShares({
        street,
        band,
        opponentId: opp.user_id ?? null,
        hud: deps.hud,
        mindOn: deps.mindOn,
      });

    // LEG 1: Up-size exposed weak small bets (< 0.40 pot, !isStrong) to half-pot when strictly higher EV.
    if (fracOrig < 0.4 && !isStrong && cat <= 2) {
      const targetAmt = round2(pot * 0.5);
      if (targetAmt <= bOrig + 0.005 || targetAmt >= effStack - 0.005) return same;
      const legal = deps.snapLegal(targetAmt);
      if (
        !legal ||
        legal.action !== 'bet' ||
        !fin(legal.amount) ||
        legal.amount >= effStack - 0.005
      )
        return same;
      const bAlt = round2(legal.amount);
      if (bAlt <= bOrig + 0.005 || bAlt / pot < 0.4) return same;

      const eqCall = cat === 2 ? 0.36 : 0.16;
      const real = realizationFactor({ street, inPosition: deps.inPosition });
      const origEval = holdemSmallBetWeakEv(pot, bOrig, deps.rake, eqCall, real, sharesOf('s'));
      const altEval = holdemSmallBetWeakEv(
        pot,
        bAlt,
        deps.rake,
        eqCall,
        real,
        sharesOf(holdemSmallBetBandOf(bAlt / pot))
      );
      const margin = Math.hypot(origEval.se, altEval.se);
      if (altEval.ev - origEval.ev > margin) {
        return {
          decision: applySnappedHoldemBetDecision(decision, legal.action, bAlt),
          changed: 'upsized',
        };
      }
      return same;
    }

    // LEG 2: Protect small bets (0.33 pot) with non-vulnerable strong hands when inducing a raise is strictly +EV.
    if (fracOrig >= 0.4 && isVeryStrong && spr >= 2.0 && bOrig < hero.stack * 0.6) {
      const targetAmt = round2(pot * 0.33);
      if (targetAmt >= bOrig - 0.005 || targetAmt < (gs.bigBlind ?? 1) - 0.005) return same;
      const legal = deps.snapLegal(targetAmt);
      if (!legal || legal.action !== 'bet' || !fin(legal.amount) || legal.amount >= bOrig - 0.005)
        return same;
      const bAlt = round2(legal.amount);
      if (bAlt / pot >= 0.4 || bAlt / pot < 0.25) return same;

      const eqCall = cat >= 7 ? 0.93 : 0.85;
      const eqRaise = cat >= 7 ? 0.88 : 0.76;
      const origEval = holdemSmallBetStrongEv(
        pot,
        bOrig,
        effStack,
        deps.rake,
        eqCall,
        eqRaise,
        sharesOf(holdemSmallBetBandOf(fracOrig))
      );
      const altEval = holdemSmallBetStrongEv(
        pot,
        bAlt,
        effStack,
        deps.rake,
        eqCall,
        eqRaise,
        sharesOf('s')
      );
      const margin = Math.hypot(origEval.se, altEval.se);
      if (altEval.ev - origEval.ev > margin) {
        return {
          decision: applySnappedHoldemBetDecision(decision, legal.action, bAlt),
          changed: 'trapped',
        };
      }
    }
    return same;
  } catch {
    return { decision, failed: true };
  }
}

// ───────────────────────── 5. NLH Cash Deep-Stack Dynamic Turn Realization ─────────────────────────

export interface HoldemDeepTurnRealizationInput {
  readonly inPosition: boolean;
  /** Effective remaining stack behind after hero calls the turn bet, divided by river pot after call. */
  readonly sprAfterCall: number;
  /** (rBetCk.p - rBetCk.prior), 0 when unread. */
  readonly riverBetCkDelta: number;
  /** (rRaiseBet.p - rRaiseBet.prior), 0 when unread. */
  readonly riverRaiseDelta: number;
  /** Draw/redraw outs (flush draw = 9, OESD = 8, gutshot = 4) from O(1) holdemTurnDrawOuts. */
  readonly drawOuts: number;
  /** Optional robustness shield in [0, 1] for made monster hands (sets/straights/flushes+ realize strongly). */
  readonly madeShield?: number;
  /** Optional base realization ceiling (defaults to 0.94 IP / 0.84 OOP). */
  readonly baseRealization?: number;
}

export interface HoldemDeepTurnRealizationResult {
  readonly realization: number;
  readonly depthFactor: number;
  readonly aggExcess: number;
  readonly redrawShield: number;
  readonly drag: number;
}

export const HOLDEM_DEEP_TURN_SPR_FLOOR = 0.5;
export const HOLDEM_DEEP_TURN_SPR_SPAN = 3.5;
export const HOLDEM_DEEP_TURN_BASE_IP = 0.94;
export const HOLDEM_DEEP_TURN_BASE_OOP = 0.84;
export const HOLDEM_DEEP_TURN_DRAG_IP = 0.08;
export const HOLDEM_DEEP_TURN_DRAG_OOP = 0.18;
export const HOLDEM_DEEP_TURN_MIN_REALIZATION = 0.55;

/** O(1) NLH turn draw outs estimate (flush draw + open-ended / gutshot straight draw). Pure; zero MC. */
export function holdemTurnDrawOuts(hole: readonly Card[], board: readonly Card[]): number {
  if (hole.length !== 2 || board.length !== 4) return 0;
  const all = [...hole, ...board];
  const suitCounts = new Map<string, number>();
  for (const c of all) suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
  let flushOuts = 0;
  for (const [s, cnt] of suitCounts) {
    if (cnt === 4 && hole.some((h) => h.suit === s)) {
      flushOuts = 9;
      break;
    }
  }
  const boardRankMask = new Set<number>();
  for (const c of board) {
    const v = RANK_VAL[c.rank] ?? 0;
    if (v > 0) {
      boardRankMask.add(v);
      if (v === 14) boardRankMask.add(1);
    }
  }
  // N-M9: hole cards must contribute at least 1 rank NOT already on the board to count straight outs
  // (so K-2 on 5-6-7-8 does NOT get credited with 8 board-straight outs).
  const holeOnlyRanks = new Set<number>();
  for (const c of hole) {
    const v = RANK_VAL[c.rank] ?? 0;
    if (v > 0 && !boardRankMask.has(v)) {
      holeOnlyRanks.add(v);
      if (v === 14) holeOnlyRanks.add(1);
    }
  }
  const rankMask = new Set<number>(boardRankMask);
  for (const r of holeOnlyRanks) rankMask.add(r);
  // Count distinct missing ranks that complete a 5-card straight with hero contributing >= 1 non-board rank.
  let straightRankCompletions = 0;
  if (holeOnlyRanks.size > 0) {
    for (let cand = 2; cand <= 14; cand++) {
      if (rankMask.has(cand)) continue;
      let makes = false;
      for (let hi = 5; hi <= 14; hi++) {
        let have = 0;
        let usesCand = false;
        let usesHoleOnly = false;
        for (let r = hi - 4; r <= hi; r++) {
          const key = r === 1 ? 14 : r;
          if (key === cand) {
            have++;
            usesCand = true;
          } else if (rankMask.has(r)) {
            have++;
            if (holeOnlyRanks.has(r)) usesHoleOnly = true;
          }
        }
        if (have === 5 && usesCand && usesHoleOnly) {
          makes = true;
          break;
        }
      }
      if (makes) straightRankCompletions++;
    }
  }
  const straightOuts = Math.min(8, straightRankCompletions * 4);
  // Avoid double-counting overlapping flush+straight outs.
  return Math.min(15, flushOuts + Math.round(straightOuts * (flushOuts > 0 ? 0.75 : 1)));
}

/**
 * Dynamic SPR-scaled turn call realization for NLH deep cash pots (O(1) arithmetic; zero MC).
 * Deep SPR OOP against aggressive river bettors reduces realization for vulnerable bluff-catchers,
 * while strong draws IP realize implied-odds upside. All-in calls (`sprAfterCall <= 1e-6`) realize 1.00.
 */
export function holdemDeepTurnRealization(
  input: HoldemDeepTurnRealizationInput
): HoldemDeepTurnRealizationResult {
  const spr = fin(input.sprAfterCall) && input.sprAfterCall > 0 ? input.sprAfterCall : 0;
  // N-M9: all-in turn call sees the river card with zero further betting, realizing 100% of equity.
  if (spr <= 1e-6) {
    return { realization: 1, depthFactor: 0, aggExcess: 0, redrawShield: 0, drag: 0 };
  }
  const depthFactor = clamp01((spr - HOLDEM_DEEP_TURN_SPR_FLOOR) / HOLDEM_DEEP_TURN_SPR_SPAN);
  const betDelta = fin(input.riverBetCkDelta) ? input.riverBetCkDelta : 0;
  const raiseDelta = fin(input.riverRaiseDelta) ? input.riverRaiseDelta : 0;
  const aggExcess = clamp(betDelta * 0.8 + raiseDelta * 1.2, -0.25, 0.35);
  const outs = fin(input.drawOuts) && input.drawOuts > 0 ? input.drawOuts : 0;
  const redrawShield = clamp01(outs / 12);
  const made = fin(input.madeShield) ? clamp01(input.madeShield as number) : 0;
  const shield = Math.max(redrawShield, made);
  const r0 = fin(input.baseRealization)
    ? clamp(input.baseRealization as number, HOLDEM_DEEP_TURN_MIN_REALIZATION, 1)
    : input.inPosition
      ? HOLDEM_DEEP_TURN_BASE_IP
      : HOLDEM_DEEP_TURN_BASE_OOP;
  const baseDrag = input.inPosition ? HOLDEM_DEEP_TURN_DRAG_IP : HOLDEM_DEEP_TURN_DRAG_OOP;
  const drag = depthFactor * baseDrag * (1 + aggExcess) * (1 - 0.65 * shield);
  const impliedBonus = (input.inPosition ? 0.08 : 0.04) * redrawShield * depthFactor;
  const realization = clamp(r0 - drag + impliedBonus, HOLDEM_DEEP_TURN_MIN_REALIZATION, 1);
  return { realization, depthFactor, aggExcess, redrawShield, drag };
}

// ───────────────────────── 6. NLH Cash Seat-Relative IP/OOP Aggression ─────────────────────────

export interface HoldemIpAggressorStats {
  readonly threeBetP?: number | null;
  readonly threeBetPrior?: number | null;
  readonly flopStabP?: number | null;
  readonly flopStabPrior?: number | null;
  readonly flopRaiseBetP?: number | null;
  readonly flopRaiseBetPrior?: number | null;
}

export interface HoldemSeatRelativeAdjustment {
  readonly pfExcess: number;
  readonly postExcess: number;
  /** Additive open threshold bump for non-premium opens with aggressive IP seats behind (`[0, 0.05]`). */
  readonly openBump: number;
  /** Additive OOP preflop call threshold bump facing 1 raise (`[0, 0.03]`). */
  readonly oopCallBump: number;
  /** Realization discount subtracted on OOP flop c-bets (`[0, 0.07]`). */
  readonly oopFlopRealizationDrop: number;
  /** C-bet frequency multiplier on OOP flop c-bets (`[0.78, 1.0]`). */
  readonly oopFlopCbetMult: number;
}

export const HOLDEM_SEAT_REL_PRIOR_3BET = 0.075;
export const HOLDEM_SEAT_REL_PRIOR_FLOP_STAB = 0.4;
export const HOLDEM_SEAT_REL_PRIOR_FLOP_RAISE = 0.11;
export const HOLDEM_SEAT_REL_MAX_OPEN_BUMP = 0.05;
export const HOLDEM_SEAT_REL_MAX_OOP_CALL_BUMP = 0.03;
export const HOLDEM_SEAT_REL_MAX_REALIZATION_DROP = 0.07;
export const HOLDEM_SEAT_REL_MAX_CBET_TRIM = 0.22;

function relExcess(
  p: number | null | undefined,
  prior: number | null | undefined,
  defPrior: number
): number {
  const pr = fin(prior) && (prior as number) > 0.01 ? (prior as number) : defPrior;
  if (!fin(p)) return 0;
  return ((p as number) - pr) / pr;
}

/**
 * Compute continuous seat-relative adjustment from the maximum aggression excess across all live
 * opponents who act strictly AFTER hero postflop (`actsAfterPostflop`). Unread yields 0 excess.
 */
export function holdemSeatRelativeAdjustment(
  ipOpponents: readonly HoldemIpAggressorStats[]
): HoldemSeatRelativeAdjustment {
  let maxPf = 0;
  let maxPost = 0;
  for (const opp of ipOpponents) {
    const e3b = relExcess(opp.threeBetP, opp.threeBetPrior, HOLDEM_SEAT_REL_PRIOR_3BET);
    const eStab = relExcess(opp.flopStabP, opp.flopStabPrior, HOLDEM_SEAT_REL_PRIOR_FLOP_STAB);
    const eRaise = relExcess(
      opp.flopRaiseBetP,
      opp.flopRaiseBetPrior,
      HOLDEM_SEAT_REL_PRIOR_FLOP_RAISE
    );
    const pf = clamp01(0.55 * e3b + 0.45 * eStab);
    const post = clamp01(0.6 * eRaise + 0.4 * eStab);
    if (pf > maxPf) maxPf = pf;
    if (post > maxPost) maxPost = post;
  }
  return {
    pfExcess: maxPf,
    postExcess: maxPost,
    openBump: clamp(maxPf * HOLDEM_SEAT_REL_MAX_OPEN_BUMP, 0, HOLDEM_SEAT_REL_MAX_OPEN_BUMP),
    oopCallBump: clamp(
      maxPf * HOLDEM_SEAT_REL_MAX_OOP_CALL_BUMP,
      0,
      HOLDEM_SEAT_REL_MAX_OOP_CALL_BUMP
    ),
    oopFlopRealizationDrop: clamp(
      maxPost * HOLDEM_SEAT_REL_MAX_REALIZATION_DROP,
      0,
      HOLDEM_SEAT_REL_MAX_REALIZATION_DROP
    ),
    oopFlopCbetMult: clamp(
      1 - HOLDEM_SEAT_REL_MAX_CBET_TRIM * maxPost,
      1 - HOLDEM_SEAT_REL_MAX_CBET_TRIM,
      1
    ),
  };
}
