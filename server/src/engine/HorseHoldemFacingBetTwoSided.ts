/**
 * TWO-SIDED FACING-BET, FACING-RAISE & RECENCY-PRICED CONSUMER FOR NO-LIMIT HOLD'EM CASH
 * (holdemFacingBetIsTwoSidedAndRecencyPriced, default OFF; 2026-12-06).
 *
 * Pure arithmetic & exact card-board evaluation: zero store access, zero opponentHud import,
 * zero Date.now(), zero fastRandom/Math.random(), zero player-identity logic, zero unshown cards.
 *
 * WHY. Earlier NLH facing-bet people readers (holdemRiverFacingBetPriorIsPeopleMeasured,
 * holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced) only ever turned a fold into a call
 * (`decision.action !== 'fold'` early return), tracked neither turn barrels after a flop wager
 * nor turn/river raises, and suffered from 72h amnesia on infrequent regulars whose shown-card
 * cells were empty within 72h.
 *
 * WHAT.
 *   1. Deterministic 12h half-life + per-opp 0.99 recency decay, pooled cross-street regime-shift
 *      detector, and frequency-implied fold-spiral breaker helpers for HorseHoldemBetRead.
 *   2. People-only 6-region priors for river first bets, turn first bets on every flop line (b/c/x),
 *      and turn/river raises (nlh-raise-people-20261020-20261119, 58 raises by 23 people).
 *   3. Lifetime + 7-day recency HUD prior shift (eff + live session, injected from HorseLogic):
 *      honest low-frequency / high-WSD bettors tighten the prior's bluff share even when their 72h
 *      cell is empty; high-frequency bettors only widen non-value share when not contradicted by
 *      shown value strength / WSD (fixing the V1 frequency-blindness defect).
 *   4. Two-sided EV verdict: CALL when EV - err > 0, FOLD when EV + err < 0, else decision stands.
 *      Never raises.
 */
import type { Card } from '../types.js';
import { holdemCardId, packHoldemBoardBits, scoreHoldemPlus2Ids } from './HorseEval.js';
import {
  HOLDEM_FACING_BET_OWN_PRIOR_BETS,
  HOLDEM_FACING_BET_PRIOR_BETS,
  HOLDEM_FACING_BET_REGION_FROM,
  HOLDEM_TURN_FACING_BET_OWN_PRIOR_BETS,
  holdemFacingBetAnchor,
  holdemFacingBetSizeCell,
  type HoldemFacingBetLine,
  type HoldemFacingBetPot,
  type HoldemFacingBetPrice,
  type HoldemFacingBetRegions,
  type HoldemFacingBetShares,
} from './HorseHoldemFacingBetPeoplePrior.js';
import betTables from './HorseHoldemFacingBetPeoplePriorTables.json' with { type: 'json' };

const BT = betTables as unknown as { cells: Record<string, HoldemFacingBetRegions> };

/**
 * People-only RAISES of the first bet of a heads-up NLH turn or river (58 shown/mucked raises by 23 people,
 * Oct 20 to Nov 19 2026; zero Horses). Regions: [nut, strong, good, upper middle, lower middle, bottom].
 */
export const HOLDEM_FACING_RAISE_PEOPLE_PRIOR_VERSION = 'nlh-raise-people-20261020-20261119';
export const HOLDEM_FACING_RAISE_OWN_PRIOR_BETS = 4.8;
export const HOLDEM_FACING_RAISE_PEOPLE_CELLS: Readonly<Record<string, HoldemFacingBetRegions>> =
  Object.freeze({
    'raise|any|all|all': Object.freeze([30, 8, 7, 3, 4, 6]),
    'raise|any|all|limped': Object.freeze([5, 1, 0, 1, 2, 1]),
    'raise|any|all|reraised': Object.freeze([3, 0, 2, 1, 0, 2]),
    'raise|any|all|single': Object.freeze([22, 7, 5, 1, 2, 3]),
    'raise|any|river|all': Object.freeze([19, 5, 5, 2, 2, 1]),
    'raise|any|river|limped': Object.freeze([3, 1, 0, 1, 1, 1]),
    'raise|any|river|reraised': Object.freeze([1, 0, 0, 1, 0, 0]),
    'raise|any|river|single': Object.freeze([15, 4, 5, 0, 1, 0]),
    'raise|any|turn|all': Object.freeze([11, 3, 2, 1, 2, 5]),
    'raise|any|turn|limped': Object.freeze([2, 0, 0, 0, 1, 0]),
    'raise|any|turn|reraised': Object.freeze([2, 0, 2, 0, 0, 2]),
    'raise|any|turn|single': Object.freeze([7, 3, 0, 1, 1, 3]),
    'raise|cash|all|all': Object.freeze([30, 8, 7, 3, 4, 6]),
    'raise|cash|all|limped': Object.freeze([5, 1, 0, 1, 2, 1]),
    'raise|cash|all|reraised': Object.freeze([3, 0, 2, 1, 0, 2]),
    'raise|cash|all|single': Object.freeze([22, 7, 5, 1, 2, 3]),
    'raise|cash|river|all': Object.freeze([19, 5, 5, 2, 2, 1]),
    'raise|cash|river|limped': Object.freeze([3, 1, 0, 1, 1, 1]),
    'raise|cash|river|reraised': Object.freeze([1, 0, 0, 1, 0, 0]),
    'raise|cash|river|single': Object.freeze([15, 4, 5, 0, 1, 0]),
    'raise|cash|turn|all': Object.freeze([11, 3, 2, 1, 2, 5]),
    'raise|cash|turn|limped': Object.freeze([2, 0, 0, 0, 1, 0]),
    'raise|cash|turn|reraised': Object.freeze([2, 0, 2, 0, 0, 2]),
    'raise|cash|turn|single': Object.freeze([7, 3, 0, 1, 1, 3]),
  });

// ───────────────────────── Recency, Pooled Regime-Shift & Fold-Spiral Math ─────────────────────────

/** Per-opportunity exponential decay of the parallel Hold'em fast-recency layer (half-life ~69 opps). */
export const HOLDEM_BET_READ_FAST_DECAY = 0.99;
/** Deterministic elapsed-time half-life for the fast layer (12 hours; derived strictly from hand timestamps). */
export const HOLDEM_BET_READ_FAST_TIME_HALF_LIFE_MS = 12 * 3_600_000;
export const HOLDEM_RECENCY_MIN_SHOWN = 4;
export const HOLDEM_RECENCY_MIN_OLD_SHOWN = 4;
export const HOLDEM_RECENCY_PRIOR_SHOWN = 12;
export const HOLDEM_RECENCY_MAX_BASE_WEIGHT = 0.5;
export const HOLDEM_RECENCY_SHIFT_Z2_HALF = 4;
export const HOLDEM_RECENCY_BIG_MIN_SHOWN = 3;
export const HOLDEM_RECENCY_BIG_PRIOR_SHOWN = 8;
export const HOLDEM_RECENCY_BIG_MAX_BASE_WEIGHT = 0.65;
export const HOLDEM_RECENCY_BIG_SHIFT_Z2_HALF = 2.5;
export const HOLDEM_RECENCY_POOL_MIN_SHOWN = 6;
export const HOLDEM_RECENCY_POOL_MIN_SEEN = 15;
export const HOLDEM_RECENCY_POOL_SHIFT_Z2_HALF = 6;
export const HOLDEM_RECENCY_POOL_RELAX_Z2 = 4;
export const HOLDEM_RECENCY_RELAXED_MIN_SHOWN = 2;
export const HOLDEM_RECENCY_SPIRAL_MIN_SEEN = 8;
export const HOLDEM_RECENCY_SPIRAL_MIN_UNSHOWN = 2;
export const HOLDEM_RECENCY_SPIRAL_FREQ_RATIO = 1.15;
export const HOLDEM_RECENCY_SPIRAL_MIN_Z = 1.5;
export const HOLDEM_RECENCY_SPIRAL_PRIOR_SEEN = 10;
export const HOLDEM_RECENCY_SPIRAL_MAX_EXCESS = 0.7;
export const HOLDEM_RECENCY_SPIRAL_MAX_PSEUDO = 8;

const R = 6;
const TOP_REGIONS = 3;
const zeros = (): number[] => new Array<number>(R).fill(0);
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

/** Deterministic elapsed-time decay factor for a non-negative millisecond gap (1 when timestamps absent). */
export function holdemFastTimeDecay(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || !(elapsedMs > 0)) return 1;
  return Math.pow(0.5, elapsedMs / HOLDEM_BET_READ_FAST_TIME_HALF_LIFE_MS);
}

export interface HoldemRecencyPoolSummary {
  readonly seen: number;
  readonly bets: number;
  readonly shown: number;
  readonly value: number;
}

/**
 * Pooled cross-street regime-shift z^2 across an opponent's turn + river shown bets and street bet frequencies.
 * Returns max(z^2_shownValue, z^2_betFreq) comparing fast layer against older remainder (`full - fast`).
 */
export function holdemPooledShiftZ2(
  full: HoldemRecencyPoolSummary,
  fast: HoldemRecencyPoolSummary | null | undefined
): number {
  if (!fast) return 0;
  let z2 = 0;

  const fullN = fin(full.shown) && full.shown > 0 ? full.shown : 0;
  const fastN = fin(fast.shown) && fast.shown > 0 ? Math.min(fullN, fast.shown) : 0;
  const oldN = fullN - fastN;
  if (
    fastN >= HOLDEM_RECENCY_POOL_MIN_SHOWN - 1e-9 &&
    oldN >= HOLDEM_RECENCY_POOL_MIN_SHOWN - 1e-9
  ) {
    const fullV = clamp(fin(full.value) ? full.value : 0, 0, fullN);
    const fastV = clamp(fin(fast.value) ? fast.value : 0, 0, fastN);
    const oldV = clamp(fullV - fastV, 0, oldN);
    const pPool = (fullV + 1) / (fullN + 2);
    const se2 = pPool * (1 - pPool) * (1 / fastN + 1 / oldN);
    const diff = fastV / fastN - oldV / oldN;
    if (se2 > 1e-12) z2 = Math.max(z2, (diff * diff) / se2);
  }

  const fullS = fin(full.seen) && full.seen > 0 ? full.seen : 0;
  const fastS = fin(fast.seen) && fast.seen > 0 ? Math.min(fullS, fast.seen) : 0;
  const oldS = fullS - fastS;
  if (fastS >= HOLDEM_RECENCY_POOL_MIN_SEEN - 1e-9 && oldS >= HOLDEM_RECENCY_POOL_MIN_SEEN - 1e-9) {
    const fullB = clamp(fin(full.bets) ? full.bets : 0, 0, fullS);
    const fastB = clamp(fin(fast.bets) ? fast.bets : 0, 0, fastS);
    const oldB = clamp(fullB - fastB, 0, oldS);
    const fPool = (fullB + 1) / (fullS + 2);
    const se2 = fPool * (1 - fPool) * (1 / fastS + 1 / oldS);
    const diff = fastB / fastS - oldB / oldS;
    if (se2 > 1e-12) z2 = Math.max(z2, (diff * diff) / se2);
  }

  return z2;
}

export interface HoldemFoldSpiralInput {
  readonly fastSeen: number;
  readonly fastStreetBets: number;
  readonly refSeen: number;
  readonly refStreetBets: number;
  readonly unshownFastBets: number;
}

export interface HoldemFoldSpiralResult {
  readonly pseudoNonValue: number;
  readonly zFreq: number;
  readonly excessFrac: number;
}

/**
 * Frequency-implied fold-spiral breaker (pure public bet-frequency arithmetic).
 * When an opponent's recent HU street bet rate surges above his own older baseline while recent bets went unshown
 * (won uncontested), adds bounded synthetic non-value count (`<= 8`) that self-retires as showdowns arrive.
 */
export function holdemFoldSpiralPseudoNonValue(
  input: HoldemFoldSpiralInput
): HoldemFoldSpiralResult {
  const fastSeen = fin(input.fastSeen) && input.fastSeen > 0 ? input.fastSeen : 0;
  const refSeen = fin(input.refSeen) && input.refSeen > 0 ? input.refSeen : 0;
  const unshown =
    fin(input.unshownFastBets) && input.unshownFastBets > 0 ? input.unshownFastBets : 0;
  if (
    fastSeen < HOLDEM_RECENCY_SPIRAL_MIN_SEEN - 1e-9 ||
    !(refSeen > 0) ||
    unshown < HOLDEM_RECENCY_SPIRAL_MIN_UNSHOWN - 1e-9
  ) {
    return { pseudoNonValue: 0, zFreq: 0, excessFrac: 0 };
  }
  const fastBets = clamp(fin(input.fastStreetBets) ? input.fastStreetBets : 0, 0, fastSeen);
  const refBets = clamp(fin(input.refStreetBets) ? input.refStreetBets : 0, 0, refSeen);
  const fRef = clamp01(refBets / refSeen);
  if (!(fRef > 0.01)) return { pseudoNonValue: 0, zFreq: 0, excessFrac: 0 };
  const fFastRaw = clamp01(fastBets / fastSeen);
  const fFast = clamp01(
    (fastBets + HOLDEM_RECENCY_SPIRAL_PRIOR_SEEN * fRef) /
      (fastSeen + HOLDEM_RECENCY_SPIRAL_PRIOR_SEEN)
  );
  if (!(fFast > fRef * HOLDEM_RECENCY_SPIRAL_FREQ_RATIO)) {
    return { pseudoNonValue: 0, zFreq: 0, excessFrac: 0 };
  }
  const fPool = (fastBets + refBets + 1) / (fastSeen + refSeen + 2);
  const se = Math.sqrt(Math.max(1e-12, fPool * (1 - fPool) * (1 / fastSeen + 1 / refSeen)));
  const zFreq = (fFastRaw - fRef) / se;
  if (!(zFreq >= HOLDEM_RECENCY_SPIRAL_MIN_Z)) {
    return { pseudoNonValue: 0, zFreq, excessFrac: 0 };
  }
  const excessFrac = clamp(1 - fRef / fFast, 0, HOLDEM_RECENCY_SPIRAL_MAX_EXCESS);
  const pseudoNonValue = Math.min(HOLDEM_RECENCY_SPIRAL_MAX_PSEUDO, unshown * excessFrac);
  return { pseudoNonValue, zFreq, excessFrac };
}

export interface HoldemRecencyRegionsResult {
  readonly cell: number[];
  readonly alpha: number;
  readonly z2: number;
  readonly blended: boolean;
}

/**
 * Blend a 6-region Hold'em bet/raise cell (`full`) with its parallel fast-decay cell (`fast`).
 * Pure arithmetic; returns a copy of `full` untouched when either window is thin.
 */
export function holdemBlendRecencyRegions(
  full: readonly number[],
  fast: readonly number[] | null | undefined,
  opts?: { readonly isBig?: boolean; readonly pooledZ2?: number }
): HoldemRecencyRegionsResult {
  const fullClean = zeros();
  let fullN = 0;
  let fullV = 0;
  for (let i = 0; i < R; i++) {
    const x = fin(full[i]) && (full[i] as number) > 0 ? (full[i] as number) : 0;
    fullClean[i] = x;
    fullN += x;
    if (i < TOP_REGIONS) fullV += x;
  }
  if (!fast || !(fullN > 0)) {
    return { cell: fullClean, alpha: 0, z2: 0, blended: false };
  }
  const fastClean = zeros();
  let fastN = 0;
  let fastV = 0;
  for (let i = 0; i < R; i++) {
    const x = clamp(fin(fast[i]) ? (fast[i] as number) : 0, 0, fullClean[i] as number);
    fastClean[i] = x;
    fastN += x;
    if (i < TOP_REGIONS) fastV += x;
  }
  const oldN = Math.max(0, fullN - fastN);
  const isBig = opts?.isBig === true;
  const pooledZ2 =
    fin(opts?.pooledZ2) && (opts?.pooledZ2 as number) > 0 ? (opts!.pooledZ2 as number) : 0;
  const poolRelaxed = pooledZ2 >= HOLDEM_RECENCY_POOL_RELAX_Z2;
  const baseMinShown = isBig ? HOLDEM_RECENCY_BIG_MIN_SHOWN : HOLDEM_RECENCY_MIN_SHOWN;
  const minShown = poolRelaxed
    ? Math.min(baseMinShown, HOLDEM_RECENCY_RELAXED_MIN_SHOWN)
    : baseMinShown;
  const minOldShown = poolRelaxed
    ? Math.min(HOLDEM_RECENCY_MIN_OLD_SHOWN, HOLDEM_RECENCY_RELAXED_MIN_SHOWN)
    : HOLDEM_RECENCY_MIN_OLD_SHOWN;

  if (fastN < minShown - 1e-9 || oldN < minOldShown - 1e-9) {
    return { cell: fullClean, alpha: 0, z2: 0, blended: false };
  }

  const oldV = clamp(fullV - fastV, 0, oldN);
  const pFast = clamp01(fastV / fastN);
  const pOld = clamp01(oldV / oldN);
  const pPool = (fullV + 1) / (fullN + 2);
  const se2 = pPool * (1 - pPool) * (1 / fastN + 1 / oldN);
  const diff = pFast - pOld;
  const cellZ2 = se2 > 1e-12 ? (diff * diff) / se2 : 0;
  const z2 = Math.max(cellZ2, pooledZ2);

  const priorShown = isBig ? HOLDEM_RECENCY_BIG_PRIOR_SHOWN : HOLDEM_RECENCY_PRIOR_SHOWN;
  const maxBase = isBig ? HOLDEM_RECENCY_BIG_MAX_BASE_WEIGHT : HOLDEM_RECENCY_MAX_BASE_WEIGHT;
  const shiftHalf = isBig ? HOLDEM_RECENCY_BIG_SHIFT_Z2_HALF : HOLDEM_RECENCY_SHIFT_Z2_HALF;

  const wBase = Math.min(maxBase, fastN / (fastN + priorShown));
  const wCellShift = cellZ2 > 1 ? cellZ2 / (cellZ2 + shiftHalf) : 0;
  const wPoolShift =
    pooledZ2 > 1
      ? (pooledZ2 / (pooledZ2 + HOLDEM_RECENCY_POOL_SHIFT_Z2_HALF)) * clamp01(fastN / baseMinShown)
      : 0;
  const alpha = clamp01(Math.max(wBase, wCellShift, wPoolShift));
  if (!(alpha > 0)) {
    return { cell: fullClean, alpha: 0, z2, blended: false };
  }
  const nEff = Math.max(fastN, alpha * fastN + (1 - alpha) * fullN);
  const out = zeros();
  for (let i = 0; i < R; i++) {
    const share =
      alpha * ((fastClean[i] as number) / fastN) + (1 - alpha) * ((fullClean[i] as number) / fullN);
    out[i] = Math.max(0, nEff * share);
  }
  return { cell: out, alpha, z2, blended: true };
}

// ───────────────────────── People + HUD + Own-Record Posterior Shares ─────────────────────────

function shrink(
  cell: HoldemFacingBetRegions | undefined,
  parent: HoldemFacingBetRegions
): { p: HoldemFacingBetRegions; n: number } {
  const k = HOLDEM_FACING_BET_PRIOR_BETS;
  const c = cell ?? zeros();
  let n = 0;
  for (let i = 0; i < R; i++) n += c[i] as number;
  const p = zeros();
  for (let i = 0; i < R; i++) p[i] = ((c[i] as number) + k * (parent[i] as number)) / (n + k);
  return { p, n };
}

function total(c: readonly number[]): number {
  let n = 0;
  for (let i = 0; i < R; i++) n += fin(c[i]) && (c[i] as number) > 0 ? (c[i] as number) : 0;
  return n;
}

function ownOver(
  prior: HoldemFacingBetShares,
  k: number,
  record: readonly number[] | null | undefined
): HoldemFacingBetShares & { shown: number } {
  const kEff = (k * prior.n) / (k + prior.n);
  const n = record ? total(record) : 0;
  if (!record || !(n > 0)) return { share: prior.share, n: kEff, shown: 0 };
  const p = zeros();
  for (let i = 0; i < R; i++) {
    const v = fin(record[i]) && (record[i] as number) > 0 ? (record[i] as number) : 0;
    p[i] = (v + k * (prior.share[i] as number)) / (n + k);
  }
  return { share: p, n: kEff + n, shown: n };
}

/** The anchor ratio of a wager laying `toCall` to win `winnable`: the s with s / (1 + 2 s) = toCall / (winnable + toCall). */
export function holdemFacingWagerAnchorRatio(toCall: number, winnable: number): number {
  const d = winnable - toCall;
  return toCall > 0 && d > 0 ? toCall / d : 0;
}

/** People's shares for the first bet of a heads-up turn of `ratio` pots on flop line `line`, in this pot type. */
export function holdemTurnFacingWagerPeopleShares(
  ratio: number,
  line: HoldemFacingBetLine,
  pot: HoldemFacingBetPot | null
): HoldemFacingBetShares {
  const size = holdemFacingBetSizeCell(ratio);
  const any = shrink(BT.cells[`turn|any|${size}|all|all`], holdemFacingBetAnchor(ratio));
  const cash = shrink(BT.cells[`turn|cash|${size}|all|all`], any.p);
  let last = shrink(BT.cells[`turn|cash|${size}|${line}|all`], cash.p);
  if (pot) last = shrink(BT.cells[`turn|cash|${size}|${line}|${pot}`], last.p);
  return { share: last.p, n: last.n + HOLDEM_FACING_BET_PRIOR_BETS };
}

/** People's shares for a raise of a heads-up `street` first bet in this pot type; `anchorRatio` sets the anchor. */
export function holdemFacingRaisePeopleShares(
  street: 'turn' | 'river',
  pot: HoldemFacingBetPot | null,
  anchorRatio: number
): HoldemFacingBetShares {
  const any = shrink(
    HOLDEM_FACING_RAISE_PEOPLE_CELLS[`raise|any|${street}|all`],
    holdemFacingBetAnchor(anchorRatio)
  );
  const cash = shrink(HOLDEM_FACING_RAISE_PEOPLE_CELLS[`raise|cash|${street}|all`], any.p);
  const last = pot
    ? shrink(HOLDEM_FACING_RAISE_PEOPLE_CELLS[`raise|cash|${street}|${pot}`], cash.p)
    : cash;
  return { share: last.p, n: last.n + HOLDEM_FACING_BET_PRIOR_BETS };
}

/**
 * Injected lifetime + 7-day recency HUD evidence for an opponent facing-wager spot (from HorseLogic only;
 * this module never imports OpponentHud). All counts are public action / shown-card summaries.
 */
export interface HoldemFacingWagerHudInput {
  readonly kind: 'bet' | 'raise';
  readonly street: 'turn' | 'river';
  /** Unopened first-wager (stab+lead or barrel) or raise-facing-bet frequency from eff. */
  readonly wagerOpps: number;
  readonly wagerHits: number;
  /** Shown strong-hand share on this street/line/size (`vs.<s>.<line>.<z>` or `sd.strong.<s>`). */
  readonly valueShownOpps: number;
  readonly valueShownHits: number;
  /** Won at showdown (`sd.wsd`) from eff. */
  readonly wsdOpps: number;
  readonly wsdHits: number;
  /** Optional fold-to-raise (`<s>.fRaise`) from eff: high fold-to-raise supports bluff-heaviness. */
  readonly foldToRaiseOpps?: number;
  readonly foldToRaiseHits?: number;
}

export interface HoldemHudAdjustedPriorResult extends HoldemFacingBetShares {
  readonly valueHeavy: boolean;
  readonly looseEvidence: boolean;
  readonly hudWeight: number;
}

/** People-anchored baseline wager/raise rates in NLH cash (used to measure relative tightness/looseness). */
const NLH_WAGER_BASE_RATE: Readonly<
  Record<'bet' | 'raise', Readonly<Record<'turn' | 'river', number>>>
> = Object.freeze({
  bet: Object.freeze({ turn: 0.42, river: 0.38 }),
  raise: Object.freeze({ turn: 0.09, river: 0.08 }),
});

/**
 * Shift a 6-region people prior using the opponent's lifetime + 7-day recency HUD (`eff` + live session).
 * Solves 72h amnesia for infrequent regulars without committing the V1 frequency-blindness error:
 *   - Low wager/raise frequency, high WSD, or high shown value share shrinks the prior's not-top (bluff) share.
 *   - High wager/raise frequency only widens not-top share with a conservative slope (beta = 0.22) AND ONLY
 *     when not contradicted by high WSD or high shown value share.
 *   - Unread opponent (all opps = 0): returns `people` untouched (exact identity).
 */
export function holdemHudAdjustedPeopleShares(
  people: HoldemFacingBetShares,
  hud: HoldemFacingWagerHudInput | null | undefined
): HoldemHudAdjustedPriorResult {
  if (!hud) return { ...people, valueHeavy: false, looseEvidence: false, hudWeight: 0 };
  const wN = fin(hud.wagerOpps) && hud.wagerOpps > 0 ? hud.wagerOpps : 0;
  const vsN = fin(hud.valueShownOpps) && hud.valueShownOpps > 0 ? hud.valueShownOpps : 0;
  const wsdN = fin(hud.wsdOpps) && hud.wsdOpps > 0 ? hud.wsdOpps : 0;
  const ftrN =
    fin(hud.foldToRaiseOpps) && (hud.foldToRaiseOpps as number) > 0
      ? (hud.foldToRaiseOpps as number)
      : 0;
  if (!(wN > 0) && !(vsN > 0) && !(wsdN > 0)) {
    return { ...people, valueHeavy: false, looseEvidence: false, hudWeight: 0 };
  }

  let top0 = 0;
  for (let i = 0; i < TOP_REGIONS; i++) top0 += people.share[i] as number;
  top0 = clamp(top0, 0.05, 0.98);
  const notTop0 = 1 - top0;

  const baseRate = NLH_WAGER_BASE_RATE[hud.kind][hud.street];
  const kFreq = hud.kind === 'raise' ? 28 : 24;
  const wHits = clamp(fin(hud.wagerHits) ? hud.wagerHits : 0, 0, wN);
  const shrunkRate = wN > 0 ? (wHits + kFreq * baseRate) / (wN + kFreq) : baseRate;

  const kWsd = 22;
  const baseWsd = 0.5;
  const wsdHits = clamp(fin(hud.wsdHits) ? hud.wsdHits : 0, 0, wsdN);
  const shrunkWsd = wsdN > 0 ? (wsdHits + kWsd * baseWsd) / (wsdN + kWsd) : baseWsd;

  // In OpponentHudProfile, `vs.*` and `sd.strong.*` count straight+ (`STRONG_MIN = 4`), whose NLH baseline is ~0.22.
  const kVs = 14;
  const baseVs = 0.22;
  const vsHits = clamp(fin(hud.valueShownHits) ? hud.valueShownHits : 0, 0, vsN);
  const shrunkVs = vsN > 0 ? (vsHits + kVs * baseVs) / (vsN + kVs) : baseVs;

  const kFtr = 16;
  const baseFtr = 0.52;
  const ftrHits = clamp(fin(hud.foldToRaiseHits) ? (hud.foldToRaiseHits as number) : 0, 0, ftrN);
  const shrunkFtr = ftrN > 0 ? (ftrHits + kFtr * baseFtr) / (ftrN + kFtr) : baseFtr;

  // Value-heavy evidence: low wager rate + high WSD + high shown strong-hand share
  const tightFreqScore =
    wN >= 6 ? clamp((baseRate - shrunkRate) / Math.max(0.05, baseRate * 0.75), 0, 1) : 0;
  const highWsdScore = wsdN >= 10 ? clamp((shrunkWsd - 0.525) / 0.12, 0, 1) : 0;
  const highVsScore = vsN >= 4 ? clamp((shrunkVs - 0.28) / 0.3, 0, 1) : 0;
  const valueSignal = clamp(0.5 * tightFreqScore + 0.45 * highWsdScore + 0.45 * highVsScore, 0, 1);

  // Loose-bluffer evidence: high wager rate NOT contradicted by high WSD / high shown strong share
  const highFreqRatio = wN >= 8 ? shrunkRate / Math.max(0.04, baseRate) : 1;
  const lowWsdSupport = wsdN >= 10 ? clamp((0.48 - shrunkWsd) / 0.14, 0, 1) : 0;
  const highFtrSupport = ftrN >= 5 ? clamp((shrunkFtr - 0.58) / 0.25, 0, 1) : 0;
  const contradictedByValue = highWsdScore >= 0.25 || highVsScore >= 0.25;
  const looseSignal =
    !contradictedByValue && highFreqRatio > 1.15
      ? clamp(0.22 * (highFreqRatio - 1) + 0.15 * lowWsdSupport + 0.12 * highFtrSupport, 0, 0.28)
      : 0;

  let notTop1 = notTop0;
  let valueHeavy = false;
  let looseEvidence = false;
  if (valueSignal > 0.08 && looseSignal === 0) {
    // Tight/value-honest regular: shrink non-value share down cleanly (down to 20% of people's bluff share)
    notTop1 = clamp(notTop0 * (1 - 0.8 * valueSignal), 0.03, notTop0);
    valueHeavy = valueSignal >= 0.22;
  } else if (looseSignal > 0.03) {
    notTop1 = clamp(notTop0 + looseSignal, notTop0, 0.72);
    looseEvidence = looseSignal >= 0.06;
  }

  const top1 = 1 - notTop1;
  const topScale = top0 > 1e-9 ? top1 / top0 : 1;
  const notTopScale = notTop0 > 1e-9 ? notTop1 / notTop0 : 1;
  const share = zeros();
  for (let i = 0; i < R; i++) {
    share[i] = (people.share[i] as number) * (i < TOP_REGIONS ? topScale : notTopScale);
  }
  // Effective prior sample grows moderately with verified HUD evidence (bounded so own shown record still dominates).
  const hudPseudoN = clamp(vsN * 0.6 + wsdN * 0.2 + wN * 0.15, 0, 18);
  const hudWeight = hudPseudoN / (hudPseudoN + 12);
  return {
    share,
    n: people.n + hudPseudoN,
    valueHeavy,
    looseEvidence,
    hudWeight,
  };
}

/** Combine HUD-adjusted people prior with the bettor's own recency-blended 6-region record. */
export function holdemFacingWagerCombinedShares(params: {
  readonly people: HoldemFacingBetShares;
  readonly kOwn: number;
  readonly ownRecord: readonly number[] | null | undefined;
  readonly hud?: HoldemFacingWagerHudInput | null;
}): HoldemFacingBetShares & {
  readonly shown: number;
  readonly valueHeavy: boolean;
  readonly looseEvidence: boolean;
} {
  const hudPrior = holdemHudAdjustedPeopleShares(params.people, params.hud);
  // When HUD has strong value/loose signal and own shown record is empty, scale effective sample up cleanly
  // so an infrequent regular with 200+ lifetime hands & 0 72h hands gets an actionable error margin.
  const combined = ownOver(hudPrior, params.kOwn, params.ownRecord);
  const nEff =
    combined.shown === 0 && (hudPrior.valueHeavy || hudPrior.looseEvidence)
      ? combined.n + hudPrior.hudWeight * 12
      : combined.n;
  let ownNotTop = 0;
  for (let i = TOP_REGIONS; i < R; i++) ownNotTop += combined.share[i] as number;
  const valueHeavy = hudPrior.valueHeavy || (combined.shown >= 4 && ownNotTop < 0.16);
  const looseEvidence = hudPrior.looseEvidence || (combined.shown >= 4 && ownNotTop > 0.48);
  return {
    share: combined.share,
    n: nEff,
    shown: combined.shown,
    valueHeavy,
    looseEvidence,
  };
}

/** Turn first bet shares on flop line `line` (b/c/x): own record -> HUD-adjusted people -> equilibrium. */
export function holdemTurnFacingWagerOwnShares(
  ratio: number,
  line: HoldemFacingBetLine,
  pot: HoldemFacingBetPot | null,
  record: readonly number[] | null | undefined,
  hud?: HoldemFacingWagerHudInput | null
): HoldemFacingBetShares & { shown: number; valueHeavy: boolean; looseEvidence: boolean } {
  return holdemFacingWagerCombinedShares({
    people: holdemTurnFacingWagerPeopleShares(ratio, line, pot),
    kOwn: HOLDEM_TURN_FACING_BET_OWN_PRIOR_BETS,
    ownRecord: record,
    hud,
  });
}

/** Turn/river raise shares: own raise record -> HUD-adjusted people raises -> equilibrium. */
export function holdemFacingRaiseOwnShares(
  street: 'turn' | 'river',
  pot: HoldemFacingBetPot | null,
  anchorRatio: number,
  record: readonly number[] | null | undefined,
  hud?: HoldemFacingWagerHudInput | null
): HoldemFacingBetShares & { shown: number; valueHeavy: boolean; looseEvidence: boolean } {
  return holdemFacingWagerCombinedShares({
    people: holdemFacingRaisePeopleShares(street, pot, anchorRatio),
    kOwn: HOLDEM_FACING_RAISE_OWN_PRIOR_BETS,
    ownRecord: record,
    hud,
  });
}

/**
 * Two-sided verdict of a facing-wager price:
 *   - `'fold'` when `value + error < 0` (turns marginal bluff-catch calls into folds vs honest bettors / raisers);
 *   - `'call'` when `value - error > 0` (turns over-folds into calls vs loose bluffers; guarded so a no-record
 *     value-heavy bettor is never hero-called solely on a generic people cell);
 *   - `null` otherwise (decision stands). Never raises.
 */
export function holdemFacingBetTwoSidedVerdict(
  price: HoldemFacingBetPrice | null,
  opts?: { readonly shown?: number; readonly valueHeavy?: boolean; readonly isCall?: boolean }
): 'call' | 'fold' | null {
  if (!price || !fin(price.value) || !fin(price.error)) return null;
  if (price.value + price.error < 0) return 'fold';
  if (price.value - price.error > 0) {
    // Guard against #12661's B5a/B6c defect: never turn a fold into a hero-call against a value-heavy
    // regular when we have no own shown-bluff evidence proving he is bluffing this cell.
    if (opts?.isCall === false && opts?.valueHeavy === true && (opts?.shown ?? 0) < 3) {
      return null;
    }
    return 'call';
  }
  return null;
}

/** The bettor's line on the flop for a turn first bet: x nobody wagered, b he made the flop's last wager, c the other. */
export function holdemFacingWagerFlopLineOf(
  history: ReadonlyArray<{ seat: number; stage?: unknown; action?: unknown }> | undefined,
  bettorSeat: number
): HoldemFacingBetLine {
  let last: number | null = null;
  for (const a of Array.isArray(history) ? history : []) {
    const act = String(a.action);
    if (String(a.stage) === 'flop' && (act === 'bet' || act === 'raise' || act === 'all_in'))
      last = a.seat;
  }
  return last === null ? 'x' : last === bettorSeat ? 'b' : 'c';
}

/**
 * Exact equity on this turn (every river card, ties half) against villain's holdings in each TURN region:
 * bit-identical to holdemTurnFacingBetRegionEquities at a fraction of the CPU cost via suit-isomorphism
 * class grouping. Null when the cards do not make a valid turn. Draws nothing from fastRandom.
 */
export function holdemTurnFacingWagerRegionEquities(
  hero: readonly Card[],
  board: readonly Card[]
): { wins: HoldemFacingBetRegions; holdings: number } | null {
  if (hero.length !== 2 || board.length !== 4) return null;
  const dead = new Uint8Array(64);
  const ids = new Uint8Array(5);
  const suitCount = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const id = holdemCardId(board[i] as Card);
    if (id < 0 || dead[id]) return null;
    dead[id] = 1;
    ids[i] = id;
    suitCount[id & 3] = (suitCount[id & 3] as number) + 1;
  }
  const h0 = holdemCardId(hero[0] as Card);
  const h1 = holdemCardId(hero[1] as Card);
  if (h0 < 0 || h1 < 0 || h0 === h1 || dead[h0] || dead[h1]) return null;
  dead[h0] = 1;
  dead[h1] = 1;
  const bits4 = packHoldemBoardBits(ids, 4);
  const ha = new Int32Array(1326);
  const hb = new Int32Array(1326);
  let n = 0;
  const packed = new Float64Array(1326);
  const score = new Float64Array(1326);
  for (let a = 0; a < 52; a++) {
    if (dead[a]) continue;
    for (let b = a + 1; b < 52; b++) {
      if (dead[b]) continue;
      ha[n] = a;
      hb[n] = b;
      const v = scoreHoldemPlus2Ids(bits4, a, b, false);
      score[n] = v;
      packed[n] = v * 2048 + n;
      n++;
    }
  }
  if (n < 2) return null;
  const order = packed.subarray(0, n).sort();
  const regionOf = new Uint8Array(n);
  const from = HOLDEM_FACING_BET_REGION_FROM;
  for (let i = 0; i < n; ) {
    let j = i;
    const v = score[(order[i] as number) % 2048] as number;
    while (j + 1 < n && score[(order[j + 1] as number) % 2048] === v) j++;
    const p = (i + j) / 2 / (n - 1);
    let region = R - 1;
    for (let r = 0; r < R; r++)
      if (p >= (from[r] as number)) {
        region = r;
        break;
      }
    for (let k = i; k <= j; k++) regionOf[(order[k] as number) % 2048] = region;
    i = j + 1;
  }
  const index = new Int32Array(52 * 52).fill(-1);
  for (let i = 0; i < n; i++) index[(ha[i] as number) * 52 + (hb[i] as number)] = i;
  type Classes = {
    k: number;
    slotOf: Int32Array;
    counts: Float64Array;
    total: Float64Array;
    members: Int32Array[];
  };
  const classes: (Classes | undefined)[] = [undefined, undefined, undefined, undefined, undefined];
  const classesOf = (dom: number): Classes => {
    const have = classes[dom + 1];
    if (have) return have;
    const keySlot = new Int32Array(26 * 26).fill(-1);
    const slotOf = new Int32Array(n);
    const list: number[][] = [];
    for (let i = 0; i < n; i++) {
      const a = ha[i] as number;
      const b = hb[i] as number;
      const ka = ((a >> 2) << 1) | ((a & 3) === dom ? 1 : 0);
      const kb = ((b >> 2) << 1) | ((b & 3) === dom ? 1 : 0);
      const key = ka < kb ? ka * 26 + kb : kb * 26 + ka;
      let k = keySlot[key] as number;
      if (k < 0) {
        k = list.length;
        keySlot[key] = k;
        list.push([]);
      }
      slotOf[i] = k;
      (list[k] as number[]).push(i);
    }
    const counts = new Float64Array(list.length * R);
    const totalArr = new Float64Array(list.length);
    for (let i = 0; i < n; i++) {
      const k = slotOf[i] as number;
      counts[k * R + (regionOf[i] as number)] =
        (counts[k * R + (regionOf[i] as number)] as number) + 1;
      totalArr[k] = (totalArr[k] as number) + 1;
    }
    const made: Classes = {
      k: list.length,
      slotOf,
      counts,
      total: totalArr,
      members: list.map((m) => Int32Array.from(m)),
    };
    classes[dom + 1] = made;
    return made;
  };
  const win = zeros();
  const cnt = zeros();
  const out = new Int32Array(52);
  for (let c = 0; c < 52; c++) {
    if (dead[c]) continue;
    ids[4] = c;
    const bits5 = packHoldemBoardBits(ids, 5);
    const mine = scoreHoldemPlus2Ids(bits5, h0, h1, false);
    let dom = -1;
    for (let s2 = 0; s2 < 4; s2++)
      if ((suitCount[s2] as number) + ((c & 3) === s2 ? 1 : 0) >= 3) dom = s2;
    const t = classesOf(dom);
    let nOut = 0;
    for (let x = 0; x < 52; x++) {
      if (x === c || dead[x]) continue;
      const i = index[x < c ? x * 52 + c : c * 52 + x] as number;
      if (i < 0) continue;
      const k = t.slotOf[i] as number;
      const at = k * R + (regionOf[i] as number);
      t.counts[at] = (t.counts[at] as number) - 1;
      t.total[k] = (t.total[k] as number) - 1;
      out[nOut++] = i;
    }
    for (let k = 0; k < t.k; k++) {
      if (!((t.total[k] as number) > 0)) continue;
      const m = t.members[k] as Int32Array;
      let rep = -1;
      for (let q = 0; q < m.length; q++) {
        const i = m[q] as number;
        if (ha[i] !== c && hb[i] !== c) {
          rep = i;
          break;
        }
      }
      if (rep < 0) continue;
      const v = scoreHoldemPlus2Ids(bits5, ha[rep] as number, hb[rep] as number, false);
      const w = mine > v ? 1 : mine === v ? 0.5 : 0;
      const base = k * R;
      for (let r = 0; r < R; r++) {
        const x = t.counts[base + r] as number;
        if (!(x > 0)) continue;
        cnt[r] = (cnt[r] as number) + x;
        win[r] = (win[r] as number) + x * w;
      }
    }
    for (let q = 0; q < nOut; q++) {
      const i = out[q] as number;
      const k = t.slotOf[i] as number;
      const at = k * R + (regionOf[i] as number);
      t.counts[at] = (t.counts[at] as number) + 1;
      t.total[k] = (t.total[k] as number) + 1;
    }
  }
  const wins = zeros();
  for (let r = 0; r < R; r++)
    wins[r] = (cnt[r] as number) > 0 ? (win[r] as number) / (cnt[r] as number) : 0;
  return { wins, holdings: n };
}

export { holdemFacingBetRealized } from './HorseHoldemFacingBetPeoplePrior.js';
