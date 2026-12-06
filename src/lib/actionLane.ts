/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  THE ACTION LANE: a decision the player owns outranks a read they do not
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Coachtim68, older Android phone on a weak link, 2026-12-06. During one
 * satellite his phone logged, while he sat at the table: the account profile
 * read timed out, the seated appearance read timed out, the user table
 * settings read timed out, the tournament row read was interrupted, and the
 * action he tapped on his own turn reached the engine 7.5 seconds after his
 * clock had expired. Every one of those requests was going out over the same
 * thin connection at the same moment, and only one of them was spending a
 * clock he could lose to.
 *
 * WHAT THIS DOES. While any open table has the viewer's own decision up, a
 * background read that is not needed to make that decision waits until the
 * decision is gone (acted, timed out, or the table closed), bounded so a
 * stuck flag can never starve the read for good. The action itself never
 * passes through here: `/action` and `/preaction` go out at once.
 *
 * WHAT IT IS NOT. It does not cancel anything already in flight, it never
 * drops a read, and it never delays an action, a heartbeat or a snapshot.
 * A read that waits here is the same read a moment later.
 */

/** Tables whose viewer currently owns the decision. Keyed so two tables cannot clear each other. */
const ownTurns = new Set<string>();
let waiters: Array<() => void> = [];

/**
 * The longest a background read is held. Longer than a standard 15 second
 * decision plus a time bank's lead-in, so a read is never re-ordered past
 * more than one decision; short enough that a flag a table forgot to clear
 * costs one read twenty seconds, not the session.
 */
export const ACTION_LANE_MAX_HOLD_MS = 20_000;

/** Called by a table whenever whether the viewer owns its decision changes. */
export function setOwnTurnActive(tableKey: string, active: boolean): void {
  if (!tableKey) return;
  if (active) ownTurns.add(tableKey);
  else ownTurns.delete(tableKey);
  if (ownTurns.size === 0 && waiters.length > 0) {
    const ready = waiters;
    waiters = [];
    for (const resolve of ready) resolve();
  }
}

/** True while some open table has the viewer's own decision up. */
export function ownTurnActive(): boolean {
  return ownTurns.size > 0;
}

/**
 * Resolves at once when no decision is up; otherwise when the last one ends
 * or after `maxHoldMs`, whichever is first. Never rejects.
 */
export function whenActionLaneClear(maxHoldMs: number = ACTION_LANE_MAX_HOLD_MS): Promise<void> {
  if (ownTurns.size === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      waiters = waiters.filter((w) => w !== finish);
      resolve();
    };
    const timer = setTimeout(finish, Math.max(0, maxHoldMs));
    waiters.push(finish);
  });
}

/** Test-only reset. */
export function __resetActionLaneForTests(): void {
  ownTurns.clear();
  const ready = waiters;
  waiters = [];
  for (const resolve of ready) resolve();
}
