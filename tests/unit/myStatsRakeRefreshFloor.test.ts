/**
 * MY STATS: DOWNLINE ACTIVITY RE-READS THE RAKE PANEL AT MOST ONCE A MINUTE
 * (2026-11-29)
 *
 * The rake panel on the viewer's own Stats page listens to record_changed on
 * member-record:<club>:<viewer>. The database sends it for every hand of the
 * viewer AND of every player below them in the agent chain, so an owner at
 * the top of a club with a horse fleet gets about one a second, and the panel
 * re-read every two seconds for as long as the page was open (the same storm
 * measured tonight on the player record and Player Statistics). A rake-only
 * input now waits for STATS_RAKE_REFRESH_FLOOR_MS since the last rake read;
 * the viewer's own results still re-read within the 2 s debounce.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STATS_INPUT_DEBOUNCE_MS,
  STATS_RAKE_REFRESH_FLOOR_MS,
  useStatsRefreshInputs,
} from '../../src/pages/stats/useStatsRefreshInputs';

const props = {
  loadScopeKey: 'kingfish:cash:30',
  targetUserId: 'kingfish',
  isOwnProfile: true,
  gameMode: 'cash' as const,
  selectedClubId: 'all' as never,
};

function mount() {
  const hook = renderHook(() => useStatsRefreshInputs(props));
  const load = vi.fn(async () => undefined);
  hook.result.current.loadRef.current = load;
  return { hook, load };
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('My Stats rake panel refresh floor', () => {
  it('a downline stream re-reads the rake panel once per floor, not every two seconds', () => {
    const { hook, load } = mount();
    const start = hook.result.current.rakeRevision;
    // One record_changed a second for two minutes, as an owner with a fleet gets.
    for (let second = 0; second < 120; second++) {
      act(() => {
        hook.result.current.scheduleRakeRefresh();
        vi.advanceTimersByTime(1_000);
      });
    }
    const reads = hook.result.current.rakeRevision - start;
    // First read after the debounce, then one per minute: three in 120 s.
    // The old two-second debounce re-read about sixty times.
    expect(reads).toBeLessThanOrEqual(Math.ceil(120_000 / STATS_RAKE_REFRESH_FLOOR_MS) + 1);
    expect(reads).toBeGreaterThanOrEqual(2);
    // Rake-only input never re-reads the personal stats.
    expect(load).not.toHaveBeenCalled();
  });

  it("the viewer's own hand still re-reads within the debounce during a long rake wait", () => {
    const { hook, load } = mount();
    act(() => {
      hook.result.current.scheduleRakeRefresh();
      vi.advanceTimersByTime(STATS_INPUT_DEBOUNCE_MS);
    });
    const afterFirst = hook.result.current.rakeRevision;
    // A downline signal now waits for the floor...
    act(() => {
      hook.result.current.scheduleRakeRefresh();
      vi.advanceTimersByTime(5_000);
    });
    expect(hook.result.current.rakeRevision).toBe(afterFirst);
    // ...but a hero hand brings the read forward to the debounce.
    act(() => {
      hook.result.current.scheduleRefresh();
      vi.advanceTimersByTime(STATS_INPUT_DEBOUNCE_MS);
    });
    expect(hook.result.current.rakeRevision).toBe(afterFirst + 1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a hidden page reads nothing and catches up once when it is seen again', () => {
    const { hook } = mount();
    const start = hook.result.current.rakeRevision;
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    act(() => {
      for (let i = 0; i < 30; i++) hook.result.current.scheduleRakeRefresh();
      vi.advanceTimersByTime(STATS_RAKE_REFRESH_FLOOR_MS * 2);
    });
    expect(hook.result.current.rakeRevision).toBe(start);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(STATS_INPUT_DEBOUNCE_MS);
    });
    expect(hook.result.current.rakeRevision).toBe(start + 1);
  });
});
