/**
 * Regression hardening tests for Agent Operations modals (Wave L):
 * 1. AgentManagementPage -> CommissionHistoryModal passes agent.userId (not agents.id PK) + clubId;
 *    CommissionHistoryModal queries v_agent_commissions with user_id, club_id, limit(200),
 *    request-generation guard, explicit role="alert" error + Retry, dialog semantics, and Escape.
 * 2. PlayerInviteModal resets adding in finally (including { success: false }), enforces addingRef,
 *    sanitizes PostgREST .or() delimiters, guards stale search/invite/copy calls, and blocks
 *    close/backdrop/Escape while busy.
 * 3. AgentManagementPage Create Agent modal enforces creatingRef, blocks close/overlay/Escape
 *    while creating, disables Close/Cancel while busy, and exposes dialog semantics.
 */
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ids = vi.hoisted(() => ({
  clubUuid: 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
  ownerUserId: '10000000-0000-4000-8000-000000000001',
  agentRowPk: '20000000-0000-4000-8000-000000000099',
  agentUserId: '30000000-0000-4000-8000-000000000007',
  candidateUserId: '40000000-0000-4000-8000-000000000012',
}));

const mocks = vi.hoisted(() => {
  const toastSuccess = vi.fn();
  const toastError = vi.fn();
  const toastInfo = vi.fn();
  const toastWarning = vi.fn();
  return {
    fromHandler: vi.fn(),
    rpcHandler: vi.fn(),
    getSession: vi.fn(),
    getAgents: vi.fn(),
    createAgent: vi.fn(),
    attachPlayerToAgent: vi.fn(),
    reversibleDistributions: vi.fn(),
    eligibleMembers: vi.fn(),
    copyText: vi.fn(),
    getMyInviteLink: vi.fn(),
    reportError: vi.fn(),
    toastError,
    toastSuccess,
    toastApi: {
      success: toastSuccess,
      error: toastError,
      info: toastInfo,
      warning: toastWarning,
    },
    commissionModalProps: [] as Array<Record<string, unknown>>,
    captureCommissionModalProps: false,
  };
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (...args: unknown[]) => mocks.fromHandler(...args),
    rpc: (...args: unknown[]) => mocks.rpcHandler(...args),
    auth: {
      getSession: (...args: unknown[]) => mocks.getSession(...args),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
    channel: () => ({ on: () => ({ subscribe: () => undefined }), subscribe: () => undefined }),
    removeChannel: () => undefined,
  },
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: ids.ownerUserId }, isHydrating: false }),
}));

vi.mock('../../src/hooks/usePlayerPreference', () => ({
  usePlayerPreference: <T,>(_key: string, initial: T) => useState<T>(initial),
}));

vi.mock('../../src/hooks/useVisibilityRefresh', () => ({
  useVisibilityRefresh: () => undefined,
}));

vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscriptions: () => undefined,
  useMasterBusSubscription: () => undefined,
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    emit: vi.fn(),
    subscribe: () => () => undefined,
    subscribeDebounced: () => () => undefined,
    getOrCreateChannel: () => ({
      on: () => ({ subscribe: () => undefined }),
      subscribe: () => undefined,
    }),
    removeRegisteredChannel: () => undefined,
    registerChannelFactory: () => undefined,
    removeChannelFactory: () => undefined,
  },
}));

vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUID: async (id: string) => (id === 'kings-club' ? ids.clubUuid : id),
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: (...args: unknown[]) => mocks.reportError(...args),
}));

vi.mock('../../src/lib/share', () => ({
  copyText: (...args: unknown[]) => mocks.copyText(...args),
}));

vi.mock('../../src/services/ClubInviteService', () => ({
  getMyInviteLink: (...args: unknown[]) => mocks.getMyInviteLink(...args),
}));

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => mocks.toastApi,
}));

vi.mock('../../src/services/AgentService', () => ({
  AgentService: {
    getAgents: (...args: unknown[]) => mocks.getAgents(...args),
    createAgent: (...args: unknown[]) => mocks.createAgent(...args),
    attachPlayerToAgent: (...args: unknown[]) => mocks.attachPlayerToAgent(...args),
    reversibleDistributions: (...args: unknown[]) => mocks.reversibleDistributions(...args),
    updateAgentStatus: vi.fn(),
    updateAgentRole: vi.fn(),
    claimBackDistribution: vi.fn(),
  },
}));

vi.mock('../../src/services/MembershipService', () => ({
  MembershipService: {
    getEligibleForPromotion: (...args: unknown[]) => mocks.eligibleMembers(...args),
  },
}));

vi.mock('../../src/components/ops/useArenaClubName', () => ({
  ARENA_NO_CLUB_NAME: ' ',
  useArenaClubName: () => 'Kings Club',
}));

vi.mock('../../src/components/console/SpadeConsole', () => ({
  SpadeConsole: ({ children, title, titleId, onClose, closeDisabled }: any) => (
    <div>
      <h2 id={titleId}>{title}</h2>
      {onClose && (
        <button type="button" aria-label="Console Close" disabled={closeDisabled} onClick={onClose}>
          X
        </button>
      )}
      {children}
    </div>
  ),
}));

vi.mock('../../src/components/agent/ChipTransferModal', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentTree', () => ({ default: () => null }));
vi.mock('../../src/components/agent/DistributionHistory', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentAnalyticsDashboard', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentCommissionDashboard', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentAssignmentPanel', () => ({ default: () => null }));
vi.mock('../../src/components/agent/AgentCashoutPanel', () => ({ default: () => null }));
vi.mock('../../src/components/admin/PlayerSearch', () => ({ PlayerSearch: () => null }));

import CommissionHistoryModal from '../../src/components/agent/CommissionHistoryModal';
import PlayerInviteModal from '../../src/components/agent/PlayerInviteModal';
import AgentManagementPage from '../../src/pages/AgentManagementPage';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.commissionModalProps = [];
  mocks.captureCommissionModalProps = false;
  mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
  mocks.copyText.mockResolvedValue(true);
  mocks.reversibleDistributions.mockResolvedValue([]);
  mocks.rpcHandler.mockResolvedValue({ data: null, error: null });
  mocks.eligibleMembers.mockResolvedValue([
    {
      id: 'mem-1',
      userId: ids.candidateUserId,
      displayName: 'Eligible Player',
      role: 'player',
      status: 'active',
    },
  ]);
  mocks.getAgents.mockResolvedValue([
    {
      id: ids.agentRowPk,
      userId: ids.agentUserId,
      clubId: ids.clubUuid,
      role: 'agent',
      status: 'active',
      commissionRate: 0.3,
      playerRakebackRate: 0.1,
      creditLimit: 0,
      creditUsed: 0,
      isPrepaid: true,
      businessBalance: 500,
      playerBalance: 100,
      promoBalance: 0,
      totalPlayers: 3,
      activePlayerCount: 2,
      subAgentCount: 0,
      weeklyRakeGenerated: 0,
      lifetimeEarnings: 0,
      displayName: 'Agent Alpha',
      joinedAt: '2026-09-14T09:00:00Z',
    },
  ]);
});

afterEach(() => {
  cleanup();
});

describe('Bug 1: CommissionHistoryModal query scoping, race guards, error UI & AgentManagementPage wiring', () => {
  it('calls get_club_agent_commission_history RPC with club, agent, since, limit(200), dialog semantics, and Escape', async () => {
    mocks.rpcHandler.mockResolvedValue({
      data: [
        {
          id: 'c-1',
          created_at: new Date().toISOString(),
          source_type: 'rake',
          amount: 250,
          notes: 'Hand rakeback',
          settled_at: null,
        },
      ],
      error: null,
    });

    const onClose = vi.fn();
    render(
      <CommissionHistoryModal
        isOpen
        onClose={onClose}
        agentId={ids.agentUserId}
        agentName="Agent Alpha"
        clubId={ids.clubUuid}
      />
    );

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'commission-history-title');

    await screen.findByText('Hand rakeback');

    expect(mocks.rpcHandler).toHaveBeenCalledWith('get_club_agent_commission_history', {
      p_club_id: ids.clubUuid,
      p_agent_user_id: ids.agentUserId,
      p_since: expect.any(String),
      p_limit: 200,
    });
    expect(mocks.fromHandler).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('falls back to direct v_agent_commissions query only when RPC returns PGRST202 (function not found)', async () => {
    mocks.rpcHandler.mockResolvedValue({
      data: null,
      error: {
        code: 'PGRST202',
        message:
          'Could not find the function public.get_club_agent_commission_history in the schema cache',
      },
    });

    const calls: Array<{ method: string; args: unknown[] }> = [];
    mocks.fromHandler.mockImplementation((table: string) => {
      calls.push({ method: 'from', args: [table] });
      const chain: Record<string, any> = {};
      for (const m of ['select', 'eq', 'order', 'limit', 'gte']) {
        chain[m] = (...args: unknown[]) => {
          calls.push({ method: m, args });
          return chain;
        };
      }
      chain.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve({
          data: [
            {
              id: 'c-fallback',
              created_at: new Date().toISOString(),
              source_type: 'rake',
              amount: 175,
              notes: 'Fallback view entry',
              settled_at: null,
            },
          ],
          error: null,
        }).then(resolve);
      return chain;
    });

    render(
      <CommissionHistoryModal
        isOpen
        onClose={vi.fn()}
        agentId={ids.agentUserId}
        agentName="Agent Alpha"
        clubId={ids.clubUuid}
      />
    );

    await screen.findByText('Fallback view entry');
    expect(mocks.rpcHandler).toHaveBeenCalledWith('get_club_agent_commission_history', {
      p_club_id: ids.clubUuid,
      p_agent_user_id: ids.agentUserId,
      p_since: expect.any(String),
      p_limit: 200,
    });
    expect(calls).toContainEqual({ method: 'from', args: ['v_agent_commissions'] });
    expect(calls).toContainEqual({ method: 'eq', args: ['user_id', ids.agentUserId] });
    expect(calls).toContainEqual({ method: 'eq', args: ['club_id', ids.clubUuid] });
    expect(calls).toContainEqual({ method: 'limit', args: [200] });
  });

  it('renders an explicit role="alert" error banner with Retry on RPC permission/network failure without silent fallback', async () => {
    let attempt = 0;
    mocks.rpcHandler.mockImplementation(() => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.resolve({
          data: null,
          error: {
            code: '42501',
            message: 'not authorized to view agent commission history for this club',
          },
        });
      }
      return Promise.resolve({
        data: [
          {
            id: 'c-recovered',
            created_at: new Date().toISOString(),
            source_type: 'rake',
            amount: 420,
            notes: 'Recovered entry',
            settled_at: null,
          },
        ],
        error: null,
      });
    });

    render(
      <CommissionHistoryModal
        isOpen
        onClose={vi.fn()}
        agentId={ids.agentUserId}
        agentName="Agent Alpha"
        clubId={ids.clubUuid}
      />
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Could Not Load Commission History/i);
    // Permission error must NOT fall back silently to direct v_agent_commissions
    expect(mocks.fromHandler).not.toHaveBeenCalled();
    // Summary rows must not show bogus $0 while error is displayed
    expect(screen.queryByText('Total Earned')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Recovered entry');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Total Earned')).toBeInTheDocument();
  });

  it('discards stale responses when dateRange switches rapidly', async () => {
    const first = deferred<{ data: unknown[]; error: null }>();
    const second = deferred<{ data: unknown[]; error: null }>();
    let callCount = 0;

    mocks.rpcHandler.mockImplementation(() => {
      callCount += 1;
      return callCount === 1 ? first.promise : second.promise;
    });

    render(
      <CommissionHistoryModal
        isOpen
        onClose={vi.fn()}
        agentId={ids.agentUserId}
        agentName="Agent Alpha"
        clubId={ids.clubUuid}
      />
    );

    await waitFor(() => expect(callCount).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Week' }));
    await waitFor(() => expect(callCount).toBe(2));

    await act(async () => {
      second.resolve({
        data: [
          {
            id: 'c-new',
            created_at: new Date().toISOString(),
            source_type: 'rake',
            amount: 100,
            notes: 'Latest Week Row',
            settled_at: null,
          },
        ],
        error: null,
      });
    });
    await screen.findByText('Latest Week Row');

    // Now the stale first request resolves; it must NOT overwrite the newer Week response
    await act(async () => {
      first.resolve({
        data: [
          {
            id: 'c-old',
            created_at: new Date().toISOString(),
            source_type: 'rake',
            amount: 999,
            notes: 'Stale Month Row',
            settled_at: null,
          },
        ],
        error: null,
      });
    });

    expect(screen.getByText('Latest Week Row')).toBeInTheDocument();
    expect(screen.queryByText('Stale Month Row')).not.toBeInTheDocument();
  });

  it('AgentManagementPage passes agent.userId (not agent.id PK) and clubId when opening History', async () => {
    mocks.fromHandler.mockImplementation(() => {
      const chain: Record<string, any> = {};
      for (const m of ['select', 'eq', 'order', 'limit', 'gte', 'in', 'is', 'neq', 'not', 'or']) {
        chain[m] = () => chain;
      }
      chain.maybeSingle = () => Promise.resolve({ data: { role: 'owner' }, error: null });
      chain.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve);
      return chain;
    });

    render(
      <MemoryRouter initialEntries={[`/clubs/${ids.clubUuid}/agents`]}>
        <Routes>
          <Route path="/clubs/:clubId/agents" element={<AgentManagementPage />} />
        </Routes>
      </MemoryRouter>
    );

    const historyBtn = await screen.findByRole('button', { name: 'History' });
    fireEvent.click(historyBtn);

    await waitFor(() => {
      expect(mocks.rpcHandler).toHaveBeenCalledWith('get_club_agent_commission_history', {
        p_club_id: ids.clubUuid,
        p_agent_user_id: ids.agentUserId,
        p_since: expect.any(String),
        p_limit: 200,
      });
    });
    expect(mocks.rpcHandler).not.toHaveBeenCalledWith(
      'get_club_agent_commission_history',
      expect.objectContaining({ p_agent_user_id: ids.agentRowPk })
    );
  });
});

describe('Bug 2: PlayerInviteModal finally reset, PostgREST sanitization, race guards & close lock', () => {
  it('resets adding state in finally when attachPlayerToAgent returns { success: false } and blocks duplicate clicks & close while busy', async () => {
    const attachDeferred = deferred<{ success: boolean; error?: string }>();
    mocks.attachPlayerToAgent.mockReturnValue(attachDeferred.promise);

    mocks.fromHandler.mockImplementation((table: string) => {
      const chain: Record<string, any> = {};
      for (const m of ['select', 'or', 'limit', 'eq']) chain[m] = () => chain;
      chain.then = (resolve: (v: unknown) => unknown) => {
        if (table === 'profiles') {
          return Promise.resolve({
            data: [{ id: 'p-1', username: 'alice', display_name: 'Alice' }],
            error: null,
          }).then(resolve);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve);
      };
      return chain;
    });

    const onClose = vi.fn();
    render(
      <PlayerInviteModal
        isOpen
        onClose={onClose}
        agentUserId={ids.agentUserId}
        clubId={ids.clubUuid}
      />
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'player-invite-title');

    fireEvent.change(screen.getByLabelText('Search By Username'), { target: { value: 'alice' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));

    const addBtn = await screen.findByRole('button', { name: 'Add' });
    fireEvent.click(addBtn);
    // Re-click immediately while in flight — addingRef must block duplicate call
    fireEvent.click(screen.getByRole('button', { name: 'Adding' }));
    expect(mocks.attachPlayerToAgent).toHaveBeenCalledTimes(1);

    // Close via Escape, backdrop, and Close buttons must all be blocked while adding
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(dialog.parentElement!);
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Console Close' })).toBeDisabled();
    expect(onClose).not.toHaveBeenCalled();

    // Resolve with { success: false } — Add button must NOT stay stuck on "Adding"
    await act(async () => {
      attachDeferred.resolve({ success: false, error: 'Already in another downline' });
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Add' })).not.toBeDisabled();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Already in another downline');

    // Now idle: Escape closes the modal
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('strips PostgREST .or() delimiters from searchQuery and discards out-of-order search results', async () => {
    const orFilters: string[] = [];
    const firstSearch = deferred<{ data: unknown[]; error: null }>();
    const secondSearch = deferred<{ data: unknown[]; error: null }>();
    let profileCalls = 0;

    mocks.fromHandler.mockImplementation((table: string) => {
      const chain: Record<string, any> = {};
      for (const m of ['select', 'limit', 'eq']) chain[m] = () => chain;
      chain.or = (expr: string) => {
        orFilters.push(expr);
        return chain;
      };
      chain.then = (resolve: (v: unknown) => unknown) => {
        if (table === 'profiles') {
          profileCalls += 1;
          const p = profileCalls === 1 ? firstSearch.promise : secondSearch.promise;
          return p.then(resolve);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve);
      };
      return chain;
    });

    render(
      <PlayerInviteModal
        isOpen
        onClose={vi.fn()}
        agentUserId={ids.agentUserId}
        clubId={ids.clubUuid}
      />
    );

    const input = screen.getByLabelText('Search By Username');

    // Delimiter-only input should not even hit PostgREST
    fireEvent.change(input, { target: { value: ',()*"%' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(orFilters).toHaveLength(0);

    // Input containing PostgREST delimiters must be stripped before interpolation
    fireEvent.change(input, { target: { value: 'bob,(evil)%*' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(orFilters).toHaveLength(1));
    expect(orFilters[0]).toBe(
      'username.ilike.%bobevil%,display_name.ilike.%bobevil%,alias.ilike.%bobevil%'
    );

    // Trigger a second search via Enter while the first search is still in flight
    fireEvent.change(input, { target: { value: 'charlie' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(profileCalls).toBe(2));

    await act(async () => {
      secondSearch.resolve({
        data: [{ id: 'p-2', username: 'charlie', alias: 'Charlie' }],
        error: null,
      });
    });
    await screen.findByText('Charlie');

    // Stale first search settles after second — must be discarded
    await act(async () => {
      firstSearch.resolve({
        data: [{ id: 'p-1', username: 'bobevil', alias: 'Stale Bob' }],
        error: null,
      });
    });
    expect(screen.getByText('Charlie')).toBeInTheDocument();
    expect(screen.queryByText('Stale Bob')).not.toBeInTheDocument();
  });
});

describe('Bug 3: AgentManagementPage Create Agent modal re-entry lock, close guard & dialog semantics', () => {
  it('blocks double-submit, overlay click, Close button, Cancel button, and Escape while creating', async () => {
    const createDeferred = deferred<any>();
    mocks.createAgent.mockReturnValue(createDeferred.promise);

    mocks.fromHandler.mockImplementation(() => {
      const chain: Record<string, any> = {};
      for (const m of ['select', 'eq', 'order', 'limit', 'gte', 'in', 'is', 'neq', 'not', 'or']) {
        chain[m] = () => chain;
      }
      chain.maybeSingle = () => Promise.resolve({ data: { role: 'owner' }, error: null });
      chain.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve);
      return chain;
    });

    render(
      <MemoryRouter initialEntries={[`/clubs/${ids.clubUuid}/agents`]}>
        <Routes>
          <Route path="/clubs/:clubId/agents" element={<AgentManagementPage />} />
        </Routes>
      </MemoryRouter>
    );

    const addAgentBtn = await screen.findByRole('button', { name: 'Add Agent' });
    fireEvent.click(addAgentBtn);

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'create-agent-modal-title');

    // Select an eligible member inside the modal once the async getEligibleMembers list renders.
    // Query within(dialog) AFTER the option mounts so we never grab an outer page combobox
    // while `isLoadingMembers` is still true.
    const modal = within(dialog);
    await modal.findByRole('option', { name: /Eligible Player/ });
    const select = modal.getByRole('combobox');
    fireEvent.change(select, { target: { value: ids.candidateUserId } });

    const submitBtn = modal.getByRole('button', { name: 'Create Agent' });
    await waitFor(() => expect(submitBtn).toBeEnabled());
    fireEvent.click(submitBtn);
    // Rapid second click must be ignored by creatingRef + disabled state
    fireEvent.click(await modal.findByRole('button', { name: 'Creating...' }));
    expect(mocks.createAgent).toHaveBeenCalledTimes(1);

    // Overlay click, Escape, × Close, and Cancel must NOT close the dialog mid-create
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.click(dialog.parentElement!);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Finish creating
    await act(async () => {
      createDeferred.resolve({
        id: 'agent-new-pk',
        userId: ids.candidateUserId,
        clubId: ids.clubUuid,
        role: 'agent',
        status: 'active',
        commissionRate: 0.5,
        playerRakebackRate: 0,
        creditLimit: 0,
        creditUsed: 0,
        isPrepaid: true,
        businessBalance: 0,
        playerBalance: 0,
        promoBalance: 0,
        totalPlayers: 0,
        activePlayerCount: 0,
        subAgentCount: 0,
        weeklyRakeGenerated: 0,
        lifetimeEarnings: 0,
        displayName: 'Eligible Player',
        joinedAt: '2026-12-06T00:00:00Z',
      });
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Reopen and verify Escape closes when idle
    fireEvent.click(screen.getByRole('button', { name: 'Add Agent' }));
    await screen.findByRole('dialog');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
