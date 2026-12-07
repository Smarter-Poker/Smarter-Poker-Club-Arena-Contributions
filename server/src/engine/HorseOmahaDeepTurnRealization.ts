/**
 * DYNAMIC DEEP-STACK TURN CALL REALIZATION (omahaDeepTurnRealizationIsDynamic, default OFF; 2026-12-06).
 *
 * Pure arithmetic: zero extra Monte Carlo, zero wall-clock reads, zero identity, zero random draw.
 *
 * WHY. Turn calls in PLO4/PLO5 cash previously used fixed position constants (0.92 IP / 0.85 OOP from
 * GtoFacingDefenseV32, or 0.84 / 0.60 under modeSplit) regardless of deep effective stack-to-pot ratio (SPR > 1.5),
 * nut redraw outs, or the bettor's river barreling / check-raising aggression. At 150-400bb deep, vulnerable OOP
 * made hands under-realize severely against aggressive river bettors while nut-redraw hands IP realize extra equity.
 *
 * WHAT. Combines:
 *   1. Effective river SPR after calling (`sprAfterCall = effBehind / (pot + call)`); depth pressure scales smoothly
 *      from 0 at SPR <= 0.5 up to 1 at SPR >= 4.0.
 *   2. Opponent's public river aggression (`r.betCk` and `r.rBet.<hu|mw>` from shipped `eff` HUD, shrunk to people
 *      prior — zero excess when unread).
 *   3. Hero's nut redraw shield (`nutFlushDraw ? 9 : 0 + nutStraightOuts`, plus already-computed `robustShare` from
 *      `omahaRunoutRealization` at zero extra MC cost).
 * Returns a realization factor in [0.35, 1.0] (still subject to existing multiway, paired-board, and barrel upper caps).
 */

export interface OmahaDeepTurnRealizationInput {
  readonly inPosition: boolean;
  /** Effective remaining stack behind after hero calls the turn bet, divided by the river pot after call. */
  readonly sprAfterCall: number;
  /** (rBetCk.p - rBetCk.prior), 0 when unread. */
  readonly riverBetCkDelta: number;
  /** (rRaiseBet.p - rRaiseBet.prior), 0 when unread. */
  readonly riverRaiseDelta: number;
  /** Nut redraw outs (nut flush draw = 9 + nut straight outs) from O(1) omahaDrawQuality. */
  readonly nutRedrawOuts: number;
  /** Optional already-computed runout robustShare in [0, 1] from omahaRunoutRealization (zero extra MC). */
  readonly robustShare?: number | null;
  /** Optional base realization ceiling (defaults to 0.88 IP / 0.72 OOP). */
  readonly baseRealization?: number;
}

export interface OmahaDeepTurnRealizationResult {
  readonly realization: number;
  readonly depthFactor: number;
  readonly aggExcess: number;
  readonly redrawShield: number;
  readonly drag: number;
}

export const OMAHA_DEEP_TURN_SPR_FLOOR = 0.5;
export const OMAHA_DEEP_TURN_SPR_SPAN = 3.5;
export const OMAHA_DEEP_TURN_BASE_IP = 0.88;
export const OMAHA_DEEP_TURN_BASE_OOP = 0.72;
export const OMAHA_DEEP_TURN_DRAG_IP = 0.1;
export const OMAHA_DEEP_TURN_DRAG_OOP = 0.22;
export const OMAHA_DEEP_TURN_MIN_REALIZATION = 0.35;

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

export function omahaDeepTurnRealization(
  input: OmahaDeepTurnRealizationInput
): OmahaDeepTurnRealizationResult {
  const spr =
    Number.isFinite(input.sprAfterCall) && input.sprAfterCall > 0 ? input.sprAfterCall : 0;
  const depthFactor = clamp((spr - OMAHA_DEEP_TURN_SPR_FLOOR) / OMAHA_DEEP_TURN_SPR_SPAN, 0, 1);
  const betDelta = Number.isFinite(input.riverBetCkDelta) ? input.riverBetCkDelta : 0;
  const raiseDelta = Number.isFinite(input.riverRaiseDelta) ? input.riverRaiseDelta : 0;
  const aggExcess = clamp(betDelta * 0.8 + raiseDelta * 1.2, -0.25, 0.35);
  const nutOuts =
    Number.isFinite(input.nutRedrawOuts) && input.nutRedrawOuts > 0 ? input.nutRedrawOuts : 0;
  const redrawShield = clamp(nutOuts / 12, 0, 1);
  const robust =
    typeof input.robustShare === 'number' && Number.isFinite(input.robustShare)
      ? clamp(input.robustShare, 0, 1)
      : 0;
  const shield = Math.max(redrawShield, robust);
  const r0 =
    typeof input.baseRealization === 'number' && Number.isFinite(input.baseRealization)
      ? clamp(input.baseRealization, OMAHA_DEEP_TURN_MIN_REALIZATION, 1)
      : input.inPosition
        ? OMAHA_DEEP_TURN_BASE_IP
        : OMAHA_DEEP_TURN_BASE_OOP;
  const baseDrag = input.inPosition ? OMAHA_DEEP_TURN_DRAG_IP : OMAHA_DEEP_TURN_DRAG_OOP;
  const drag = depthFactor * baseDrag * (1 + aggExcess) * (1 - 0.65 * shield);
  const nutBonus = 0.1 * redrawShield * depthFactor;
  const realization = clamp(r0 - drag + nutBonus, OMAHA_DEEP_TURN_MIN_REALIZATION, 1);
  return { realization, depthFactor, aggExcess, redrawShield, drag };
}
