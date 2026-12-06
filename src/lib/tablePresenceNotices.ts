/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  TELLING A PLAYER BEFORE THE CLOCK COSTS THEM (2026-12-06)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Coachtim68, 2026-12-06, a satellite on an older Android phone. His table
 * ran 3 to 7 seconds behind the engine all afternoon, his clock ran out 25
 * times, and he was sat out and folded for twelve hands in a row while he was
 * sitting there trying to play. Nothing at the table told him his connection
 * was slow, and nothing told him he was one missed turn from being sat out.
 *
 * Two notices, both through the ordinary toast layer (Title Case, no em
 * dash, deduplicated: CLAUDE.md 5.7):
 *
 *  - SLOW CONNECTION, when the engine's frames are reaching this device late
 *    (serverClock.currentFrameLagMs). It names the remedy that works on a
 *    slow link: the pre-action buttons are held by the engine and played on
 *    time however late the screen is.
 *  - ARE YOU STILL HERE, on the first turn the clock ran out with no tap
 *    from the player since. A second in a row sits the player out.
 *
 * Pure, so the thresholds are pinned without a table.
 */

/** Frames this late, as a median, raise the warning. */
export const SLOW_CONNECTION_ON_MS = 1_500;
/** And must come back under this before the warning can be raised again. */
export const SLOW_CONNECTION_OFF_MS = 800;
/** Never more than one warning in this long, however the link flaps. */
export const SLOW_CONNECTION_MIN_GAP_MS = 120_000;

export const SLOW_CONNECTION_MESSAGE =
  'Slow Connection. Use The Pre-Action Buttons So Your Action Is Played On Time';

export interface SlowConnectionState {
  slow: boolean;
  lastWarnedAt: number | null;
}

export const INITIAL_SLOW_CONNECTION_STATE: SlowConnectionState = {
  slow: false,
  lastWarnedAt: null,
};

/**
 * One step of the warning. `warn` is true exactly when a new episode starts
 * and the last warning is old enough; hysteresis keeps a link that hovers at
 * the threshold from flashing the warning on and off.
 */
export function stepSlowConnection(
  prev: SlowConnectionState,
  lagMs: number,
  now: number
): { state: SlowConnectionState; warn: boolean } {
  if (!prev.slow) {
    if (lagMs < SLOW_CONNECTION_ON_MS) return { state: prev, warn: false };
    const due = prev.lastWarnedAt === null || now - prev.lastWarnedAt >= SLOW_CONNECTION_MIN_GAP_MS;
    return {
      state: { slow: true, lastWarnedAt: due ? now : prev.lastWarnedAt },
      warn: due,
    };
  }
  if (lagMs < SLOW_CONNECTION_OFF_MS) return { state: { ...prev, slow: false }, warn: false };
  return { state: prev, warn: false };
}

/**
 * Consecutive turns whose clock ran out after which the player is warned.
 * The engine sits a player out at the SECOND (owner directive, 2026-12-06,
 * the engine's sit-out ladder), so the warning comes on the first: it is the
 * only turn left on which a tap still keeps the seat in play.
 */
export const STILL_HERE_AFTER_TIMEOUTS = 1;

export const STILL_HERE_MESSAGE =
  'Your Clock Ran Out. Are You Still Here? Miss One More Turn And You Will Be Sat Out';

/** The player's clock ran out on their own turn. */
export function noteHeroTimeout(streak: number): { streak: number; warn: boolean } {
  const next = Math.max(0, streak) + 1;
  return { streak: next, warn: next === STILL_HERE_AFTER_TIMEOUTS };
}

/** Any tap the player makes is proof they are there: the streak starts again. */
export function noteHeroTapped(): number {
  return 0;
}
