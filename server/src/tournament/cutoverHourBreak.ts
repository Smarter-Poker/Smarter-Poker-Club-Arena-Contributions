/**
 * ONE PAUSE IN A CUTOVER HOUR, NOT TWO (2026-12-06).
 *
 * The tournament break is called at :55 UTC and lasts five minutes. Since the
 * owner order of 2026-11-21 the engine also takes a scheduled five-minute
 * maintenance break at the top of every third Chicago hour (01, 04, 07, 10,
 * 13, 16, 19 and 22), with its own last-hand call two minutes earlier.
 *
 * MaintenanceBreak.tournamentBreakEndsAt() already makes a :55 break that
 * overlaps the coming maintenance break end WITH it, so in those hours the
 * tournament break ran from :55 to :05: about ten minutes. Measured on
 * 2026-12-06: every running MTT dealt its last hand by 12:58 Chicago and
 * dealt again at 13:05:01. Players sat through the five-minute tournament
 * break and then the five-minute engine window, back to back, eight times a
 * day.
 *
 * So in an hour whose maintenance break starts within one tournament break
 * of :55, the tournament's last hand is called with the maintenance last
 * hand instead of at :55, and its break is the maintenance window. Every
 * other hour keeps :55. Everything after the call is unchanged: each
 * tournament's own break still starts only when its own last hand finishes
 * (Dan 2026-10-25), and it still ends with the maintenance break.
 *
 * Pure, so the rule is pinned without timers.
 *
 * @param nowMs                   the instant the :55 timer fired
 * @param msUntilMaintenanceLastHand  MaintenanceBreak.msUntilNextLastHand():
 *                                Infinity when no maintenance break is armed
 * @param breakDurationMs         the tournament break's length
 * @returns the instant to call the tournament's last hand
 */
export function synchronizedBreakCallAt(
  nowMs: number,
  msUntilMaintenanceLastHand: number,
  breakDurationMs: number
): number {
  if (!Number.isFinite(msUntilMaintenanceLastHand)) return nowMs;
  if (msUntilMaintenanceLastHand <= 0) return nowMs;
  // Only a maintenance break that would land inside this tournament break.
  // One further away is another hour's business.
  if (msUntilMaintenanceLastHand > breakDurationMs) return nowMs;
  return nowMs + msUntilMaintenanceLastHand;
}
