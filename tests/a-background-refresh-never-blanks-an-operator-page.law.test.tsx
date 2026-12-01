/**
 * LAW: a background refresh never blanks an operator page.
 * ═══════════════════════════════════════════════════════════════════════════
 * Added 2026-11-29. Dan reported Player Management "KEEPS RESETTING" and then
 * ordered every bug of that family found, fixed at the root and pinned. Five
 * more operator pages had it:
 *
 *   Agent Network  (SuperAgentDashboard)  every reload put up "Reading Your
 *                  Agent Network" over the page and re-keyed the Credit widget,
 *                  so a credit request being typed was thrown away;
 *   Agent Team     (AgentDashboardPage)   the same loader, and Load More
 *                  commission and transaction pages collapsed to page one;
 *   Agent Management                      "Reading The Agent Network" unmounted
 *                  the Transfer / Commission / Invite dialogs mid-entry;
 *   Club Data      (ClubDataPage)         the 60 s poll ran while hidden, and a
 *                  busy club re-read ledger, players and statement about every
 *                  five seconds, wiping every cached view each time;
 *   Club Dashboard (ClubDashboard)        every member row ran the full load at
 *                  once, back to back for ever, visible or hidden, while the bus
 *                  debounce restarted on every HAND_COMPLETED and never fired.
 *
 * The triggers are all background signals - a tab return, BALANCE_UPDATED,
 * CLUB_UPDATED, a realtime row, a poll - and a club with ~1000 horses playing
 * sends them constantly. THE RULE, asserted here by behaviour with the services
 * mocked: after first paint a background signal keeps the page, its drafts and
 * its loaded pages on screen, a failed background read keeps them too, the
 * reads are floored and one at a time, and nothing reads while the tab is
 * hidden (one read on return if anything was missed).
 *
 * A page can only be fed by a table the realtime publication carries, so the
 * dead `tables`, `tournaments` and `chip_transactions` joins these pages held
 * (unpublished in 20260919141903) may not come back either.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Club Data reports one Pacific day; a heartbeat must not become a midnight test.
vi.hoisted(() => {
  vi.setSystemTime(new Date('2026-10-23T18:00:00Z'));
});

const ids = vi.hoisted(() => ({
  user: '10000000-0000-4000-8000-000000000001',
  owner: '10000000-0000-4000-8000-000000000002',
  club: 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
  player: '10000000-0000-4000-8000-000000000003',
  stranger: '10000000-0000-4000-8000-000000000004',
}));

type Handler = (event: unknown) => void;
const harness = vi.hoisted(() => ({
  tabReturns: new Set<() => void>(),
  bus: new Map<string, Set<Handler>>(),
  channelHandlers: new Map<string, Set<Handler>>(),
  hookChannels: new Map<string, Record<string, any>>(),
  busSubscriptions: new Set<{ events: string[]; handler: Handler }>(),
}));

const svc = vi.hoisted(() => ({
  getAgents: vi.fn(),
  getAgentPlayers: vi.fn(),
  reversibleDistributions: vi.fn(),
  calculateSpread: vi.fn(),
  eligible: vi.fn(),
  rpc: vi.fn(),
  answer: vi.fn(),
  reads: [] as Array<{ table: string; limit?: number; range?: [number, number] }>,
}));

vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: ids.user }, isHydrating: false }),
}));

/* A tab return after 30 s: the hook's own threshold is its business; here the
   test says when the operator came back. */
vi.mock('../src/hooks/useVisibilityRefresh', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useVisibilityRefresh: (refresh: () => void) => {
      const latest = useRef(refresh);
      useEffect(() => {
        latest.current = refresh;
      });
      useEffect(() => {
        const call = () => latest.current();
        harness.tabReturns.add(call);
        return () => {
          harness.tabReturns.delete(call);
        };
      }, []);
      return { markFresh: () => undefined, isRefreshing: false };
    },
  };
});

vi.mock('../src/core/MasterBus', () => {
  const on = (type: string, handler: Handler) => {
    if (!harness.bus.has(type)) harness.bus.set(type, new Set());
    harness.bus.get(type)!.add(handler);
    return () => harness.bus.get(type)?.delete(handler);
  };
  const base: Record<string, unknown> = {
    subscribe: on,
    subscribeDebounced: on,
    emit: vi.fn(),
    getOrCreateChannel: () => {
      const channel: Record<string, any> = {};
      channel.on = (_kind: string, filter: { table: string }, handler: Handler) => {
        if (!harness.channelHandlers.has(filter.table))
          harness.channelHandlers.set(filter.table, new Set());
        harness.channelHandlers.get(filter.table)!.add(handler);
        return channel;
      };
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

vi.mock('../src/hooks/useMasterBusChannel', () => ({
  useMasterBusChannel: (options: Record<string, any>) => {
    harness.hookChannels.set(options.table, options);
  },
}));
vi.mock('../src/hooks/useMasterBusSubscription', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useMasterBusSubscriptions: (events: string[], handler: Handler) => {
      const latest = useRef(handler);
      useEffect(() => {
        latest.current = handler;
      });
      useEffect(() => {
        const entry = { events, handler: (payload: unknown) => latest.current(payload) };
        harness.busSubscriptions.add(entry);
        return () => {
          harness.busSubscriptions.delete(entry);
        };
      }, [events]);
    },
    useMasterBusSubscription: () => undefined,
  };
});

vi.mock('../src/lib/supabase', () => {
  const from = (table: string) => {
    const read: { table: string; limit?: number; range?: [number, number] } = { table };
    const filters: Record<string, unknown> = {};
    const query: Record<string, any> = {};
    for (const method of ['select', 'in', 'order', 'or', 'is', 'gte', 'lte', 'neq', 'not'])
      query[method] = () => query;
    query.eq = (key: string, value: unknown) => {
      filters[key] = value;
      return query;
    };
    query.limit = (count: number) => {
      read.limit = count;
      return query;
    };
    query.range = (start: number, end: number) => {
      read.range = [start, end];
      return query;
    };
    const settle = (single: boolean) => {
      svc.reads.push(read);
      return Promise.resolve(svc.answer(table, { ...read, filters, single }));
    };
    query.maybeSingle = () => settle(true);
    query.single = () => settle(true);
    query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
      settle(false).then(resolve, reject);
    return query;
  };
  const supabase = {
    from,
    rpc: (...args: unknown[]) => svc.rpc(...args),
    channel: () => ({ on: () => ({ subscribe: () => undefined }), subscribe: () => undefined }),
    removeChannel: () => undefined,
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
  };
  return { supabase };
});

vi.mock('../src/utils/clubIdResolver', async (importActual) => ({
  ...(await importActual<typeof import('../src/utils/clubIdResolver')>()),
  resolveClubUUID: async (id: string) => id,
}));
vi.mock('../src/utils/resolvePageClubId', () => ({
  resolvePageClubId: async () => ids.club,
  pickPreferredClubId: () => ids.club,
}));
vi.mock('../src/utils/retryFetch', () => ({ retryFetch: (fn: () => unknown) => fn() }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/components/common/Toast', () => {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  return { useToast: () => toast };
});
vi.mock('../src/services/AgentService', () => ({
  AgentService: {
    getAgents: (...args: unknown[]) => svc.getAgents(...args),
    getAgentPlayers: (...args: unknown[]) => svc.getAgentPlayers(...args),
    reversibleDistributions: (...args: unknown[]) => svc.reversibleDistributions(...args),
    transferToPlayer: vi.fn(),
    claimBackDistribution: vi.fn(),
    setCreditLimit: vi.fn(),
    updateAgentStatus: vi.fn(),
    updateAgentRole: vi.fn(),
    createAgent: vi.fn(),
  },
}));
vi.mock('../src/services/CommissionService', () => ({
  CommissionService: { calculateSpread: (...args: unknown[]) => svc.calculateSpread(...args) },
}));
vi.mock('../src/services/MembershipService', () => ({
  MembershipService: { getEligibleForPromotion: (...args: unknown[]) => svc.eligible(...args) },
}));
vi.mock('../src/services/CreditRequestService', () => ({
  creditRequestService: {
    getMyRequests: async () => [],
    getPendingForClub: async () => [],
    getRequestsForApprover: async () => [],
    submitRequest: vi.fn(),
  },
}));
vi.mock('../src/services/CashoutService', () => ({
  cashoutService: {},
  newOpId: vi.fn(),
  captureCashoutAccountGuard: () => () => true,
}));
vi.mock('../src/services/WalletService', () => ({ WalletService: {} }));
vi.mock('../src/hooks/useProfilePresence', () => ({ useProfilePresence: () => new Map() }));
vi.mock('../src/lib/ownProfile', async (importActual) => ({
  ...(await importActual<typeof import('../src/lib/ownProfile')>()),
  readPresence: async () => new Map(),
}));
vi.mock('../src/hooks/useRecipientWalletBalances', () => ({
  useRecipientWalletBalances: () => ({}),
  walletOptionLabel: (label: string) => label,
}));
vi.mock('../src/components/ops/useArenaClubName', () => ({
  ARENA_NO_CLUB_NAME: ' ',
  useArenaClubName: () => 'Shark Club',
}));

/* The dialog Agent Management opens holds its draft in its own state, as the
   real ChipTransferModal does: if the page unmounts it, the draft is gone. */
vi.mock('../src/components/agent/ChipTransferModal', async () => {
  const { useState } = await import('react');
  function TransferDialogDraft({ isOpen }: { isOpen: boolean }) {
    const [amount, setAmount] = useState('');
    return isOpen ? (
      <input
        aria-label="Transfer Amount Draft"
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
      />
    ) : null;
  }
  return { default: TransferDialogDraft };
});
vi.mock('../src/components/agent/AgentBackOffice', () => ({ default: () => null }));
vi.mock('../src/components/agent/AgentScoreCard', () => ({ default: () => null }));
vi.mock('../src/components/common/TransactionLedgerView', () => ({ default: () => null }));
vi.mock('../src/components/agent/AgentTree', () => ({ default: () => null }));
vi.mock('../src/components/agent/CommissionHistoryModal', () => ({ default: () => null }));
vi.mock('../src/components/agent/DistributionHistory', () => ({ default: () => null }));
vi.mock('../src/components/agent/AgentAnalyticsDashboard', () => ({ default: () => null }));
vi.mock('../src/components/agent/PlayerInviteModal', () => ({ default: () => null }));
vi.mock('../src/components/agent/AgentCommissionDashboard', () => ({ default: () => null }));
vi.mock('../src/components/agent/AgentAssignmentPanel', () => ({ default: () => null }));
vi.mock('../src/components/agent/AgentCashoutPanel', () => ({ default: () => null }));
vi.mock('../src/components/admin/PlayerSearch', () => ({ PlayerSearch: () => null }));
vi.mock('../src/components/club/ClubActivityFeed', () => ({ default: () => null }));
vi.mock('../src/components/club/ClubChat', () => ({ default: () => null }));
vi.mock('../src/components/admin/ClubMemberManagement', () => ({ default: () => null }));
vi.mock('../src/components/club/RakeSnapshotPanel', () => ({ default: () => null }));
vi.mock('../src/components/club/ClubRakebackVerifiedSoFar', () => ({ default: () => null }));
vi.mock('../src/components/common/PageSkeleton', () => ({
  default: () => <p>Dashboard Skeleton</p>,
}));
vi.mock('../src/utils/lazyWithRetry', () => ({ lazyWithRetry: () => () => null }));

import SuperAgentDashboard from '../src/pages/SuperAgentDashboard';
import AgentDashboardPage from '../src/pages/AgentDashboardPage';
import AgentManagementPage from '../src/pages/AgentManagementPage';
import ClubDashboard from '../src/pages/club/ClubDashboard';
import ClubDataPage from '../src/pages/club/ClubDataPage';
import type { Agent } from '../src/services/AgentService';

// ── signals ────────────────────────────────────────────────────────────────
const tabReturn = () => act(() => harness.tabReturns.forEach((call) => call()));
const bus = (type: string, payload: Record<string, unknown> = { clubId: ids.club }) =>
  act(() => harness.bus.get(type)?.forEach((handler) => handler({ type, payload, timestamp: '' })));
const memberRow = (row: Record<string, unknown>) =>
  act(() => {
    harness.channelHandlers
      .get('club_members')
      ?.forEach((handler) => handler({ eventType: 'UPDATE', new: row, old: {} }));
    harness.hookChannels.get('club_members')?.onPayload({ eventType: 'UPDATE', new: row });
  });
const elapse = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
let visibility: 'visible' | 'hidden' = 'visible';
const setVisibility = (next: 'visible' | 'hidden') =>
  act(() => {
    visibility = next;
    document.dispatchEvent(new Event('visibilitychange'));
  });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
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

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-row-a',
    userId: ids.user,
    clubId: ids.club,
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

// ── Club Data fixture: one verified Pacific day ────────────────────────────
const pacificToday = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
function clubDataSnapshot() {
  const end = pacificToday();
  const previous = new Date(`${end}T00:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  const prev = previous.toISOString().slice(0, 10);
  return {
    range: { start: end, end, days: 1 },
    previous_range: { start: prev, end: prev, days: 1 },
    filters: { game: 'ALL', stakes: 'ALL', search: null },
    summary: {
      games: 1,
      total_winnings: 2450,
      mtt_winnings: 500,
      cash_winnings: 1950,
      fee: 321.5,
      cash_fee: 250,
      mtt_fee: 71.5,
      hands: 900,
    },
    previous: {
      games: 10,
      total_winnings: 2000,
      mtt_winnings: 400,
      cash_winnings: 1600,
      fee: 300,
      hands: 800,
    },
    delta: { fee_pct: 7.2, games_pct: -90, winnings_abs: 450, fee_abs: 21.5 },
    rows: [
      {
        kind: 'CASH',
        id: 'game-1',
        name: 'Shark Table One',
        variant: 'NLH',
        game_class: 'HOLDEM',
        stakes_tier: 'SMALL',
        blinds: '1 / 2',
        rake_percent: 10,
        started_at: '2026-08-30T12:00:00Z',
        status: 'complete',
        creator_id: 'player-1',
        creator_name: 'Dealer One',
        creator_avatar: null,
        fee: 42.5,
        winnings: 120,
        hands: 80,
        players: 6,
      },
    ],
    row_count: 1,
    union_id: null,
    data_updated_at: '2026-08-30T12:05:00Z',
    generated_at: '2026-08-30T12:05:02Z',
  };
}

const COMMISSIONS = Array.from({ length: 70 }, (_, index) => ({
  id: `commission-${index + 1}`,
  user_id: ids.user,
  club_id: ids.club,
  amount: 1,
  source_type: 'rake',
  notes: null,
  created_at: new Date(Date.UTC(2026, 9, 20) - index * 60_000).toISOString(),
  settled_at: null,
  settled_via: null,
}));

function defaultAnswer(
  table: string,
  query: { limit?: number; range?: [number, number]; single: boolean }
) {
  if (table === 'clubs') {
    return {
      data: { id: ids.club, name: 'Shark Club', owner_id: ids.owner, created_at: '2026-01-01' },
      error: null,
    };
  }
  if (table === 'club_members' && query.single) {
    return { data: { role: 'super_agent', status: 'active' }, error: null };
  }
  if (table === 'club_members') {
    return {
      data: [
        {
          user_id: ids.player,
          role: 'player',
          chip_balance: 10,
          status: 'active',
          created_at: '2026-09-10',
          agent_id: ids.user,
        },
      ],
      error: null,
    };
  }
  if (table === 'profiles') return { data: [{ id: ids.player, display_name: 'Downline One' }] };
  if (table === 'v_agent_commissions') {
    const [start, end] = query.range ?? [0, (query.limit ?? 50) - 1];
    return { data: COMMISSIONS.slice(start, end + 1), error: null };
  }
  return { data: query.single ? null : [], error: null };
}

function defaultRpc(fn: string, args: Record<string, unknown> = {}) {
  if (fn === 'ca_club_dashboard_stats') {
    return Promise.resolve({
      data: { total_members: 40, online_now: 12, active_tables: 3, seated_now: 9 },
      error: null,
    });
  }
  if (fn === 'ca_club_tables') {
    return Promise.resolve({
      data: { live: [], recent: [], live_count: 3, total_count: 9, seated_people: 9 },
      error: null,
    });
  }
  if (fn === 'ca_club_data_snapshot_v2') return Promise.resolve({ data: clubDataSnapshot() });
  if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
  void args;
  return Promise.resolve({ data: null, error: null });
}

const count = (fn: string) => svc.rpc.mock.calls.filter(([name]) => name === fn).length;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  harness.tabReturns.clear();
  harness.bus.clear();
  harness.channelHandlers.clear();
  harness.hookChannels.clear();
  harness.busSubscriptions.clear();
  svc.reads = [];
  sessionStorage.clear();
  localStorage.clear();
  svc.getAgents.mockReset().mockResolvedValue([agent()]);
  svc.getAgentPlayers.mockReset().mockResolvedValue([
    {
      id: 'membership-1',
      userId: ids.player,
      role: 'player',
      displayName: 'Downline One',
      chipBalance: 10,
      rakebackPercent: 0,
      isOnline: false,
      joinedAt: '2026-10-15',
    },
  ]);
  svc.reversibleDistributions.mockReset().mockResolvedValue([]);
  svc.calculateSpread.mockReset().mockResolvedValue(null);
  svc.eligible.mockReset().mockResolvedValue([]);
  svc.rpc.mockReset().mockImplementation(defaultRpc);
  svc.answer.mockReset().mockImplementation(defaultAnswer);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Agent Network (SuperAgentDashboard)', () => {
  const mount = () =>
    at(
      `/clubs/${ids.club}/agent-dashboard`,
      '/clubs/:clubId/agent-dashboard',
      <SuperAgentDashboard />
    );

  async function typeCreditRequest() {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Request Credit' }));
    fireEvent.change(screen.getByPlaceholderText('New Credit Limit'), {
      target: { value: '250' },
    });
    fireEvent.change(screen.getByPlaceholderText('Reason (Optional)'), {
      target: { value: 'Busy Weekend' },
    });
  }
  const draftKept = () => {
    expect(screen.queryByText('Reading Your Agent Network')).toBeNull();
    expect(screen.getByPlaceholderText('New Credit Limit')).toHaveValue(250);
    expect(screen.getByPlaceholderText('Reason (Optional)')).toHaveValue('Busy Weekend');
  };

  it('keeps the page and the credit request being typed through a tab return, a balance tick and a downline row', async () => {
    await typeCreditRequest();
    const first = svc.getAgents.mock.calls.length;

    // The read is held open: the verified page stays while it is out.
    const held = deferred<Agent[]>();
    svc.getAgents.mockReturnValueOnce(held.promise);
    tabReturn();
    draftKept();
    await waitFor(() => expect(svc.getAgents.mock.calls.length).toBe(first + 1));
    draftKept();
    await act(async () => held.resolve([agent({ totalPlayers: 2 })]));
    draftKept();

    await elapse(31_000);
    bus('BALANCE_UPDATED', { source: 'postgres_sync_connected' });
    draftKept();
    await waitFor(() => expect(svc.getAgents.mock.calls.length).toBe(first + 2));

    await elapse(31_000);
    memberRow({ user_id: ids.player, agent_id: ids.user, chip_balance: 42 });
    draftKept();
    await waitFor(() => expect(svc.getAgents.mock.calls.length).toBe(first + 3));
    draftKept();
  });

  it('re-reads the credit requests after a credit change without unmounting the open form', async () => {
    await typeCreditRequest();
    bus('CREDIT_UPDATED', { clubId: ids.club });
    expect(screen.queryByText('Loading Credit Requests...')).toBeNull();
    draftKept();
    await elapse(1_000);
    draftKept();
  });

  it('keeps the verified figures, marked, when a background read fails', async () => {
    await typeCreditRequest();
    svc.getAgents.mockRejectedValueOnce(new Error('network'));
    tabReturn();
    expect(
      await screen.findByText('Could Not Refresh. Showing The Last Verified Figures.')
    ).toBeInTheDocument();
    draftKept();
    expect(screen.getByText('Total Players')).toBeInTheDocument();
  });

  it('ignores a member row that is not this agent, a downline or a sub-agent, and floors the rest', async () => {
    mount();
    await screen.findByRole('button', { name: 'Request Credit' });
    const first = svc.getAgents.mock.calls.length;
    for (let row = 0; row < 20; row++) {
      memberRow({ user_id: ids.stranger, agent_id: ids.owner, chip_balance: row });
    }
    await elapse(65_000);
    expect(svc.getAgents.mock.calls.length).toBe(first);
    for (let row = 0; row < 20; row++) {
      memberRow({ user_id: ids.player, agent_id: ids.user, chip_balance: row });
      await elapse(1_000);
    }
    // Twenty downline rows in twenty seconds: one read at once, none queued
    // past the 30 s floor yet.
    expect(svc.getAgents.mock.calls.length).toBe(first + 1);
  });

  it('reads nothing while the tab is hidden and once on return', async () => {
    mount();
    await screen.findByRole('button', { name: 'Request Credit' });
    const first = svc.getAgents.mock.calls.length;
    setVisibility('hidden');
    bus('BALANCE_UPDATED', { source: 'postgres_sync_connected' });
    memberRow({ user_id: ids.player, agent_id: ids.user, chip_balance: 1 });
    await elapse(120_000);
    expect(svc.getAgents.mock.calls.length).toBe(first);
    setVisibility('visible');
    await waitFor(() => expect(svc.getAgents.mock.calls.length).toBe(first + 1));
    await elapse(5_000);
    expect(svc.getAgents.mock.calls.length).toBe(first + 1);
  });
});

describe('Agent Team (AgentDashboardPage)', () => {
  const mount = () =>
    at(`/agent-dashboard?club=${ids.club}`, '/agent-dashboard', <AgentDashboardPage />);
  const commissionReads = () => svc.reads.filter((read) => read.table === 'v_agent_commissions');

  async function loadSeventyCommissions() {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Commissions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Load 50 More' }));
    await screen.findByText('All 70 Commission Rows Loaded');
  }
  const pageKept = () => {
    expect(screen.queryByText('Reading Your Agent Network')).toBeNull();
    expect(screen.getByText('All 70 Commission Rows Loaded')).toBeInTheDocument();
  };

  it('keeps the page and its Load More pages through a balance tick, a tab return and a cashout row', async () => {
    await loadSeventyCommissions();
    const before = commissionReads().length;
    bus('BALANCE_UPDATED', { source: 'postgres_sync_connected' });
    pageKept();
    await waitFor(() => expect(commissionReads().length).toBe(before + 1));
    // The refresh re-read the window already loaded (plus one row to tell
    // whether more exist), not page one.
    expect(commissionReads().at(-1)?.limit).toBe(71);
    pageKept();

    await elapse(31_000);
    tabReturn();
    pageKept();
    await waitFor(() => expect(commissionReads().length).toBe(before + 2));
    pageKept();

    await elapse(31_000);
    act(() =>
      harness.channelHandlers
        .get('cashout_requests')
        ?.forEach((handler) => handler({ eventType: 'INSERT' }))
    );
    pageKept();
    await waitFor(() => expect(commissionReads().length).toBe(before + 3));
    pageKept();
  });

  it('reads nothing while the tab is hidden and once on return', async () => {
    await loadSeventyCommissions();
    const before = commissionReads().length;
    setVisibility('hidden');
    bus('BALANCE_UPDATED', { source: 'postgres_sync_connected' });
    act(() =>
      harness.channelHandlers
        .get('cashout_requests')
        ?.forEach((handler) => handler({ eventType: 'INSERT' }))
    );
    await elapse(120_000);
    expect(commissionReads().length).toBe(before);
    setVisibility('visible');
    await waitFor(() => expect(commissionReads().length).toBe(before + 1));
    pageKept();
  });
});

describe('Agent Management (AgentManagementPage)', () => {
  const mount = () =>
    at(`/clubs/${ids.club}/agents`, '/clubs/:clubId/agents', <AgentManagementPage />);

  async function openTransferDraft() {
    mount();
    await screen.findByText('Agent Alpha');
    fireEvent.click(screen.getByRole('button', { name: 'Transfer' }));
    fireEvent.change(screen.getByLabelText('Transfer Amount Draft'), {
      target: { value: '40' },
    });
  }
  const dialogKept = () => {
    expect(screen.queryByText('Reading The Agent Network')).toBeNull();
    expect(screen.getByLabelText('Transfer Amount Draft')).toHaveValue('40');
    expect(screen.getByText('Agent Alpha')).toBeInTheDocument();
  };

  it('keeps the roster and an open dialog through a member row, a balance tick and CLUB_UPDATED', async () => {
    await openTransferDraft();
    const first = svc.getAgents.mock.calls.length;
    const held = deferred<Agent[]>();
    svc.getAgents.mockReturnValueOnce(held.promise);
    memberRow({ user_id: ids.stranger, chip_balance: 9 });
    dialogKept();
    await waitFor(() => expect(svc.getAgents.mock.calls.length).toBe(first + 1));
    await act(async () => held.resolve([agent()]));
    dialogKept();

    await elapse(31_000);
    bus('BALANCE_UPDATED', { source: 'postgres_sync_connected' });
    dialogKept();
    await waitFor(() => expect(svc.getAgents.mock.calls.length).toBe(first + 2));

    await elapse(31_000);
    bus('CLUB_UPDATED', { clubId: ids.club });
    dialogKept();
    await waitFor(() => expect(svc.getAgents.mock.calls.length).toBe(first + 3));
    dialogKept();
  });

  it('keeps the roster, marked, when a background read fails', async () => {
    await openTransferDraft();
    svc.getAgents.mockRejectedValueOnce(new Error('network'));
    memberRow({ user_id: ids.stranger, chip_balance: 9 });
    expect(
      await screen.findByText('Could Not Refresh. Showing The Last Verified Roster.')
    ).toBeInTheDocument();
    dialogKept();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('floors a stream of member rows, reads nothing while hidden and once on return', async () => {
    mount();
    await screen.findByText('Agent Alpha');
    const first = svc.getAgents.mock.calls.length;
    for (let row = 0; row < 40; row++) {
      memberRow({ user_id: ids.stranger, chip_balance: row });
      await elapse(1_000);
    }
    // Forty rows in forty seconds: the first at once, the next on the floor.
    expect(svc.getAgents.mock.calls.length).toBe(first + 2);
    setVisibility('hidden');
    const hidden = svc.getAgents.mock.calls.length;
    for (let row = 0; row < 10; row++) memberRow({ user_id: ids.stranger, chip_balance: row });
    bus('BALANCE_UPDATED', { source: 'postgres_sync_connected' });
    await elapse(120_000);
    expect(svc.getAgents.mock.calls.length).toBe(hidden);
    setVisibility('visible');
    await waitFor(() => expect(svc.getAgents.mock.calls.length).toBe(hidden + 1));
  });
});

describe('Club Dashboard (ClubDashboard)', () => {
  const mount = async () => {
    at(`/clubs/${ids.club}/dashboard`, '/clubs/:clubId/dashboard', <ClubDashboard />);
    await screen.findAllByText('Shark Club');
  };
  const stats = () => count('ca_club_dashboard_stats');

  it('floors a stream of member rows instead of re-reading back to back', async () => {
    await mount();
    const first = stats();
    for (let row = 0; row < 130; row++) {
      memberRow({ user_id: ids.stranger, chip_balance: row });
      await elapse(500);
    }
    // 65 s of rows: at once, then at 30 s and 60 s. Never one per row.
    expect(stats() - first).toBeLessThanOrEqual(3);
    expect(stats() - first).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('Dashboard Skeleton')).toBeNull();
    expect(screen.getAllByText('Shark Club').length).toBeGreaterThan(0);
  });

  it('still refreshes from a HAND_COMPLETED stream that never goes quiet', async () => {
    await mount();
    const first = stats();
    for (let hand = 0; hand < 35; hand++) {
      bus('HAND_COMPLETED', { clubId: ids.club, tableId: 'table-1' });
      await elapse(1_000);
    }
    expect(stats() - first).toBeGreaterThanOrEqual(1);
    expect(stats() - first).toBeLessThanOrEqual(2);
  });

  it('reads nothing while the tab is hidden and once on return', async () => {
    await mount();
    const first = stats();
    setVisibility('hidden');
    for (let row = 0; row < 20; row++) memberRow({ user_id: ids.stranger, chip_balance: row });
    bus('HAND_COMPLETED', { clubId: ids.club, tableId: 'table-1' });
    await elapse(90_000);
    expect(stats()).toBe(first);
    setVisibility('visible');
    await waitFor(() => expect(stats()).toBe(first + 1));
  });
});

describe('Club Data (ClubDataPage)', () => {
  const mount = async () => {
    at(`/clubs/${ids.club}/data`, '/clubs/:clubId/data', <ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    await screen.findByText('Shark Table One');
  };
  const ledger = () => count('ca_club_data_snapshot_v2');
  const statement = () => count('ca_club_union_invoices');
  const cached = () => Object.keys(sessionStorage).filter((key) => key.startsWith('club_data_swr'));

  it('floors a busy club at the 60 s refresh and keeps its cached views', async () => {
    await mount();
    const firstLedger = ledger();
    const firstStatement = statement();
    const cachedBefore = cached().length;
    expect(cachedBefore).toBeGreaterThan(0);
    for (let second = 0; second < 125; second++) {
      memberRow({ user_id: ids.stranger, chip_balance: second });
      await elapse(1_000);
      expect(screen.getByText('Shark Table One')).toBeInTheDocument();
    }
    // Two minutes of rows: two ledger reads, not one every five seconds.
    expect(ledger() - firstLedger).toBeLessThanOrEqual(2);
    expect(ledger() - firstLedger).toBeGreaterThanOrEqual(1);
    expect(statement() - firstStatement).toBeLessThanOrEqual(2);
    expect(cached().length).toBeGreaterThanOrEqual(cachedBefore);
  });

  it('reads nothing while the tab is hidden, poll included, and once on return', async () => {
    await mount();
    const firstLedger = ledger();
    setVisibility('hidden');
    for (let tick = 0; tick < 5; tick++) {
      memberRow({ user_id: ids.stranger, chip_balance: tick });
      await elapse(60_000);
    }
    expect(ledger()).toBe(firstLedger);
    setVisibility('visible');
    await elapse(1_000);
    expect(ledger()).toBe(firstLedger + 1);
    await elapse(30_000);
    expect(ledger()).toBe(firstLedger + 1);
  });
});

describe('these pages listen only on tables the realtime publication carries', () => {
  const ROOT = join(__dirname, '..');
  const PAGES = [
    'src/pages/SuperAgentDashboard.tsx',
    'src/pages/AgentDashboardPage.tsx',
    'src/pages/AgentManagementPage.tsx',
    'src/pages/club/ClubDashboard.tsx',
    'src/pages/club/ClubDataPage.tsx',
  ];
  // Unpublished in 20260919141903: a join answers SUBSCRIBED and delivers nothing.
  const UNPUBLISHED = ['tables', 'tournaments', 'chip_transactions'];
  const code = (text: string) =>
    text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

  it.each(PAGES)('%s', (page) => {
    const body = code(readFileSync(join(ROOT, page), 'utf8'));
    const subscribed = [...body.matchAll(/table:\s*'([a-z_]+)'/g)].map((match) => match[1]);
    expect(subscribed.filter((table) => UNPUBLISHED.includes(table))).toEqual([]);
  });
});
