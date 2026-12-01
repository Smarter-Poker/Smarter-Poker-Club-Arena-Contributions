/** The roster's automatic re-read floor as its own unit (2026-12-01). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRosterRefreshFloor } from '../../src/lib/rosterRefreshFloor';

const FLOOR = 180_000;
let hidden = false;
let onDue = vi.fn();
const policy = { minIntervalMs: FLOOR };
const make = () =>
  createRosterRefreshFloor({ policy, settleMs: 1_200, onDue, isHidden: () => hidden });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-30T18:00:00Z'));
  hidden = false;
  onDue = vi.fn();
  policy.minIntervalMs = FLOOR;
});
afterEach(() => vi.useRealTimers());

describe('the roster refresh floor', () => {
  it('reads once, a full floor after the last read started', () => {
    const floor = make();
    floor.readStarted();
    floor.request();
    vi.advanceTimersByTime(FLOOR - 1);
    expect(onDue).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDue).toHaveBeenCalledTimes(1);
  });

  it('coalesces a burst of requests into one read', () => {
    const floor = make();
    floor.readStarted();
    for (let i = 0; i < 50; i++) floor.request();
    vi.advanceTimersByTime(FLOOR);
    expect(onDue).toHaveBeenCalledTimes(1);
  });

  it('settles a burst after the floor has passed', () => {
    const floor = make();
    floor.readStarted();
    vi.advanceTimersByTime(FLOOR * 2);
    floor.request();
    vi.advanceTimersByTime(1_199);
    expect(onDue).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onDue).toHaveBeenCalledTimes(1);
  });

  it('a read started while the timer waited restarts the floor', () => {
    const floor = make();
    floor.readStarted();
    vi.advanceTimersByTime(170_000);
    floor.request(); // due at 180 s
    vi.advanceTimersByTime(5_000);
    floor.readStarted(); // the operator's read at 175 s
    vi.advanceTimersByTime(20_000);
    expect(onDue).not.toHaveBeenCalled();
    vi.advanceTimersByTime(FLOOR - 20_000);
    expect(onDue).toHaveBeenCalledTimes(1);
  });

  it('a hidden tab reads nothing, whether asked or due while hidden', () => {
    const floor = make();
    floor.readStarted();
    hidden = true;
    floor.request();
    expect(floor.waiting()).toBe(false);
    hidden = false;
    floor.request();
    hidden = true;
    vi.advanceTimersByTime(FLOOR);
    expect(onDue).not.toHaveBeenCalled();
    expect(floor.waiting()).toBe(false);
  });

  it('cancel drops a waiting timer', () => {
    const floor = make();
    floor.request();
    floor.cancel();
    vi.advanceTimersByTime(FLOOR * 2);
    expect(onDue).not.toHaveBeenCalled();
  });

  it('reads the policy when it asks, not when it was made', () => {
    const floor = make();
    floor.readStarted();
    policy.minIntervalMs = 10_000;
    floor.request();
    vi.advanceTimersByTime(10_000);
    expect(onDue).toHaveBeenCalledTimes(1);
  });
});
