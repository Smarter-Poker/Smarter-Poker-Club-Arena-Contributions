/**
 * TWO-WINDOW REGIME-SHIFT RECENCY BLEND & FOLD-SPIRAL BREAKER FOR OMAHA OWN-RECORD BETS
 * (omahaOwnRecordIsRecencyWeighted, default OFF; 2026-12-06, upgraded Wave 2).
 *
 * Pure arithmetic: no store, no clock, no telemetry, no identity, no random draw.
 *
 * WHY. HorseOmahaBetRead keeps an undecayed 72-hour window (OMAHA_BET_READ_DECAY = 1). A uniform fixed decay
 * previously underperformed in CR2.md because it shrank thin-sample players' cells back toward the population prior
 * even when their strategy had not changed. Conversely, with decay = 1:
 *   1. A high-volume regular who logs 1,000+ loose hands over 2 days and then shifts to tight value-heavy play keeps
 *      stale hands at full weight for 48-72h.
 *   2. High-leverage big bets (> 0.805 pot) accumulate shown samples slowly per street, so waiting for a single cell
 *      to reach n >= 4 delays adaptation even when the opponent's pooled postflop play has clearly shifted.
 *   3. Showdown selection bias ("fold spiral"): when an opponent surges his bet frequency and Horses fold, those
 *      uncontested bets never reach showdown (`shown` stays frozen on older value bets), making him look tighter and
 *      causing Horses to fold even more.
 *
 * WHAT. Alongside the 72-hour store, HorseOmahaBetRead maintains a parallel fast-decay layer (`fastRows`) with:
 *   - Per-opp exponential decay (`OMAHA_BET_READ_FAST_DECAY = 0.99`) AND deterministic elapsed-time decay
 *     (`OMAHA_BET_READ_FAST_TIME_HALF_LIFE_MS = 12h`, derived strictly from recorded hand/action timestamps, never
 *     wall-clock `Date.now()`).
 *   - Pooled cross-street regime-shift detector (`omahaPooledShiftZ2`) over all 3 streets x 3 buckets (O(1) read):
 *     when pooled shown-value or bet-frequency shifts significantly (`z^2 >= 4`), relaxes the single-cell sample floor
 *     and boosts blend weight, with faster responsiveness on `big` (> 0.805 pot) bets.
 *   - Frequency-implied fold-spiral breaker (`omahaFoldSpiralPseudoNonValue`): when recent street bet frequency rises
 *     significantly above the opponent's older baseline (or population baseline) while recent bets in the cell are
 *     winning uncontested (`unshownFast >= 2`), adds bounded synthetic non-value count (`<= 8`) to `shown` (never
 *     touching `value`), self-retiring automatically as showdowns arrive.
 *
 * Public actions and shown cards only; one rule for every opponent.
 */

/** Per-street exponential decay of the parallel fast-recency layer (half-life ln(2)/ln(1/0.99) ~= 69 street opps). */
export const OMAHA_BET_READ_FAST_DECAY = 0.99;
/** Deterministic elapsed-time half-life for the fast layer (12 hours; derived strictly from hand timestamps). */
export const OMAHA_BET_READ_FAST_TIME_HALF_LIFE_MS = 12 * 3_600_000;
/** Minimum effective shown bets in the fast layer before blending activates (protects thin-sample players). */
export const OMAHA_RECENCY_MIN_SHOWN = 4;
/** Minimum older shown bets (full - fast) required to measure divergence against earlier play. */
export const OMAHA_RECENCY_MIN_OLD_SHOWN = 4;
/** Pseudo-shown bets for the smooth baseline recency weight wBase = min(maxBase, nFast / (nFast + prior)). */
export const OMAHA_RECENCY_PRIOR_SHOWN = 12;
/** Cap on baseline recency weight when no divergence is detected (preserves full-window stability when stationary). */
export const OMAHA_RECENCY_MAX_BASE_WEIGHT = 0.5;
/** Divergence z^2 half-point for regime-shift acceleration (z^2 = 4, i.e. |z| = 2, yields 50% shift weight). */
export const OMAHA_RECENCY_SHIFT_Z2_HALF = 4;

/** Faster responsiveness parameters for high-leverage big bets (> 0.805 pot). */
export const OMAHA_RECENCY_BIG_MIN_SHOWN = 3;
export const OMAHA_RECENCY_BIG_PRIOR_SHOWN = 8;
export const OMAHA_RECENCY_BIG_MAX_BASE_WEIGHT = 0.65;
export const OMAHA_RECENCY_BIG_SHIFT_Z2_HALF = 2.5;

/** Pooled cross-street regime-shift thresholds (3 streets x 3 buckets, O(1) summary). */
export const OMAHA_RECENCY_POOL_MIN_SHOWN = 6;
export const OMAHA_RECENCY_POOL_MIN_SEEN = 15;
export const OMAHA_RECENCY_POOL_SHIFT_Z2_HALF = 6;
export const OMAHA_RECENCY_POOL_RELAX_Z2 = 4;
export const OMAHA_RECENCY_RELAXED_MIN_SHOWN = 2;

/** Fold-spiral breaker thresholds (frequency-implied non-value adjustment when uncontested bets surge). */
export const OMAHA_RECENCY_SPIRAL_MIN_SEEN = 8;
export const OMAHA_RECENCY_SPIRAL_MIN_UNSHOWN = 2;
export const OMAHA_RECENCY_SPIRAL_FREQ_RATIO = 1.15;
export const OMAHA_RECENCY_SPIRAL_MIN_Z = 1.5;
export const OMAHA_RECENCY_SPIRAL_PRIOR_SEEN = 10;
export const OMAHA_RECENCY_SPIRAL_MAX_EXCESS = 0.7;
export const OMAHA_RECENCY_SPIRAL_MAX_PSEUDO = 8;

export type OmahaRecencyBucket = 'small' | 'mid' | 'big';

export interface OmahaRecencyCell {
  readonly shown: number;
  readonly value: number;
}

export interface OmahaRecencyPoolSummary {
  readonly seen: number;
  readonly bets: number;
  readonly shown: number;
  readonly value: number;
}

export interface OmahaRecencyBlendOptions {
  readonly bucket?: OmahaRecencyBucket;
  readonly pooledZ2?: number;
}

export interface OmahaRecencyBlendResult {
  readonly shown: number;
  readonly value: number;
  readonly alpha: number;
  readonly z2: number;
  readonly blended: boolean;
}

export interface OmahaFoldSpiralInput {
  readonly fastSeen: number;
  readonly fastStreetBets: number;
  readonly refSeen: number;
  readonly refStreetBets: number;
  readonly unshownFastBets: number;
}

export interface OmahaFoldSpiralResult {
  readonly pseudoNonValue: number;
  readonly zFreq: number;
  readonly excessFrac: number;
}

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

/** Deterministic elapsed-time decay factor for a non-negative millisecond gap (1 when timestamps absent). */
export function omahaFastTimeDecay(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || !(elapsedMs > 0)) return 1;
  return Math.pow(0.5, elapsedMs / OMAHA_BET_READ_FAST_TIME_HALF_LIFE_MS);
}

/**
 * Pooled cross-street regime-shift z^2 across an opponent's 3x3 street/size bet cells (O(1) read).
 * Returns max(z^2_shownValue, z^2_betFreq) comparing fast layer against older remainder (`full - fast`).
 */
export function omahaPooledShiftZ2(
  full: OmahaRecencyPoolSummary,
  fast: OmahaRecencyPoolSummary | null | undefined
): number {
  if (!fast) return 0;
  let z2 = 0;

  const fullN = Number.isFinite(full.shown) && full.shown > 0 ? full.shown : 0;
  const fastN = Number.isFinite(fast.shown) && fast.shown > 0 ? Math.min(fullN, fast.shown) : 0;
  const oldN = fullN - fastN;
  if (fastN >= OMAHA_RECENCY_POOL_MIN_SHOWN - 1e-9 && oldN >= OMAHA_RECENCY_POOL_MIN_SHOWN - 1e-9) {
    const fullV = Math.max(0, Math.min(fullN, Number.isFinite(full.value) ? full.value : 0));
    const fastV = Math.max(0, Math.min(fastN, Number.isFinite(fast.value) ? fast.value : 0));
    const oldV = Math.max(0, Math.min(oldN, fullV - fastV));
    const pPool = (fullV + 1) / (fullN + 2);
    const se2 = pPool * (1 - pPool) * (1 / fastN + 1 / oldN);
    const diff = fastV / fastN - oldV / oldN;
    if (se2 > 1e-12) z2 = Math.max(z2, (diff * diff) / se2);
  }

  const fullS = Number.isFinite(full.seen) && full.seen > 0 ? full.seen : 0;
  const fastS = Number.isFinite(fast.seen) && fast.seen > 0 ? Math.min(fullS, fast.seen) : 0;
  const oldS = fullS - fastS;
  if (fastS >= OMAHA_RECENCY_POOL_MIN_SEEN - 1e-9 && oldS >= OMAHA_RECENCY_POOL_MIN_SEEN - 1e-9) {
    const fullB = Math.max(0, Math.min(fullS, Number.isFinite(full.bets) ? full.bets : 0));
    const fastB = Math.max(0, Math.min(fastS, Number.isFinite(fast.bets) ? fast.bets : 0));
    const oldB = Math.max(0, Math.min(oldS, fullB - fastB));
    const fPool = (fullB + 1) / (fullS + 2);
    const se2 = fPool * (1 - fPool) * (1 / fastS + 1 / oldS);
    const diff = fastB / fastS - oldB / oldS;
    if (se2 > 1e-12) z2 = Math.max(z2, (diff * diff) / se2);
  }

  return z2;
}

/**
 * Frequency-implied fold-spiral breaker (pure public bet-frequency arithmetic).
 * When an opponent's recent street bet rate surges above his older baseline (or population rate) AND recent bets
 * in the cell went unshown (won uncontested while Horses folded), value-density invariance implies at least
 * `excessFrac = 1 - fRef / fFast` of the surge is non-value. Returns bounded synthetic non-value count to add to
 * `shown` (never modifying `value`). Self-retires as showdowns arrive (`unshownFastBets -> 0`).
 */
export function omahaFoldSpiralPseudoNonValue(input: OmahaFoldSpiralInput): OmahaFoldSpiralResult {
  const fastSeen = Number.isFinite(input.fastSeen) && input.fastSeen > 0 ? input.fastSeen : 0;
  const refSeen = Number.isFinite(input.refSeen) && input.refSeen > 0 ? input.refSeen : 0;
  const unshown =
    Number.isFinite(input.unshownFastBets) && input.unshownFastBets > 0 ? input.unshownFastBets : 0;
  if (
    fastSeen < OMAHA_RECENCY_SPIRAL_MIN_SEEN - 1e-9 ||
    !(refSeen > 0) ||
    unshown < OMAHA_RECENCY_SPIRAL_MIN_UNSHOWN - 1e-9
  ) {
    return { pseudoNonValue: 0, zFreq: 0, excessFrac: 0 };
  }
  const fastBets = Math.max(
    0,
    Math.min(fastSeen, Number.isFinite(input.fastStreetBets) ? input.fastStreetBets : 0)
  );
  const refBets = Math.max(
    0,
    Math.min(refSeen, Number.isFinite(input.refStreetBets) ? input.refStreetBets : 0)
  );
  const fRef = clamp01(refBets / refSeen);
  if (!(fRef > 0.01)) return { pseudoNonValue: 0, zFreq: 0, excessFrac: 0 };
  const fFastRaw = clamp01(fastBets / fastSeen);
  const fFast = clamp01(
    (fastBets + OMAHA_RECENCY_SPIRAL_PRIOR_SEEN * fRef) /
      (fastSeen + OMAHA_RECENCY_SPIRAL_PRIOR_SEEN)
  );
  if (!(fFast > fRef * OMAHA_RECENCY_SPIRAL_FREQ_RATIO)) {
    return { pseudoNonValue: 0, zFreq: 0, excessFrac: 0 };
  }
  const fPool = (fastBets + refBets + 1) / (fastSeen + refSeen + 2);
  const se = Math.sqrt(Math.max(1e-12, fPool * (1 - fPool) * (1 / fastSeen + 1 / refSeen)));
  const zFreq = (fFastRaw - fRef) / se;
  if (!(zFreq >= OMAHA_RECENCY_SPIRAL_MIN_Z)) {
    return { pseudoNonValue: 0, zFreq, excessFrac: 0 };
  }
  const excessFrac = Math.max(0, Math.min(OMAHA_RECENCY_SPIRAL_MAX_EXCESS, 1 - fRef / fFast));
  const pseudoNonValue = Math.min(OMAHA_RECENCY_SPIRAL_MAX_PSEUDO, unshown * excessFrac);
  return { pseudoNonValue, zFreq, excessFrac };
}

/**
 * Blend one opponent's 72-hour cell (`full`) with his parallel fast-decay cell (`fast`).
 * Pure arithmetic; never throws; returns `full` untouched when either side is thin.
 * When `opts.bucket === 'big'` or cross-street `opts.pooledZ2 >= 4`, adapts faster while keeping thin/stationary
 * players protected.
 */
export function omahaBlendRecencyCell(
  full: OmahaRecencyCell,
  fast: OmahaRecencyCell | null | undefined,
  opts?: OmahaRecencyBlendOptions
): OmahaRecencyBlendResult {
  const fullN = Number.isFinite(full.shown) && full.shown > 0 ? full.shown : 0;
  const fullV =
    fullN > 0 && Number.isFinite(full.value) ? Math.max(0, Math.min(fullN, full.value)) : 0;
  if (!fast || !(fullN > 0)) {
    return { shown: fullN, value: fullV, alpha: 0, z2: 0, blended: false };
  }
  const fastN = Number.isFinite(fast.shown) && fast.shown > 0 ? Math.min(fullN, fast.shown) : 0;
  const fastV =
    fastN > 0 && Number.isFinite(fast.value) ? Math.max(0, Math.min(fastN, fast.value)) : 0;
  const oldN = fullN - fastN;

  const isBig = opts?.bucket === 'big';
  const pooledZ2 =
    opts?.pooledZ2 !== undefined && Number.isFinite(opts.pooledZ2) && opts.pooledZ2 > 0
      ? opts.pooledZ2
      : 0;
  const poolRelaxed = pooledZ2 >= OMAHA_RECENCY_POOL_RELAX_Z2;
  const baseMinShown = isBig ? OMAHA_RECENCY_BIG_MIN_SHOWN : OMAHA_RECENCY_MIN_SHOWN;
  const minShown = poolRelaxed
    ? Math.min(baseMinShown, OMAHA_RECENCY_RELAXED_MIN_SHOWN)
    : baseMinShown;
  const minOldShown = poolRelaxed
    ? Math.min(OMAHA_RECENCY_MIN_OLD_SHOWN, OMAHA_RECENCY_RELAXED_MIN_SHOWN)
    : OMAHA_RECENCY_MIN_OLD_SHOWN;

  if (fastN < minShown - 1e-9 || oldN < minOldShown - 1e-9) {
    return { shown: fullN, value: fullV, alpha: 0, z2: 0, blended: false };
  }
  const oldV = Math.max(0, Math.min(oldN, fullV - fastV));
  const pFull = clamp01(fullV / fullN);
  const pFast = clamp01(fastV / fastN);
  const pOld = clamp01(oldV / oldN);
  // Laplace-smoothed pooled variance avoids division by zero when either window is all-value or all-bluff.
  const pPool = (fullV + 1) / (fullN + 2);
  const se2 = pPool * (1 - pPool) * (1 / fastN + 1 / oldN);
  const diff = pFast - pOld;
  const cellZ2 = se2 > 1e-12 ? (diff * diff) / se2 : 0;
  const z2 = Math.max(cellZ2, pooledZ2);

  const priorShown = isBig ? OMAHA_RECENCY_BIG_PRIOR_SHOWN : OMAHA_RECENCY_PRIOR_SHOWN;
  const maxBase = isBig ? OMAHA_RECENCY_BIG_MAX_BASE_WEIGHT : OMAHA_RECENCY_MAX_BASE_WEIGHT;
  const shiftHalf = isBig ? OMAHA_RECENCY_BIG_SHIFT_Z2_HALF : OMAHA_RECENCY_SHIFT_Z2_HALF;

  const wBase = Math.min(maxBase, fastN / (fastN + priorShown));
  const wCellShift = cellZ2 > 1 ? cellZ2 / (cellZ2 + shiftHalf) : 0;
  const wPoolShift =
    pooledZ2 > 1
      ? (pooledZ2 / (pooledZ2 + OMAHA_RECENCY_POOL_SHIFT_Z2_HALF)) * clamp01(fastN / baseMinShown)
      : 0;
  const alpha = clamp01(Math.max(wBase, wCellShift, wPoolShift));
  if (!(alpha > 0)) {
    return { shown: fullN, value: fullV, alpha: 0, z2, blended: false };
  }
  const pEff = clamp01(alpha * pFast + (1 - alpha) * pFull);
  const nEff = Math.max(fastN, alpha * fastN + (1 - alpha) * fullN);
  return {
    shown: nEff,
    value: Math.max(0, Math.min(nEff, nEff * pEff)),
    alpha,
    z2,
    blended: true,
  };
}
