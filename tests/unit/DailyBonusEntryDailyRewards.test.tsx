/**
 * DailyBonusEntry on Daily Rewards v2 (`daily_v1`): a day the server says is
 * already claimed or shown is remembered locally, so the hub home and the
 * shell remounting this component on the same Chicago day ask nothing more,
 * and a successful answer resets the failure ladder like the legacy path.
 */
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  getStatus: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'u1' } }) }));
vi.mock('react-router-dom', () => ({ useLocation: () => ({ pathname: '/' }) }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: mocks.reportError }));
vi.mock('../../src/services/DailyBonusService', () => ({
  dailyBonusService: { getStatus: mocks.getStatus },
}));
vi.mock('../../src/components/daily-bonus/DailyBonusSheet', () => ({
  default: () => <div role="dialog" aria-label="legacy sheet" />,
}));
vi.mock('../../src/components/member-rewards/RewardGateway', () => ({
  default: () => <div role="dialog" aria-label="daily rewards" />,
}));
vi.mock('../../src/components/member-rewards/memberRewards', () => ({
  rewardsRpc: (...args: unknown[]) => mocks.rpc(...args),
}));

import DailyBonusEntry from '../../src/components/daily-bonus/DailyBonusEntry';
import {
  RETRY_DELAY_MS,
  quietUntil,
  wasSeenToday,
} from '../../src/components/daily-bonus/entryState';

const NOW = Date.parse('2026-09-08T20:00:00Z'); // 15:00 Chicago
const RESET = '2026-09-09T05:00:00.000Z';
const pilot = (over: Record<string, unknown> = {}) => ({
  program: 'daily_v1',
  lane: 'arena',
  date: '2026-09-08',
  resetAt: RESET,
  day: 3,
  chapter: 1,
  slot: 3,
  eligible: true,
  claimed: false,
  shownToday: false,
  receipt: null,
  choices: [],
  owned: [],
  history: [],
  recognition: [],
  ...over,
});

describe('DailyBonusEntry - Daily Rewards v2', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    mocks.rpc.mockReset();
    mocks.getStatus.mockReset();
    mocks.reportError.mockReset();
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const flush = async () => {
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
  };

  it('leaves an unclaimed member reward for the Bonuses page across entry and remount', async () => {
    mocks.rpc.mockResolvedValue(pilot({ canShow: true }));
    const first = render(<DailyBonusEntry />);
    await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
    first.unmount();

    render(<DailyBonusEntry />);
    await flush();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.rpc.mock.calls).toEqual([['u1', 'arena']]);
    expect(wasSeenToday('u1', '2026-09-08')).toBe(false);
    expect(mocks.getStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['claimed', { claimed: true }],
    ['shown elsewhere', { shownToday: true }],
  ])(
    'a day already %s is remembered locally and a same-day remount makes zero RPCs',
    async (_label, over) => {
      mocks.rpc.mockResolvedValue(pilot(over));
      const first = render(<DailyBonusEntry />);
      await flush();
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(wasSeenToday('u1', '2026-09-08')).toBe(true);
      expect(quietUntil('u1')).toBe(Date.parse(RESET));
      first.unmount();

      render(<DailyBonusEntry />);
      await flush();
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
      expect(mocks.getStatus).not.toHaveBeenCalled();
    }
  );

  it('an ineligible day is not marked quiet, so it is asked again', async () => {
    mocks.rpc.mockResolvedValue(pilot({ eligible: false }));
    render(<DailyBonusEntry />);
    await flush();
    expect(quietUntil('u1')).toBeNull();
    expect(wasSeenToday('u1', '2026-09-08')).toBe(false);
  });

  it('a successful daily_v1 answer resets the retry ladder', async () => {
    // Two failures spend two retries; a success must give the next failure
    // the full ladder again instead of inheriting the spent count.
    mocks.rpc
      .mockRejectedValueOnce(new Error('503'))
      .mockRejectedValueOnce(new Error('503'))
      .mockResolvedValueOnce(pilot({ eligible: false }));
    render(<DailyBonusEntry />);
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 2);
    });
    await flush();
    expect(mocks.rpc).toHaveBeenCalledTimes(3);

    // Past midnight the day's answer expires; three fresh failures must each
    // be retried (MAX_RETRIES = 3), which only happens if the ladder reset.
    mocks.rpc.mockReset();
    mocks.rpc.mockRejectedValue(new Error('503'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Date.parse(RESET) - Date.now() + 1500);
    });
    await flush();
    const afterRollover = mocks.rpc.mock.calls.length;
    expect(afterRollover).toBeGreaterThanOrEqual(1);
    for (let n = 1; n <= 3; n += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * n);
      });
      await flush();
    }
    expect(mocks.rpc.mock.calls.length).toBe(afterRollover + 3);
  });
});
