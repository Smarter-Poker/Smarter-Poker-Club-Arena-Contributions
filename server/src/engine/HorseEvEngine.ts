/**
 * ═══════════════════════════════════════════════════════════════════════════
 * HORSE EV ENGINE — the arithmetic behind every choice (V38, 2026-09-03)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan: "THE 8.8M HANDS ARE HOLD'EM ONLY, SO YOU NEED TO DOUBLE DOWN AND BUILD
 * IN THE LOGIC AND PROGRAMMING FOR WHAT THEY SHOULD BE DOING WITH CERTAIN
 * HANDS AND CERTAIN SITUATIONS. WE NEED TO BUILD AN ENGINE THAT FOLLOWS THE
 * GTO MATH BEHIND EACH AND EVERY CHOICE, AND FIND THE BEST ONE AT ALL TIMES."
 * And on the river: "THIS NEEDS TO BE SOLVER BASED, IT SHOULDN'T BE A FLAT
 * LINE VARIABLE."
 *
 * WHAT A SOLVER ACTUALLY DOES, reduced to what a synchronous decision can
 * afford. A solver picks, for every hand in a range, the action whose
 * expected value is highest against an opponent who is doing the same, and
 * mixes at the indifference points so nothing can be exploited. The three
 * quantities that decide that at one node are:
 *
 *   1. hero's EQUITY against the range that is actually in the pot (the
 *      Monte Carlo against read ranges provides it — with the nut-discipline
 *      caps already applied by the caller when the line says the range is
 *      stronger than the sample);
 *   2. how much of that equity hero REALIZES from this seat on this street
 *      (realization: 1 on the river, less earlier and out of position);
 *   3. how often a bet of size s makes the opponent FOLD — and a solver
 *      opponent folds by minimum defence frequency, exactly s/(P+s) of the
 *      range it holds, adjusted by what THIS opponent has been seen to do.
 *
 * With those three the expected value of every action is arithmetic:
 *
 *   EV(fold)    = 0
 *   EV(check)   = r.eq.P                          (pot control: the hand sees the
 *                                                  next card for free)
 *   EV(call)    = r.eq.(P + c) - c                (c = the effective call)
 *   EV(bet s)   = f(s).P                          (they fold: the pot is hero's)
 *               + (1 - f(s)).[ r.eq'(s).(P + c + 2s) - (c + s) ]
 *                                                 (they continue with the part of
 *                                                  the range that did not fold)
 *
 * where eq'(s) is hero's equity against the CONTINUING range: the fold takes
 * the weakest f(s) of the range out, and those are the hands hero was
 * beating, so eq' = (eq - w.f)/(1 - f) with w the share of the folded hands
 * hero beat (0.85 — the folds are not all air). That single correction is
 * what stops the engine from "value betting" a hand that only gets called by
 * better, and what makes a bluff worth exactly what its fold equity buys.
 *
 * Multiway: every opponent must fold for the pot to be won outright, so
 * f_all = product of the individual folds, and the continuing equity is the
 * caller's own MC number (already priced against all of them).
 *
 * MIXING. The best action by EV is taken most of the time, but never always:
 * actions within a small margin of the best are mixed by their EV gap, so at
 * a true indifference the engine plays the solver's mixed frequency instead
 * of a deterministic tell. Legacy callers retain their pot-relative margin.
 * Live Hybrid callers additionally cap the estimated loss at 0.12 big blinds
 * relative to the highest priced EV, with stable per-horse preferences.
 *
 * SCOPE. Used as the ARBITER for the games with no solver export — Omaha
 * (4/5/6), PLO8, short deck, pineapple, fixed limit — and for every river
 * fold/call the hold'em solver range did not answer. The hold'em solver
 * layers (V27-V32) stay first where they hit. The nut-discipline layers
 * (V15/V20/V21) feed this engine their capped equity; they are not bypassed.
 *
 * Pure: no engine imports, no state, no I/O. Every number is a parameter, so
 * the engine is testable against closed-form cases (see HorseEvEngine.test.ts).
 */

export interface EvOpponentModel {
  /**
   * Multiplier on the MDF fold frequency for this opponent (1 = a solver
   * opponent, >1 folds more than MDF, <1 folds less). From the mind's fold-
   * to-aggression read; 1 with no read.
   */
  foldMul: number;
  /** False for an all-in holding: it cannot fold or fund another wager.
   * Omission preserves older pure callers' ordinary live-opponent model. */
  canRespond?: boolean;
  /**
   * OPPONENT HUD (omahaOpponentLifetimeHud): the measured calibration of the fold model's lifetime input for hero's
   * FIRST bet of the street, by size (sm = up to 0.7 pot, bg = above 0.7 pot or all-in). Applied to the fold share
   * after the model's own clamps (HUD_EV_FOLD_CALIBRATION in HorseMind). Absent = today's price.
   */
  foldCal?: { sm: number; bg: number };
}

import {
  callContinuationValue,
  wagerRealization,
  continuationMixWindow,
  type BarrelContinuation,
} from './HorseContinuation.js';
import { noteFire } from './BrainTelemetry.js';
import {
  HORSE_INDIFFERENCE_EV_BAND_BB,
  indifferenceStyleSeedsFor,
  resolveIndifferenceTieBreak,
} from './HorsePersona.js';
export { barrelContinuationValue } from './HorseContinuation.js';
export type { BarrelContinuation } from './HorseContinuation.js';

export interface EvRunoutLookahead {
  /** Share of unseen next-street cards that improve hero (`0..1`). */
  goodShare: number;
  /** Share of unseen next-street cards that bring scare / counterfeit runouts (`0..1`). */
  scareShare: number;
  /** Hero's estimated equity lift on good runouts (`0..0.35`). */
  goodEquityLift?: number;
  /** Hero's estimated equity drop on scare runouts (`0..0.35`). */
  scareEquityDrop?: number;
  /** Whether hero holds the nut blocker to leverage scare runouts in position / with lead. */
  scareBlockerLeverage?: boolean;
}

/** Supplied only by the live Hybrid profile. EV remains in chips; this is its BB conversion. */
export interface HorseEvIndifferenceContext {
  horseId: string;
  mode: 'cash' | 'tournament';
  bigBlind: number;
  /** Trusted ICM bubble factor, when available; never widens the band. */
  bubbleFactor?: number;
  handKey?: string | number;
  /** Count this decision's indifference evidence (live telemetry-on decisions only). */
  telemetry?: boolean;
  /**
   * horsePlayStyles (HorseOmahaPlayStyle, default off): the aggression
   * tie-break of this decision in place of the Horse's own seed, clamped to
   * the seed's own range (plus or minus HORSE_INDIFFERENCE_EV_BAND_BB). Like
   * the seed it acts only among candidates inside the indifference band.
   * Absent on every decision without the option: the Horse's own seed.
   */
  aggressionBias?: number;
  /**
   * horsePlayStyles (HorseOmahaPlayStyle.omahaPlayStyleTieBandMul, default
   * off): the indifference band is multiplied by this (1..2) for a candidate
   * MORE aggressive than the best only (a bet against a check). Absent on
   * every decision without the option: the band as it is.
   */
  aggressionBandMul?: number;
  /**
   * horseCoreEvIsDeterministic (default off): zero +/-0.02 BB hash jitter in
   * resolveIndifferenceTieBreak. Absent/false: byte-identical.
   */
  deterministicEv?: boolean;
}

export interface EvSpot {
  /** hero's equity vs the range in the pot (0..1), caps already applied */
  equity: number;
  /** pot INCLUDING any bet hero is facing (effective, uncallable excess removed) */
  pot: number;
  /** effective call (0 when not facing a bet) */
  toCall: number;
  /** hero's chips behind */
  stack: number;
  /** the deepest live opponent's chips behind + bet (effective stack cap) */
  effectiveStack: number;
  street: 'flop' | 'turn' | 'river' | 'pineapple_discard';
  inPosition: boolean;
  /** live opponents still in the hand */
  opponents: number;
  /** per-opponent fold models, in any order; missing entries are solver (1) */
  models?: EvOpponentModel[];
  /** equity realization factor (0..1]; 1 on the river */
  realization: number;
  continuation?: BarrelContinuation;
  /** Optional bounded 2-street (`good / neutral / scare`) stratified lookahead on flop/turn. */
  runout?: EvRunoutLookahead;
  /** Optional combinatorial card-removal fold-equity delta (`-0.08 .. +0.12`). */
  cardRemovalFoldDelta?: number;
  /** Optional side-game pot overlay in chips (`7-2` bounty / active `Kill Pot` incentive). */
  sideGamePotOverlay?: number;
  /** marginal rake on the pot in cash (0..0.5) */
  rakeMarg?: number;
  /** Total fraction deducted from the projected call award (0..1).
   * Separate from the marginal rate used to model additional wagers. */
  callDeductionFraction?: number;
  /** tournament survival premium to subtract from equity on a stack-off (0..0.15) */
  riskPremium?: number;
  /** minimum legal bet / raise increment */
  minBet: number;
  /** maximum legal wager (pot-limit cap or stack); Infinity for no-limit */
  maxBet: number;
  /** candidate sizes as fractions of the pot hero would be betting into */
  sizes?: number[];
  /**
   * Hero holds the betting lead. A check hands the initiative over: the
   * opponent stabs at the pot hero declined to bet, so the equity a check
   * realizes is lower than a bet's — the one-street model's "free card"
   * assumption is corrected by this factor (0.85 on the check side).
   */
  initiative?: boolean;
  /** Optional Hybrid individuality, bounded against the highest estimated candidate EV. */
  indifference?: HorseEvIndifferenceContext;
  /** Map a nominal wager to the exact executable increment before pricing it. */
  normalizeWager?: (amount: number) => number | null;
  /**
   * omahaFoldModelFittedOnPeople (default off; HorseOmahaFoldModelFittedOnPeople): the fold share of
   * opponent `i` facing the bet `wager` into the pot he sees (`potFacing`), facing no bet, from the fold
   * model fitted on people, in place of mdfFold x foldMul. The card-removal delta still applies on top.
   * Null for an opponent or wager it does not price (that opponent keeps mdfFold). Never read when hero
   * faces a bet. Absent: exactly as before.
   * omahaFlopBetUsesMeasuredFoldShare (default off; HorseOmahaFlopBetMeasuredFoldShare) supplies the
   * same field on the flop from his measured fold to a Horse flop bet, only when the people model did
   * not price the spot (HorseLogic: one fold share per decision).
   */
  foldShareOf?: (opponent: number, potFacing: number, wager: number) => number | null;
  /** PRNG for the mixed strategy */
  rand: () => number;
  /**
   * horseCoreEvIsDeterministic (default off): pick strict deterministic argmax EV
   * with canonical tie-break (check > call > bet > raise > fold; smaller wager on
   * equal kind within 1e-9), consuming zero spot.rand() draws. Absent/false:
   * byte-identical to today.
   */
  deterministicEv?: boolean;
  /**
   * omahaSeatRelativeAggressionIsPriced (W1-C2): optional bet-branch-only realization override
   * (applied strictly to called/raised bet continuation, never to checkEV). Absent: equals `realization`.
   */
  betRealization?: number;
  /**
   * omahaSeatRelativeAggressionIsPriced (W1-C2): optional excess IP flop raise-back probability
   * penalty [0..0.5] applied strictly to the bet branch when not facing a bet (never to checkEV).
   * Absent/0: unchanged.
   */
  betRaiseBackPenalty?: number;
  /**
   * omahaFlopBetPricesTheRaise (default off; HorseOmahaFlopBetRaiseBranch):
   * the third answer to a bet facing no bet, heads-up. For the wager `s` it
   * gives the share of his WHOLE range that raises it (taken from the top of
   * the part that continues), the hero's equity against that share, and the
   * hero's priced answer once raised (the better of the call-off and the
   * fold, never below -(c + s)). Null for a wager it cannot price. Absent:
   * every bet is priced fold or call, exactly as before.
   */
  raiseBranch?: (wager: number) => EvRaiseBranch | null;
  /**
   * omahaFlopTurnBluffIsLinePriced (default off; HorseOmahaV38PeopleFold.omahaLineContinuationValue): heads-up, facing
   * no bet, the chips a CALLED bet still earns on the later streets by folding him out (his measured turn and river
   * answers), given the pot after the call and the stack left behind. It is credited on the part of the called range
   * the hero is behind (1 - equity against it), where the showdown realization pays nothing. Absent: unchanged.
   */
  lineContinuation?: (potAfterCall: number, stackBehind: number) => number;
  /**
   * omahaFlopTurnBluffIsLinePriced (lead-12 lane line2 2026-12-01; HorseOmahaV38PeopleFold.omahaLineCheckContinuation):
   * the same later-street value for the CHECK line (he checks it through, the Horse bets the next street), given the
   * pot now and the stack. Credited on the share he is behind (1 - equity), on the same footing as the bet's.
   * Absent: unchanged.
   */
  checkContinuation?: (potNow: number, stackNow: number) => number;
  /**
   * omahaFlopTurnBluffIsLinePriced L3/L4 (lead-12 lane line2 2026-12-01): the measurement error of the people / record
   * cells the line price reads, PER CELL (cell key -> signed contribution per unit of sensitivity). Present (heads-up,
   * nothing to call): the decision is deterministic, the best bet size when its EV beats the check's by more than
   * SE(Delta), the check otherwise; no indifference roll. SE(Delta) = the norm of the per-cell DIFFERENCE of the two
   * lines' errors (the lines read the same cells: their errors are summed per cell before squaring):
   *   foldErr(potFacing, wager, f): his fold share's error, per unit of dEV/df (= P - EV of the continuing branch);
   *   betContErr / checkContErr: the errors of the later-line values lineContinuation / checkContinuation return;
   *   raiseErr(potFacing, wager): the raise share's error, per unit of dEV/drho (raiseBranch present only).
   */
  lineGate?: {
    foldErr: (potFacing: number, wager: number, f: number) => Record<string, number>;
    betContErr: (potAfterCall: number, stackBehind: number) => Record<string, number>;
    checkContErr: (potNow: number, stackNow: number) => Record<string, number>;
    raiseErr?: (potFacing: number, wager: number) => Record<string, number>;
  };
}

/** One wager's raise branch (EvSpot.raiseBranch). */
export interface EvRaiseBranch {
  /** share of his whole range that raises the wager (0..1) */
  share: number;
  /** hero's equity against the raising share */
  equityRaise: number;
  /** hero's EV in chips once he raises: the better of the call-off and the fold */
  evFacingRaise: number;
}

export type EvAction =
  | { kind: 'fold' | 'check' | 'call'; ev: number }
  | {
      kind: 'bet' | 'raise';
      ev: number;
      amount: number;
      sizeFrac: number;
      foldEquity: number;
      /** EvSpot.raiseBranch only: the raising share priced into this wager's EV */
      raiseShare?: number;
      /** EvSpot.lineGate only: this wager's EV error per measured cell it reads (cell -> signed contribution) */
      gateErr?: Record<string, number>;
      /** EvSpot.raiseBranch only: the same wager priced fold or call (the price without the branch) */
      evWithoutRaise?: number;
    };

export interface EvVerdict {
  /** the action chosen (mixed near indifference) */
  pick: EvAction;
  /** the highest-EV action (deterministic) */
  best: EvAction;
  /** every candidate with its EV, best first */
  candidates: EvAction[];
  /** Present and true only when deterministicEv === true bypassed a multi-candidate mix pool. */
  deterministicMixResolved?: boolean;
}

/** Share of the folded part of a range that hero was beating anyway. */
const FOLDED_HANDS_HERO_BEAT = 0.85;
/** Mixing window: actions within this fraction of the pot of the best mix. */
const MIX_WINDOW_POT = 0.08;
/** Default size ladder (fractions of the pot hero bets into). */
const DEFAULT_SIZES = [0.33, 0.5, 0.75, 1.0, 1.5];

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

/**
 * MDF fold frequency of one solver opponent facing a wager `s` into a pot
 * `p` (the pot they see, i.e. including hero's wager on the other side is
 * what makes the price): they defend p/(p+s) of their range and fold the
 * rest. Scaled by the opponent's read, clamped so a read reshapes but never
 * zeroes.
 */
/** The fold share with the lifetime-input calibration of a first bet (see EvOpponentModel.foldCal); else unchanged. */
export function hudCalibratedFold(
  fold: number,
  cal: { sm: number; bg: number } | undefined,
  facing: boolean,
  potFacing: number,
  wager: number,
  stack: number
): number {
  if (!cal || facing || !(potFacing > 0) || !(wager > 0)) return fold;
  const big = wager / potFacing > 0.7 || (stack > 0 && wager >= stack - 1e-9);
  const f = big ? cal.bg : cal.sm;
  return Number.isFinite(f) && f > 0 ? clamp(fold * f, 0.02, 0.92) : fold;
}
export function mdfFold(potFacing: number, wager: number, foldMul: number = 1): number {
  if (!(wager > 0) || !(potFacing > 0)) return 0;
  const base = wager / (potFacing + wager);
  return clamp(base * clamp(foldMul, 0.4, 1.8), 0.02, 0.92);
}

/** Equity against the part of the range that continues after a fold of `f`. */
export function continuingEquity(equity: number, foldFrac: number): number {
  if (foldFrac <= 0) return equity;
  if (foldFrac >= 0.999) return equity;
  const eq = (equity - FOLDED_HANDS_HERO_BEAT * foldFrac) / (1 - foldFrac);
  return clamp(eq, 0.03, 0.99);
}

function indifferenceBand(context: HorseEvIndifferenceContext): number {
  if (
    typeof context.horseId !== 'string' ||
    !context.horseId.trim() ||
    (context.mode !== 'cash' && context.mode !== 'tournament') ||
    !Number.isFinite(context.bigBlind) ||
    context.bigBlind <= 0
  )
    return 0;
  const bf =
    context.mode === 'tournament' && Number.isFinite(context.bubbleFactor)
      ? Math.max(1, context.bubbleFactor!)
      : 1;
  return HORSE_INDIFFERENCE_EV_BAND_BB / Math.min(2, Math.sqrt(bf));
}

const actionPressure = (action: EvAction): number =>
  action.kind === 'bet' || action.kind === 'raise' ? 1 : action.kind === 'call' ? 0.5 : 0;

function personallyIndifferent(
  candidate: EvAction,
  best: EvAction,
  context: HorseEvIndifferenceContext,
  street: string,
  maxWager: number
): boolean {
  if (candidate === best) return true;
  const baseBand = indifferenceBand(context);
  const bandMul =
    context.aggressionBandMul !== undefined &&
    Number.isFinite(context.aggressionBandMul) &&
    actionPressure(candidate) > actionPressure(best)
      ? clamp(context.aggressionBandMul, 1, 2)
      : undefined;
  const band = bandMul !== undefined ? baseBand * bandMul : baseBand;
  const gapBB = (candidate.ev - best.ev) / context.bigBlind;
  if (!(band > 0) || !Number.isFinite(gapBB) || gapBB < -band) return false;
  const seeds = indifferenceStyleSeedsFor(context.horseId, context.mode);
  const size = (a: EvAction) => ('amount' in a ? a.amount / Math.max(0.01, maxWager) : 0);
  const ownAggressionBias =
    context.aggressionBias !== undefined && Number.isFinite(context.aggressionBias)
      ? clamp(context.aggressionBias, -HORSE_INDIFFERENCE_EV_BAND_BB, HORSE_INDIFFERENCE_EV_BAND_BB)
      : seeds.indifferenceAggressionBias;
  // The widened band carries a bias scaled with it: the top of the seed range
  // stays the top of the (wider) band.
  const aggressionBias = bandMul !== undefined ? ownAggressionBias * bandMul : ownAggressionBias;
  const bias =
    (actionPressure(candidate) - actionPressure(best)) * aggressionBias +
    (size(candidate) - size(best)) * seeds.sizingMixBias;
  return resolveIndifferenceTieBreak(gapBB, bias, {
    bubbleFactor: context.mode === 'tournament' ? context.bubbleFactor : undefined,
    handKey: context.handKey,
    street,
    ...(bandMul !== undefined ? { bandMul } : {}),
    ...(context.deterministicEv === true ? { deterministicEv: true } : {}),
  });
}

const DETERMINISTIC_EV_TIE_EPS = 1e-9;
const deterministicActionRank = (kind: EvAction['kind']): number => {
  switch (kind) {
    case 'check':
      return 0;
    case 'call':
      return 1;
    case 'bet':
      return 2;
    case 'raise':
      return 3;
    case 'fold':
      return 4;
  }
};
const compareDeterministicEv = (a: EvAction, b: EvAction): number => {
  const diff = b.ev - a.ev;
  if (Math.abs(diff) > DETERMINISTIC_EV_TIE_EPS) return diff;
  const r = deterministicActionRank(a.kind) - deterministicActionRank(b.kind);
  if (r !== 0) return r;
  if ('amount' in a && 'amount' in b) return a.amount - b.amount;
  return 0;
};

export function evaluateSpot(spot: EvSpot): EvVerdict {
  const r = clamp(spot.realization > 0 ? spot.realization : 1, 0.3, 1);
  const betR =
    spot.betRealization !== undefined &&
    Number.isFinite(spot.betRealization) &&
    spot.betRealization > 0
      ? clamp(spot.betRealization, 0.3, 1)
      : r;
  const rake = clamp(spot.rakeMarg ?? 0, 0, 0.5);
  const risk = clamp(spot.riskPremium ?? 0, 0, 0.15);
  const P = Math.max(0.01, spot.pot);
  const sideBonus = Math.max(0, spot.sideGamePotOverlay ?? 0);
  const effectivePotWin = P + sideBonus;
  const c = Math.max(0, Math.min(spot.toCall, spot.stack));
  const facing = c > 0;
  const betRaiseBackPenalty =
    !facing &&
    spot.betRaiseBackPenalty !== undefined &&
    Number.isFinite(spot.betRaiseBackPenalty) &&
    spot.betRaiseBackPenalty > 0
      ? clamp(spot.betRaiseBackPenalty, 0, 0.5)
      : 0;
  const stack = Math.max(0, spot.stack);
  const eff = Math.max(0, Math.min(stack, spot.effectiveStack > 0 ? spot.effectiveStack : stack));
  const eq = clamp(spot.equity, 0, 1);
  const models = spot.models ?? [];
  const opps = Math.max(1, Math.floor(spot.opponents));
  let hasResponder = false;
  for (let i = 0; i < opps; i++) {
    if (models[i]?.canRespond !== false) hasResponder = true;
  }

  // Bounded 2-street stratified runout lookahead (`good / neutral / scare`):
  // When `spot.runout` is supplied on flop/turn, computes expected next-street
  // realization & implied value shift across good, blank, and scare cards.
  let runoutEqDelta = 0;
  let runoutCheckBonus = 0;
  if (spot.runout && (spot.street === 'flop' || spot.street === 'turn')) {
    const gShare = clamp(spot.runout.goodShare, 0, 1);
    const sShare = clamp(spot.runout.scareShare, 0, Math.max(0, 1 - gShare));
    const gLift = clamp(spot.runout.goodEquityLift ?? 0.16, 0, 0.35);
    const sDrop = clamp(spot.runout.scareEquityDrop ?? 0.14, 0, 0.35);
    runoutEqDelta = gShare * gLift - sShare * sDrop * (spot.inPosition ? 0.65 : 0.9);
    if (spot.runout.scareBlockerLeverage && spot.inPosition) {
      runoutEqDelta += sShare * 0.06;
    }
    // Pot-controlling medium equity when scare share is heavy preserves EV on check:
    if (sShare > gShare + 0.12 && eq >= 0.38 && eq <= 0.62) {
      runoutCheckBonus = (sShare - gShare) * 0.04 * P;
    }
  }
  const effectiveEq = clamp(eq + runoutEqDelta * 0.35, 0, 1);
  const foldCardRemovalDelta = clamp(spot.cardRemovalFoldDelta ?? 0, -0.08, 0.12);

  // Realized equity, net of rake and the survival premium. The premium is
  // charged in proportion to the share of the stack a line puts at risk, so
  // a cheap call pays almost none of it and a stack-off pays all of it.
  const realized = (share: number): number =>
    clamp(effectiveEq * r * (1 - rake) - risk * Math.sqrt(clamp(share, 0, 1)), 0, 1);

  const candidates: EvAction[] = [];

  if (facing) {
    candidates.push({ kind: 'fold', ev: 0 });
    // Calling: the pot already holds the wager; hero puts in c to see it.
    // When `spot.continuation` is already provided, next-street continuation is
    // explicitly modeled inside `callContinuationValue`; avoid double-counting `runoutEqDelta`.
    const callEq = spot.continuation ? eq : effectiveEq;
    const evCall =
      callContinuationValue({
        equity: callEq,
        realization: r,
        pot: P,
        call: c,
        stack,
        rake,
        callDeductionFraction: spot.callDeductionFraction,
        risk,
        continuation: spot.continuation,
      }) +
      callEq * sideBonus;
    candidates.push({ kind: 'call', ev: evCall });
  } else {
    // A check with the lead is not a free card: the opponent gets to bet
    // the pot hero declined to, and part of the equity never gets realized.
    const checkMul = spot.initiative && hasResponder ? 0.85 : 1;
    const contCheck =
      spot.checkContinuation !== undefined && opps === 1
        ? (() => {
            const v = spot.checkContinuation(P, eff);
            return Number.isFinite(v) && v > 0 ? v * (1 - effectiveEq) : 0;
          })()
        : 0;
    candidates.push({
      kind: 'check',
      ev: realized(0) * checkMul * P + realized(0) * sideBonus * 0.5 + runoutCheckBonus + contCheck,
    });
  }

  // Bets / raises. `s` is the extra hero puts in beyond the call; for a
  // raise the opponent then faces s (the raise increment) into P + c + s...
  // priced as they see it: their pot odds on the increment.
  const sizes = (spot.sizes ?? DEFAULT_SIZES).slice();
  // A jam is always a candidate when it is legal and different.
  const jam = hasResponder ? Math.min(eff, stack) - c : 0;
  const potForSizing = P + c; // what hero bets INTO (after matching the call)
  const amounts = new Set<number>();
  for (const f of sizes) {
    const s = potForSizing * f;
    if (s < spot.minBet || s > spot.maxBet || s > jam) continue;
    amounts.add(Math.round(s * 100) / 100);
  }
  if (jam >= spot.minBet && jam <= spot.maxBet + 1e-9) amounts.add(Math.round(jam * 100) / 100);

  const pricedAmounts = new Set<number>();
  for (const nominal of amounts) {
    const s = spot.normalizeWager ? spot.normalizeWager(nominal) : nominal;
    if (
      s === null ||
      !Number.isFinite(s) ||
      !(s > 0) ||
      s < spot.minBet ||
      s > spot.maxBet + 1e-9 ||
      s > jam + 1e-9 ||
      pricedAmounts.has(s)
    )
      continue;
    pricedAmounts.add(s);
    // Each opponent decides against the pot THEY see: the pot plus hero's
    // whole wager (c + s). Everyone must fold for the pot to be taken.
    let foldAll = 1;
    for (let i = 0; i < opps; i++) {
      if (models[i]?.canRespond === false) {
        foldAll = 0;
        break;
      }
      const m = models[i]?.foldMul ?? 1;
      const measured =
        spot.foldShareOf !== undefined && !facing ? spot.foldShareOf(i, P + c, s) : null;
      const baseMdf =
        measured !== null && Number.isFinite(measured)
          ? clamp(measured, 0.02, 0.92)
          : hudCalibratedFold(
              mdfFold(P + c, s, m),
              models[i]?.foldCal,
              facing,
              P + c,
              s,
              spot.stack
            );
      const singleFold = clamp(
        baseMdf + foldCardRemovalDelta * (0.35 + 0.65 * baseMdf),
        0.02,
        0.94
      );
      foldAll *= singleFold;
    }
    // The range that continues folded its weakest foldAll share.
    const eqCont = continuingEquity(effectiveEq, foldAll);
    const share = (c + s) / Math.max(1, stack);
    const realizedCont = clamp(
      // Putting the effective stack in ends future betting. Discounting
      // this equity for later folds made short-stack value jams check instead.
      eqCont * wagerRealization(betR, c + s, eff) * (1 - rake) -
        risk * Math.sqrt(clamp(share, 0, 1)),
      0,
      1
    );
    // When called: final pot = P + c + s (hero) + s (caller); hero's cost c + s.
    // Multiway callers are folded into the equity number already.
    const contLine =
      spot.lineContinuation !== undefined && !facing && opps === 1
        ? (() => {
            const v = spot.lineContinuation(P + c + 2 * s, Math.max(0, eff - (c + s)));
            return Number.isFinite(v) && v > 0 ? v * (1 - eqCont) : 0;
          })()
        : 0;
    const evCalled = realizedCont * (effectivePotWin + c + 2 * s) - (c + s) + contLine;
    let ev = foldAll * effectivePotWin + (1 - foldAll) * evCalled;
    const gate = spot.lineGate !== undefined && !facing && opps === 1 ? spot.lineGate : undefined;
    const addErr = (dst: Record<string, number>, src: Record<string, number>, w: number) => {
      if (!Number.isFinite(w) || w === 0) return;
      for (const k in src) {
        const x = src[k] * w;
        if (Number.isFinite(x)) dst[k] = (dst[k] ?? 0) + x;
      }
    };
    let gateErr: Record<string, number> | undefined;
    if (gate) {
      gateErr = {};
      addErr(gateErr, gate.foldErr(P + c, s, foldAll), effectivePotWin - evCalled);
      addErr(
        gateErr,
        gate.betContErr(P + c + 2 * s, Math.max(0, eff - (c + s))),
        (1 - foldAll) * (1 - eqCont)
      );
    }
    let raiseShare: number | undefined;
    let evWithoutRaise: number | undefined;
    if (spot.raiseBranch !== undefined && !facing && opps === 1) {
      // The continuing part splits: the strongest `rho` of his range raises,
      // the band between his fold and his raise calls. The band's equity is
      // the continuing equity with the raisers taken out (the same identity
      // as continuingEquity): cont.eqCont = rho.eqRaise + (cont - rho).eqBand.
      const rb = spot.raiseBranch(s);
      const cont = 1 - foldAll;
      if (
        rb !== null &&
        Number.isFinite(rb.share) &&
        Number.isFinite(rb.equityRaise) &&
        Number.isFinite(rb.evFacingRaise) &&
        rb.share > 0 &&
        cont > 0
      ) {
        const rho = clamp(rb.share, 0, cont);
        const eqBand =
          cont - rho > 1e-9
            ? clamp((cont * eqCont - rho * clamp(rb.equityRaise, 0, 1)) / (cont - rho), 0, 1)
            : eqCont;
        const realizedBand = clamp(
          eqBand * wagerRealization(betR, c + s, eff) * (1 - rake) -
            risk * Math.sqrt(clamp(share, 0, 1)),
          0,
          1
        );
        // the band keeps the line continuation as the two-branch called branch does (L4)
        const contBand =
          spot.lineContinuation !== undefined && opps === 1
            ? (() => {
                const v = spot.lineContinuation(P + c + 2 * s, Math.max(0, eff - (c + s)));
                return Number.isFinite(v) && v > 0 ? v * (1 - eqBand) : 0;
              })()
            : 0;
        const evCalledBand = realizedBand * (effectivePotWin + c + 2 * s) - (c + s) + contBand;
        const evRaised = Math.max(-(c + s), rb.evFacingRaise);
        ev = foldAll * effectivePotWin + (cont - rho) * evCalledBand + rho * evRaised;
        if (gate) {
          gateErr = {};
          addErr(gateErr, gate.foldErr(P + c, s, foldAll), effectivePotWin - evCalledBand);
          addErr(
            gateErr,
            gate.betContErr(P + c + 2 * s, Math.max(0, eff - (c + s))),
            (cont - rho) * (1 - eqBand)
          );
          if (gate.raiseErr) addErr(gateErr, gate.raiseErr(P + c, s), evRaised - evCalledBand);
        }
        raiseShare = rho;
        evWithoutRaise = foldAll * effectivePotWin + (1 - foldAll) * evCalled;
      }
    }
    if (betRaiseBackPenalty > 0) {
      ev -= betRaiseBackPenalty * Math.max(0, ev + c + s);
    }
    candidates.push({
      kind: facing ? 'raise' : 'bet',
      ev,
      amount: s,
      sizeFrac: s / potForSizing,
      foldEquity: foldAll,
      ...(raiseShare !== undefined ? { raiseShare, evWithoutRaise } : {}),
      ...(gateErr !== undefined ? { gateErr } : {}),
    });
  }

  if (spot.deterministicEv === true) candidates.sort(compareDeterministicEv);
  else candidates.sort((a, b) => b.ev - a.ev);
  const best = candidates[0];

  // omahaFlopTurnBluffIsLinePriced L3: deterministic, bet only on a measured edge over the check.
  if (spot.lineGate !== undefined && !facing && opps === 1) {
    const chk = candidates.find((a) => a.kind === 'check');
    const bet = candidates.find(
      (a): a is Extract<EvAction, { kind: 'bet' | 'raise' }> => a.kind === 'bet'
    );
    if (chk) {
      let pickG: EvAction = chk;
      if (bet) {
        const d: Record<string, number> = { ...(bet.gateErr ?? {}) };
        const ce = spot.lineGate.checkContErr(P, eff);
        for (const k in ce) {
          const x = ce[k] * (1 - effectiveEq);
          if (Number.isFinite(x)) d[k] = (d[k] ?? 0) - x;
        }
        let s2 = 0;
        for (const k in d) s2 += d[k] * d[k];
        const se = Math.sqrt(s2);
        if (bet.ev - chk.ev > se) pickG = bet;
      }
      return { pick: pickG, best, candidates };
    }
  }

  // Mixed strategy at indifference: every candidate within the window is
  // weighted by how close it sits to the best. The best keeps at least the
  // largest share; a candidate at exactly the same EV shares evenly.
  // A near-indifference mix cannot cost a large part of the chips behind.
  const window = continuationMixWindow(P, eff, MIX_WINDOW_POT);
  const legacyPool = candidates.filter((a) => best.ev - a.ev <= window);
  if (spot.deterministicEv === true) {
    return {
      pick: best,
      best,
      candidates,
      ...(legacyPool.length > 1 ? { deterministicMixResolved: true } : {}),
    };
  }
  let pick = best;
  if (legacyPool.length > 1) {
    // Consume exactly the existing draw even if the BB cap removes every alternative.
    const draw = spot.rand();
    const pool = spot.indifference
      ? legacyPool.filter((a) =>
          personallyIndifferent(a, best, spot.indifference!, spot.street, jam)
        )
      : legacyPool;
    const weights = pool.map((a) => 1 - (best.ev - a.ev) / (window + 1e-9));
    const total = weights.reduce((s, w) => s + w, 0);
    let roll = draw * total;
    for (let i = 0; i < pool.length; i++) {
      roll -= weights[i];
      if (roll <= 0) {
        pick = pool[i];
        break;
      }
    }
    if (spot.indifference?.telemetry) {
      // Evidence only, after the draw and the pick: the persona band was
      // asked about a real choice, and whether it moved the action.
      noteFire('upgrade11_indifference_pool');
      if (pick !== best) noteFire('upgrade11_indifference_mixed_pick');
    }
  }
  return { pick, best, candidates };
}

/**
 * The river fold/call line, from the same arithmetic: on the river r = 1,
 * so the call is right exactly when equity against the betting range clears
 * the raked pot odds plus the survival premium. No margins, no constants —
 * the reads enter through the equity (the caller's range narrowing) and the
 * opponent model, not through a flat line.
 */
export function riverCallVerdict(args: {
  equity: number;
  pot: number;
  toCall: number;
  stack: number;
  sideGamePotOverlay?: number;
  rakeMarg?: number;
  callDeductionFraction?: number;
  riskPremium?: number;
  indifference?: HorseEvIndifferenceContext;
  /** horseCoreEvIsDeterministic (default off): strict deterministic evCall >= 0, zero args.rand() draw. */
  deterministicEv?: boolean;
  rand: () => number;
}): { call: boolean; required: number; evCall: number; deterministicBandResolved?: boolean } {
  const c = Math.max(0, Math.min(args.toCall, args.stack));
  const exact = Number.isFinite(args.callDeductionFraction);
  const rake = exact ? clamp(args.callDeductionFraction!, 0, 1) : clamp(args.rakeMarg ?? 0, 0, 0.5);
  const risk = clamp(args.riskPremium ?? 0, 0, 0.15);
  const riskShare = risk * Math.sqrt(clamp(c / Math.max(1, args.stack), 0, 1));
  const sideBonus = Math.max(0, args.sideGamePotOverlay ?? 0);
  const award = (args.pot + c) * (1 - rake) + sideBonus;
  // Report the same stack-share risk used by the unchanged action threshold.
  // Charging the full premium here could report a negative EV for a call
  // whose policy-adjusted equity is clearly above its price.
  const evCall = (args.equity - riskShare) * award - c;
  if (exact && c === 0) return { call: true, required: 0, evCall };
  // A call cannot recover its cost when even winning pays less than the
  // call. Do not turn that price into a 99% threshold or mix into it.
  if (exact && c > 0 && award < c)
    return { call: false, required: award > 0 ? c / award : 1, evCall };
  const rawRequired = c / award + riskShare,
    required = exact ? Math.max(0, rawRequired) : clamp(rawRequired, 0, 0.99);
  // Indifference band: within 1.5 equity points of the required number the
  // solver mixes; so does this.
  const gap = args.equity - required;
  if (args.deterministicEv === true) {
    return {
      call: evCall >= 0,
      required,
      evCall,
      ...(Math.abs(gap) <= 0.015 ? { deterministicBandResolved: true } : {}),
    };
  }
  if (Math.abs(gap) <= 0.015) {
    const draw = args.rand();
    if (args.indifference) {
      if (args.indifference.telemetry) noteFire('upgrade11_indifference_call_band');
      const call: EvAction = { kind: 'call', ev: evCall };
      const fold: EvAction = { kind: 'fold', ev: 0 };
      const best = evCall >= 0 ? call : fold;
      const other = best === call ? fold : call;
      if (!personallyIndifferent(other, best, args.indifference, 'river', c))
        return { call: best === call, required, evCall };
    }
    return { call: draw < 0.5 + gap / 0.03, required, evCall };
  }
  return { call: args.indifference ? evCall >= 0 : gap > 0, required, evCall };
}
