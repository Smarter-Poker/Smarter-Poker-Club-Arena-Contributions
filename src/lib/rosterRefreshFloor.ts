/**
 * THE ROSTER'S AUTOMATIC RE-READ FLOOR, ON ITS OWN (2026-12-01)
 *
 * Dan, 2026-10-25: "STOP AUTO REFRESHING THE PLAYER MANAGEMENT PAGE. ONCE
 * EVERY 180 SECONDS IS FINE, NOTHING SOONER." Every automatic re-read of the
 * Players roster (live signals, channel rejoins, focus, tab return, network
 * return) asks here. This was a timer woven through ClubMembersPage; its two
 * defects of 2026-12-01 (a delay worked out once and never re-checked, so a
 * read the operator started was followed by a second full read seconds later)
 * lived in that weave. As its own unit it is tested directly:
 * tests/unit/rosterRefreshFloor.test.ts.
 *
 * The rules, unchanged from the page:
 * - Requests coalesce onto one timer; a request while one waits does nothing.
 * - The timer waits `max(settleMs, floor since the last read STARTED)`.
 * - A hidden tab reads nothing: a request while hidden, or a timer that comes
 *   due while hidden, is dropped. The page's own tab-return listener asks
 *   again, and by then the floor has passed.
 * - When the timer fires it checks the floor again: a read started while it
 *   waited (a filter, a committed search, Retry) restarted the floor, and the
 *   timer waits out the rest of it.
 * - `onDue` decides what the due read is (the page defers it to a read
 *   already under way); this controller only decides WHEN.
 */
export interface RosterRefreshFloor {
  /** An automatic re-read is owed. Coalesced; floored; dropped while hidden. */
  request(): void;
  /** Any roster read just started: the floor restarts from now. */
  readStarted(): void;
  /** Drop a waiting timer (scope change, network loss, unmount). */
  cancel(): void;
  /** True while a timer waits. */
  waiting(): boolean;
}

export interface RosterRefreshFloorOptions {
  /** Read at call time: tests and callers may change it. */
  policy: { minIntervalMs: number };
  /** A burst of signals settles into one read at least this long after the first. */
  settleMs: number;
  onDue: () => void;
  isHidden?: () => boolean;
  now?: () => number;
}

const documentHidden = () =>
  typeof document !== 'undefined' && document.visibilityState === 'hidden';

export function createRosterRefreshFloor({
  policy,
  settleMs,
  onDue,
  isHidden = documentHidden,
  now = Date.now,
}: RosterRefreshFloorOptions): RosterRefreshFloor {
  let lastReadStartedAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const untilFloor = () => policy.minIntervalMs - (now() - lastReadStartedAt);
  const fire = () => {
    timer = null;
    // A forgotten background tab in a busy club used to re-read the whole
    // window every 180 seconds for ever. The tab return re-asks.
    if (isHidden()) return;
    const remaining = untilFloor();
    if (remaining > 0) {
      timer = setTimeout(fire, remaining);
      return;
    }
    onDue();
  };
  return {
    request() {
      if (timer !== null || isHidden()) return;
      timer = setTimeout(fire, Math.max(settleMs, untilFloor()));
    },
    readStarted() {
      lastReadStartedAt = now();
    },
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
    waiting() {
      return timer !== null;
    },
  };
}
