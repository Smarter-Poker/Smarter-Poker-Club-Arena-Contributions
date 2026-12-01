import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Profiler } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  actor: { user: { id: '00000000-0000-0000-0000-000000000042' } },
  toast: vi.fn(),
  workspaceRead: null as Promise<unknown> | null,
  workspaceWrite: vi.fn(),
  page: vi.fn(),
  summary: vi.fn(),
  period: vi.fn(),
  channel: null as null | {
    onPayload: (payload: unknown) => void;
    restartKey?: number;
    onSubscriptionError?: (status: string) => void;
    onSubscriptionStatus?: (status: string) => void;
  },
  audit: null as null | {
    onPayload: (payload: unknown) => void;
    restartKey?: number;
    enabled?: boolean;
    onSubscriptionStatus?: (status: string) => void;
    onSubscriptionError?: (status: string) => void;
  },
  record: null as null | {
    onSubscriptionError?: (status: string) => void;
    onSubscriptionStatus?: (status: string) => void;
  },
  wallet: null as null | {
    restartKey?: number;
    onSubscriptionError?: (status: string) => void;
    onSubscriptionStatus?: (status: string) => void;
  },
  bus: null as null | ((payload: { clubId: string }) => void),
  aborts: 0,
  searches: [] as string[],
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => f.actor }));
vi.mock('../../src/hooks/useProfilePresence', () => ({ useOnlineNow: () => new Set() }));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscriptions: (events: string[], callback: typeof f.bus) => {
    if (!events.includes('BALANCE_UPDATED')) f.bus = callback;
  },
}));
vi.mock('../../src/hooks/useMasterBusChannel', () => ({
  useMasterBusChannel: (config: NonNullable<typeof f.channel> & { table: string }) => {
    if (config.table === 'audit_trail') f.audit = config;
    else f.channel = config;
  },
}));
// Private wallet delivery is covered by the dedicated wallet-update cases.
vi.mock('../../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: (
    config: NonNullable<typeof f.wallet> & { channelName?: string }
  ) => {
    if (config.channelName?.startsWith('club-roster:')) f.record = config;
    else if (config.channelName?.startsWith('club-roster-wallet:')) f.wallet = config;
  },
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => f.toast }));
vi.mock('../../src/utils/strictClubIdResolver', () => ({
  resolveClubUUIDStrict: async () => '00000000-0000-0000-0000-000000000043',
  ClubNotFoundError: class extends Error {},
}));
vi.mock('../../src/services/ClubRosterService', () => ({
  default: { getRosterPage: f.page, getSummary: f.summary, getMembersWinLoss: f.period },
}));
vi.mock('../../src/lib/rosterWorkspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/rosterWorkspace')>();
  return {
    ...actual,
    loadRosterWorkspace: (...args: Parameters<typeof actual.loadRosterWorkspace>) =>
      f.workspaceRead ?? actual.loadRosterWorkspace(...args),
    writeRosterWorkspace: (...args: Parameters<typeof actual.writeRosterWorkspace>) => {
      f.workspaceWrite(...args);
      return actual.writeRosterWorkspace(...args);
    },
  };
});
import * as rosterLive from '../../src/hooks/useRosterLiveOrder';
import { PlayerSearchService } from '../../src/services/PlayerSearchService';
import ClubMembersPage, {
  MemberRow,
  REALTIME_INTERRUPTION_NOTICE_MS,
  liveRosterRefreshPolicy,
} from '../../src/pages/ClubMembersPage';

/** A channel interruption is announced once it has lasted this long on screen. */
async function outlastRoutineRejoin() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(REALTIME_INTERRUPTION_NOTICE_MS);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  f.actor = { user: { id: '00000000-0000-0000-0000-000000000042' } };
  f.workspaceRead = null;
  f.workspaceWrite.mockClear();
  f.aborts = 0;
  f.searches = [];
  f.page.mockReset();
  f.summary.mockReset();
  f.period.mockResolvedValue(new Map());
  localStorage.clear();
  sessionStorage.clear();
  f.summary.mockResolvedValue({
    viewer_role: 'player',
    capabilities: {
      can_view_financials: false,
      can_export: false,
      can_manage_members: false,
      can_view_notes: false,
    },
    counts: { total: 0, online: 0, seated: 0, agents: 0, admins: 0 },
    data_version: null,
    page_size: 80,
  });
  f.page.mockImplementation((_club: string, query: { search: string; signal: AbortSignal }) => {
    f.searches.push(query.search);
    return new Promise((resolve, reject) => {
      const aborted = () => {
        clearTimeout(timer);
        f.aborts++;
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const timer = setTimeout(() => {
        query.signal.removeEventListener('abort', aborted);
        resolve({ items: [], next_cursor: null, has_more: false, filtered_total: 0 });
      }, 100);
      query.signal.addEventListener('abort', aborted, { once: true });
    });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('retries failed subscriptions without restarting healthy feeds', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  act(() => {
    f.channel?.onSubscriptionStatus?.('SUBSCRIBED');
    f.wallet?.onSubscriptionStatus?.('SUBSCRIBED');
    f.record?.onSubscriptionStatus?.('SUBSCRIBED');
    f.channel?.onSubscriptionError?.('TIMED_OUT');
  });
  // A routine rejoin is not announced; one that lasts is, with its retry.
  expect(screen.queryByRole('button', { name: 'Retry Live Sync' })).not.toBeInTheDocument();
  await outlastRoutineRejoin();
  fireEvent.click(screen.getByRole('button', { name: 'Retry Live Sync' }));
  expect(f.channel?.restartKey).toBe(1);
  expect(f.wallet?.restartKey ?? 0).toBe(0);
  expect(f.audit?.restartKey ?? 0).toBe(0);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  act(() => f.channel?.onSubscriptionStatus?.('SUBSCRIBED'));
  expect(screen.queryByRole('button', { name: 'Refresh', exact: true })).not.toBeInTheDocument();
  expect(f.channel?.restartKey).toBe(1);
  expect(f.wallet?.restartKey ?? 0).toBe(0);
});

it('retires an audit failure when the viewer no longer has audit access', async () => {
  const summary = (role: string) => ({
    viewer_role: role,
    capabilities: {
      can_view_financials: false,
      can_export: false,
      can_manage_members: false,
      can_view_notes: false,
    },
    counts: { total: 0, online: 0, seated: 0, agents: 0, admins: 0 },
    data_version: null,
    page_size: 80,
  });
  f.summary.mockResolvedValue(summary('owner'));
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(f.audit?.enabled).toBe(true);
  act(() => {
    f.channel?.onSubscriptionStatus?.('SUBSCRIBED');
    f.wallet?.onSubscriptionStatus?.('SUBSCRIBED');
    f.record?.onSubscriptionStatus?.('SUBSCRIBED');
    f.audit?.onSubscriptionError?.('TIMED_OUT');
  });
  await outlastRoutineRejoin();
  expect(screen.getByRole('button', { name: 'Retry Live Sync' })).toBeInTheDocument();
  f.summary.mockResolvedValue(summary('player'));
  fireEvent.click(screen.getByRole('button', { name: 'Retry Live Sync' }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(f.audit?.enabled).toBe(false);
  expect(screen.queryByRole('button', { name: 'Retry Live Sync' })).not.toBeInTheDocument();
});

it('shows one Player Management title and direct roster controls without a tools switch', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(110);
  });
  expect(screen.queryByRole('button', { name: /^(Simple|Advanced)$/ })).toBeNull();
  const mast = screen
    .getByRole('heading', { level: 1, name: 'Player Management' })
    .closest('.arena-workspace-mast');
  expect(mast).toBeVisible();
  expect(mast).not.toHaveTextContent('Member Directory');
  const help = screen.getByRole('button', { name: 'Page Help' });
  expect(mast).toContainElement(help);
  expect(screen.queryByText(/Find Any Member, Read Their Live Club Status/)).toBeNull();
  fireEvent.click(help);
  expect(screen.getByRole('dialog', { name: 'Player Management' })).toHaveTextContent(
    'Find Any Member, Read Their Live Club Status'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Close Help' }));
  expect(help).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Sort And Roster Tools' })).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Find A Player' })).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Filter Players' })).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Sort Players' })).toBeVisible();
  expect(screen.getByLabelText('Player Management Live Summary')).toHaveTextContent(
    'Total Members'
  );
  expect(screen.queryByRole('button', { name: 'Export CSV' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'King' } });
  expect(screen.getByRole('searchbox')).toHaveValue('King');
  expect(screen.queryByRole('link', { name: 'Applicants' })).not.toBeInTheDocument();
});

it('routes Simple agent and role grouping controls through the existing server query', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(110);
  });

  fireEvent.click(screen.getByRole('button', { name: 'Agents' }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(110);
  });
  expect(f.page.mock.calls.at(-1)?.[1].filter).toBe('agents');
  const sortBeforeGrouping = f.page.mock.calls.at(-1)?.[1].sort;
  fireEvent.click(screen.getByRole('button', { name: 'Group By Role' }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(110);
  });
  expect(f.page.mock.calls.at(-1)?.[1].sort).toBe('hierarchy');
  fireEvent.click(screen.getByRole('button', { name: 'Group By Role' }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(110);
  });
  // Off returns to the sort it replaced (Active Now by default since
  // 2026-11-12), never to Name (A To Z) (2026-12-01).
  expect(sortBeforeGrouping).toBe('activity');
  expect(f.page.mock.calls.at(-1)?.[1].sort).toBe(sortBeforeGrouping);
});

it('labels lifetime fee criteria Overall while preserving current-week display and query values', async () => {
  f.summary.mockResolvedValue({
    viewer_role: 'owner',
    capabilities: { can_view_financials: true },
    counts: { total: 0, online: 0, seated: 0, agents: 0, admins: 0 },
    page_size: 80,
  });
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });

  expect(screen.getByRole('combobox', { name: 'Win And Loss Period' })).toHaveValue('week');
  expect(screen.getByRole('combobox', { name: 'Sort Players' })).toHaveValue('activity');
  expect(screen.getByRole('option', { name: 'Overall Fees 100+' })).toHaveValue('high_fees');
  expect(screen.getByRole('option', { name: 'Most Overall Fees' })).toHaveValue('fees');
  fireEvent.change(screen.getByRole('combobox', { name: 'Filter Players' }), {
    target: { value: 'high_fees' },
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Sort Players' }), {
    target: { value: 'fees' },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(f.page.mock.calls.at(-1)?.[1]).toMatchObject({ filter: 'high_fees', sort: 'fees' });
  expect(screen.getByRole('combobox', { name: 'Win And Loss Period' })).toHaveValue('week');
  expect(
    screen.getByText('No Visible Players Have Recorded At Least 100 In Overall Fees.')
  ).toBeInTheDocument();
});

it('shows authorized period fees and player wallet, and opens the existing management route', async () => {
  f.period.mockResolvedValue(
    new Map([['player-1', { cash: 0, mtt: 0, net: 0, fees: 12345, downline_fees: 0 }]])
  );
  f.page.mockResolvedValue({
    items: [
      {
        user_id: 'player-1',
        alias: 'KingFish45',
        player_number: '3258017',
        role: 'player',
        player_wallet: 98765,
        total_fees: 12345,
        can_view_financials: true,
      },
    ],
    has_more: false,
    next_cursor: null,
    filtered_total: 1,
  });
  f.summary.mockResolvedValue({
    viewer_role: 'owner',
    capabilities: {
      can_view_financials: true,
      can_export: true,
      can_manage_members: true,
      can_view_notes: true,
    },
    counts: { total: 1, online: 0, seated: 0, agents: 0, admins: 0 },
    data_version: null,
    page_size: 80,
  });
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
        <Route path="/clubs/:clubId/members/:userId" element={<p>Player Management Record</p>} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(110);
  });
  expect(screen.getByText('12,345.00')).toBeInTheDocument();
  expect(screen.getByText('Fees This Week')).toBeInTheDocument();
  expect(screen.queryByText('98.7K')).not.toBeInTheDocument();
  expect(screen.getByText('Wallet Balance 98,765.00')).toBeInTheDocument();
  expect(screen.getByText(/ID: 3258017/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Applicants' })).toHaveAttribute(
    'href',
    '/clubs/shark-club/applicants'
  );
  fireEvent.click(screen.getByRole('button', { name: /Open KingFish45/ }));
  expect(screen.getByText('Player Management Record')).toBeInTheDocument();
});

it.each(['Watch River At Table, Test Table', 'Watch At Table, Test Table'])(
  'keeps the selected destination when leaving the directory while %s is pending',
  async (button) => {
    const seat = {
      user_id: 'player-1',
      table_id: 'test-table',
      tournament_id: null,
      username: 'river',
      alias: 'River',
      name: 'Test Table',
      stakes: '1/2',
      is_tournament: false,
      avatar_url: null,
    };
    const live = vi.spyOn(rosterLive, 'useClubLiveSeats').mockReturnValue({
      known: true,
      byUser: new Map([[seat.user_id, [seat]]]),
      seats: [seat],
    });
    let deliver!: () => void;
    const access = vi.spyOn(PlayerSearchService, 'getTableWatchAccess').mockImplementation(
      () =>
        new Promise((resolve) => {
          deliver = () =>
            resolve({ found: true, table_id: seat.table_id, can_watch: true, action: 'watch' });
        })
    );
    try {
      f.page.mockResolvedValue({
        items: [{ ...seat, role: 'player', can_view_financials: false }],
        filtered_total: 1,
        has_more: false,
      });
      function Path() {
        return <output>{useLocation().pathname}</output>;
      }
      render(
        <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
          <Link to="/elsewhere">Leave Directory</Link>
          <Routes>
            <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
            <Route path="*" element={<Path />} />
          </Routes>
        </MemoryRouter>
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      fireEvent.click(screen.getByRole('button', { name: button, exact: true }));
      expect(access).toHaveBeenCalledWith(seat.table_id, seat.user_id);
      fireEvent.click(screen.getByRole('link', { name: 'Leave Directory' }));
      await act(async () => deliver());
      expect(screen.getByRole('status')).toHaveTextContent('/elsewhere');
    } finally {
      access.mockRestore();
      live.mockRestore();
    }
  }
);

it('uses each available roster filter/sort and financial display option for the chosen member', async () => {
  const member = {
    user_id: 'player-options',
    alias: 'Options',
    role: 'agent',
    can_view_financials: true,
    player_wallet: 41,
    agent_wallet: 65,
    downline_total: 3,
    last_login: '2026-01-05T12:00:00Z',
  };
  f.summary.mockResolvedValue({
    viewer_role: 'agent',
    capabilities: { can_view_financials: true },
    counts: { total: 1, online: 0, seated: 0, agents: 1, admins: 0 },
  });
  f.page.mockResolvedValue({
    items: [member],
    filtered_total: 1,
    next_cursor: null,
    has_more: false,
  });
  const feesByPeriod: Record<string, number> = { today: 11, week: 22, month: 33, overall: 44 };
  f.period.mockImplementation(
    async (_club, _ids, period) =>
      new Map([[member.user_id, { fees: feesByPeriod[period], net: 1 }]])
  );
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
  await settle();
  const filter = screen.getByRole('combobox', { name: 'Filter Players' });
  const sort = screen.getByRole('combobox', { name: 'Sort Players' });
  for (const choice of [
    'mine',
    'seated',
    'online',
    'agents',
    'admins',
    'inactive_30',
    'inactive_60',
    'inactive_90',
    'high_fees',
  ]) {
    fireEvent.change(filter, { target: { value: choice } });
    await settle();
    expect(f.page.mock.calls.at(-1)?.[1].filter).toBe(choice);
  }
  fireEvent.click(screen.getByRole('button', { name: /Clear Filter/ }));
  await settle();
  expect(f.page.mock.calls.at(-1)?.[1].filter).toBe('all');
  for (const choice of [
    'newest',
    'oldest',
    'hierarchy',
    'name',
    'downlines',
    'wallet',
    'fees',
    'activity',
  ]) {
    fireEvent.change(sort, { target: { value: choice } });
    await settle();
    expect(f.page.mock.calls.at(-1)?.[1].sort).toBe(choice);
  }
  fireEvent.click(screen.getByText('Columns', { selector: 'summary' }));
  for (const [label, value] of [
    ['Fees', 'Fees This Week'],
    ['Downlines', 'Downlines 3'],
    ['Wallets', 'Agent Wallet 65.00'],
    ['Activity', /Seen /],
  ] as const) {
    const choice = screen.getByRole('checkbox', { name: label, exact: true }) as HTMLInputElement;
    if (!choice.checked) fireEvent.click(choice);
    expect(screen.getByText(value)).toBeInTheDocument();
    fireEvent.click(choice);
    expect(screen.queryByText(value)).not.toBeInTheDocument();
  }
  fireEvent.click(screen.getByRole('checkbox', { name: 'Fees', exact: true }));
  const periods = screen.getByRole('combobox', { name: 'Win And Loss Period' });
  for (const [period, label, amount] of [
    ['today', 'Fees Today', '11.00'],
    ['month', 'Fees This Month', '33.00'],
    ['overall', 'Fees Overall', '44.00'],
    ['week', 'Fees This Week', '22.00'],
  ]) {
    fireEvent.change(periods, { target: { value: period } });
    await settle();
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByText(amount)).toBeInTheDocument();
  }
});

it('keeps roster query reads usable without a refresh control', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(screen.queryByRole('button', { name: 'Refresh', exact: true })).not.toBeInTheDocument();
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'pending' } });
  fireEvent.change(search, { target: { value: '' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  const calls = f.page.mock.calls.length;
  fireEvent.change(search, { target: { value: 'King' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(f.page.mock.calls.length).toBe(calls + 1);
  expect(f.page.mock.calls.at(-1)?.[1].search).toBe('King');
});

it('requires every enabled roster feed to acknowledge before reporting connected', async () => {
  f.summary.mockResolvedValue({
    viewer_role: 'owner',
    capabilities: {},
    counts: { total: 0, online: 0, seated: 0, agents: 0, admins: 0 },
    page_size: 80,
  });
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  const status = () => document.querySelector('[data-roster-connection]');
  expect(f.audit?.enabled).toBe(true);
  act(() => f.channel?.onSubscriptionStatus?.('SUBSCRIBED'));
  expect(status()).toHaveAttribute('data-roster-connection', 'connecting');
  act(() => {
    f.wallet?.onSubscriptionStatus?.('SUBSCRIBED');
    f.record?.onSubscriptionStatus?.('SUBSCRIBED');
  });
  expect(status()).toHaveAttribute('data-roster-connection', 'connecting');
  act(() => f.audit?.onSubscriptionStatus?.('SUBSCRIBED'));
  expect(status()).toHaveAttribute('data-roster-connection', 'live');
  act(() => f.audit?.onSubscriptionError?.('TIMED_OUT'));
  expect(status()).toHaveAttribute('data-roster-connection', 'reconnecting');
  await outlastRoutineRejoin();
  fireEvent.click(screen.getByRole('button', { name: 'Retry Live Sync' }));
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(f.audit?.restartKey).toBe(1);
  expect(f.channel?.restartKey ?? 0).toBe(0);
  expect(status()).toHaveAttribute('data-roster-connection', 'connecting');
  act(() => f.audit?.onSubscriptionStatus?.('SUBSCRIBED'));
  expect(status()).toHaveAttribute('data-roster-connection', 'live');
});

it('requires a newly enabled audit feed even when existing member and wallet feeds are live', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  act(() => {
    f.channel?.onSubscriptionStatus?.('SUBSCRIBED');
    f.wallet?.onSubscriptionStatus?.('SUBSCRIBED');
    f.record?.onSubscriptionStatus?.('SUBSCRIBED');
  });
  expect(document.querySelector('[data-roster-connection]')).toHaveAttribute(
    'data-roster-connection',
    'live'
  );
  f.summary.mockResolvedValue({
    viewer_role: 'owner',
    capabilities: {},
    counts: { total: 0, online: 0, seated: 0, agents: 0, admins: 0 },
    page_size: 80,
  });
  // A membership change re-reads the summary on the floor; the owner role it
  // returns enables the audit feed. (A network return no longer re-reads a
  // healthy page at once: it waits for the same floor.)
  act(() => f.channel?.onPayload({ eventType: 'INSERT', new: {} }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(liveRosterRefreshPolicy.minIntervalMs + 400);
  });
  expect(f.audit?.enabled).toBe(true);
  act(() => {
    f.channel?.onSubscriptionStatus?.('SUBSCRIBED');
    f.wallet?.onSubscriptionStatus?.('SUBSCRIBED');
    f.record?.onSubscriptionStatus?.('SUBSCRIBED');
  });
  expect(document.querySelector('[data-roster-connection]')).toHaveAttribute(
    'data-roster-connection',
    'connecting'
  );
  act(() => f.audit?.onSubscriptionStatus?.('SUBSCRIBED'));
  expect(document.querySelector('[data-roster-connection]')).toHaveAttribute(
    'data-roster-connection',
    'live'
  );
});

it('requires fresh acknowledgments after the roster account changes', async () => {
  const original = f.actor.user.id;
  const element = (
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  const view = render(element);
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  act(() => {
    f.channel?.onSubscriptionStatus?.('SUBSCRIBED');
    f.wallet?.onSubscriptionStatus?.('SUBSCRIBED');
    f.record?.onSubscriptionStatus?.('SUBSCRIBED');
  });
  expect(document.querySelector('[data-roster-connection]')).toHaveAttribute(
    'data-roster-connection',
    'live'
  );
  try {
    f.actor.user.id = '00000000-0000-0000-0000-000000000099';
    view.rerender(
      <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
        <Routes>
          <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
        </Routes>
      </MemoryRouter>
    );
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(document.querySelector('[data-roster-connection]')).toHaveAttribute(
      'data-roster-connection',
      'connecting'
    );
    act(() => f.channel?.onSubscriptionStatus?.('SUBSCRIBED'));
    expect(document.querySelector('[data-roster-connection]')).toHaveAttribute(
      'data-roster-connection',
      'connecting'
    );
    act(() => {
      f.wallet?.onSubscriptionStatus?.('SUBSCRIBED');
      f.record?.onSubscriptionStatus?.('SUBSCRIBED');
    });
    expect(document.querySelector('[data-roster-connection]')).toHaveAttribute(
      'data-roster-connection',
      'live'
    );
  } finally {
    f.actor.user.id = original;
  }
});

it('keeps a cold record feed connecting after verified HTTP reads and requires engine readiness', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  // Capture the exact record signal separately from wallet delivery.
  expect(f.record).toMatchObject({
    channelName: 'club-roster:00000000-0000-0000-0000-000000000043',
  });
  act(() => {
    f.channel?.onSubscriptionStatus?.('SUBSCRIBED');
    f.wallet?.onSubscriptionStatus?.('SUBSCRIBED');
    f.record?.onSubscriptionStatus?.('CONNECTING');
  });
  const status = () => document.querySelector('[data-roster-connection]');
  expect(f.page).toHaveBeenCalled();
  expect(status()).toHaveAttribute('data-roster-connection', 'connecting');
  act(() => f.record?.onSubscriptionError?.('CHANNEL_ERROR'));
  expect(status()).not.toHaveAttribute('data-roster-connection', 'live');
  act(() => {
    f.record?.onSubscriptionStatus?.('SUBSCRIBED');
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(liveRosterRefreshPolicy.minIntervalMs + 2000);
  });
  expect(status()).toHaveAttribute('data-roster-connection', 'live');
  expect(f.toast).not.toHaveBeenCalled();
});

it.each([
  [9300, '+9,300.00'],
  [-9300, '-9,300.00'],
])('prints a signed net without a visible metric label for %s', (net, label) => {
  const { container } = render(
    <MemberRow
      member={
        {
          user_id: 'test-player',
          alias: 'RunnerFox44',
          role: 'player',
          player_number: '695811',
          is_seated: true,
          can_view_financials: true,
          total_fees: 1700,
        } as any
      }
      position={1}
      total={1}
      query=""
      onOpen={() => {}}
      selectable={false}
      selected={false}
      onSelect={() => {}}
      columns={new Set(['fees'])}
      simpleMode
      winLoss={{ net: Number(net), cash: Number(net), mtt: 0 }}
      winLossLabel="Week W/L"
    />
  );
  expect(screen.getByText('PlayerID: 695811')).toBeInTheDocument();
  const amount = container.querySelector('.member-simple-balance__winloss');
  expect(amount?.textContent?.trim()).toBe(label);
  expect(amount).toHaveAttribute('aria-label', `Week W/L ${label}`);
  expect(container.querySelector('.member-subline')?.textContent).not.toMatch(/^Player\s/);
});

it('shows automatic name relevance during search and restores the selected manual order on clear', async () => {
  const roster = [
    { user_id: 'player-1', alias: 'Burls', role: 'player' },
    { user_id: 'player-2', alias: 'WooWoo', role: 'player' },
  ];
  f.page.mockImplementation(async (_club, { search }) => {
    const items = roster.filter((player) => player.alias.includes(search));
    return { items, has_more: false, next_cursor: null, filtered_total: items.length };
  });
  render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });

  const sort = screen.getByRole('combobox', { name: 'Sort Players' });
  await act(async () => {
    fireEvent.change(sort, { target: { value: 'oldest' } });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  const search = screen.getByRole('searchbox', { name: 'Search Club Members' });
  fireEvent.change(search, { target: { value: 'Burls' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(screen.getByText('1 Result', { exact: true })).toBeVisible();
  expect(sort).toHaveValue('search');
  expect(sort).toBeDisabled();
  expect(screen.getByRole('option', { name: 'Player Name Matches' })).toBeInTheDocument();
  expect(f.page.mock.calls.at(-1)?.[1]).toMatchObject({ search: 'Burls', sort: 'oldest' });
  fireEvent.change(search, { target: { value: 'Unmatched' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(screen.getByText('0 Results', { exact: true })).toBeVisible();
  fireEvent.change(search, { target: { value: '' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(screen.getByText('2 Results', { exact: true })).toBeVisible();
  expect(sort).toHaveValue('oldest');
  expect(sort).not.toBeDisabled();
  expect(f.page.mock.calls.at(-1)?.[1]).toMatchObject({ search: '', sort: 'oldest' });
});

it.each(['activity', 'oldest'])(
  'acknowledges the complete preference URL before workspace readiness (sort=%s)',
  async (sort) => {
    let resolve!: (value: unknown) => void;
    f.workspaceRead = new Promise((done) => {
      resolve = done;
    });
    // Directory liveness must not be a prerequisite for preference readiness.
    f.page.mockImplementation(() => new Promise(() => {}));
    const observations: Array<{ url: string; busy: string | null }> = [];
    function LocationProbe() {
      const location = useLocation();
      const navigate = useNavigate();
      return (
        <>
          <output data-testid="workspace-url">{location.pathname + location.search}</output>
          <button
            onClick={() => {
              const query = new URLSearchParams(location.search);
              query.set('keep', '2');
              navigate('?' + query.toString());
            }}
          >
            Change Unrelated Context
          </button>
        </>
      );
    }
    const expected =
      '/clubs/shark-club/members?view=online&' +
      (sort === 'activity' ? '' : 'sort=oldest&') +
      'keep=1';
    render(
      <MemoryRouter
        initialEntries={['/clubs/shark-club/members?q=Legacy&view=online&sort=' + sort + '&keep=1']}
      >
        <Profiler
          id="workspace"
          onRender={() => {
            const workspace = document.querySelector('.members-console');
            if (workspace)
              observations.push({
                url: screen.getByTestId('workspace-url').textContent || '',
                busy: workspace.getAttribute('aria-busy'),
              });
          }}
        >
          <Routes>
            <Route
              path="/clubs/:clubId/members"
              element={
                <>
                  <ClubMembersPage />
                  <LocationProbe />
                </>
              }
            />
          </Routes>
        </Profiler>
      </MemoryRouter>
    );
    await act(async () => {});
    expect(document.querySelector('.members-console')).toHaveAttribute('aria-busy', 'true');
    await act(async () =>
      resolve({ search: 'Saved Search', filter: 'online', sort, columns: ['fees'] })
    );

    expect(screen.getByRole('combobox', { name: 'Sort Players' })).toHaveValue('search');
    expect(screen.getByTestId('workspace-url')).toHaveTextContent(expected);
    expect(document.querySelector('.members-console')).toHaveAttribute('aria-busy', 'false');
    expect(document.querySelector('.club-members-page')).toHaveAttribute('aria-busy', 'true');
    expect(observations.some(({ busy }) => busy === 'true')).toBe(true);
    expect(
      observations.filter(({ busy }) => busy === 'false').map(({ url }) => url)
    ).not.toHaveLength(0);
    expect(
      observations.filter(({ busy }) => busy === 'false').every(({ url }) => url === expected)
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Change Unrelated Context' }));
    await act(async () => {});
    expect(screen.getByTestId('workspace-url')).toHaveTextContent(
      expected.replace('keep=1', 'keep=2')
    );
    expect(document.querySelector('.members-console')).toHaveAttribute('aria-busy', 'false');
    expect(document.querySelector('.club-members-page')).toHaveAttribute('aria-busy', 'true');
  }
);

it('keeps workspace controls unavailable until the account workspace resolves, then persists edits', async () => {
  let resolve!: (value: unknown) => void;
  f.workspaceRead = new Promise((done) => {
    resolve = done;
  });
  const view = render(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {});
  expect(screen.getByRole('button', { name: 'All Players', exact: true })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Agents', exact: true })).toBeDisabled();

  expect(screen.getByRole('button', { name: 'Group By Role', exact: true })).toBeDisabled();
  const search = screen.getByRole('searchbox', { name: 'Search Club Members' });
  expect(search).toBeDisabled();
  expect(screen.getByRole('combobox', { name: 'Filter Players' })).toBeDisabled();
  expect(screen.getByRole('combobox', { name: 'Sort Players' })).toBeDisabled();
  await act(async () =>
    resolve({
      search: '',
      filter: 'all',
      sort: 'activity',
      columns: ['fees', 'downlines', 'activity'],
    })
  );
  expect(search).toBeEnabled();
  expect(screen.getByRole('combobox', { name: 'Filter Players' })).toBeEnabled();
  expect(screen.getByRole('combobox', { name: 'Sort Players' })).toBeEnabled();
  fireEvent.change(screen.getByRole('combobox', { name: 'Sort Players' }), {
    target: { value: 'name' },
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Filter Players' }), {
    target: { value: 'online' },
  });
  fireEvent.change(search, { target: { value: 'Preference Proof' } });
  // The typed search is saved once it settles, never once per keystroke.
  expect(f.workspaceWrite).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ search: 'Preference Proof' })
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(260);
  });
  expect(f.workspaceWrite).toHaveBeenLastCalledWith(
    f.actor.user.id,
    '00000000-0000-0000-0000-000000000043',
    expect.objectContaining({ search: 'Preference Proof', filter: 'online', sort: 'name' })
  );
  let resolveNext!: (value: unknown) => void;
  f.workspaceRead = new Promise((done) => {
    resolveNext = done;
  });
  f.actor = { user: { id: '00000000-0000-0000-0000-000000000099' } };
  view.rerender(
    <MemoryRouter initialEntries={['/clubs/shark-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  expect(search).toBeDisabled();
  await act(async () =>
    resolveNext({ search: '', filter: 'all', sort: 'name', columns: ['fees'] })
  );
  expect(search).toBeEnabled();
  expect(search).toHaveValue('');
  expect(screen.getByRole('combobox', { name: 'Sort Players' })).toHaveValue('name');
});
