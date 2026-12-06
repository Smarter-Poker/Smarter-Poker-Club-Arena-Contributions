/**
 * Regression hardening tests for Tournament Lobby, XMTT Lobby & Registration Approvals (Wave L):
 * 4. TournamentPage: ref+state busy locks on Unregister/Start/Join, Register disables on
 *    isRegistering, Unregister refreshes selected tournament, Join guards openTableAsObserver
 *    with ownsSelection.
 * 5. XMTTPage: handleUnregister ref+state lock + disables plate on unregistering/isRegisteringMtt,
 *    errorTimerRef cleared on unmount and before loadDetail sets actionError.
 * 6. RegistrationApprovalsPanel: busyRef, mountedRef, and activeTournamentIdRef guards across
 *    approve, revoke, and refreshApprovals.
 */
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const harness = vi.hoisted(() => ({
  isRegistering: false,
  owner: true,
  isRegistered: false,
  tournaments: [] as Array<Record<string, unknown>>,
  xmttRows: [] as Array<Record<string, unknown>>,
  getTournament: vi.fn(),
  unregisterPlayer: vi.fn(),
  startTournament: vi.fn(),
  leaveTournamentWaitlist: vi.fn(),
  register: vi.fn(),
  openTableAsObserver: vi.fn(),
  xmttRefresh: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  supabaseFrom: vi.fn(),
  getClubMembers: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (...args: unknown[]) => harness.supabaseFrom(...args),
  },
}));

vi.mock('../../src/services/TournamentService', () => ({
  tournamentService: {
    getTournaments: vi.fn(async () => harness.tournaments),
    getTournament: (...args: unknown[]) => harness.getTournament(...args),
    getCurrentLevelState: vi.fn(() => ({
      levelIndex: 1,
      timeRemainingSeconds: 300,
      currentLevel: { isBreak: false },
    })),
    canRebuy: vi.fn(async () => ({ allowed: false })),
    canAddOn: vi.fn(async () => ({ allowed: false })),
    quoteFromTournament: vi.fn(() => ({ totalCost: 110 })),
    startTournament: (...args: unknown[]) => harness.startTournament(...args),
    processRebuy: vi.fn(),
    processAddOn: vi.fn(),
    unregisterPlayer: (...args: unknown[]) => harness.unregisterPlayer(...args),
    leaveTournamentWaitlist: (...args: unknown[]) => harness.leaveTournamentWaitlist(...args),
  },
  tournamentUnregisterSuccessText: () => 'Unregistered',
}));

vi.mock('../../src/services/MembershipService', () => ({
  MembershipService: {
    getClubMembers: (...args: unknown[]) => harness.getClubMembers(...args),
  },
}));

vi.mock('../../src/hooks', () => ({
  useClubRole: () => ({ isAdmin: true }),
}));

vi.mock('../../src/lib/authUtils', () => ({
  readLocalSession: () => ({ userId: 'admin-1' }),
}));

vi.mock('../../src/hooks/useTournamentRegistration', () => ({
  useTournamentRegistration: () => ({
    register: harness.register,
    isRegistering: harness.isRegistering,
  }),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'user-1', username: 'Hero' }, loading: false }),
}));

vi.mock('../../src/hooks/usePlayerPreference', () => ({
  usePlayerPreference: <T,>(_key: string, initial: T) => useState<T>(initial),
}));

vi.mock('../../src/hooks/useXmttLobby', () => ({
  useXmttLobby: () => ({
    clubId: 'club-1',
    rows: harness.xmttRows,
    total: harness.xmttRows.length,
    counts: { registering: harness.xmttRows.length, running: 0, completed: 0 },
    hasMore: false,
    pending: false,
    loading: false,
    error: null,
    refresh: harness.xmttRefresh,
    loadMore: vi.fn(),
  }),
}));

vi.mock('../../src/services/xmttLobbyReads', () => ({
  readXmttWaitlistPositions: vi.fn(async () => ({})),
}));

vi.mock('../../src/core/MasterBus', () => {
  const channel = { state: 'joined', on: () => channel, subscribe: () => channel };
  return {
    masterBus: {
      emit: vi.fn(),
      subscribe: () => () => {},
      subscribeDebounced: () => () => {},
      getOrCreateChannel: () => channel,
      removeRegisteredChannel: vi.fn(),
      registerChannelFactory: vi.fn(),
      removeChannelFactory: vi.fn(),
    },
  };
});

vi.mock('../../src/services/TableService', () => ({ tableService: {} }));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({
    error: harness.toastError,
    info: vi.fn(),
    success: harness.toastSuccess,
    warning: vi.fn(),
  }),
}));
vi.mock('../../src/utils/clubIdResolver', () => ({ resolveClubUUID: async (id: string) => id }));
vi.mock('../../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => {} }));
vi.mock('../../src/components/tournament/TournamentClock', () => ({
  TournamentClock: () => <div>Clock</div>,
}));
vi.mock('../../src/components/tournament/details/RankingTab', () => ({
  default: () => <div>Ranking</div>,
}));
vi.mock('../../src/hooks/useTournamentEntries', () => ({
  useTournamentEntries: () => ({
    entries: [],
    entryCount: 10,
    loading: false,
    loadFailed: false,
    refresh: vi.fn(),
  }),
}));
vi.mock('../../src/hooks/useMysteryBounty', () => ({
  useMysteryBounty: () => ({
    inventory: null,
    awards: [],
    awardsTotal: 0,
    leaderboard: [],
    isLoading: false,
    isUnavailable: false,
    pendingReveals: 0,
    refresh: vi.fn(),
  }),
}));
vi.mock('../../src/hooks/useMysteryBountyPoolSoFar', () => ({
  useMysteryBountyPoolSoFar: () => null,
}));
vi.mock('../../src/components/tournament/MysteryBountyChest', () => ({ default: () => null }));
vi.mock('../../src/services/tournamentEventBridge', () => ({ relayTournamentEvent: vi.fn() }));
vi.mock('../../src/hooks/useSenderInviteCode', () => ({
  useTournamentSenderInviteCode: () => 'INV2345',
}));
vi.mock('../../src/components/club/CreateTournamentModal', () => ({ default: () => null }));
vi.mock('../../src/utils/observeTable', () => ({
  openTableAsObserver: (...args: unknown[]) => harness.openTableAsObserver(...args),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import TournamentPage from '../../src/pages/TournamentPage';
import XMTTPage from '../../src/pages/XMTTPage';
import RegistrationApprovalsPanel from '../../src/components/tournament/RegistrationApprovalsPanel';

const CHIP_CLUB = { id: 'club-1', asset: 'chips', is_platform: false, union_id: null };

const REG_TOURNAMENT = {
  id: 't-reg',
  club_id: 'club-1',
  format_contract: 'mtt-v1',
  name: 'Kings Nightly MTT',
  status: 'REGISTERING',
  game_type: 'NLH',
  buy_in_amount: 100,
  buy_in_fee: 10,
  starting_chips: 10000,
  current_players: 12,
  max_players: 90,
  prize_pool: 1200,
  start_time: '2030-01-01T20:00:00.000Z',
  blind_structure: [],
  payout_structure: [],
  arena: CHIP_CLUB,
};

const RUN_TOURNAMENT = {
  ...REG_TOURNAMENT,
  id: 't-run',
  name: 'Running Event',
  status: 'RUNNING',
};

function defaultSupabaseFrom(relation: string) {
  let projection = '';
  const chain: Record<string, any> = {};
  for (const m of ['select', 'eq', 'in', 'order', 'limit', 'not', 'is', 'abortSignal', 'gt']) {
    chain[m] = (...args: unknown[]) => {
      if (m === 'select') projection = String(args[0] ?? '');
      return chain;
    };
  }
  chain.maybeSingle = () => {
    if (relation === 'club_members' && projection === 'role') {
      return Promise.resolve({ data: harness.owner ? { role: 'owner' } : null, error: null });
    }
    if (relation === 'tournament_players' && projection === 'id') {
      return Promise.resolve({
        data: harness.isRegistered ? { id: 'entry-1' } : null,
        error: null,
      });
    }
    return Promise.resolve({ data: null, error: null });
  };
  chain.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve);
  return chain;
}

beforeEach(() => {
  vi.clearAllMocks();
  harness.isRegistering = false;
  harness.owner = true;
  harness.isRegistered = false;
  harness.tournaments = [REG_TOURNAMENT, RUN_TOURNAMENT];
  harness.xmttRows = [
    {
      format_contract: 'mtt-v1',
      id: 'xmtt-1',
      name: 'Sunday Major XMTT',
      status: 'registering',
      type: 'XMTT',
      buy_in: 100,
      buy_in_fee: 10,
      max_players: 500,
      registered_count: 124,
      start_time: '2030-01-01T18:00:00.000Z',
      created_at: '2026-11-28T10:00:00.000Z',
      prize_pool: 12400,
    },
  ];
  harness.getTournament.mockResolvedValue({
    ...REG_TOURNAMENT,
    current_players: 11,
    prize_pool: 1100,
  });
  harness.unregisterPlayer.mockResolvedValue({ success: true });
  harness.startTournament.mockResolvedValue({ success: true });
  harness.supabaseFrom.mockImplementation(defaultSupabaseFrom);
  harness.getClubMembers.mockResolvedValue([
    { userId: 'u-1', displayName: 'Player One' },
    { userId: 'u-2', displayName: 'Player Two' },
  ]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Bug 4: TournamentPage busy locks, unregister refresh, and ownsSelection join guard', () => {
  it('disables Register plate when isRegistering is true', async () => {
    harness.isRegistering = true;
    harness.isRegistered = false;

    render(
      <MemoryRouter initialEntries={['/clubs/club-1/tournaments/t-reg']}>
        <Routes>
          <Route path="/clubs/:clubId/tournaments/:tournamentId" element={<TournamentPage />} />
        </Routes>
      </MemoryRouter>
    );

    const regBtn = await screen.findByRole('button', { name: /Register \(110\)/i });
    await waitFor(() => expect(regBtn).toBeDisabled());
  });

  it('locks Unregister against double-submit and refreshes selected tournament on success', async () => {
    harness.isRegistered = true;
    const unreg = deferred<{ success: boolean }>();
    harness.unregisterPlayer.mockReturnValue(unreg.promise);

    render(
      <MemoryRouter initialEntries={['/clubs/club-1/tournaments/t-reg']}>
        <Routes>
          <Route path="/clubs/:clubId/tournaments/:tournamentId" element={<TournamentPage />} />
        </Routes>
      </MemoryRouter>
    );

    const unregBtn = await screen.findByRole('button', { name: 'Unregister' });
    fireEvent.click(unregBtn);
    await waitFor(() => expect(unregBtn).toBeDisabled());
    // Second rapid click is blocked by ref + disabled
    fireEvent.click(unregBtn);
    expect(harness.unregisterPlayer).toHaveBeenCalledTimes(1);

    await act(async () => {
      unreg.resolve({ success: true });
    });

    await waitFor(() => {
      expect(harness.getTournament).toHaveBeenCalledWith(
        't-reg',
        expect.objectContaining({ throwOnError: true })
      );
    });
  });

  it('locks Start Tournament against double-submit', async () => {
    const start = deferred<{ success: boolean }>();
    harness.startTournament.mockReturnValue(start.promise);

    render(
      <MemoryRouter initialEntries={['/clubs/club-1/tournaments/t-reg']}>
        <Routes>
          <Route path="/clubs/:clubId/tournaments/:tournamentId" element={<TournamentPage />} />
        </Routes>
      </MemoryRouter>
    );

    const startBtn = await screen.findByRole('button', { name: 'Start Tournament' });
    fireEvent.click(startBtn);
    await waitFor(() => expect(startBtn).toBeDisabled());
    fireEvent.click(startBtn);
    expect(harness.startTournament).toHaveBeenCalledTimes(1);

    await act(async () => {
      start.resolve({ success: true });
    });
    await waitFor(() => expect(startBtn).not.toBeDisabled());
  });

  it('guards openTableAsObserver with ownsSelection when selection changes mid-join', async () => {
    const tablesDeferred = deferred<{ data: unknown[]; error: null }>();
    harness.supabaseFrom.mockImplementation((relation: string) => {
      const chain = defaultSupabaseFrom(relation);
      if (relation === 'tables') {
        chain.then = (resolve: (v: unknown) => unknown) => tablesDeferred.promise.then(resolve);
      }
      return chain;
    });

    render(
      <MemoryRouter initialEntries={['/clubs/club-1/tournaments/t-run']}>
        <Routes>
          <Route path="/clubs/:clubId/tournaments/:tournamentId" element={<TournamentPage />} />
        </Routes>
      </MemoryRouter>
    );

    const watchBtn = await screen.findByRole('button', { name: 'Watch' });
    fireEvent.click(watchBtn);
    await waitFor(() => expect(watchBtn).toBeDisabled());

    // Leave detail pane before tables query resolves
    fireEvent.click(screen.getByRole('button', { name: 'Back To The Tournament List' }));

    await act(async () => {
      tablesDeferred.resolve({
        data: [{ id: 'table-live-1', status: 'active', current_players: 6 }],
        error: null,
      });
    });

    expect(harness.openTableAsObserver).not.toHaveBeenCalled();
  });
});

describe('Bug 5: XMTTPage unregister lock and errorTimerRef lifecycle', () => {
  it('disables Unregister and prevents double-submit while unregistering or isRegisteringMtt', async () => {
    const unreg = deferred<{ success: boolean }>();
    harness.unregisterPlayer.mockReturnValue(unreg.promise);

    render(
      <MemoryRouter initialEntries={['/xmtt?club=club-1']}>
        <XMTTPage />
      </MemoryRouter>
    );

    const unregBtn = await screen.findByRole('button', { name: 'Unregister' });
    fireEvent.click(unregBtn);
    await waitFor(() => expect(unregBtn).toBeDisabled());
    fireEvent.click(unregBtn);
    expect(harness.unregisterPlayer).toHaveBeenCalledTimes(1);

    await act(async () => {
      unreg.resolve({ success: true });
    });
    await waitFor(() => expect(unregBtn).not.toBeDisabled());
  });

  it('disables Unregister when isRegisteringMtt is true', async () => {
    harness.isRegistering = true;

    render(
      <MemoryRouter initialEntries={['/xmtt?club=club-1']}>
        <XMTTPage />
      </MemoryRouter>
    );

    const unregBtn = await screen.findByRole('button', { name: 'Unregister' });
    await waitFor(() => expect(unregBtn).toBeDisabled());
  });

  it('clears pending errorTimerRef before loadDetail sets actionError and clears timer on unmount', async () => {
    vi.useFakeTimers();
    harness.unregisterPlayer.mockRejectedValueOnce(new Error('Unregister blocked'));
    harness.supabaseFrom.mockImplementation((table: string) => {
      const chain: Record<string, any> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.maybeSingle = () =>
        Promise.resolve({
          data: null,
          error: table === 'tournaments' ? { message: 'detail failure' } : null,
        });
      chain.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve);
      return chain;
    });

    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

    const { container, unmount } = render(
      <MemoryRouter initialEntries={['/xmtt?club=club-1']}>
        <XMTTPage />
      </MemoryRouter>
    );

    // Trigger unregister error (starts 5000ms timer)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unregister' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText(/Unregister blocked/i)).toBeInTheDocument();

    // Now click row to trigger loadDetail error — must clear the 5s unregister timer so it does NOT wipe loadDetail error
    await act(async () => {
      fireEvent.click(container.querySelector('[data-tournament-id="xmtt-1"]')!);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText(/Tournament Details Unavailable/i)).toBeInTheDocument();

    // Advance past 5000ms: the loadDetail error must remain visible!
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.getByText(/Tournament Details Unavailable/i)).toBeInTheDocument();

    clearTimeoutSpy.mockClear();
    unmount();
    expect(clearTimeoutSpy).toHaveBeenCalled();
  });
});

describe('Bug 6: RegistrationApprovalsPanel busyRef, mountedRef & activeTournamentIdRef guards', () => {
  it('blocks duplicate approve and revoke clicks while a mutation is in flight', async () => {
    const insertDeferred = deferred<{ error: null }>();
    const deleteDeferred = deferred<{ error: null }>();
    const insertSpy = vi.fn(() => insertDeferred.promise);
    const deleteSpy = vi.fn();
    let approvedRows: Array<{ user_id: string; created_at: string }> = [];

    harness.supabaseFrom.mockImplementation(() => {
      const chain: Record<string, any> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.order = () => chain;
      chain.limit = () => chain;
      chain.abortSignal = () => Promise.resolve({ data: approvedRows, error: null });
      chain.insert = (payload: unknown) => insertSpy(payload);
      chain.delete = () => {
        deleteSpy();
        const delChain: Record<string, any> = {};
        let eqCount = 0;
        delChain.eq = () => {
          eqCount += 1;
          return eqCount >= 2 ? deleteDeferred.promise : delChain;
        };
        return delChain;
      };
      return chain;
    });

    render(<RegistrationApprovalsPanel tournamentId="t-1" clubId="club-1" authorizedToRegister />);

    const approveBtns = await screen.findAllByRole('button', { name: 'Approve' });
    fireEvent.click(approveBtns[0]);
    // Second click on same or another Approve button must be blocked by busyRef
    fireEvent.click(approveBtns[0]);
    fireEvent.click(approveBtns[1]);
    expect(insertSpy).toHaveBeenCalledTimes(1);
    expect(approveBtns[0]).toBeDisabled();
    expect(approveBtns[1]).toBeDisabled();

    approvedRows = [{ user_id: 'u-1', created_at: '2026-12-06T00:00:00Z' }];
    await act(async () => {
      insertDeferred.resolve({ error: null });
    });

    const revokeBtn = await screen.findByRole('button', { name: 'Revoke' });
    fireEvent.click(revokeBtn);
    fireEvent.click(revokeBtn);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(revokeBtn).toBeDisabled());

    approvedRows = [];
    await act(async () => {
      deleteDeferred.resolve({ error: null });
    });

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
    });
  });

  it('ignores stale approve completion after unmount without emitting toast', async () => {
    const insertDeferred = deferred<{ error: null }>();
    harness.supabaseFrom.mockImplementation(() => {
      const chain: Record<string, any> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.order = () => chain;
      chain.limit = () => chain;
      chain.abortSignal = () => Promise.resolve({ data: [], error: null });
      chain.insert = () => insertDeferred.promise;
      return chain;
    });

    const { unmount } = render(
      <RegistrationApprovalsPanel tournamentId="t-1" clubId="club-1" authorizedToRegister />
    );

    const approveBtn = (await screen.findAllByRole('button', { name: 'Approve' }))[0];
    fireEvent.click(approveBtn);
    unmount();

    await act(async () => {
      insertDeferred.resolve({ error: null });
    });

    expect(harness.toastSuccess).not.toHaveBeenCalled();
  });
});
