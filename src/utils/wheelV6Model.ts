import type { WheelPreviousOutcome } from '../services/DiamondWheelService';
import { paidWheelMainWeights } from './wheelV5Model';

/** Contract 6 (Dan, 2026-12-08: keep the 150% earned-game guarantee and trim the
 * wheel only enough that it can never return more than 100%). The same draw law
 * as contract 5, 25% games and 1% Upgrade on every paid spin, with only the
 * non-game base moved: 1x Chips 29,600 to 17,050 and the three 0.5x Chips
 * 6,667/6,666/6,667 to 10,851/10,849/10,850, the same 51,200 in total. Mirrors
 * fn_wheel_v6_weights in supabase/migrations/20261208213000.
 */
export const WHEEL_V6_NON_GAME_BASE: readonly number[] = [
  0, 17050, 10851, 0, 1200, 10849, 0, 240, 10850, 0, 160, 0,
];

export function wheelV6MainWeights(previous?: WheelPreviousOutcome | null): number[] {
  return paidWheelMainWeights(WHEEL_V6_NON_GAME_BASE, previous);
}
export const WHEEL_V6_WEIGHTS: readonly number[] = wheelV6MainWeights(null);
