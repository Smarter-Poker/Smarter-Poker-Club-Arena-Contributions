/**
 * TWO-WINDOW REGIME-SHIFT RECENCY BLEND FOR OMAHA OWN-RECORD SHOWN BETS
 * (omahaOwnRecordIsRecencyWeighted, default OFF; 2026-12-06).
 *
 * Pure arithmetic: no store, no clock, no telemetry, no identity, no random draw.
 *
 * WHY. HorseOmahaBetRead keeps an undecayed 72-hour window (OMAHA_BET_READ_DECAY = 1). A uniform fixed decay
 * previously underperformed in CR2.md because it shrank thin-sample players' cells back toward the population prior
 * even when their strategy had not changed. Conversely, with decay = 1, a high-volume regular who logs 1,000+ loose
 * hands over 2 days and then abruptly shifts to tight value-heavy play keeps all 1,000 stale hands at full weight for
 * 48-72 hours, causing Horses to snap off light with one-pair / two-pair hands until the old days age out of boot.
 *
 * WHAT. Alongside the 72-hour store, HorseOmahaBetRead maintains a parallel fast-decay layer (decay =
 * OMAHA_BET_READ_FAST_DECAY = 0.99 per street opportunity, half-life ~69 street opps ~= 1 session). When a player has
 * enough recent shown bets (>= OMAHA_RECENCY_MIN_SHOWN) AND enough older shown bets (>= OMAHA_RECENCY_MIN_OLD_SHOWN)
 * in the 72-hour store:
 *   1. Compute the older remainder (old = full - fast) and standardized two-proportion divergence z^2 between his
 *      recent value share pFast and his older value share pOld (Laplace-smoothed pooled variance).
 *   2. Baseline recency weight wBase = min(OMAHA_RECENCY_MAX_BASE_WEIGHT, fast.shown / (fast.shown + K)).
 *   3. Regime-shift boost wShift = z^2 > 1 ? z^2 / (z^2 + Z2_HALF) : 0 (at |z| = 2 -> 0.50; |z| = 3 -> 0.69;
 *      |z| = 4 -> 0.80).
 *   4. Final weight alpha = max(wBase, wShift):
 *        pEff = alpha * pFast + (1 - alpha) * pFull
 *        nEff = alpha * fast.shown + (1 - alpha) * full.shown
 *      Low-volume players (fast.shown < 4 or old.shown < 4) keep 100% of their 72h sample (alpha = 0). Stationary
 *      high-volume players keep their rate unchanged. High-volume players who shift gears (maniac -> value-heavy OR
 *      tight -> tilt) snap to their current regime within ~1 session instead of 72 hours.
 *
 * Public actions and shown cards only; one rule for every opponent.
 */

/** Per-street exponential decay of the parallel fast-recency layer (half-life ln(2)/ln(1/0.99) ~= 69 street opps). */
export const OMAHA_BET_READ_FAST_DECAY = 0.99;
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

export interface OmahaRecencyCell {
  readonly shown: number;
  readonly value: number;
}

export interface OmahaRecencyBlendResult {
  readonly shown: number;
  readonly value: number;
  readonly alpha: number;
  readonly z2: number;
  readonly blended: boolean;
}

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

/**
 * Blend one opponent's 72-hour cell (`full`) with his parallel fast-decay cell (`fast`).
 * Pure arithmetic; never throws; returns `full` untouched when either side is thin.
 */
export function omahaBlendRecencyCell(
  full: OmahaRecencyCell,
  fast: OmahaRecencyCell | null | undefined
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
  if (fastN < OMAHA_RECENCY_MIN_SHOWN - 1e-9 || oldN < OMAHA_RECENCY_MIN_OLD_SHOWN - 1e-9) {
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
  const z2 = se2 > 1e-12 ? (diff * diff) / se2 : 0;
  const wBase = Math.min(
    OMAHA_RECENCY_MAX_BASE_WEIGHT,
    fastN / (fastN + OMAHA_RECENCY_PRIOR_SHOWN)
  );
  const wShift = z2 > 1 ? z2 / (z2 + OMAHA_RECENCY_SHIFT_Z2_HALF) : 0;
  const alpha = clamp01(Math.max(wBase, wShift));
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
