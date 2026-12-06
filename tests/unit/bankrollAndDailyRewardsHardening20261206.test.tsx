/**
 * Behavioral regression tests for signupBonusAsk ownership/coalescing,
 * useRewardAppearance multi-table RPC deduplication, DailyBonusEntry
 * turn.onScreen shown-gate, and AddChipsRequest cold-wallet upline lookup.
 */
import React from 'react';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  rewardsRpc: vi.fn(),
  promptTurn: { clear: true, onScreen: true },
  pathname: '/',
  reportError: vi.fn(),
  busListeners: new Set<(evt: { payload?: Record<string, unknown> }) => void>(),
  emitted: [] as Array<{ type: string; payload: unknown }>,
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribeDebounced: (
      _type: string,
      handler: (evt: { payload?: Record<string, unknown> }) => void,
      debounceMs = 500
    ) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const wrapped = (evt: { payload?: Record<string, unknown> }) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => handler(evt), debounceMs);
      };
      mocks.busListeners.add(wrapped);
      return () => {
        if (timer) clearTimeout(timer);
        mocks.busListeners.delete(wrapped);
      };
    },
    emit: (type: string, payload: Record<string, unknown>) => {
      mocks.emitted.push({ type, payload });
      if (type === 'BALANCE_UPDATED') {
        for (const fn of [...mocks.busListeners]) fn({ payload });
      }
    },
  },
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: (...args: unknown[]) => mocks.getSession(...args),
    },
    rpc: (...args: unknown[]) => mocks.rpc(...args),
    from: (...args: unknown[]) => mocks.from(...args),
  },
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'member-1' } }),
}));
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useLocation: () => ({ pathname: mocks.pathname, search: '' }),
  };
});
vi.mock('../../src/lib/promptLane', () => ({
  usePromptTurn: () => mocks.promptTurn,
}));
vi.mock('../../src/utils/errorReporter', () => ({
  reportError: (...args: unknown[]) => mocks.reportError(...args),
}));
vi.mock('../../src/services/DailyBonusService', () => ({
  dailyBonusService: { getStatus: vi.fn() },
}));
vi.mock('../../src/components/daily-bonus/DailyBonusSheet', () => ({
  default: () => <div role="dialog" aria-label="legacy bonus" />,
}));
vi.mock('../../src/components/member-rewards/RewardGateway', () => ({
  default: () => <div role="dialog" aria-label="daily rewards gateway" />,
}));
vi.mock('../../src/components/member-rewards/memberRewards', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/components/member-rewards/memberRewards')>();
  return {
    ...actual,
    rewardsRpc: (...args: unknown[]) => mocks.rewardsRpc(...args),
  };
});

import { askSignupBonusOnce, resetSignupBonusAskOnSignOut } from '../../src/lib/signupBonusAsk';
import { masterBus } from '../../src/core/MasterBus';
import {
  __resetRewardAppearanceCacheForTests,
  useRewardAppearance,
} from '../../src/components/member-rewards/useRewardAppearance';
import DailyBonusEntry from '../../src/components/daily-bonus/DailyBonusEntry';
import { readAnyUplineAgentTarget } from '../../src/services/AddChipsRequest';

beforeEach(() => {
  mocks.getSession.mockReset();
  mocks.rpc.mockReset();
  mocks.from.mockReset();
  mocks.rewardsRpc.mockReset();
  mocks.reportError.mockReset();
  mocks.promptTurn = { clear: true, onScreen: true };
  mocks.pathname = '/';
  mocks.busListeners.clear();
  mocks.emitted.length = 0;
  resetSignupBonusAskOnSignOut();
  __resetRewardAppearanceCacheForTests();
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  resetSignupBonusAskOnSignOut();
  __resetRewardAppearanceCacheForTests();
  vi.useRealTimers();
});

describe('signupBonusAsk ownership, E2E skip, and trailing balance resync', () => {
  it('skips synthetic @example.invalid E2E accounts without calling fn_bankroll_challenge_my_status', async () => {
    mocks.getSession.mockResolvedValue({
      data: {
        session: {
          user: {
            id: 'e2e-user',
            email: 'ca-customization-cert-postdeploy-123@example.invalid',
            created_at: '2026-12-05T12:00:00Z',
          },
        },
      },
      error: null,
    });
    await askSignupBonusOnce();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('re-asks after sign-out + sign-in as a second user and drains trailing BALANCE_UPDATED', async () => {
    vi.useFakeTimers();
    mocks.getSession.mockResolvedValue({
      data: {
        session: {
          user: {
            id: 'user-a',
            email: 'player-a@smarter.poker',
            created_at: '2026-12-05T12:00:00Z',
          },
        },
      },
      error: null,
    });
    let resolveFirstRpc!: (v: unknown) => void;
    mocks.rpc
      .mockResolvedValueOnce({
        data: { enrolled: true, status: 'active', bonus_paid: false },
        error: null,
      })
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveFirstRpc = res;
          })
      )
      .mockResolvedValueOnce({
        data: { enrolled: true, status: 'completed', bonus_paid: true },
        error: null,
      });

    await askSignupBonusOnce();
    expect(mocks.rpc).toHaveBeenCalledTimes(1);

    // Emit first BALANCE_UPDATED -> starts inFlight RPC #2
    masterBus.emit('BALANCE_UPDATED', { source: 'cash_settlement_1' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(mocks.rpc).toHaveBeenCalledTimes(2);

    // Emit second BALANCE_UPDATED (distinct payload past dedup) while RPC #2 is still inFlight -> must queue trailing resync (#3)!
    masterBus.emit('BALANCE_UPDATED', { source: 'cash_settlement_2' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    resolveFirstRpc({
      data: { enrolled: true, status: 'active', bonus_paid: false },
      error: null,
    });
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(mocks.rpc).toHaveBeenCalledTimes(3);

    // Sign out and sign in as user-b:
    resetSignupBonusAskOnSignOut();
    mocks.getSession.mockResolvedValue({
      data: {
        session: {
          user: {
            id: 'user-b',
            email: 'player-b@smarter.poker',
            created_at: '2026-12-05T15:00:00Z',
          },
        },
      },
      error: null,
    });
    mocks.rpc.mockResolvedValueOnce({
      data: { enrolled: false },
      error: null,
    });
    await askSignupBonusOnce();
    expect(mocks.rpc).toHaveBeenCalledTimes(4);
  });
});

describe('useRewardAppearance multi-table coalescing & DailyBonusEntry onScreen gate', () => {
  it('coalesces 4 simultaneous table mounts for the same member into 1 rewardsRpc call and refreshes on event', async () => {
    mocks.rewardsRpc.mockResolvedValue({
      program: 'daily_v1',
      lane: 'arena',
      day: 1,
      chapter: 1,
      slot: 1,
      date: '2026-12-05',
      resetAt: '2026-12-06T06:00:00Z',
      eligible: true,
      claimed: true,
      shownToday: true,
      choices: [],
      equipped: [{ item: 'arena-cobalt', catalogSlot: 'deck', expiresAt: null }],
    });

    const h1 = renderHook(() => useRewardAppearance('member-1'));
    const h2 = renderHook(() => useRewardAppearance('member-1'));
    const h3 = renderHook(() => useRewardAppearance('member-1'));
    const h4 = renderHook(() => useRewardAppearance('member-1'));

    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(mocks.rewardsRpc).toHaveBeenCalledTimes(1);
    expect(h1.result.current.deck).toBe('classic_blue');
    expect(h4.result.current.deck).toBe('classic_blue');

    await act(async () => {
      window.dispatchEvent(new Event('daily-reward-appearance'));
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    // Force refresh triggered once per mounted listener after cache clear (or coalesced):
    expect(mocks.rewardsRpc.mock.calls.length).toBeGreaterThan(1);
    h1.unmount();
    h2.unmount();
    h3.unmount();
    h4.unmount();
  });

  it('DailyBonusEntry stays quiet for daily_v1 members and never burns shown_today', async () => {
    mocks.promptTurn = { clear: true, onScreen: true };
    mocks.rewardsRpc.mockImplementation(async (_u: string, _lane: string, action?: string) => ({
      program: 'daily_v1',
      lane: 'arena',
      date: '2026-12-05',
      resetAt: '2026-12-06T06:00:00Z',
      day: 2,
      chapter: 1,
      slot: 2,
      eligible: true,
      claimed: false,
      shownToday: action === 'shown',
      canShow: true,
      choices: [],
    }));

    render(<DailyBonusEntry />);
    await act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.rewardsRpc.mock.calls.some((c) => c[2] === 'shown')).toBe(false);
  });
});

describe('readAnyUplineAgentTarget cold-wallet lookup', () => {
  it('returns the unique upline agent across active memberships, or unique club cashier when agentless', async () => {
    mocks.from.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          in: () => ({
            order: () => ({
              limit: async () => ({
                data: [
                  { club_id: 'club-1', agent_id: 'agent-77' },
                  { club_id: 'club-2', agent_id: 'agent-77' },
                ],
                error: null,
              }),
            }),
          }),
        }),
      }),
    });
    await expect(readAnyUplineAgentTarget('player-1')).resolves.toEqual({
      agentId: 'agent-77',
      clubId: null,
    });

    mocks.from.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          in: () => ({
            order: () => ({
              limit: async () => ({
                data: [{ club_id: 'club-only', agent_id: null }],
                error: null,
              }),
            }),
          }),
        }),
      }),
    });
    await expect(readAnyUplineAgentTarget('player-1')).resolves.toEqual({
      agentId: null,
      clubId: 'club-only',
    });
  });
});
