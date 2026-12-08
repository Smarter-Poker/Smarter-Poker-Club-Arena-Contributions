/**
 * THE SMARTER HUD SAMPLE BANDS (2026-12-06, wave 3): how the client prints a count the engine has banded.
 *
 * The engine never sends an opponent’s shared hand count above PLAYER_HUD_HANDS_SHOWN_CAP (500) or a per-statistic
 * sample above PLAYER_HUD_SAMPLE_SHOWN_CAP (200) for any seat: an exact count of thousands of hands would
 * let a sharp player work out who plays around the clock. So a value AT the cap means "this many or more",
 * and every surface prints it as "500+" / "200+". Below the cap the whole count prints as before.
 * Rates and the sample meter are unchanged (the engine still computes them from the full sample).
 */
import { hudCount } from './playerHudText';
import { PLAYER_HUD_HANDS_SHOWN_CAP, PLAYER_HUD_SAMPLE_SHOWN_CAP } from './playerHudTypes';

function hudBanded(n: number | null | undefined, cap: number): string {
  if (typeof n === 'number' && Number.isFinite(n) && Math.round(n) >= cap) {
    return `${cap.toLocaleString('en-US')}+`;
  }
  return hudCount(n);
}

/** A shared opponent hand count as the HUD prints it: the whole count below the band, "500+" at it. */
export function hudHandsShown(n: number | null | undefined): string {
  return hudBanded(n, PLAYER_HUD_HANDS_SHOWN_CAP);
}

/** A per-statistic sample (chances, hands together) as the HUD prints it: "200+" at the band. */
export function hudSampleShown(n: number | null | undefined): string {
  return hudBanded(n, PLAYER_HUD_SAMPLE_SHOWN_CAP);
}
