/**
 * The tail-cost meter reads a clock fine enough for a 3 ms decide (2026-12-07).
 *
 * On the hosted runners the thread CPU clock moves in about whole milliseconds; a staged
 * Omaha option measured 1.28-1.51 on the Mac read 2.05 there against a bar of 2. These pin
 * the choice of clock, not a number of milliseconds (theServerSuiteAssertsNoTightWallClockBound).
 */
import { describe, expect, it } from 'vitest';
import {
  FINE_CPU_CLOCK_MS,
  clockStepMs,
  measureOnce,
  readingOf,
  tailCostGaps,
  measureTailCost,
} from './tailCost.js';

/** A clock that is busy work: every read advances it by `tick` after `per` reads. */
function steppingClock(tick: number, per: number) {
  let reads = 0;
  let value = 0;
  return () => {
    reads += 1;
    if (reads % per === 0) value += tick;
    return value;
  };
}

describe('the clock a decide is timed on', () => {
  it('finds the step of a clock that moves in whole milliseconds', () => {
    let w = 0;
    const wall = () => (w += 0.01);
    expect(clockStepMs(steppingClock(1, 7), 25, wall)).toBe(1);
  });

  it('finds the step of a microsecond clock', () => {
    let w = 0;
    const wall = () => (w += 0.01);
    expect(clockStepMs(steppingClock(0.001, 3), 25, wall)).toBeLessThanOrEqual(FINE_CPU_CLOCK_MS);
  });

  it('a clock that never moves twice is coarse, never fine', () => {
    let w = 0;
    const wall = () => (w += 0.01);
    expect(clockStepMs(() => 0, 25, wall)).toBe(Infinity);
  });

  it('a fine CPU clock is read as before; a coarse one is replaced by the wall delta', () => {
    expect(readingOf(3.2, 9, 0.001)).toEqual({ ms: 3.2, descheduled: false });
    expect(readingOf(3, 3.37, 1)).toEqual({ ms: 3.37, descheduled: false });
  });

  it('on a coarse clock, wall time well above CPU time is a descheduled reading', () => {
    expect(readingOf(3, 9.5, 1).descheduled).toBe(true);
    expect(readingOf(3, 4.4, 1).descheduled).toBe(false);
    // An unmeasurable CPU clock still flags only a reading far above its CPU time.
    expect(readingOf(0, 12, Infinity).descheduled).toBe(true);
  });

  it('measures a real decide and a quotient of equal work stays near one', () => {
    const work = () => {
      let s = 0;
      for (let i = 0; i < 200_000; i++) s += Math.sqrt(i);
      return s;
    };
    const one = measureOnce(work);
    expect(one.ms).toBeGreaterThan(0);
    const nodes = Array.from({ length: 30 }, (_, i) => i);
    const r = tailCostGaps(measureTailCost(nodes, work, work, { warmup: 3, rounds: 3 }), {
      tail: 2,
      max: 3,
      alloc: 1.5,
      allocTail: 2,
    });
    expect(r.gaps).toEqual([]);
  });
});
