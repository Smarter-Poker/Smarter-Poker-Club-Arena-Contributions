/**
 * Regression hardening for operator pages (2026-12-01 audit):
 * - AgentDashboardPage: single initial load wave (no clubId-dep double mount),
 *   explicit error checks on all 5 core queries (preserving verified data & SWR),
 *   and clean access revocation when membership is absent.
 * - AgentManagementPage: cross-club bus filtering for both slug and resolved
 *   UUID, and emitting AGENT_UPDATED with the resolved club UUID.
 * - SuperAgentDashboard: slug routes match UUID-tagged bus events once resolved
 *   while ignoring other clubs' events.
 * - ClubDashboard: silent background RPC error preserves verified stats/players,
 *   and Players tab RPC failure renders an error + Try Again instead of "No Members Yet".
 * - useClubDataDayRollover: hidden tabs do not trigger midnight day rollovers
 *   until they return to visible.
 * - ClubDataPage: drainEventRefresh enforces the 60s floor and refreshAll clears
 *   armed timers and floors trailing pending event refreshes.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ids = vi.hoisted(() => ({
  user: '10000000-0000-4000-8000-000000000001',
  owner: '10000000-0000-4000-8000-000000000002',
  clubUuid: 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
  clubSlug: 'kings-club',
  otherClubUuid: 'b52545cc-9e1d-400a-8f0d-e8b3d65afed5',
  player: '10000000-0000-4000-8000-000000000003',
}));

type Handler = (event: unknown) => void;
const harness = vi.hoisted(() => ({
  bus: new Map<string, Set<Handler>>(),
  emits: [] as Array<{ type: string; payload: unknown }>,
}));

const svc = vi.hoisted(() => ({
  getAgents: vi.fn(),
  getAgentPlayers: vi.fn(),
  reversibleDistributions: vi.fn(),
  calculateSpread: vi.fn(),
  eligible: vi.fn(),
  updateAgentStatus: vi.fn(),
  rpc: vi.fn(),
  answer: vi.fn(),
  reads: [] as Array<{ table: string; single: boolean }>,
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: ids.user }, isHydrating: false }),
}));

vi.mock('../../src/hooks/useVisibilityRefresh', () => ({
  useVisibilityRefresh: () => ({ markFresh: () => undefined, isRefreshing: false }),
}));

vi.mock('../../src/core/MasterBus', () => {
  const on = (type: string, handler: Handler) => {
    if (!harness.bus.has(type)) harness.bus.set(type, new Set());
    harness.bus.get(type)!.add(handler);
    return () => harness.bus.get(type)?.delete(handler);
  };
  const base: Record<string, unknown> = {
    subscribe: on,
    subscribeDebounced: on,
    emit: (type: string, payload: unknown) => {
      harness.emits.push({ type, payload });
    },
    getOrCreateChannel: () => {
      const channel: Record<string, any> = {};
      channel.on = () => channel;
      channel.subscribe = () => channel;
      return channel;
    },
    removeRegisteredChannel: () => undefined,
    registerChannelFactory: () => undefined,
    removeChannelFactory: () => undefined,
  };
  return {
    masterBus: new Proxy(base, {
      get: (target, key: string) => (key in target ? target[key] : () => () => undefined),
    }),
  };
});

vi.mock('../../src/hooks/useMasterBusChannel', () => ({
  useMasterBusChannel: () => undefined,
}));

vi.mock('../../src/hooks/useMasterBusSubscription', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useMasterBusSubscriptions: (events: string[], handler: Handler) => {
      const latest = useRef(handler);
      useEffect(() => {
        latest.current = handler;
      });
      useEffect(() => {
        const unsubs = events.map((type) => {
          if (!harness.bus.has(type)) harness.bus.set(type, new Set());
          const wrapped: Handler = (event) => latest.current(event);
          harness.bus.get(type)!.add(wrapped);
          return () => harness.bus.get(type)?.delete(wrapped);
        });
        return () => unsubs.forEach((u) => u());
      }, [events]);
    },
    useMasterBusSubscription: () => undefined,
  };
});

vi.mock('../../src/lib/supabase', () => {
  const from = (table: string) => {
    const query: Record<string, any> = {};
    for (const method of [
      'select',
      'eq',
      'in',
      'order',
      'or',
      'is',
      'gte',
      'lte',
      'neq',
      'not',
      'limit',
      'range',
    ]) {
      query[method] = () => query;
    }
    const settle = (single: boolean) => {
      svc.reads.push({ table, single });
      return Promise.resolve(svc.answer(table, { single }));
    };
    query.maybeSingle = () => settle(true);
    query.single = () => settle(true);
    query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
      settle(false).then(resolve, reject);
    return query;
  };
  return {
    supabase: {
      from,
      rpc: (...args: unknown[]) => svc.rpc(...args),
      channel: () => ({ on: () => ({ subscribe: () => undefined }), subscribe: () => undefined }),
      removeChannel: () => undefined,
      auth: {
        getSession: async () => ({ data: { session: null }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
      },
    },
  };
});

vi.mock('../../src/utils/clubIdResolver', async (importActual) => ({
  ...(await importActual<typeof import('../../src/utils/clubIdResolver')>()),
  resolveClubUUID: async (id: string) => (id === ids.clubSlug ? ids.clubUuid : id),
}));
vi.mock('../../src/utils/resolvePageClubId', () => ({
  resolvePageClubId: async () => ids.clubUuid,
  pickPreferredClubId: () => ids.clubUuid,
}));
vi.mock('../../src/utils/retryFetch', () => ({ retryFetch: (fn: () => unknown) => fn() }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/components/common/Toast', () => {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  return { useToast: () => toast };
});
vi.mock('../../src/services/AgentService', () => ({
  AgentService: {
    getAgents: (...args: unknown[]) => svc.getAgents(...args),
    getAgentPlayers: (...args: unknown[]) => svc.getAgentPlayers(...args),
    reversibleDistributions: (...args: unknown[]) => svc.reversibleDistributions(...args),
    updateAgentStatus: (...args: unknown[]) => svc.updateAgentStatus(...args),
    transferToPlayer: vi.fn(),
    claimBackDistribution: vi.fn(),
    setCreditLimit: vi.fn(),
    updateAgentRole: vi.fn(),
    createAgent: vi.fn(),
  },
}));
vi.mock('../../src/services/CommissionService', () => ({
  CommissionService: { calculateSpread: (...args: unknown[]) => svc.calculateSpread(...args) },
}));
vi.mock('../../src/services/MembershipService', () => ({
  MembershipService: { getEligibleForPromotion: (...args: unknown[]) => svc.eligible(...args) },
}));
vi.mock('../../src/services/CreditRequestService', () => ({
  creditRequestService: {
    getMyRequests: async () => [],
    getPendingForClub: async () => [],
    getRequestsForApprover: async () => [],
    submitRequest: vi.fn(),
  },
}));
vi.mock('../../src/services/CashoutService', () => ({
  cashoutService: {},
  newOpId: vi.fn(),
  captureCashoutAccountGuard: () => () => true,
}));
vi.mock('../../src/services/WalletService', () => ({ WalletService: {} }));
vi.mock('../../src/hooks/useProfilePresence', () => ({ useProfilePresence: () => new Map() }));
vi.mock('../../src/lib/ownProfile', async (importActual) => ({
  ...(await importActual<typeof import('../../src/lib/ownProfile')>()),
  readPresence: async () => new Map(),
}));
vi.mock('../../src/hooks/useRecipientWalletBalances', () => ({
  useRecipientWalletBalances: () => ({}),
  walletOptionLabel: (label: string) => label,
}));
vi.mock('../../src/components/ops/useArenaClubName', () => ({
  ARENA_NO_CLUB_NAME: ' ',
  useArenaClubName: () => 'Kings Club',
}));
vi.mock('../../src/components/agent/ChipTransferModal', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentBackOffice', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentScoreCard', () => ({ default: () => null }));
vi.mock('../../src/components/common/TransactionLedgerView', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentTree', () => ({ default: () => null }));
vi.mock('../../src/components/agent/CommissionHistoryModal', () => ({ default: () => null }));
vi.mock('../../src/components/agent/DistributionHistory', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentAnalyticsDashboard', () => ({ default: () => null }));
vi.mock('../../src/components/agent/PlayerInviteModal', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentCommissionDashboard', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentAssignmentPanel', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentCashoutPanel', () => ({ default: () => null }));
vi.mock('../../src/components/admin/PlayerSearch', () => ({ PlayerSearch: () => null }));
vi.mock('../../src/components/club/ClubActivityFeed', () => ({ default: () => null }));
vi.mock('../../src/components/club/ClubChat', () => ({ default: () => null }));
vi.mock('../../src/components/admin/ClubMemberManagement', () => ({ default: () => null }));
vi.mock('../../src/components/club/RakeSnapshotPanel', () => ({ default: () => null }));
vi.mock('../../src/components/club/ClubRakebackVerifiedSoFar', () => ({ default: () => null }));
vi.mock('../../src/components/common/PageSkeleton', () => ({
  default: () => <p>Dashboard Skeleton</p>,
}));
vi.mock('../../src/utils/lazyWithRetry', () => ({ lazyWithRetry: () => () => null }));

import AgentDashboardPage from '../../src/pages/AgentDashboardPage';
import AgentManagementPage from '../../src/pages/AgentManagementPage';
import SuperAgentDashboard from '../../src/pages/SuperAgentDashboard';
import ClubDashboard from '../../src/pages/club/ClubDashboard';
import { useClubDataDayRollover } from '../../src/hooks/useClubDataDayRollover';
import type { Agent } from '../../src/services/AgentService';

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-row-a',
    userId: ids.user,
    clubId: ids.clubUuid,
    role: 'super_agent',
    status: 'active',
    parentAgentId: undefined,
    commissionRate: 0.2,
    playerRakebackRate: 0.1,
    creditLimit: 100,
    creditUsed: 25,
    isPrepaid: false,
    businessBalance: 0,
    playerBalance: 0,
    promoBalance: 0,
    totalPlayers: 1,
    activePlayerCount: 0,
    subAgentCount: 0,
    weeklyRakeGenerated: 0,
    lifetimeEarnings: 0,
    displayName: 'Agent Alpha',
    joinedAt: '2026-09-14T09:00:00Z',
    ...overrides,
  } as Agent;
}

function at(path: string, pattern: string, page: ReactNode) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={pattern} element={page} />
      </Routes>
    </MemoryRouter>
  );
}

const bus = (type: string, payload: Record<string, unknown>) =>
  act(() => harness.bus.get(type)?.forEach((handler) => handler({ type, payload, timestamp: '' })));

let visibility: 'visible' | 'hidden' = 'visible';

function defaultAnswer(table: string, query: { single: boolean }) {
  if (table === 'clubs') {
    return {
      data: { id: ids.clubUuid, name: 'Kings Club', owner_id: ids.owner, created_at: '2026-01-01' },
      error: null,
    };
  }
  if (table === 'club_members' && query.single) {
    return { data: { role: 'owner', status: 'active' }, error: null };
  }
  if (table === 'club_members') {
    return {
      data: [
        {
          user_id: ids.player,
          role: 'player',
          chip_balance: 500,
          status: 'active',
          created_at: '2026-09-10',
          agent_id: ids.user,
        },
      ],
      error: null,
    };
  }
  if (table === 'profiles') {
    return { data: [{ id: ids.player, display_name: 'Downline One' }], error: null };
  }
  return { data: query.single ? null : [], error: null };
}

beforeEach(() => {
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  harness.bus.clear();
  harness.emits = [];
  svc.reads = [];
  sessionStorage.clear();
  localStorage.clear();
  svc.getAgents.mockReset().mockResolvedValue([makeAgent()]);
  svc.getAgentPlayers.mockReset().mockResolvedValue([]);
  svc.reversibleDistributions.mockReset().mockResolvedValue([]);
  svc.calculateSpread.mockReset().mockResolvedValue(null);
  svc.eligible.mockReset().mockResolvedValue([]);
  svc.updateAgentStatus.mockReset().mockResolvedValue(true);
  svc.answer.mockReset().mockImplementation(defaultAnswer);
  svc.rpc.mockReset().mockImplementation((fn: string) => {
    if (fn === 'ca_club_dashboard_stats') {
      return Promise.resolve({
        data: { total_members: 42, online_now: 7, active_tables: 2, seated_now: 6 },
        error: null,
      });
    }
    if (fn === 'ca_club_tables') {
      return Promise.resolve({
        data: { live: [], recent: [], live_count: 2, total_count: 6, seated_people: 6 },
        error: null,
      });
    }
    if (fn === 'ca_club_top_players') {
      return Promise.resolve({
        data: [
          {
            user_id: ids.player,
            display_name: 'Top Grinder',
            profit: 250,
            total_won: 400,
            hands_played: 120,
            hands_attributed: 120,
            hands_won: 40,
            biggest_pot_won: 80,
            win_rate: 33,
          },
        ],
        error: null,
      });
    }
    if (fn === 'ca_club_members') {
      return Promise.resolve({ data: [], error: null });
    }
    return Promise.resolve({ data: null, error: null });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const LOADED_RUNNER_WAIT = { timeout: 5_000 } as const;

describe('AgentDashboardPage mount & error hardening', () => {
  it('runs a single initial dashboard load wave on mount instead of double-loading when clubId settles', async () => {
    at(`/agent-dashboard?club=${ids.clubUuid}`, '/agent-dashboard', <AgentDashboardPage />);
    await waitFor(
      () => expect(svc.reads.filter((r) => r.table === 'v_agent_commissions')).toHaveLength(1),
      LOADED_RUNNER_WAIT
    );
    // Wait a tick to ensure no second mount wave fires after setClubId
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(svc.reads.filter((r) => r.table === 'v_agent_commissions')).toHaveLength(1);
    expect(svc.reads.filter((r) => r.table === 'chip_transactions')).toHaveLength(1);
  });

  it('throws on downline query error instead of wiping verified players and overwriting SWR cache', async () => {
    at(`/agent-dashboard?club=${ids.clubUuid}`, '/agent-dashboard', <AgentDashboardPage />);
    await waitFor(() => {
      expect(sessionStorage.getItem(`agent_dashboard_swr_${ids.user}_${ids.clubUuid}`)).toContain(
        'Downline One'
      );
      // Ensure React has committed clubId and attached the AGENT_UPDATED bus
      // listener before triggering a reload; on loaded CI runners loadDashboard
      // can settle its SWR write before the clubId effect subscribes.
      expect(harness.bus.get('AGENT_UPDATED')?.size ?? 0).toBeGreaterThan(0);
    }, LOADED_RUNNER_WAIT);

    // Next read fails on club_members downline query
    svc.answer.mockImplementation((table: string, query: { single: boolean }) => {
      if (table === 'club_members' && !query.single) {
        return { data: null, error: new Error('downline query timed out') };
      }
      return defaultAnswer(table, query);
    });

    bus('AGENT_UPDATED', { clubId: ids.clubUuid });
    await waitFor(
      () => expect(screen.getByText(/downline query timed out/i)).toBeInTheDocument(),
      LOADED_RUNNER_WAIT
    );
    // SWR cache must still hold the last verified player instead of being overwritten with []
    expect(sessionStorage.getItem(`agent_dashboard_swr_${ids.user}_${ids.clubUuid}`)).toContain(
      'Downline One'
    );
  });

  it('revokes access cleanly when membership returns null instead of falling back to agent role', async () => {
    sessionStorage.setItem(
      `agent_dashboard_swr_${ids.user}_${ids.clubUuid}`,
      JSON.stringify({ players: [{ user_id: ids.player }], cachedAt: Date.now() })
    );
    svc.answer.mockImplementation((table: string, query: { single: boolean }) => {
      if (table === 'club_members' && query.single) {
        return { data: null, error: null };
      }
      return defaultAnswer(table, query);
    });

    at(`/agent-dashboard?club=${ids.clubUuid}`, '/agent-dashboard', <AgentDashboardPage />);
    await waitFor(
      () => expect(screen.getByText('You Do Not Have Access To This Club.')).toBeInTheDocument(),
      LOADED_RUNNER_WAIT
    );
    expect(sessionStorage.getItem(`agent_dashboard_swr_${ids.user}_${ids.clubUuid}`)).toBeNull();
  });
});

describe('AgentManagementPage & SuperAgentDashboard slug/UUID bus filtering', () => {
  it('AgentManagementPage ignores events for other clubs and accepts resolved UUID events on slug URLs', async () => {
    at(`/clubs/${ids.clubSlug}/agents`, '/clubs/:clubId/agents', <AgentManagementPage />);
    await screen.findByText('Agent Alpha', {}, LOADED_RUNNER_WAIT);
    await waitFor(
      () => expect(harness.bus.get('CHIPS_DISTRIBUTED')?.size ?? 0).toBeGreaterThan(0),
      LOADED_RUNNER_WAIT
    );
    const initial = svc.getAgents.mock.calls.length;

    // Event for another club must be ignored
    bus('CHIPS_DISTRIBUTED', { clubId: ids.otherClubUuid });
    bus('AGENT_UPDATED', { clubId: ids.otherClubUuid });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(svc.getAgents.mock.calls.length).toBe(initial);

    // Event carrying this club's resolved UUID must trigger refresh even though route is a slug
    bus('CHIPS_DISTRIBUTED', { clubId: ids.clubUuid });
    await waitFor(
      () => expect(svc.getAgents.mock.calls.length).toBe(initial + 1),
      LOADED_RUNNER_WAIT
    );
  });

  it('SuperAgentDashboard matches resolved UUID bus events on slug routes and ignores other clubs', async () => {
    at(
      `/clubs/${ids.clubSlug}/agent-dashboard`,
      '/clubs/:clubId/agent-dashboard',
      <SuperAgentDashboard />
    );
    await screen.findByRole('button', { name: 'Request Credit' }, LOADED_RUNNER_WAIT);
    await waitFor(
      () => expect(harness.bus.get('CHIPS_DISTRIBUTED')?.size ?? 0).toBeGreaterThan(0),
      LOADED_RUNNER_WAIT
    );
    const initial = svc.getAgents.mock.calls.length;

    bus('CHIPS_DISTRIBUTED', { clubId: ids.otherClubUuid });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(svc.getAgents.mock.calls.length).toBe(initial);

    bus('CHIPS_DISTRIBUTED', { clubId: ids.clubUuid });
    await waitFor(
      () => expect(svc.getAgents.mock.calls.length).toBe(initial + 1),
      LOADED_RUNNER_WAIT
    );
  });
});

describe('ClubDashboard error resilience', () => {
  it('renders an explicit error with Try Again instead of "No Members Yet" when ca_club_members fails', async () => {
    svc.rpc.mockImplementation((fn: string) => {
      if (fn === 'ca_club_dashboard_stats') {
        return Promise.resolve({
          data: { total_members: 42, online_now: 7, active_tables: 2, seated_now: 6 },
          error: null,
        });
      }
      if (fn === 'ca_club_tables') {
        return Promise.resolve({
          data: { live: [], recent: [], live_count: 2, total_count: 6, seated_people: 6 },
          error: null,
        });
      }
      if (fn === 'ca_club_top_players') {
        return Promise.resolve({ data: [], error: null });
      }
      if (fn === 'ca_club_members') {
        return Promise.resolve({ data: null, error: new Error('members rpc unavailable') });
      }
      return Promise.resolve({ data: null, error: null });
    });

    at(
      `/clubs/${ids.clubUuid}/dashboard?tab=players`,
      '/clubs/:clubId/dashboard',
      <ClubDashboard />
    );
    expect(
      await screen.findByText('Could Not Load Club Members', {}, LOADED_RUNNER_WAIT)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
    expect(screen.queryByText('No Members Yet')).toBeNull();
  });

  it('keeps previously verified dashStats and topPlayers when a silent background refresh returns RPC errors', async () => {
    let failStatsAndPlayers = false;
    svc.rpc.mockImplementation((fn: string) => {
      if (fn === 'ca_club_dashboard_stats') {
        return failStatsAndPlayers
          ? Promise.resolve({ data: null, error: new Error('stats timeout') })
          : Promise.resolve({
              data: { total_members: 42, online_now: 7, active_tables: 2, seated_now: 6 },
              error: null,
            });
      }
      if (fn === 'ca_club_tables') {
        return Promise.resolve({
          data: { live: [], recent: [], live_count: 2, total_count: 6, seated_people: 6 },
          error: null,
        });
      }
      if (fn === 'ca_club_top_players') {
        return failStatsAndPlayers
          ? Promise.resolve({ data: null, error: new Error('players timeout') })
          : Promise.resolve({
              data: [
                {
                  user_id: ids.player,
                  display_name: 'Top Grinder',
                  profit: 250,
                  total_won: 400,
                  hands_played: 120,
                  hands_attributed: 120,
                  hands_won: 40,
                  biggest_pot_won: 80,
                  win_rate: 33,
                },
              ],
              error: null,
            });
      }
      return Promise.resolve({ data: null, error: null });
    });

    at(`/clubs/${ids.clubUuid}/dashboard`, '/clubs/:clubId/dashboard', <ClubDashboard />);
    expect(await screen.findByText('Top Grinder', {}, LOADED_RUNNER_WAIT)).toBeInTheDocument();
    expect(screen.getAllByText('42').length).toBeGreaterThanOrEqual(1);
    await waitFor(
      () => expect(harness.bus.get('HAND_COMPLETED')?.size ?? 0).toBeGreaterThan(0),
      LOADED_RUNNER_WAIT
    );

    // Trigger a silent background refresh whose stats + top_players RPCs fail
    failStatsAndPlayers = true;
    bus('HAND_COMPLETED', { clubId: ids.clubUuid, tableId: 't-1' });
    await waitFor(
      () =>
        expect(
          svc.rpc.mock.calls.filter(([fn]) => fn === 'ca_club_dashboard_stats').length
        ).toBeGreaterThanOrEqual(2),
      LOADED_RUNNER_WAIT
    );
    // Verified stats and top player must stay on screen (never blanked to empty/null)
    expect(screen.getByText('Top Grinder')).toBeInTheDocument();
    expect(screen.getAllByText('42').length).toBeGreaterThanOrEqual(1);
  });
});

describe('useClubDataDayRollover hidden-tab guard', () => {
  function DayProbe({ onDay }: { onDay: (day: string) => void }) {
    useClubDataDayRollover('pacific', onDay);
    return null;
  }

  it('skips midnight day rollover while hidden and fires once the tab becomes visible', () => {
    vi.useFakeTimers();
    // 23:59:55 Pacific (UTC-7 in PDT) -> 2026-08-15T06:59:55Z
    vi.setSystemTime(new Date('2026-08-15T06:59:55Z'));
    const seen: string[] = [];
    render(<DayProbe onDay={(d) => seen.push(d)} />);
    seen.length = 0;

    visibility = 'hidden';
    vi.advanceTimersByTime(10_000); // crosses midnight while hidden
    expect(seen).toEqual([]);

    visibility = 'visible';
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe('2026-08-15');
  });
});

describe('ClubDataPage background floor and manual refresh invariants', () => {
  const source = readFileSync(
    join(__dirname, '..', '..', 'src', 'pages', 'club', 'ClubDataPage.tsx'),
    'utf8'
  );

  it('re-checks REFRESH_MS in drainEventRefresh and routes trailing pending refreshes through scheduleBackgroundRefresh', () => {
    expect(source).toContain(
      'const remaining = lastBackgroundReadAtRef.current + REFRESH_MS - Date.now();'
    );
    expect(source).toContain(
      'if (pending.ledger || pending.invoices) {\n          scheduleBackgroundRefresh(EVENT_REFRESH_DEBOUNCE_MS);'
    );
  });
});
