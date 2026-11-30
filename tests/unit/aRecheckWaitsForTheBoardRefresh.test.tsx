/**
 * A RECHECK WAITS FOR THE BOARD'S OWN REFRESH (2026-11-29)
 *
 * Every tab return, network return and account-channel rejoin announces
 * GAME_MANAGEMENT_ACCESS_CHANGED with `recheck`. Table Management answered
 * every one through refreshBoardNow(), which skips the board's rate limit and
 * its visibility gate: the five board reads went out at once on each tab
 * return, and even in a hidden tab when another tab relayed the recheck. A
 * recheck now asks the coalesced, visibility-gated refresh; a real access
 * change still refreshes at once.
 */
import { render, screen, waitFor } from '@testing-library/react';
import { act } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listCalls: 0,
  listResolvers: [] as Array<(value: unknown) => void>,
  accessArrival: null as null | ((payload: unknown) => void),
  accessDebounced: null as null | ((payload: unknown) => void),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'operator-1' } }),
}));
vi.mock('../../src/hooks/useUnionRouteId', () => ({
  useUnionRouteId: () => ({ unionId: undefined, unionRef: undefined }),
}));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: (event: string, handler: (payload: unknown) => void) => {
    if (event === 'GAME_MANAGEMENT_ACCESS_CHANGED') mocks.accessArrival = handler;
  },
  // No debounce here: the page's own decision is what is under test.
  useMasterBusSubscriptions: (events: string[], handler: (payload?: unknown) => void) => {
    if (events.length === 1 && events[0] === 'GAME_MANAGEMENT_ACCESS_CHANGED')
      mocks.accessDebounced = handler;
  },
}));
vi.mock('../../src/hooks/useGameManagementRealtime', () => ({
  useGameManagementRealtime: () => 'live',
  default: () => 'live',
}));
vi.mock('../../src/utils/clubIdResolver', () => ({ resolveClubUUID: async () => 'club-uuid-1' }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: () => {} }));
vi.mock('../../src/services/GameAccessService', () => ({
  fetchGameCreationAccess: async () => ({ allowed: true, unionId: null, reason: 'ok' }),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => {
        const chain: any = {
          eq: () => chain,
          maybeSingle: async () => ({
            data: { id: 'club-uuid-1', name: 'Deep Stack Society' },
            error: null,
          }),
        };
        return chain;
      },
    }),
  },
}));
vi.mock('../../src/services/UnionService', () => ({
  unionService: { isUnionAdmin: async () => false },
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ success: () => {}, error: () => {}, info: () => {} }),
}));
vi.mock('../../src/services/GameManagementService', () => ({
  gameManagementService: {
    list: () => {
      mocks.listCalls += 1;
      return new Promise((resolve) => mocks.listResolvers.push(resolve));
    },
    getGame: async () => null,
    getContracts: async () => [],
    getCommandReceipts: async () => [],
    getContractHistory: async () => [],
    getHealth: async () => ({
      latestEventSequence: 0,
      lastEventAt: null,
      eventsLastHour: 0,
      commandsLast24h: 0,
      rejectedLast24h: 0,
      integrityAlerts: 0,
      scheduledPending: 0,
      scheduledRejected24h: 0,
      eventRows: 0,
      retentionDays: 30,
    }),
  },
}));

import GameManagementPage from '../../src/pages/GameManagementPage';

const board = {
  items: [
    {
      id: 'table-1',
      kind: 'table',
      name: 'Friday Deep Stack',
      status: 'running',
      club_id: 'club-uuid-1',
      players: 6,
      max_players: 9,
      bucket: 0,
    },
  ],
  counts: { total: 1, live: 1, scheduled: 0, closed: 0 },
  nextCursor: null,
};

const visibility = (state: 'visible' | 'hidden') =>
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });

async function openBoard() {
  render(
    <MemoryRouter initialEntries={['/clubs/deep-stack-society-11192/table-management']}>
      <Routes>
        <Route
          path="/clubs/:clubId/table-management"
          element={<GameManagementPage scope="club" />}
        />
      </Routes>
    </MemoryRouter>
  );
  await waitFor(() => expect(mocks.listCalls).toBe(1));
  await act(async () => {
    mocks.listResolvers.shift()?.(board);
  });
  await screen.findByText('Friday Deep Stack');
}

const announce = async (payload: Record<string, unknown>) => {
  await act(async () => {
    mocks.accessArrival?.(payload);
    mocks.accessDebounced?.(payload);
  });
};

beforeEach(() => {
  mocks.listCalls = 0;
  mocks.listResolvers.length = 0;
  mocks.accessArrival = null;
  mocks.accessDebounced = null;
  visibility('visible');
});
afterEach(() => {
  visibility('visible');
  vi.useRealTimers();
});

describe('a recheck waits for the board refresh', () => {
  it('rechecks ride the rate limit: one quiet read, not one per announcement', async () => {
    await openBoard();
    for (let i = 0; i < 3; i++) await announce({ userId: 'operator-1', recheck: true });
    // At most the one coalesced refresh; every later recheck inside the
    // twenty-second floor waits for it.
    expect(mocks.listCalls).toBeLessThanOrEqual(2);
    await act(async () => {
      mocks.listResolvers.shift()?.(board);
    });
    for (let i = 0; i < 3; i++) await announce({ userId: 'operator-1', recheck: true });
    expect(mocks.listCalls).toBeLessThanOrEqual(2);
    expect(screen.getByText('Friday Deep Stack')).toBeInTheDocument();
  });

  it('a recheck relayed into a hidden tab sends nothing while it is hidden', async () => {
    await openBoard();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    visibility('hidden');
    await announce({ userId: 'operator-1', recheck: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.listCalls).toBe(1);
  });

  it('a real access change still reads the board at once', async () => {
    await openBoard();
    await announce({ userId: 'operator-1', clubId: 'club-uuid-1', scope: 'club' });
    expect(mocks.listCalls).toBe(2);
  });

  it('a real change followed by a recheck in the same burst is still a real change', async () => {
    await openBoard();
    await act(async () => {
      mocks.accessArrival?.({ userId: 'operator-1', clubId: 'club-uuid-1', scope: 'club' });
      mocks.accessArrival?.({ userId: 'operator-1', recheck: true });
      // The debounced handler only sees the last payload of the burst.
      mocks.accessDebounced?.({ userId: 'operator-1', recheck: true });
    });
    expect(mocks.listCalls).toBe(2);
  });
});
