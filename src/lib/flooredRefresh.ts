import { useEffect, useRef, useState } from 'react';

/**
 * ONE AUTOMATIC RE-READ PER FLOOR, NEVER WHILE THE TAB IS HIDDEN
 *
 * Dan, 2026-10-25: "STOP AUTO REFRESHING THE PLAYER MANAGEMENT PAGE. ONCE
 * EVERY 180 SECONDS IS FINE, NOTHING SOONER." The player record and Player
 * Statistics are part of Player Management.
 *
 * Both pages hear `record_changed` for every hand of the member AND of every
 * player below them in the agent chain, and for every profile heartbeat. For
 * the owner at the top of a club that is the whole fleet. Measured on
 * production 2026-11-29 (KINGS CLUB, the owner's own record, nobody touching
 * the page, the tab hidden): the record reloaded itself 23 times in 20 seconds
 * and Player Statistics read 59 times in 20 seconds.
 *
 * Every AUTOMATIC trigger (a live signal, a channel rejoin, focus, a tab
 * return, the network coming back, an access recheck) calls `request()`. The
 * read then runs once: no sooner than `minIntervalMs` after the last read
 * STARTED (explicit or automatic), never while the document is hidden (it
 * waits for the next visible moment), and any number of requests in between
 * collapse into that one read. An explicit action (a range, a filter, Retry)
 * reads at once and calls `markRead()`, which satisfies whatever was pending,
 * because its answer is newer than every signal that came before it.
 *
 * Pinned by tests/player-record-automatic-refreshes-wait-for-the-floor.law.test.tsx.
 */
export const playerRecordRefreshPolicy = {
  minIntervalMs: 180_000,
  /** A burst after the floor has passed still settles into one read. */
  settleMs: 1_000,
};

export interface FlooredRefresh {
  /** An automatic trigger. Runs the read once, on the floor, while visible. */
  request(): void;
  /** Any read just started. Pending requests are satisfied; the floor restarts. */
  markRead(): void;
  /** Drop the pending read and its timer (unmount or scope change). */
  cancel(): void;
}

function documentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export function createFlooredRefresh(
  run: () => void,
  policy: { minIntervalMs: number; settleMs: number } = playerRecordRefreshPolicy
): FlooredRefresh {
  let lastReadAt = Number.NEGATIVE_INFINITY;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let waitingForView = false;

  const stopWaiting = () => {
    if (!waitingForView) return;
    waitingForView = false;
    document.removeEventListener('visibilitychange', onVisible);
  };
  const clearTimer = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };
  const schedule = (delay: number) => {
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      fire();
    }, delay);
  };
  function onVisible() {
    if (documentHidden()) return;
    stopWaiting();
    fire();
  }
  function fire() {
    if (!pending) return;
    if (documentHidden()) {
      // A hidden tab reads nothing. The first visible moment takes the read.
      if (!waitingForView) {
        waitingForView = true;
        document.addEventListener('visibilitychange', onVisible);
      }
      return;
    }
    const wait = lastReadAt + policy.minIntervalMs - Date.now();
    if (wait > 0) {
      schedule(wait);
      return;
    }
    pending = false;
    lastReadAt = Date.now();
    run();
  }

  return {
    request() {
      pending = true;
      if (timer !== null || waitingForView) return;
      schedule(Math.max(policy.settleMs, lastReadAt + policy.minIntervalMs - Date.now()));
    },
    markRead() {
      lastReadAt = Date.now();
      pending = false;
      clearTimer();
      stopWaiting();
    },
    cancel() {
      pending = false;
      clearTimer();
      stopWaiting();
    },
  };
}

/** The floored refresh for one mounted page. `run` may change on every render. */
export function useFlooredRefresh(run: () => void): FlooredRefresh {
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });
  const [floor] = useState(() => createFlooredRefresh(() => runRef.current()));
  useEffect(() => () => floor.cancel(), [floor]);
  return floor;
}
