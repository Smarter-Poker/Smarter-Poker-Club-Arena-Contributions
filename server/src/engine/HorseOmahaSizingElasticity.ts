/**
 * PER-OPPONENT BET-SIZING FOLD ELASTICITY (omahaBetSizeReadsFoldElasticity, default OFF; 2026-12-06).
 *
 * Pure arithmetic: zero extra Monte Carlo, zero wall-clock reads, zero identity, zero random draw.
 *
 * WHY. Opening/c-bet rules previously pooled an opponent's small-bet (`fb.sm`) and big-bet (`fb.bg`) fold counts into
 * ONE scalar fold multiplier `m`. That blinds sizing choice to fold elasticity:
 *   - Against an inelastic folder (folds 45% to 33% pot and 48% to 90% pot), smaller bluffs get the same folds cheaper.
 *   - Against an elastic caller (folds 18% to 33% pot but 62% to 90% pot), value bets extract smaller/thinner calls
 *     while bluffs must size up to generate folds.
 *
 * WHAT. Shrinks `foldSmall` (`<= 0.70` pot, matching `OpponentHudProfile` `fb.sm`) and `foldBig` (`> 0.70` pot, matching
 * `fb.bg`) independently toward their equilibrium/people baselines (`k = 20`), returning a smooth size-indexed fold
 * multiplier `m(frac)`, its relative elasticity tilt `relativeTilt = m(frac) / mPooled` (for callers whose baseline
 * already carries the opponent's pooled fold record — zero double-counting), and effective sample `nEff(frac)` linearly
 * interpolated between `frac = 0.45` (small median) and `frac = 0.95` (big median). When both records are absent,
 * returns `m = 1`, `relativeTilt = 1` (exact identity with OFF).
 */

export interface OmahaFoldBucketRecord {
  readonly folds: number;
  readonly opps: number;
}

export interface OmahaElasticityResult {
  /** Multiplier applied to the baseline fold rate at this bet fraction (`1` when unread). */
  readonly multiplier: number;
  /** Effective sample count at this bet fraction for uncertainty margins (`0` when unread). */
  readonly nEff: number;
  /** Small-bet multiplier shrunk to baseline. */
  readonly mSmall: number;
  /** Big-bet multiplier shrunk to baseline. */
  readonly mBig: number;
  /** Sample-weighted pooled multiplier across observed size buckets (`1` when unread). */
  readonly mPooled: number;
  /** Relative elasticity tilt `multiplier / mPooled` for callers already applying a pooled opponent fold rate. */
  readonly relativeTilt: number;
  /** True when at least one size bucket had observed opportunities. */
  readonly hasRecord: boolean;
}

export const OMAHA_ELASTICITY_PRIOR_K = 20;
/** Anchor pot fractions aligned with `OpponentHudProfile` (`fb.sm` <= 0.70 pot, `fb.bg` > 0.70 pot). */
export const OMAHA_ELASTICITY_SMALL_FRAC = 0.45;
export const OMAHA_ELASTICITY_BIG_FRAC = 0.95;
export const OMAHA_ELASTICITY_MIN_MULT = 0.45;
export const OMAHA_ELASTICITY_MAX_MULT = 1.65;

/** Baseline fold shares by street for small (<= 0.70 pot) and big (> 0.70 pot) bets (MDF-anchored). */
export const OMAHA_ELASTICITY_BASE_FOLD: Readonly<
  Record<'flop' | 'turn' | 'river', Readonly<{ small: number; big: number }>>
> = Object.freeze({
  flop: Object.freeze({ small: 0.32, big: 0.48 }),
  turn: Object.freeze({ small: 0.33, big: 0.49 }),
  river: Object.freeze({ small: 0.32, big: 0.49 }),
});

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

function bucketMultiplier(
  rec: OmahaFoldBucketRecord | null | undefined,
  baseRate: number,
  k: number
): { mult: number; n: number } {
  if (!rec || !Number.isFinite(rec.opps) || !(rec.opps > 0)) return { mult: 1, n: 0 };
  const n = rec.opps;
  const f = clamp(Number.isFinite(rec.folds) ? rec.folds : 0, 0, n);
  const g = clamp(baseRate, 0.05, 0.9);
  const shrunkRate = (f + k * g) / (n + k);
  return {
    mult: clamp(shrunkRate / g, OMAHA_ELASTICITY_MIN_MULT, OMAHA_ELASTICITY_MAX_MULT),
    n,
  };
}

/**
 * Compute size-specific fold multiplier `m(potFrac)` and effective sample count `nEff(potFrac)` from independent
 * small-bet and big-bet opponent fold records. Pure O(1) arithmetic; exact identity (`mult = 1`) when unread.
 */
export function omahaSizingFoldElasticity(params: {
  readonly street: 'flop' | 'turn' | 'river';
  readonly potFrac: number;
  readonly foldSmall: OmahaFoldBucketRecord | null | undefined;
  readonly foldBig: OmahaFoldBucketRecord | null | undefined;
  readonly smallPrior?: number;
  readonly bigPrior?: number;
  readonly k?: number;
}): OmahaElasticityResult {
  const base = OMAHA_ELASTICITY_BASE_FOLD[params.street];
  const k =
    typeof params.k === 'number' && Number.isFinite(params.k) && params.k > 0
      ? params.k
      : OMAHA_ELASTICITY_PRIOR_K;
  const sm = bucketMultiplier(params.foldSmall, params.smallPrior ?? base.small, k);
  const bg = bucketMultiplier(params.foldBig, params.bigPrior ?? base.big, k);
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
  const frac = Number.isFinite(params.potFrac) && params.potFrac > 0 ? params.potFrac : 0.5;
  const t = clamp(
    (frac - OMAHA_ELASTICITY_SMALL_FRAC) /
      (OMAHA_ELASTICITY_BIG_FRAC - OMAHA_ELASTICITY_SMALL_FRAC),
    0,
    1
  );
  // If only one size bucket is populated, blend smoothly toward 1 on the unmeasured side rather than distorting it.
  const multiplier = clamp(
    (1 - t) * sm.mult + t * bg.mult,
    OMAHA_ELASTICITY_MIN_MULT,
    OMAHA_ELASTICITY_MAX_MULT
  );
  const nEff = (1 - t) * sm.n + t * bg.n;
  const mPooled = clamp(
    (sm.n * sm.mult + bg.n * bg.mult) / Math.max(1e-9, sm.n + bg.n),
    OMAHA_ELASTICITY_MIN_MULT,
    OMAHA_ELASTICITY_MAX_MULT
  );
  const relativeTilt = clamp(
    multiplier / mPooled,
    OMAHA_ELASTICITY_MIN_MULT,
    OMAHA_ELASTICITY_MAX_MULT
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
