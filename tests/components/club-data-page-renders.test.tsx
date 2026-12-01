import { useReducer as useRouteUpdate } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// These snapshots describe one reporting day. A heartbeat test must not turn
// into a midnight-rollover test just because CI starts at 23:59 Chicago.
const FIXTURE_NOW = vi.hoisted(() => {
  const now = new Date('2026-10-23T18:00:00Z');
  vi.setSystemTime(now);
  return now;
});

// Current Data reports count Pacific calendar dates for every club.
const pacificToday = (): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

const CLUB_ID = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';

const TEST_END_DATE = pacificToday();
const testRangeStart = new Date(`${TEST_END_DATE}T00:00:00Z`);
testRangeStart.setUTCDate(testRangeStart.getUTCDate());
const TEST_START_DATE = testRangeStart.toISOString().slice(0, 10);
const testPreviousEnd = new Date(testRangeStart);
testPreviousEnd.setUTCDate(testPreviousEnd.getUTCDate() - 1);
const testPreviousStart = new Date(testPreviousEnd);
testPreviousStart.setUTCDate(testPreviousStart.getUTCDate());

const snapshot = {
  range: { start: TEST_START_DATE, end: TEST_END_DATE, days: 1 },
  previous_range: {
    start: testPreviousStart.toISOString().slice(0, 10),
    end: testPreviousEnd.toISOString().slice(0, 10),
    days: 1,
  },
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
  // A club in no union: it answers on Chicago midnight days and its "today"
  // is the calendar day (stage 2 readers: a union club states union_id).
  union_id: null,
  data_updated_at: '2026-08-30T12:05:00Z',
  generated_at: '2026-08-30T12:05:02Z',
};

const zeroSnapshot = {
  ...snapshot,
  summary: {
    games: 0,
    total_winnings: 0,
    mtt_winnings: 0,
    cash_winnings: 0,
    fee: 0,
    cash_fee: 0,
    mtt_fee: 0,
    hands: 0,
  },
  previous: {
    games: 0,
    total_winnings: 0,
    mtt_winnings: 0,
    cash_winnings: 0,
    fee: 0,
    cash_fee: 0,
    mtt_fee: 0,
    hands: 0,
  },
  delta: { fee_pct: null, games_pct: null, winnings_abs: 0, fee_abs: 0 },
  rows: [],
  row_count: 0,
};

const playerBreakdown = {
  range: snapshot.range,
  rake_complete_through: '2026-08-29',
  totals: { players: 1, net: 120, rake: 42.5, hands: 80 },
  players: [
    {
      user_id: 'player-1',
      username: 'Table Regular',
      avatar_url: null,
      is_horse: true,
      net: 120,
      cash_net: 120,
      tournament_net: 0,
      rake: 42.5,
      hands: 80,
    },
  ],
  player_count: 1,
  generated_at: '2026-08-30T12:05:02Z',
};

const gamePage = {
  sort: 'recent',
  rows: snapshot.rows,
  next_cursor: null,
  has_more: false,
  filtered_count: snapshot.row_count,
  generated_at: snapshot.generated_at,
};

const playerPage = {
  sort: 'winners',
  rows: playerBreakdown.players,
  next_cursor: null,
  has_more: false,
  filtered_count: playerBreakdown.player_count,
  generated_at: playerBreakdown.generated_at,
};

function gamePageFor(args: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}) {
  return {
    ...gamePage,
    sort: args.p_sort ?? 'recent',
    contract: 'ca_club_game_page.v2',
    contract_version: 2,
    club_id: args.p_club_id ?? CLUB_ID,
    requested_start: args.p_start ?? TEST_START_DATE,
    requested_end: args.p_end ?? TEST_END_DATE,
    requested_game: args.p_game ?? 'ALL',
    requested_stakes: args.p_stakes ?? 'ALL',
    requested_search: args.p_search ?? null,
    requested_sort: args.p_sort ?? 'recent',
    requested_cursor: args.p_cursor ?? null,
    requested_limit: args.p_limit ?? 100,
    ...overrides,
  };
}

function playerPageFor(
  args: Record<string, unknown> = {},
  overrides: Record<string, unknown> = {}
) {
  return {
    ...playerPage,
    sort: args.p_sort ?? 'winners',
    contract: 'ca_club_player_page.v2',
    contract_version: 2,
    club_id: args.p_club_id ?? CLUB_ID,
    requested_start: args.p_start ?? TEST_START_DATE,
    requested_end: args.p_end ?? TEST_END_DATE,
    requested_sort: args.p_sort ?? 'winners',
    requested_search: args.p_search ?? null,
    requested_cursor: args.p_cursor ?? null,
    requested_limit: args.p_limit ?? 100,
    ...overrides,
  };
}

function snapshotWithRows(rows: typeof snapshot.rows, rowCount: number) {
  return {
    ...snapshot,
    summary: { ...snapshot.summary, games: rowCount },
    delta: {
      ...snapshot.delta,
      games_pct:
        Math.round(((rowCount - snapshot.previous.games) / snapshot.previous.games) * 1000) / 10,
    },
    rows,
    row_count: rowCount,
  };
}

function playerBreakdownWithRows(rows: typeof playerBreakdown.players, playerCount: number) {
  return {
    ...playerBreakdown,
    totals: { ...playerBreakdown.totals, players: playerCount },
    players: rows,
    player_count: playerCount,
  };
}

const latestInvoice = {
  invoice_id: 'invoice-1',
  status: 'awaiting_payment',
  overdue: false,
  paid_total: 0,
  outstanding: 350,
  issued_at: '2026-08-30T09:00:00Z',
  due_at: '2026-09-02T09:00:00Z',
  amount: 350,
  direction: 'club owes union',
  period_start: '2026-08-23',
  period_end: '2026-08-29',
  breakdown: { rake_generated: 500, rakeback_due: 150, union_fee_kept: 350 },
  message_sent: true,
};

const authState = vi.hoisted(() => ({
  current: { user: { id: 'owner-1' } as { id: string } | null, isHydrating: false },
}));

const routeState = vi.hoisted(() => ({
  clubId: 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
  search: new URLSearchParams(),
}));
const rpcMock = vi.hoisted(() => vi.fn());
const fromMock = vi.hoisted(() => vi.fn());
const downloadMock = vi.hoisted(() => vi.fn(() => true));
const realtimeState = vi.hoisted(() => ({
  channels: [] as Array<Record<string, any>>,
  busHandler: null as ((payload: unknown) => void) | null,
  busEvents: [] as string[],
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => authState.current,
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ clubId: routeState.clubId }),
  useSearchParams: () => {
    const [, refresh] = useRouteUpdate((v: number) => v + 1, 0);
    return [
      routeState.search,
      (next: URLSearchParams) => {
        routeState.search = next;
        refresh();
      },
    ];
  },
}));

// Its own reads are pinned in ClubRakebackVerifiedSoFar.test.tsx; here it would
// take a place in this page's ordered RPC answers.
vi.mock('../../src/components/club/ClubRakebackVerifiedSoFar', () => ({ default: () => null }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: rpcMock,
    from: fromMock,
  },
}));

vi.mock('../../src/utils/downloadCsv', async () => {
  const actual = await vi.importActual<typeof import('../../src/utils/downloadCsv')>(
    '../../src/utils/downloadCsv'
  );
  return { ...actual, downloadCsv: downloadMock };
});

vi.mock('../../src/hooks/useMasterBusChannel', () => ({
  useMasterBusChannel: (options: Record<string, any>) => realtimeState.channels.push(options),
}));

vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscriptions: (events: string[], handler: (payload: unknown) => void) => {
    realtimeState.busEvents = events;
    realtimeState.busHandler = handler;
  },
}));

/**
 * The rake snapshot panel is stubbed here, and the reason is worth writing down
 * because the failure was confusing.
 *
 * This file's bus mock keeps ONE handler:  realtimeState.busHandler = handler.
 * The panel subscribes to the same events as the page, so the moment it gained
 * a subscription the panel's handler replaced the page's, and firing
 * busHandler exercised the panel while asserting on the page. Two tests began
 * failing with "expected 1 to be 2" - the page had simply never been told.
 *
 * Nothing was wrong in production: the real bus fans out to every subscriber
 * and both components refresh. The single-handler double could not represent a
 * second subscriber, and this file is about the LEDGER, not the panel, which
 * has its own tests. Stubbing it keeps the subject of these assertions the
 * thing they are named after - and removes the panel's unmocked RPC from the
 * stderr of every test in the file.
 */
vi.mock('../../src/components/club/RakeSnapshotPanel', () => ({
  default: () => null,
}));

import ClubDataPage from '../../src/pages/club/ClubDataPage';
import {
  CLUB_DATA_CACHE_PREFIX,
  clubDataQueryKey,
  writeClubDataCache,
} from '../../src/lib/clubDataCache';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

beforeEach(() => {
  vi.setSystemTime(FIXTURE_NOW);
  authState.current = { user: { id: 'owner-1' }, isHydrating: false };
  routeState.clubId = CLUB_ID;
  routeState.search = new URLSearchParams();
  rpcMock.mockReset();
  downloadMock.mockClear();
  sessionStorage.clear();
  localStorage.clear();
  realtimeState.channels = [];
  realtimeState.busHandler = null;
  realtimeState.busEvents = [];
  rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
    if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
    if (fn === 'ca_club_game_page') {
      return { data: gamePageFor(args), error: null };
    }
    if (fn === 'ca_club_player_breakdown') return { data: playerBreakdown, error: null };
    if (fn === 'ca_club_player_page') {
      return { data: playerPageFor(args), error: null };
    }
    if (fn === 'ca_club_union_invoices') return { data: [], error: null };
    return { data: null, error: null };
  });
  fromMock.mockReset();
  fromMock.mockImplementation(() => ({
    select: () => ({
      eq: () => ({ maybeSingle: async () => ({ data: { name: 'Shark Club' }, error: null }) }),
    }),
  }));
});

describe('ClubDataPage', () => {
  it('renders invoice reconciliation on the existing performance console', async () => {
    const report = {
      ...snapshot,
      accounting_basis: 'union_invoice_accounting',
      accounting_coverage: {
        complete: true,
        provisional: true,
        awaiting_boundary_days: [TEST_END_DATE],
      },
      summary: {
        ...snapshot.summary,
        reconciliation: {
          complete: true,
          missing_days: [],
          bbj_gross: 42.25,
          bbj_awards: 10,
          bbj_net: 32.25,
          cash_fee: 250,
          cash_winnings: 1950,
          tournament_fee: 71.5,
          tournament_winnings: 500,
          cash_residual: -2232.25,
          tournament_flow_difference: -571.5,
        },
      },
    };
    const prior = rpcMock.getMockImplementation()!;
    rpcMock.mockImplementation((fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') return Promise.resolve({ data: report, error: null });
      if (fn === 'ca_club_union_invoices')
        return Promise.resolve({
          data: [
            latestInvoice,
            { ...latestInvoice, invoice_id: 'prior', issued_at: '2026-08-20T00:00:00Z' },
          ],
          error: null,
        });
      return prior(fn, args);
    });
    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    expect(await screen.findByText('BBJ Collected')).toBeInTheDocument();
    expect(screen.getByText('42.25')).toBeInTheDocument();
    expect(screen.getByText('Posted Totals Verified')).toBeInTheDocument();
    expect(screen.getByText('Final Billing Pending')).toBeInTheDocument();
    for (const [control, destination] of [
      ['View Player Totals', 'Players'],
      ['View Contributing Games', 'Games'],
    ]) {
      fireEvent.click(screen.getByRole('button', { name: control }));
      const tab = screen.getByRole('tab', { name: destination });
      await waitFor(() => expect(tab).toHaveFocus());
      expect(tab).toHaveAttribute('aria-selected', 'true');
    }
    fireEvent.click(screen.getByText('Closing And Source Evidence'));
    fireEvent.click(screen.getByRole('button', { name: 'View Issued Invoices' }));
    await waitFor(() => expect(document.getElementById('club-data-statement')).toHaveFocus());
    expect(document.getElementById('club-data-invoice-history')).toBeVisible();
    expect(document.getElementById('club-data-invoice-detail')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Hide Earlier Statements' }));
    expect(document.getElementById('club-data-invoice-history')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Hide Statement' }));
    expect(document.getElementById('club-data-invoice-detail')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View Statement' }));
    expect(document.getElementById('club-data-invoice-detail')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Earlier Statements (1)' }));
    expect(document.getElementById('club-data-invoice-history')).toBeVisible();
  });
  it('retains the cash stakes choice while reading tournament reports without cash restrictions', async () => {
    routeState.search = new URLSearchParams(
      'report=open&dataTab=games&dataGame=OMAHA&dataStakes=HIGH'
    );
    const prior = rpcMock.getMockImplementation()!;
    rpcMock.mockImplementation((fn: string, args: Record<string, unknown> = {}) => {
      if (fn !== 'ca_club_data_snapshot_v2') return prior(fn, args);
      const name =
        args.p_game === 'MTT'
          ? 'Nightly Event'
          : args.p_game === 'SNG'
            ? 'Sit And Go Event'
            : 'Omaha Table';
      const base = args.p_stakes === 'HIGH' && args.p_game !== 'OMAHA' ? zeroSnapshot : snapshot;
      return Promise.resolve({
        data: {
          ...base,
          filters: { game: args.p_game, stakes: args.p_stakes, search: null },
          rows: base.rows.map((row) => ({ ...row, name })),
        },
        error: null,
      });
    });
    render(<ClubDataPage inline />);
    await screen.findByText('Omaha Table');
    for (const [button, game, name] of [
      ['MTT', 'MTT', 'Nightly Event'],
      ['Sit & Go', 'SNG', 'Sit And Go Event'],
      ['Omaha', 'OMAHA', 'Omaha Table'],
    ]) {
      fireEvent.click(
        within(screen.getByRole('group', { name: 'Game Type' })).getByRole('button', {
          name: button,
        })
      );
      await waitFor(() =>
        expect(rpcMock).toHaveBeenCalledWith(
          'ca_club_data_snapshot_v2',
          expect.objectContaining({
            p_game: game,
            p_stakes: game === 'OMAHA' ? 'HIGH' : 'ALL',
          })
        )
      );
      await screen.findByText(name);
      expect(Boolean(screen.queryByRole('group', { name: 'Stakes' }))).toBe(game === 'OMAHA');
    }
    expect(screen.getByRole('button', { name: 'High' })).toHaveAttribute('aria-pressed', 'true');
  });
  it('returns to the containing Data page from a bookmarked inline report', async () => {
    routeState.search = new URLSearchParams('report=open&dataTab=games');
    const close = vi.fn();
    render(<ClubDataPage inline onClose={close} />);
    await screen.findByText('Shark Table One');
    fireEvent.click(screen.getByRole('button', { name: 'Go Back', exact: true }));
    expect(close).toHaveBeenCalledOnce();
  });
  it('uses the club host instead of an individual creator or identifier', async () => {
    const unnamedCreator = {
      ...snapshot.rows[0],
      creator_id: '11111111-1111-4111-8111-111111111111',
      creator_name: null,
    };
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        return { data: snapshotWithRows([unnamedCreator], 1), error: null };
      }
      if (fn === 'ca_club_game_page') {
        return { data: gamePageFor(args, { rows: [unnamedCreator] }), error: null };
      }
      if (fn === 'ca_club_player_breakdown') return { data: playerBreakdown, error: null };
      if (fn === 'ca_club_player_page') return { data: playerPageFor(args), error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    expect(await screen.findByText('By Shark Club')).toBeVisible();
    expect(screen.queryByText(/11111111/i)).toBeNull();
  });

  it('paints a recent verified snapshot immediately while the live RPC revalidates', async () => {
    const endDate = pacificToday();
    const start = new Date(`${endDate}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate());
    const cachedSnapshot = {
      ...snapshot,
      rows: [{ ...snapshot.rows[0], id: 'cached-game', name: 'Cached Table' }],
    };
    const queryKey = clubDataQueryKey({
      kind: 'games',
      startDate: start.toISOString().slice(0, 10),
      endDate,
      game: 'ALL',
      stakes: 'ALL',
      search: '',
      gameSort: 'recent',
    });
    writeClubDataCache('owner-1', CLUB_ID, queryKey, {
      snapshot: cachedSnapshot,
      cursor: null,
      hasMore: false,
    });
    rpcMock.mockImplementation((fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') return new Promise(() => undefined);
      if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: null });
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    expect(await screen.findByText('Cached Table')).toBeInTheDocument();
    expect(screen.getByText('Recent Verified Snapshot')).toBeInTheDocument();
    expect(
      screen.getByText('Showing A Recent Verified Snapshot While Live Numbers Refresh.')
    ).toBeInTheDocument();
    expect(rpcMock).toHaveBeenCalledWith('ca_club_data_snapshot_v2', expect.any(Object));
  });

  it('rejects a cached game ledger that claims another page without a cursor', async () => {
    const endDate = pacificToday();
    const start = new Date(`${endDate}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate());
    const queryKey = clubDataQueryKey({
      kind: 'games',
      startDate: start.toISOString().slice(0, 10),
      endDate,
      game: 'ALL',
      stakes: 'ALL',
      search: '',
      gameSort: 'recent',
    });
    writeClubDataCache('owner-1', CLUB_ID, queryKey, {
      snapshot: {
        ...snapshot,
        rows: [{ ...snapshot.rows[0], id: 'invalid-cache-game', name: 'Invalid Cached Game' }],
      },
      cursor: null,
      hasMore: true,
    });
    let resolveSnapshot!: (value: { data: typeof snapshot; error: null }) => void;
    rpcMock.mockImplementation((fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        return new Promise((resolve) => {
          resolveSnapshot = resolve;
        });
      }
      if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: null });
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    await waitFor(() => expect(resolveSnapshot).toBeTypeOf('function'));
    expect(screen.queryByText('Invalid Cached Game')).not.toBeInTheDocument();
    expect(screen.queryByText('Recent Verified Snapshot')).not.toBeInTheDocument();
    await act(async () => resolveSnapshot({ data: snapshot, error: null }));
    expect(await screen.findByText('Shark Table One')).toBeVisible();
  });

  it('rejects a cached game ledger whose verified window does not match its query key', async () => {
    const queryKey = clubDataQueryKey({
      kind: 'games',
      startDate: TEST_START_DATE,
      endDate: TEST_END_DATE,
      game: 'ALL',
      stakes: 'ALL',
      search: '',
      gameSort: 'recent',
    });
    writeClubDataCache('owner-1', CLUB_ID, queryKey, {
      snapshot: {
        ...snapshot,
        range: { ...snapshot.previous_range },
        previous_range: (() => {
          const end = new Date(`${snapshot.previous_range.start}T00:00:00Z`);
          end.setUTCDate(end.getUTCDate() - 1);
          const start = new Date(end);
          start.setUTCDate(start.getUTCDate());
          return {
            start: start.toISOString().slice(0, 10),
            end: end.toISOString().slice(0, 10),
            days: 1,
          };
        })(),
        rows: [{ ...snapshot.rows[0], name: 'Wrong Window Cached Game' }],
      },
      cursor: null,
      hasMore: false,
    });
    rpcMock.mockImplementation((fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') return new Promise(() => undefined);
      if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: null });
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    await waitFor(() =>
      expect(rpcMock).toHaveBeenCalledWith('ca_club_data_snapshot_v2', expect.any(Object))
    );
    expect(screen.queryByText('Wrong Window Cached Game')).not.toBeInTheDocument();
    expect(screen.queryByText('Recent Verified Snapshot')).not.toBeInTheDocument();
  });

  it('rejects a cached player ledger that claims another page without a cursor', async () => {
    const endDate = pacificToday();
    const start = new Date(`${endDate}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate());
    const queryKey = clubDataQueryKey({
      kind: 'players',
      startDate: start.toISOString().slice(0, 10),
      endDate,
      playerSort: 'winners',
    });
    writeClubDataCache('owner-1', CLUB_ID, queryKey, {
      players: {
        ...playerBreakdown,
        players: [{ ...playerBreakdown.players[0], username: 'Invalid Cached Player' }],
      },
      cursor: null,
      hasMore: true,
    });
    let resolveBreakdown!: (value: { data: typeof playerBreakdown; error: null }) => void;
    let resolvePage!: (value: { data: typeof playerPage; error: null }) => void;
    rpcMock.mockImplementation((fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2')
        return Promise.resolve({ data: snapshot, error: null });
      if (fn === 'ca_club_game_page') return Promise.resolve({ data: gamePage, error: null });
      if (fn === 'ca_club_player_breakdown') {
        return new Promise((resolve) => {
          resolveBreakdown = resolve;
        });
      }
      if (fn === 'ca_club_player_page') {
        return new Promise((resolve) => {
          resolvePage = resolve;
        });
      }
      if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: null });
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    await screen.findByText('Shark Table One');
    fireEvent.click(screen.getByRole('tab', { name: 'Players' }));

    expect(await screen.findByText('Loading Players')).toBeVisible();
    expect(screen.queryByText('Invalid Cached Player')).not.toBeInTheDocument();
    await act(async () => {
      resolveBreakdown({ data: playerBreakdown, error: null });
      resolvePage({ data: playerPageFor(), error: null });
    });
    expect(await screen.findByText('Table Regular')).toBeVisible();
  });

  it('rejects a cached player ledger whose totals belong to another reporting window', async () => {
    const queryKey = clubDataQueryKey({
      kind: 'players',
      startDate: TEST_START_DATE,
      endDate: TEST_END_DATE,
      playerSort: 'winners',
    });
    writeClubDataCache('owner-1', CLUB_ID, queryKey, {
      players: {
        ...playerBreakdown,
        range: { ...snapshot.previous_range },
        players: [{ ...playerBreakdown.players[0], username: 'Wrong Window Cached Player' }],
      },
      cursor: null,
      hasMore: false,
    });
    let resolveBreakdown!: (value: { data: typeof playerBreakdown; error: null }) => void;
    let resolvePage!: (value: { data: typeof playerPage; error: null }) => void;
    rpcMock.mockImplementation((fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2')
        return Promise.resolve({ data: snapshot, error: null });
      if (fn === 'ca_club_player_breakdown') {
        return new Promise((resolve) => {
          resolveBreakdown = resolve;
        });
      }
      if (fn === 'ca_club_player_page') {
        return new Promise((resolve) => {
          resolvePage = resolve;
        });
      }
      if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: null });
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    await screen.findByText('Shark Table One');
    fireEvent.click(screen.getByRole('tab', { name: 'Players' }));

    await waitFor(() => expect(resolveBreakdown).toBeTypeOf('function'));
    expect(screen.queryByText('Wrong Window Cached Player')).not.toBeInTheDocument();
    await act(async () => {
      resolveBreakdown({ data: playerBreakdown, error: null });
      resolvePage({ data: playerPageFor(), error: null });
    });
    expect(await screen.findByText('Table Regular')).toBeVisible();
  });

  // tables and tournaments left the realtime publication (20260919141903):
  // those joins delivered nothing and were counted as live feeds. A burst of
  // member rows is one authoritative read on the page's own 60 s floor, and
  // the short-lived caches survive it (2026-11-29).
  it('wires the scoped realtime feeds that deliver and floors a mutation burst into one authoritative refresh', async () => {
    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    await screen.findByText('Shark Table One');

    const latestByTable = new Map<string, Record<string, any>>();
    for (const channel of realtimeState.channels) latestByTable.set(channel.table, channel);
    expect([...latestByTable.keys()].sort()).toEqual(['club_members', 'settlement_invoices']);
    for (const channel of latestByTable.values()) {
      expect(channel.filter).toBe(`club_id=eq.${CLUB_ID}`);
      expect(channel.enabled).toBe(true);
    }
    act(() => {
      for (const channel of latestByTable.values()) channel.onSubscriptionStatus('SUBSCRIBED');
    });
    expect(screen.getByText('2 / 2')).toBeInTheDocument();
    act(() => latestByTable.get('club_members')?.onSubscriptionStatus('CLOSED'));
    expect(
      screen.getByText('The 60-Second Verified Poll Remains Active While Live Feeds Reconnect.')
    ).toBeInTheDocument();

    const reads = () =>
      rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_data_snapshot_v2').length;
    const cached = () =>
      Object.keys(sessionStorage).filter((key) => key.startsWith(CLUB_DATA_CACHE_PREFIX)).length;
    const before = reads();
    const cachedBefore = cached();
    expect(cachedBefore).toBeGreaterThan(0);
    vi.useFakeTimers({ now: Date.now() });
    try {
      for (let row = 0; row < 6; row++) {
        act(() => latestByTable.get('club_members')?.onPayload({ eventType: 'UPDATE' }));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(9_000);
        });
      }
      // Six rows over 54 seconds: nothing yet, and nothing wiped.
      expect(reads()).toBe(before);
      expect(cached()).toBe(cachedBefore);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_000);
      });
      expect(reads()).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders the operator hero and live financial summary', async () => {
    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    expect(screen.getByRole('heading', { name: /Report Status/i })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('2,450')).toBeInTheDocument());
    expect(screen.getByText('Shark Table One')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Games' })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('heading', { name: 'Data Integrity' })).toBeInTheDocument();
    expect(screen.getByText('12 / 12')).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export As CSV' })).toBeEnabled();
    expect(rpcMock).toHaveBeenCalledWith(
      'ca_club_data_snapshot_v2',
      expect.objectContaining({ p_limit: 100 })
    );
    expect(rpcMock.mock.calls.some(([fn]) => fn === 'ca_club_game_page')).toBe(false);
  });

  it('reports a resolved club-name query error while keeping the ledger usable', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fromMock.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: null,
            error: { message: 'club name unavailable', code: 'PGRST500' },
          }),
        }),
      }),
    }));

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

      expect(await screen.findByText('Shark Table One')).toBeInTheDocument();
      expect(screen.getByText('Club Intelligence')).toBeInTheDocument();
      await waitFor(() =>
        expect(errorSpy).toHaveBeenCalledWith(
          '[ClubDataPage.club_name]',
          expect.objectContaining({ message: '[ClubDataPage.club_name] club name unavailable' })
        )
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('exports the exact prepared game snapshot instead of only the visible page', async () => {
    const secondRow = {
      ...snapshot.rows[0],
      id: 'game-2',
      name: 'Shark Table Two',
      fee: 0,
      fee_exact: 0.0049,
    };

    // THE COLD READ IS HELD OPEN BY THE TEST, NOT BY A TIMER (2026-09-02).
    //
    // This used to `await setTimeout(50)` and then assert, one line below the
    // render, that the export button is disabled. That is a race against the
    // wall clock: `findByRole` polls, and on a loaded CI worker the first poll
    // can land after the 50ms has already elapsed - at which point the button
    // is legitimately enabled and the assertion fails on a branch that changed
    // nothing. Measured 2026-09-02: this test failed in CI while passing three
    // times out of three locally, and `main` itself was red on the same suite.
    //
    // A deferred promise removes the clock from the assertion entirely. The
    // read cannot finish until the test says so, so "disabled during the cold
    // read" is now a fact rather than a hope, however slow the runner is.
    let releaseSnapshot!: () => void;
    const snapshotGate = new Promise<void>((resolve) => {
      releaseSnapshot = resolve;
    });

    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        await snapshotGate;
        return { data: snapshot, error: null };
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      if (fn === 'ca_club_game_export_start') {
        return { data: { export_id: 'export-1', total_rows: 2, status: 'ready' }, error: null };
      }
      if (fn === 'ca_club_data_export_page') {
        return {
          data: {
            rows: [snapshot.rows[0], secondRow],
            total_rows: 2,
            next_offset: 2,
            has_more: false,
          },
          error: null,
        };
      }
      if (fn === 'ca_club_data_export_cancel') return { data: true, error: null };
      return { data: null, error: null };
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    const exportButton = await screen.findByRole('button', { name: 'Export As CSV' });
    // The control exists during the cold snapshot read but is intentionally
    // disabled. Clicking it before the ledger is verified is a no-op in the
    // browser, and the gate above guarantees the read is still open here, so
    // this assertion no longer depends on how fast the runner is.
    await waitFor(() => expect(exportButton).toBeDisabled());
    releaseSnapshot();
    await waitFor(() => expect(exportButton).toBeEnabled(), { timeout: 10_000 });
    fireEvent.click(exportButton);

    // Assert the export side effect first. Under the full CI worker load React
    // can commit the two mirrored status regions after the default five-second
    // test deadline even though the immutable export already completed.
    await waitFor(() => expect(downloadMock).toHaveBeenCalledOnce(), { timeout: 10_000 });
    expect(
      await screen.findAllByText('Exported All 2 Games.', undefined, { timeout: 10_000 })
    ).toHaveLength(2);
    expect(downloadMock.mock.calls[0][1].split('\n')).toHaveLength(3);
    expect(downloadMock.mock.calls[0][1].split('\n')[2].split(',')[8]).toBe('0.0049');
    // Every row names its window by its two exact instants (this club counts
    // Chicago midnight days), and the file name carries the picked pair.
    const [head, row] = downloadMock.mock.calls[0][1].split('\n');
    expect(head.endsWith(',window_start,window_end')).toBe(true);
    expect(head).toContain(
      'report_club_id,report_start_date_inclusive,report_end_date_inclusive,game_filter,stakes_filter,search_filter,report_time_zone'
    );
    expect(row).toContain('America/Chicago');
    const [windowStart, windowEnd] = row.split(',').slice(-2);
    expect(Date.parse(windowEnd) - Date.parse(windowStart)).toBeGreaterThanOrEqual(
      24 * 3_600_000 - 3_600_000
    );
    expect(new Date(windowStart).toLocaleString('en-US', { timeZone: 'America/Chicago' })).toMatch(
      /12:00:00 AM$/
    );
    expect(downloadMock.mock.calls[0][0]).toMatch(
      /^club_data_\d{4}-\d{2}-\d{2}_to_\d{4}-\d{2}-\d{2}\.csv$/
    );
    expect(downloadMock.mock.calls[0][2]).toEqual(expect.any(Function));
    expect(rpcMock).toHaveBeenCalledWith(
      'ca_club_game_export_start',
      expect.objectContaining({ p_sort: 'recent', p_request_id: expect.any(String) })
    );
    expect(rpcMock).toHaveBeenCalledWith('ca_club_data_export_cancel', {
      p_export_id: 'export-1',
    });
  }, 20_000);

  it('refuses a completed file handoff after the club route changes', async () => {
    let finishHandoff: ((value: boolean) => void) | null = null;
    const handoff = new Promise<boolean>((resolve) => {
      finishHandoff = resolve;
    });
    downloadMock.mockReturnValue(handoff as unknown as boolean);
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      if (fn === 'ca_club_game_export_start') {
        return { data: { export_id: 'export-guard', total_rows: 1, status: 'ready' }, error: null };
      }
      if (fn === 'ca_club_data_export_page') {
        return {
          data: { rows: snapshot.rows, total_rows: 1, next_offset: 1, has_more: false },
          error: null,
        };
      }
      if (fn === 'ca_club_data_export_cancel') return { data: true, error: null };
      return { data: null, error: null };
    });

    const view = render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    const exportButton = await screen.findByRole('button', { name: 'Export As CSV' });
    await waitFor(() => expect(exportButton).toBeEnabled());
    fireEvent.click(exportButton);
    await waitFor(() => expect(downloadMock).toHaveBeenCalledOnce());
    const guard = downloadMock.mock.calls[0]?.[2] as (() => boolean) | undefined;
    expect(guard?.()).toBe(true);

    routeState.clubId = 'b52545cc-9e1d-411b-901e-f9c4e76bfee5';
    view.rerender(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    expect(guard?.()).toBe(false);
    finishHandoff?.(true);

    await waitFor(() => expect(screen.queryByText('Exported All 1 Games.')).toBeNull());
  });

  it.each([
    { fee: 42.501 },
    { fee_exact: Number.NaN },
    { fee_exact: '0.0049' },
    { fee_exact: Number.MAX_VALUE },
  ])(
    'refuses malformed export money %j instead of downloading a partial file',
    async (invalidMoney) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      rpcMock.mockImplementation(async (fn: string) => {
        if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
        if (fn === 'ca_club_union_invoices') return { data: [], error: null };
        if (fn === 'ca_club_game_export_start') {
          return {
            data: { export_id: 'bad-game-export', total_rows: 1, status: 'ready' },
            error: null,
          };
        }
        if (fn === 'ca_club_data_export_page') {
          return {
            data: {
              rows: [{ ...snapshot.rows[0], ...invalidMoney }],
              total_rows: 1,
              next_offset: 1,
              has_more: false,
            },
            error: null,
          };
        }
        if (fn === 'ca_club_data_export_cancel') return { data: true, error: null };
        return { data: null, error: null };
      });

      try {
        render(<ClubDataPage />);
        fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
        const exportButton = await screen.findByRole('button', { name: 'Export As CSV' });
        await waitFor(() => expect(exportButton).toBeEnabled());
        fireEvent.click(exportButton);

        expect(
          await screen.findAllByText(
            'The Complete Export Could Not Be Prepared. No Partial File Was Downloaded. Try Again.'
          )
        ).toHaveLength(2);
        expect(downloadMock).not.toHaveBeenCalled();
      } finally {
        errorSpy.mockRestore();
      }
    }
  );

  it('refuses an unreconciled prepared player export instead of downloading it', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
      if (fn === 'ca_club_player_breakdown') return { data: playerBreakdown, error: null };
      if (fn === 'ca_club_player_page') return { data: playerPageFor(args), error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      if (fn === 'ca_club_player_export_start') {
        return {
          data: { export_id: 'bad-player-export', total_rows: 1, status: 'ready' },
          error: null,
        };
      }
      if (fn === 'ca_club_data_export_page') {
        return {
          data: {
            rows: [{ ...playerBreakdown.players[0], net: 120.01 }],
            total_rows: 1,
            next_offset: 1,
            has_more: false,
          },
          error: null,
        };
      }
      if (fn === 'ca_club_data_export_cancel') return { data: true, error: null };
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
      await screen.findByText('Table Regular');
      const exportButton = screen.getByRole('button', { name: 'Export As CSV' });
      await waitFor(() => expect(exportButton).toBeEnabled());
      fireEvent.click(exportButton);

      expect(
        await screen.findAllByText(
          'The Complete Export Could Not Be Prepared. No Partial File Was Downloaded. Try Again.'
        )
      ).toHaveLength(2);
      expect(downloadMock).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('fails closed when the union statement service returns malformed rows', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
      if (fn === 'ca_club_union_invoices') return { data: [null], error: null };
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

      expect(
        await screen.findByText('Could Not Refresh Your Union Statement.')
      ).toBeInTheDocument();
      expect(screen.getByText('Shark Table One')).toBeInTheDocument();
      expect(screen.queryByText(/You Owe/i)).not.toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  });

  /**
   * THIS TEST USED TO ASSERT THE OPPOSITE, and the reason it changed matters
   * a second time.
   *
   * It briefly asserted the badge WAS present for an owner, because the
   * database masks the flag from everyone else and painting it for the one
   * entitled role was judged safe. Dan closed that on 2026-09-14, binding:
   * "NOTHING SHOULD EVER REVEAL A HORSES IDENTITY." The client now never
   * paints the flag for anyone, entitled or not - see
   * tests/a-horse-is-never-named.law.test.ts for the estate-wide guard.
   */
  it('never names a horse, even for the staff who could once see the flag', async () => {
    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
    await waitFor(() => expect(screen.getByText('Table Regular')).toBeInTheDocument());
    expect(screen.getByRole('list', { name: 'Players' })).toHaveAttribute('tabindex', '0');

    // The fixture's player carries is_horse: true, exactly as the masked RPC
    // still hands an owner - and the page paints nothing from it.
    expect(screen.queryByText('Horse')).not.toBeInTheDocument();
  });

  /**
   * A CLIENT-SIDE RESET OVER A SERVER-PAGED LIST HAS TWO WAYS TO GO WRONG, and
   * Phase 4 shipped one of them before this test existed.
   *
   * The infinite-scroll trigger compared the virtual window's endIndex against
   * the length of the list ON SCREEN. The Hide Horses toggle (retired
   * 2026-09-14 - "NOTHING SHOULD EVER REVEAL A HORSES IDENTITY", Dan, binding)
   * used to shrink that length: hiding horses on a club that is 577 horses and
   * one person took it to 1, so `endIndex >= 1 - 8` was already true before
   * anyone scrolled, every page fetched was filtered straight back out, the
   * length never grew, and the condition never stopped being true. A filter
   * became a fetch loop.
   *
   * The filter is gone, but the trigger still deliberately reads
   * allPlayers.length rather than sortedPlayers.length (see the comment on
   * that effect in ClubDataPage.tsx) - a sort change resets the same virtual
   * window a filter once shared. This is that guard's remaining edge: changing
   * the sort must settle the pager once, not loop.
   */
  it('changing the sort resets the pager once and does not loop', async () => {
    const manyRows = Array.from({ length: 30 }, (_, i) => ({
      ...playerBreakdown.players[0],
      user_id: `winner-${i}`,
      username: `Winner ${i}`,
    }));

    rpcMock.mockImplementation((fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2')
        return Promise.resolve({ data: snapshot, error: null });
      if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
      if (fn === 'ca_club_player_breakdown') {
        return Promise.resolve({
          data: playerBreakdownWithRows(manyRows, 200),
          error: null,
        });
      }
      if (fn === 'ca_club_player_page') {
        return Promise.resolve({
          data: playerPageFor(args, {
            rows: manyRows,
            has_more: true,
            filtered_count: 200,
            next_cursor: { v: 1 },
          }),
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
    await waitFor(() => expect(screen.getByText('Winner 0')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Biggest Losers' }));
    await waitFor(() =>
      expect(rpcMock).toHaveBeenCalledWith(
        'ca_club_player_page',
        expect.objectContaining({ p_sort: 'losers' })
      )
    );

    const after = rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_player_page').length;
    // Let any runaway effect run. A loop would add calls without bound.
    await new Promise((r) => setTimeout(r, 250));
    const later = rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_player_page').length;

    expect(later - after).toBeLessThanOrEqual(1);
    expect(screen.getByText('Winner 0')).toBeInTheDocument();
  });

  it('shows nothing at all when the flag was masked before it arrived', async () => {
    rpcMock.mockImplementation((fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2')
        return Promise.resolve({ data: snapshot, error: null });
      if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
      if (fn === 'ca_club_player_breakdown') {
        return Promise.resolve({
          data: {
            ...playerBreakdown,
            players: playerBreakdown.players.map((p) => ({ ...p, is_horse: false })),
          },
          error: null,
        });
      }
      // The tab paints from the PAGE, not the breakdown, so the masked value
      // has to be here too - overriding only the breakdown left the list empty
      // and the test failed on the row rather than on the badge.
      if (fn === 'ca_club_player_page') {
        return Promise.resolve({
          data: playerPageFor(args, {
            rows: playerPage.rows.map((p) => ({ ...p, is_horse: false })),
          }),
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
    await waitFor(() => expect(screen.getByText('Table Regular')).toBeInTheDocument());

    // A masked viewer gets a uniform false, so there is no badge and no
    // filter - the control would be a switch that does nothing and invites
    // the question it is not allowed to answer.
    expect(screen.queryByText('Horse')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Hide Horses|People Only/i })).toBeNull();
  });

  it('waits for auth restoration before making protected data calls', async () => {
    authState.current = { user: null, isHydrating: true };
    const { rerender } = render(<ClubDataPage />);

    expect(screen.getByText('Opening Club Data')).toBeInTheDocument();
    expect(rpcMock).not.toHaveBeenCalled();
    expect(fromMock).not.toHaveBeenCalled();

    authState.current = { user: { id: 'owner-1' }, isHydrating: false };
    rerender(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    await waitFor(() =>
      expect(rpcMock).toHaveBeenCalledWith('ca_club_data_snapshot_v2', expect.any(Object))
    );
    expect(fromMock).toHaveBeenCalledWith('clubs');
  });

  it('clears the previous club ledger before a new route can resolve', async () => {
    const secondClubId = 'b52545cc-9e1d-411b-9f1e-f9c4e76bf0e5';
    let resolveSecondSnapshot!: (result: { data: typeof snapshot; error: null }) => void;
    rpcMock.mockImplementation((fn: string, args?: { p_club_id?: string }) => {
      if (fn === 'ca_club_data_snapshot_v2' && args?.p_club_id === secondClubId) {
        return new Promise<{ data: typeof snapshot; error: null }>((resolve) => {
          resolveSecondSnapshot = resolve;
        });
      }
      if (fn === 'ca_club_data_snapshot_v2')
        return Promise.resolve({ data: snapshot, error: null });
      if (fn === 'ca_club_game_page') return Promise.resolve({ data: gamePage, error: null });
      if (fn === 'ca_club_player_breakdown') {
        return Promise.resolve({ data: playerBreakdown, error: null });
      }
      if (fn === 'ca_club_player_page') return Promise.resolve({ data: playerPage, error: null });
      if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: null });
    });

    const { rerender } = render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    await screen.findByText('Shark Table One');

    routeState.clubId = secondClubId;
    rerender(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    expect(screen.queryByText('Shark Table One')).not.toBeInTheDocument();
    expect(screen.queryByText('2.4K')).not.toBeInTheDocument();

    await waitFor(() =>
      expect(rpcMock).toHaveBeenCalledWith(
        'ca_club_data_snapshot_v2',
        expect.objectContaining({ p_club_id: secondClubId })
      )
    );
    resolveSecondSnapshot({ data: snapshot, error: null });
    await screen.findByText('Shark Table One');
  });

  it('clears the previous account ledger before the same club can load for a new account', async () => {
    let resolveNextSnapshot!: (result: { data: typeof snapshot; error: null }) => void;
    let resolveNextInvoices!: (result: { data: (typeof latestInvoice)[]; error: null }) => void;
    rpcMock.mockImplementation((fn: string) => {
      const nextAccount = authState.current.user?.id === 'owner-2';
      if (fn === 'ca_club_data_snapshot_v2' && nextAccount) {
        return new Promise<{ data: typeof snapshot; error: null }>((resolve) => {
          resolveNextSnapshot = resolve;
        });
      }
      if (fn === 'ca_club_union_invoices' && nextAccount) {
        return new Promise<{ data: (typeof latestInvoice)[]; error: null }>((resolve) => {
          resolveNextInvoices = resolve;
        });
      }
      if (fn === 'ca_club_data_snapshot_v2')
        return Promise.resolve({ data: snapshot, error: null });
      if (fn === 'ca_club_game_page') return Promise.resolve({ data: gamePage, error: null });
      if (fn === 'ca_club_union_invoices') {
        return Promise.resolve({ data: [latestInvoice], error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const view = render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    await screen.findByText('Shark Table One');
    await screen.findByText('-350');

    authState.current = { user: { id: 'owner-2' }, isHydrating: false };
    view.rerender(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    expect(screen.queryByText('Shark Table One')).toBeNull();
    expect(screen.queryByText('-350')).toBeNull();
    expect(screen.queryByText('2.4K')).toBeNull();
    await waitFor(() => expect(resolveNextSnapshot).toBeTypeOf('function'));
    await waitFor(() => expect(resolveNextInvoices).toBeTypeOf('function'));

    resolveNextSnapshot({ data: snapshot, error: null });
    resolveNextInvoices({ data: [], error: null });
    await screen.findByText('Shark Table One');
  });

  it('retires a pending game response when a date link is rejected and reloads after returning', async () => {
    const defaultRpc = rpcMock.getMockImplementation()!;
    const pending: Array<(value: unknown) => void> = [];
    rpcMock.mockImplementation((fn: string, args?: Record<string, unknown>) =>
      fn === 'ca_club_data_snapshot_v2'
        ? new Promise((finish) => pending.push(finish))
        : defaultRpc(fn, args)
    );
    const view = render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    await waitFor(() => expect(pending).toHaveLength(1));
    routeState.search = new URLSearchParams(
      'view=advanced&dataStart=2020-01-01&dataEnd=2020-01-01'
    );
    view.rerender(<ClubDataPage />);
    expect(screen.getByText('Choose Dates Within The Past 90 Days.')).toBeInTheDocument();
    await act(async () => pending[0]({ data: snapshot, error: null }));
    expect(screen.queryByText('Shark Table One')).not.toBeInTheDocument();
    expect(pending).toHaveLength(1);
    routeState.search = new URLSearchParams('view=advanced');
    view.rerender(<ClubDataPage />);
    await waitFor(() => expect(pending).toHaveLength(2));
    await act(async () => pending[1]({ data: snapshot, error: null }));
    await screen.findByText('Shark Table One');
  });

  it('retires a hidden pending player response before an invalid date link can show it', async () => {
    const defaultRpc = rpcMock.getMockImplementation()!;
    const pending: Array<{
      fn: string;
      args: Record<string, unknown>;
      finish: (value: unknown) => void;
    }> = [];
    rpcMock.mockImplementation((fn: string, args: Record<string, unknown> = {}) =>
      fn === 'ca_club_player_breakdown' || fn === 'ca_club_player_page'
        ? new Promise((finish) => pending.push({ fn, args, finish }))
        : defaultRpc(fn, args)
    );
    const view = render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    await screen.findByText('Shark Table One');
    fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
    await waitFor(() => expect(pending).toHaveLength(2));
    fireEvent.click(screen.getByRole('tab', { name: 'Games' }));
    routeState.search = new URLSearchParams(
      'view=advanced&dataTab=games&dataStart=2020-01-01&dataEnd=2020-01-01'
    );
    view.rerender(<ClubDataPage />);
    routeState.search.set('dataTab', 'players');
    view.rerender(<ClubDataPage />);
    await act(async () => {
      for (const read of pending)
        read.finish({
          data: read.fn === 'ca_club_player_breakdown' ? playerBreakdown : playerPageFor(read.args),
          error: null,
        });
    });
    expect(screen.queryByText('Table Regular')).not.toBeInTheDocument();
    expect(pending).toHaveLength(2);
    routeState.search = new URLSearchParams('view=advanced&dataTab=players');
    view.rerender(<ClubDataPage />);
    await waitFor(() => expect(pending).toHaveLength(4));
    await act(async () => {
      for (const read of pending.slice(2))
        read.finish({
          data: read.fn === 'ca_club_player_breakdown' ? playerBreakdown : playerPageFor(read.args),
          error: null,
        });
    });
    await screen.findByText('Table Regular');
  });

  it('supports arrow-key tab navigation with a roving tab stop', async () => {
    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '7 Days' }));
    const expectedQuery = new URLSearchParams(routeState.search);
    expect(expectedQuery.get('dataDays')).toBe('7');
    const gamesTab = screen.getByRole('tab', { name: 'Games' });
    const playersTab = screen.getByRole('tab', { name: 'Players' });

    expect(gamesTab).toHaveAttribute('tabindex', '0');
    expect(playersTab).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(gamesTab, { key: 'ArrowRight' });

    await waitFor(() => expect(playersTab).toHaveAttribute('aria-selected', 'true'));
    expect(playersTab).toHaveAttribute('tabindex', '0');
    await waitFor(() => expect(playersTab).toHaveFocus());
    expectedQuery.set('dataTab', 'players');
    expect(routeState.search.toString()).toBe(expectedQuery.toString());
  });

  it('refreshes the game ledger and union statement together', async () => {
    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    const refresh = screen.getByRole('button', { name: 'Refresh Club Ledger' });

    await waitFor(() => expect(refresh).toBeEnabled());
    expect(rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_data_snapshot_v2')).toHaveLength(1);
    expect(rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_union_invoices')).toHaveLength(1);

    fireEvent.click(refresh);

    await waitFor(() =>
      expect(rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_data_snapshot_v2')).toHaveLength(2)
    );
    expect(rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_union_invoices')).toHaveLength(2);
    await screen.findByText('Club Ledger Refreshed.');
  });

  it('commits the first player read through repeated refreshes and rejects an outgoing club read', async () => {
    const defaultRpc = rpcMock.getMockImplementation()!;
    const pending: Array<{
      fn: string;
      args: Record<string, unknown>;
      finish: (value: unknown) => void;
    }> = [];
    rpcMock.mockImplementation((fn: string, args: Record<string, unknown> = {}) => {
      if (fn === 'ca_club_player_breakdown' || fn === 'ca_club_player_page') {
        return new Promise((finish) => pending.push({ fn, args, finish }));
      }
      return defaultRpc(fn, args);
    });
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const finish = (reads: typeof pending, name: string) => {
      const rows = [{ ...playerBreakdown.players[0], username: name }];
      for (const read of reads) {
        read.finish({
          data:
            read.fn === 'ca_club_player_breakdown'
              ? playerBreakdownWithRows(rows, 1)
              : playerPageFor(read.args, { rows }),
          error: null,
        });
      }
    };
    try {
      const view = render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      await screen.findByText('Shark Table One');
      fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
      await waitFor(() => expect(pending).toHaveLength(2));
      for (let signal = 0; signal < 3; signal++) {
        await act(async () => document.dispatchEvent(new Event('visibilitychange')));
      }
      // A refresh asks the same question. It must join the bounded first read,
      // rather than steal its version and discard its eventual valid rows.
      expect(pending).toHaveLength(2);
      const refresh = screen.getByRole('button', { name: 'Refresh Club Ledger' });
      await act(async () => {
        fireEvent.click(refresh);
        // Drain the already-resolved game/invoice reads. Players alone remain
        // deferred, so a completed refresh here would be false success.
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(refresh).toBeDisabled();
      expect(screen.queryByText('Club Ledger Refreshed.')).not.toBeInTheDocument();
      await act(async () => finish(pending.splice(0), 'First Player'));
      await screen.findByText('First Player');
      await screen.findByText('Club Ledger Refreshed.');
      expect(screen.queryByText('Loading Players')).not.toBeInTheDocument();

      // A deliberate sort and then a club change are different questions.
      fireEvent.click(screen.getByRole('button', { name: 'Biggest Losers' }));
      await waitFor(() => expect(pending).toHaveLength(2));
      const outgoing = pending.splice(0);
      routeState.clubId = 'b52545cc-9e1d-411b-9f1e-f9c4e76bf0e5';
      view.rerender(<ClubDataPage />);
      expect(screen.getByRole('button', { name: 'Report Tools' })).toHaveAttribute(
        'aria-expanded',
        'true'
      );
      await waitFor(() => expect(pending).toHaveLength(2));
      await act(async () => finish(outgoing, 'Outgoing Player'));
      expect(screen.queryByText('Outgoing Player')).not.toBeInTheDocument();
      expect(screen.getByText('Loading Players')).toBeInTheDocument();
      await act(async () => finish(pending.splice(0), 'Incoming Player'));
      await screen.findByText('Incoming Player');
      expect(screen.queryByText('Loading Players')).not.toBeInTheDocument();
    } finally {
      visible.mockRestore();
    }
  });

  it('keeps manual recovery available during a silent player reconciliation', async () => {
    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
    await screen.findByText('Table Regular');

    const pendingPlayers: Array<() => void> = [];
    rpcMock.mockImplementation((fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2')
        return Promise.resolve({ data: snapshot, error: null });
      if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
      if (fn === 'ca_club_player_breakdown') {
        return new Promise((resolve) =>
          pendingPlayers.push(() => resolve({ data: playerBreakdown, error: null }))
        );
      }
      if (fn === 'ca_club_player_page') {
        return new Promise((resolve) =>
          pendingPlayers.push(() => resolve({ data: playerPage, error: null }))
        );
      }
      return Promise.resolve({ data: null, error: null });
    });

    const before = rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_player_breakdown').length;
    // The background refresh is due on the page's 60 s floor (2026-11-29).
    vi.useFakeTimers({ now: Date.now() });
    try {
      act(() => realtimeState.busHandler?.({ clubId: CLUB_ID }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(61_000);
      });
    } finally {
      vi.useRealTimers();
    }
    await waitFor(
      () =>
        expect(rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_player_breakdown').length).toBe(
          before + 1
        ),
      { timeout: 2_000 }
    );

    expect(screen.getByRole('button', { name: 'Refresh Club Ledger' })).toBeEnabled();
    expect(screen.getByText('Table Regular')).toBeInTheDocument();

    act(() => pendingPlayers.splice(0).forEach((resolve) => resolve()));
  });

  it('keeps verified game rows visible when a background refresh is transiently refused', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let snapshotRequest = 0;
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        snapshotRequest += 1;
        return snapshotRequest === 1
          ? { data: snapshot, error: null }
          : { data: null, error: { code: '57014', message: 'statement timeout' } };
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      await screen.findByText('Shark Table One');
      const refresh = screen.getByRole('button', { name: 'Refresh Club Ledger' });
      await waitFor(() => expect(refresh).toBeEnabled());

      fireEvent.click(refresh);

      await screen.findByText(
        /Live Refresh Is Delayed\. Showing The Last Verified Snapshot/i,
        {},
        { timeout: 12_000 }
      );
      expect(screen.getByText('Shark Table One')).toBeInTheDocument();
      expect(screen.queryByText('Could Not Load Club Data.')).not.toBeInTheDocument();
      expect(screen.getByText(/Showing The Last Verified Snapshot/i)).toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  }, 15_000);

  it('keeps the last verified snapshot and cache when a successful refresh is contradictory', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let returnMalformed = false;
    const malformed = {
      ...snapshot,
      summary: { ...snapshot.summary, fee: 999 },
      rows: [{ ...snapshot.rows[0], id: 'malformed-game', name: 'Malformed Table' }],
    };
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        return { data: returnMalformed ? malformed : snapshot, error: null };
      }
      if (fn === 'ca_club_game_page') return { data: gamePage, error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      await screen.findByText('Shark Table One');
      returnMalformed = true;

      const refresh = screen.getByRole('button', { name: 'Refresh Club Ledger' });
      await waitFor(() => expect(refresh).toBeEnabled());
      fireEvent.click(refresh);

      await screen.findByText(/Live Refresh Is Delayed\. Showing The Last Verified Snapshot/i);
      expect(screen.getByText('Shark Table One')).toBeInTheDocument();
      expect(screen.queryByText('Malformed Table')).not.toBeInTheDocument();
      expect(screen.getAllByText('Delayed').length).toBeGreaterThan(0);

      const gameCacheKey = Object.keys(sessionStorage).find((key) => key.includes('kind=games'));
      expect(gameCacheKey).toBeTruthy();
      const cached = JSON.parse(sessionStorage.getItem(gameCacheKey!) || '{}');
      expect(cached.data.snapshot.rows[0].name).toBe('Shark Table One');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('lets the first player response paint during realtime invalidations', async () => {
    let resolveBreakdown!: (value: unknown) => void;
    let resolvePage!: (value: unknown) => void;
    const totals = new Promise((resolve) => {
      resolveBreakdown = resolve;
    });
    const firstPage = new Promise((resolve) => {
      resolvePage = resolve;
    });
    const ordinaryRpc = rpcMock.getMockImplementation()!;
    rpcMock.mockImplementation((fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_player_breakdown') return totals;
      if (fn === 'ca_club_player_page') return firstPage;
      return ordinaryRpc(fn, args);
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    await screen.findByText('Shark Table One');
    fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
    await screen.findByText('Loading Players');
    act(() => realtimeState.busHandler?.({ clubId: CLUB_ID }));
    // The existing realtime debounce is 750ms. Let that real callback execute
    // while both first-paint RPCs remain deferred, rather than racing timers.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 850));
    });
    const reads = rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_player_page');
    expect(reads).toHaveLength(1);
    await act(async () => {
      resolveBreakdown({ data: playerBreakdown, error: null });
      resolvePage({ data: playerPageFor(), error: null });
    });
    expect(await screen.findByText('Table Regular')).toBeVisible();
    expect(screen.queryByText('Loading Players')).not.toBeInTheDocument();
  });

  it('releases the first player read after failure so explicit recovery can succeed', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ordinaryRpc = rpcMock.getMockImplementation()!;
    let refused = true;
    rpcMock.mockImplementation((fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_player_page' && refused) {
        return Promise.resolve({
          data: null,
          error: { code: 'PGRST202', message: 'read unavailable' },
        });
      }
      return ordinaryRpc(fn, args);
    });
    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      await screen.findByText('Shark Table One');
      fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
      const retry = await screen.findByRole('button', { name: 'Try Again' });
      expect(screen.queryByText('Loading Players')).not.toBeInTheDocument();
      expect(screen.queryByText('Table Regular')).not.toBeInTheDocument();
      refused = false;
      fireEvent.click(retry);
      expect(await screen.findByText('Table Regular')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Try Again' })).not.toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('keeps verified player rows visible when a background refresh is transiently refused', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
      await screen.findByText('Table Regular');

      rpcMock.mockImplementation(async (fn: string) => {
        if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
        if (fn === 'ca_club_union_invoices') return { data: [], error: null };
        if (fn === 'ca_club_player_breakdown' || fn === 'ca_club_player_page') {
          return { data: null, error: { code: '57014', message: 'statement timeout' } };
        }
        return { data: null, error: null };
      });

      const before = rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_player_breakdown').length;
      // The background refresh is due on the page's 60 s floor (2026-11-29).
      vi.useFakeTimers({ now: Date.now() });
      try {
        act(() => realtimeState.busHandler?.({ clubId: CLUB_ID }));
        // Exactly the floor: the refused read's own retry ladder starts 350 ms
        // later, and this test counts the refresh, not the retries.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(60_000);
        });
      } finally {
        vi.useRealTimers();
      }

      await waitFor(
        () =>
          expect(
            rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_player_breakdown').length
          ).toBe(before + 1),
        { timeout: 2_000 }
      );
      expect(screen.getByText('Table Regular')).toBeInTheDocument();
      expect(screen.queryByText('Could Not Load Player Data.')).not.toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('keeps the last verified statement visible through a transient refresh failure', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let invoiceRequest = 0;
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
      if (fn === 'ca_club_game_page') return { data: gamePage, error: null };
      if (fn === 'ca_club_player_breakdown') return { data: playerBreakdown, error: null };
      if (fn === 'ca_club_player_page') return { data: playerPage, error: null };
      if (fn === 'ca_club_union_invoices') {
        invoiceRequest += 1;
        return invoiceRequest === 1
          ? { data: [latestInvoice], error: null }
          : { data: null, error: { message: 'temporary network failure' } };
      }
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      await screen.findByText(/-350/);
      const refresh = screen.getByRole('button', { name: 'Refresh Club Ledger' });
      await waitFor(() => expect(refresh).toBeEnabled());

      fireEvent.click(refresh);

      await screen.findByText(/Could Not Refresh Your Union Statement/i);
      expect(screen.getByText(/Showing The Last Verified Statement/i)).toBeInTheDocument();
      expect(screen.getByText(/-350/)).toBeInTheDocument();
      expect(screen.getByText('Refresh Finished With Some Data Unavailable.')).toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('heals one transient cold-start cancellation before exposing an error state', async () => {
    let snapshotRequest = 0;
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        snapshotRequest += 1;
        return snapshotRequest === 1
          ? {
              data: null,
              error: { code: '57014', message: 'canceling statement due to statement timeout' },
            }
          : { data: snapshot, error: null };
      }
      if (fn === 'ca_club_game_page') return { data: gamePage, error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    await screen.findByText('Shark Table One');
    expect(snapshotRequest).toBe(2);
    expect(screen.queryByText('Could Not Load Club Data.')).not.toBeInTheDocument();
  });

  it('keeps healing through a contended cold start before exposing an error state', async () => {
    let snapshotRequest = 0;
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        snapshotRequest += 1;
        return snapshotRequest < 4
          ? {
              data: null,
              error: { code: '57014', message: 'canceling statement due to statement timeout' },
            }
          : { data: snapshot, error: null };
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    await screen.findByText('Shark Table One', {}, { timeout: 5_000 });
    // Four calls prove that three transient cancellations healed. A concurrent
    // visibility/revalidation signal may legitimately start another
    // authoritative read after first paint, so the user contract is a lower
    // bound rather than an arbitrary transport-call ceiling.
    expect(snapshotRequest).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText('Could Not Load Club Data.')).not.toBeInTheDocument();
  });

  it('a failed read with nothing held says so, and Try Again keeps saying so until it loads', async () => {
    // CLAUDE.md 10.86 rule 1. The Try Again button asks to preserve held data;
    // with nothing held, a second failure used to clear the message and leave
    // an empty Games list with no message and no Try Again.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let mode: 'fail' | 'empty' = 'fail';
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        return mode === 'fail'
          ? { data: null, error: { code: '22P02', message: 'invalid input syntax' } }
          : { data: zeroSnapshot, error: null };
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });
    const gamesAlert = () =>
      screen
        .queryAllByRole('alert')
        .find((el) => el.textContent?.includes('Could Not Load Club Data.'));

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      await waitFor(() => expect(gamesAlert()).toBeTruthy());
      expect(screen.queryByText('No Games In This Period.')).not.toBeInTheDocument();

      const before = rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_data_snapshot_v2').length;
      fireEvent.click(within(gamesAlert()!).getByRole('button', { name: 'Try Again' }));
      await waitFor(() =>
        expect(
          rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_data_snapshot_v2').length
        ).toBeGreaterThan(before)
      );
      await waitFor(() => expect(gamesAlert()).toBeTruthy());
      expect(within(gamesAlert()!).getByRole('button', { name: 'Try Again' })).toBeEnabled();
      expect(screen.queryByText('No Games In This Period.')).not.toBeInTheDocument();
      expect(screen.queryByText('Live Refresh Delayed')).not.toBeInTheDocument();

      // The genuinely empty ledger is a different thing, and it says so.
      mode = 'empty';
      fireEvent.click(within(gamesAlert()!).getByRole('button', { name: 'Try Again' }));
      expect(await screen.findByText('No Games In This Period.')).toBeInTheDocument();
      expect(gamesAlert()).toBeUndefined();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('treats a contradictory success response as unavailable instead of live or cached', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const malformed = {
      ...snapshot,
      summary: { ...snapshot.summary, total_winnings: null },
    };
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: malformed, error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

      expect(await screen.findByText('Ledger Unavailable')).toBeInTheDocument();
      expect(screen.queryByText('Shark Table One')).not.toBeInTheDocument();
      expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
      expect(Object.keys(sessionStorage).filter((key) => key.includes('kind=games'))).toHaveLength(
        0
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it.each([
    [
      'another reporting window',
      {
        ...snapshot,
        range: { start: snapshot.previous_range.start, end: snapshot.previous_range.end, days: 1 },
        previous_range: (() => {
          const end = new Date(`${snapshot.previous_range.start}T00:00:00Z`);
          end.setUTCDate(end.getUTCDate() - 1);
          const start = new Date(end);
          start.setUTCDate(start.getUTCDate());
          return {
            start: start.toISOString().slice(0, 10),
            end: end.toISOString().slice(0, 10),
            days: 1,
          };
        })(),
      },
    ],
    ['another filter scope', { ...snapshot, filters: { ...snapshot.filters, game: 'OMAHA' } }],
  ])('refuses a well-formed success receipt for %s', async (_name, wrongScope) => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: wrongScope, error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

      expect(await screen.findByText('Ledger Unavailable')).toBeInTheDocument();
      expect(screen.queryByText('Shark Table One')).not.toBeInTheDocument();
      expect(Object.keys(sessionStorage).filter((key) => key.includes('kind=games'))).toHaveLength(
        0
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it.each([
    [
      'an overlapping comparison window',
      {
        ...snapshot,
        previous_range: { start: '2026-08-04', end: '2026-08-17', days: 14 },
      },
    ],
    [
      'a fabricated comparison delta',
      {
        ...snapshot,
        delta: { ...snapshot.delta, fee_pct: 7.3 },
      },
    ],
  ])('refuses %s instead of certifying it live', async (_name, malformed) => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: malformed, error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

      expect(await screen.findByText('Ledger Unavailable')).toBeInTheDocument();
      expect(screen.queryByText('Shark Table One')).not.toBeInTheDocument();
      expect(Object.keys(sessionStorage).filter((key) => key.includes('kind=games'))).toHaveLength(
        0
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('refuses malformed player money instead of caching a false player ledger', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
      if (fn === 'ca_club_player_breakdown') {
        return {
          data: {
            ...playerBreakdown,
            totals: { ...playerBreakdown.totals, net: null },
          },
          error: null,
        };
      }
      if (fn === 'ca_club_player_page') return { data: playerPage, error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      await screen.findByText('Shark Table One');
      fireEvent.click(screen.getByRole('tab', { name: 'Players' }));

      expect(await screen.findByText('Could Not Load Player Data.')).toBeInTheDocument();
      expect(screen.queryByText('Table Regular')).not.toBeInTheDocument();
      expect(
        Object.keys(sessionStorage).filter((key) => key.includes('kind=players'))
      ).toHaveLength(0);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('refuses a well-formed player total for a different reporting window', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const wrongWindow = {
      ...playerBreakdown,
      range: {
        start: snapshot.previous_range.start,
        end: snapshot.previous_range.end,
        days: 14,
      },
    };
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
      if (fn === 'ca_club_player_breakdown') return { data: wrongWindow, error: null };
      if (fn === 'ca_club_player_page') return { data: playerPage, error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      await screen.findByText('Shark Table One');
      fireEvent.click(screen.getByRole('tab', { name: 'Players' }));

      expect(await screen.findByText('Could Not Load Player Data.')).toBeInTheDocument();
      expect(screen.queryByText('Table Regular')).not.toBeInTheDocument();
      expect(
        Object.keys(sessionStorage).filter((key) => key.includes('kind=players'))
      ).toHaveLength(0);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('aborts a protected request when its response deadline expires', async () => {
    vi.useFakeTimers({ now: FIXTURE_NOW });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const snapshotSignals: AbortSignal[] = [];
    const pending = new Promise<never>(() => undefined);
    const abortableSnapshot = {
      then: pending.then.bind(pending),
      abortSignal(signal: AbortSignal) {
        snapshotSignals.push(signal);
        return this;
      },
    };
    rpcMock.mockImplementation((fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') return abortableSnapshot;
      if (fn === 'ca_club_game_page') return Promise.resolve({ data: gamePage, error: null });
      if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: null });
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      // Settle request-starting effects before advancing the clock. A single
      // large advance inside act can defer a React effect until after the
      // deadline and replace the captured signal with a newly started retry.
      await act(async () => undefined);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        expect(snapshotSignals).toHaveLength(attempt + 1);
        expect(snapshotSignals[attempt].aborted).toBe(false);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(12_000);
        });
        expect(snapshotSignals[attempt].aborted).toBe(true);
        if (attempt < 3) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(350 * 2 ** attempt);
          });
        }
      }
      expect(snapshotSignals).toHaveLength(4);
      expect(
        screen.getByText('Club Data Took Too Long To Respond. Try Again.')
      ).toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('stops retrying a timed-out read once the page has unmounted', async () => {
    // A read ladder that outlived the page kept sending full-window snapshot
    // scans after the operator left, and in this file it leaked into the next
    // test's mock: the deadline test above saw an extra request on loaded CI
    // runners (PRs #7281, #7282, #7283).
    vi.useFakeTimers({ now: FIXTURE_NOW });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const pending = new Promise<never>(() => undefined);
    let snapshotCalls = 0;
    const abortableSnapshot = {
      then: pending.then.bind(pending),
      abortSignal() {
        return this;
      },
    };
    rpcMock.mockImplementation((fn: string) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        snapshotCalls += 1;
        return abortableSnapshot;
      }
      if (fn === 'ca_club_game_page') return Promise.resolve({ data: gamePage, error: null });
      if (fn === 'ca_club_union_invoices') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: null });
    });

    try {
      const { unmount } = render(<ClubDataPage />);
      await act(async () => undefined);
      expect(snapshotCalls).toBe(1);
      unmount();
      // Past every deadline and backoff a full ladder could use.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4 * 12_000 + 350 * 7 + 1_000);
      });
      expect(snapshotCalls).toBe(1);
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('revalidates a cached player sort without accepting the previous sort response', async () => {
    const endDate = pacificToday();
    const start = new Date(endDate + 'T00:00:00Z');
    start.setUTCDate(start.getUTCDate());
    const loser = {
      ...playerBreakdown.players[0],
      user_id: 'loser-1',
      username: 'Cached Loser',
      net: -120,
      cash_net: -120,
    };
    const freshLoser = { ...loser, username: 'Verified Loser' };
    const nextLoser = {
      ...loser,
      user_id: 'loser-2',
      username: 'Next Loser',
      is_horse: false,
      net: -100,
      cash_net: -100,
    };
    const winnerRows = Array.from({ length: 100 }, (_, i) =>
      i === 0
        ? playerBreakdown.players[0]
        : { ...playerBreakdown.players[0], user_id: 'winner-' + i, username: 'Winner ' + i }
    );
    const loserRows = Array.from({ length: 100 }, (_, i) =>
      i === 0 ? loser : { ...loser, user_id: 'loser-other-' + i, username: 'Loser ' + i }
    );
    const winnerCursor = { value: 120, id: winnerRows[99].user_id };
    const loserCursor = { value: -120, id: loserRows[99].user_id };
    for (const [sort, rows, cursor] of [
      ['winners', winnerRows, winnerCursor],
      ['losers', loserRows, loserCursor],
    ] as const) {
      writeClubDataCache(
        'owner-1',
        CLUB_ID,
        clubDataQueryKey({
          kind: 'players',
          startDate: start.toISOString().slice(0, 10),
          endDate,
          playerSort: sort,
        }),
        { players: playerBreakdownWithRows(rows, 101), cursor, hasMore: true }
      );
    }
    type Reply = { data: Record<string, unknown>; error: null };
    let resolveWinners: ((result: Reply) => void) | undefined;
    let resolveLosers: ((result: Reply) => void) | undefined;
    let winnersArgs: Record<string, unknown> = {};
    let losersArgs: Record<string, unknown> = {};
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
      if (fn === 'ca_club_game_page') return { data: gamePage, error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      if (fn === 'ca_club_player_breakdown')
        return { data: playerBreakdownWithRows(playerBreakdown.players, 101), error: null };
      if (fn === 'ca_club_player_page' && args?.p_cursor) {
        return {
          data: playerPageFor(args, {
            rows: [nextLoser],
            filtered_count: 101,
          }),
          error: null,
        };
      }
      if (fn === 'ca_club_player_page' && args?.p_sort === 'losers') {
        losersArgs = args;
        return new Promise<Reply>((resolve) => {
          resolveLosers = resolve;
        });
      }
      if (fn === 'ca_club_player_page') {
        winnersArgs = args ?? {};
        return new Promise<Reply>((resolve) => {
          resolveWinners = resolve;
        });
      }
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
      await screen.findByText('Table Regular');
      await waitFor(() => expect(resolveWinners).toBeTypeOf('function'));
      fireEvent.click(screen.getByRole('button', { name: 'Biggest Losers' }));
      await screen.findByText('Cached Loser');
      await waitFor(() => expect(resolveLosers).toBeTypeOf('function'));

      await act(async () => {
        resolveWinners?.({
          data: playerPageFor(winnersArgs, {
            rows: [{ ...winnerRows[0], username: 'Retired Winner' }, ...winnerRows.slice(1)],
            next_cursor: winnerCursor,
            has_more: true,
            filtered_count: 101,
          }),
          error: null,
        });
      });
      expect(screen.getByText('Cached Loser')).toBeInTheDocument();
      expect(screen.queryByText('Retired Winner')).not.toBeInTheDocument();
      act(() => realtimeState.busHandler?.({ clubId: CLUB_ID }));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 850));
      });
      // The stale winner's finally must not release the newer loser request.
      expect(
        rpcMock.mock.calls.filter(
          ([fn, args]) => fn === 'ca_club_player_page' && args?.p_sort === 'losers'
        )
      ).toHaveLength(1);

      await act(async () => {
        resolveLosers?.({
          data: playerPageFor(losersArgs, {
            rows: [freshLoser, ...loserRows.slice(1)],
            next_cursor: loserCursor,
            has_more: true,
            filtered_count: 101,
          }),
          error: null,
        });
      });
      await screen.findByText('Verified Loser');
      fireEvent.click(screen.getByRole('button', { name: 'Load More Players - 100 Of 101' }));
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: /Load More Players|Loading More Players/ })
        ).not.toBeInTheDocument()
      );
      expect(rpcMock).toHaveBeenCalledWith(
        'ca_club_player_page',
        expect.objectContaining({ p_sort: 'losers', p_cursor: loserCursor })
      );
      expect(
        rpcMock.mock.calls.some(
          ([fn, args]) =>
            fn === 'ca_club_player_page' &&
            args?.p_sort === 'losers' &&
            args?.p_cursor?.id === winnerCursor.id
        )
      ).toBe(false);
    } finally {
      await act(async () => {
        resolveWinners?.({ data: playerPageFor(winnersArgs), error: null });
        resolveLosers?.({ data: playerPageFor(losersArgs), error: null });
      });
    }
  });

  it('keeps the new player pagination owned when an old sort page settles', async () => {
    const loser = {
      ...playerBreakdown.players[0],
      user_id: 'loser-1',
      username: 'Current Loser',
      net: -120,
      cash_net: -120,
    };
    const nextLoser = {
      ...loser,
      user_id: 'loser-2',
      username: 'Next Loser',
      is_horse: false,
      net: -100,
      cash_net: -100,
    };
    const winnerRows = Array.from({ length: 100 }, (_, i) =>
      i === 0
        ? playerBreakdown.players[0]
        : { ...playerBreakdown.players[0], user_id: 'winner-' + i, username: 'Winner ' + i }
    );
    const loserRows = Array.from({ length: 100 }, (_, i) =>
      i === 0 ? loser : { ...loser, user_id: 'loser-other-' + i, username: 'Loser ' + i }
    );
    type Reply = { data: Record<string, unknown>; error: null };
    let resolveOldPage: ((result: Reply) => void) | undefined;
    let resolveCurrentPage: ((result: Reply) => void) | undefined;
    let oldPageArgs: Record<string, unknown> = {};
    let currentPageArgs: Record<string, unknown> = {};
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
      if (fn === 'ca_club_game_page') return { data: gamePage, error: null };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      if (fn === 'ca_club_player_breakdown')
        return { data: playerBreakdownWithRows(playerBreakdown.players, 101), error: null };
      if (fn === 'ca_club_player_page' && args?.p_cursor) {
        return new Promise<Reply>((resolve) => {
          if (args.p_sort === 'losers') {
            currentPageArgs = args;
            resolveCurrentPage = resolve;
          } else {
            oldPageArgs = args;
            resolveOldPage = resolve;
          }
        });
      }
      if (fn === 'ca_club_player_page') {
        const rows = args?.p_sort === 'losers' ? loserRows : winnerRows;
        const row = rows[99];
        return {
          data: playerPageFor(args, {
            rows,
            next_cursor: { value: row.net, id: row.user_id },
            has_more: true,
            filtered_count: 101,
          }),
          error: null,
        };
      }
      return { data: null, error: null };
    });

    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
      const first = await screen.findByRole('button', { name: 'Load More Players - 100 Of 101' });
      fireEvent.click(first);
      await waitFor(() => expect(resolveOldPage).toBeTypeOf('function'));
      fireEvent.click(screen.getByRole('button', { name: 'Biggest Losers' }));
      await screen.findByText('Current Loser');
      const current = await screen.findByRole('button', { name: 'Load More Players - 100 Of 101' });
      await waitFor(() => expect(current).toBeEnabled());
      fireEvent.click(current);
      await waitFor(() => expect(resolveCurrentPage).toBeTypeOf('function'));
      await act(async () => {
        resolveOldPage?.({
          data: playerPageFor(oldPageArgs, {
            rows: [
              { ...playerBreakdown.players[0], user_id: 'retired-page', username: 'Retired Page' },
            ],
          }),
          error: null,
        });
      });

      const pending = screen.getByRole('button', { name: 'Loading More Players' });
      expect(pending).toBeDisabled();
      fireEvent.click(pending);
      expect(
        rpcMock.mock.calls.filter(
          ([fn, args]) =>
            fn === 'ca_club_player_page' && args?.p_sort === 'losers' && args?.p_cursor
        )
      ).toHaveLength(1);
      expect(screen.queryByText('Retired Page')).not.toBeInTheDocument();
      await act(async () => {
        resolveCurrentPage?.({
          data: playerPageFor(currentPageArgs, { rows: [nextLoser], filtered_count: 101 }),
          error: null,
        });
      });
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: /Load More Players|Loading More Players/ })
        ).not.toBeInTheDocument()
      );
    } finally {
      await act(async () => {
        resolveOldPage?.({ data: playerPageFor(oldPageArgs), error: null });
        resolveCurrentPage?.({ data: playerPageFor(currentPageArgs), error: null });
      });
    }
  });

  it('asks the server for the selected player order before slicing the page', async () => {
    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    fireEvent.click(screen.getByRole('tab', { name: 'Players' }));
    await screen.findByText('Table Regular');

    fireEvent.click(screen.getByRole('button', { name: 'Biggest Losers' }));

    await waitFor(() =>
      expect(rpcMock).toHaveBeenCalledWith(
        'ca_club_player_page',
        expect.objectContaining({ p_sort: 'losers', p_cursor: null })
      )
    );
  });

  it('continues the Games ledger from the opaque server cursor without duplicates', async () => {
    const secondRow = {
      ...snapshot.rows[0],
      id: 'game-2',
      name: 'Shark Table Two',
      started_at: '2026-08-30T11:00:00Z',
    };
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        return { data: snapshotWithRows(snapshot.rows, 2), error: null };
      }
      if (fn === 'ca_club_game_page') {
        return {
          data: gamePageFor(args, {
            rows: [secondRow],
            next_cursor: null,
            has_more: false,
            filtered_count: 2,
          }),
          error: null,
        };
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      if (fn === 'ca_club_player_breakdown') return { data: playerBreakdown, error: null };
      if (fn === 'ca_club_player_page') return { data: playerPageFor(args), error: null };
      return { data: null, error: null };
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    await screen.findByText('Shark Table Two');
    expect(screen.getAllByText('Shark Table One')).toHaveLength(1);
    expect(rpcMock).toHaveBeenCalledWith(
      'ca_club_game_page',
      expect.objectContaining({
        p_cursor: expect.objectContaining({ kind: 'CASH', id: 'game-1' }),
      })
    );
  });

  it('warms the first recent continuation after the initial verified snapshot', async () => {
    const recentRows = Array.from({ length: 200 }, (_, index) => ({
      ...snapshot.rows[0],
      id: `recent-game-${index + 1}`,
      name: `Recent Game ${index + 1}`,
      started_at: new Date(Date.UTC(2026, 7, 30, 12, 0, 0) - index * 1_000).toISOString(),
    }));
    let resolvePrefetch!: (result: { data: Record<string, unknown>; error: null }) => void;
    let prefetchArgs: Record<string, unknown> = {};
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        expect(args?.p_limit).toBe(100);
        return {
          data: snapshotWithRows(recentRows.slice(0, 100), 250),
          error: null,
        };
      }
      if (fn === 'ca_club_game_page') {
        prefetchArgs = args ?? {};
        expect(args).toEqual(
          expect.objectContaining({
            p_sort: 'recent',
            p_limit: 100,
            p_cursor: expect.objectContaining({ kind: 'CASH', id: 'recent-game-100' }),
          })
        );
        return new Promise((resolve) => {
          resolvePrefetch = resolve;
        });
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    const loadMore = await screen.findByRole('button', {
      name: 'Load More Games - 100 Of 250',
    });
    await waitFor(() => expect(resolvePrefetch).toBeTypeOf('function'));
    const pageCallsBeforeClick = rpcMock.mock.calls.filter(
      ([fn]) => fn === 'ca_club_game_page'
    ).length;
    fireEvent.click(loadMore);
    await screen.findByRole('button', { name: 'Loading More Games' });
    resolvePrefetch({
      data: gamePageFor(prefetchArgs, {
        rows: recentRows.slice(100),
        next_cursor: { value: 1, time: 1, kind: 'CASH', id: 'recent-game-200' },
        has_more: true,
        filtered_count: 250,
      }),
      error: null,
    });

    // Two hundred ledger rows render after the page lands; under a loaded CI
    // runner that took longer than the default 1s (publish run 38981365558).
    await screen.findByRole('button', { name: 'Load More Games - 200 Of 250' }, { timeout: 5000 });
    expect(rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_game_page')).toHaveLength(
      pageCallsBeforeClick
    );
  });

  it('keeps an expanded recent ledger through the 60-second verified refresh', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: FIXTURE_NOW });
    expect(pacificToday()).toBe(snapshot.range.end);
    const recentRows = Array.from({ length: 200 }, (_, index) => ({
      ...snapshot.rows[0],
      id: `heartbeat-game-${index + 1}`,
      name: `Heartbeat Game ${index + 1}`,
      started_at: new Date(Date.UTC(2026, 7, 30, 12, 0, 0) - index * 1_000).toISOString(),
    }));
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        return {
          data: snapshotWithRows(recentRows.slice(0, 100), 250),
          error: null,
        };
      }
      if (fn === 'ca_club_game_page' && args?.p_sort === 'recent') {
        return {
          data: gamePageFor(args, {
            rows: recentRows.slice(100),
            next_cursor: { value: 1, time: 1, kind: 'CASH', id: 'heartbeat-game-200' },
            has_more: true,
            filtered_count: 250,
          }),
          error: null,
        };
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    try {
      const { rerender } = render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      const loadMore = await screen.findByRole('button', {
        name: 'Load More Games - 100 Of 250',
      });
      fireEvent.click(loadMore);
      // Two hundred ledger rows render after the page lands; under a loaded CI
      // runner that took longer than the default 1s (publish run 38981365558).
      await screen.findByRole(
        'button',
        { name: 'Load More Games - 200 Of 250' },
        { timeout: 5000 }
      );

      // IdentityDNA replaces the same signed-in user's object when delayed
      // profile hydration or a token refresh lands. That is not a new ledger
      // query and must not turn a background identity update into a destructive
      // first-page reload.
      authState.current = { user: { id: 'owner-1' }, isHydrating: false };
      rerender(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      // Two hundred ledger rows render after the page lands; under a loaded CI
      // runner that took longer than the default 1s (publish run 38981365558).
      await screen.findByRole(
        'button',
        { name: 'Load More Games - 200 Of 250' },
        { timeout: 5000 }
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(pacificToday()).toBe(snapshot.range.end);

      // Two hundred ledger rows render after the page lands; under a loaded CI
      // runner that took longer than the default 1s (publish run 38981365558).
      await screen.findByRole(
        'button',
        { name: 'Load More Games - 200 Of 250' },
        { timeout: 5000 }
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('revalidates a cached game sort without accepting the previous sort response', async () => {
    const endDate = pacificToday();
    const start = new Date(endDate + 'T00:00:00Z');
    start.setUTCDate(start.getUTCDate());
    const cachedFee = { ...snapshot.rows[0], id: 'cached-fee', name: 'Cached Fee Game' };
    for (const sort of ['recent', 'fee'] as const) {
      writeClubDataCache(
        'owner-1',
        CLUB_ID,
        clubDataQueryKey({
          kind: 'games',
          startDate: start.toISOString().slice(0, 10),
          endDate,
          game: 'ALL',
          stakes: 'ALL',
          search: '',
          gameSort: sort,
        }),
        {
          snapshot: { ...snapshot, rows: sort === 'fee' ? [cachedFee] : snapshot.rows },
          cursor: null,
          hasMore: false,
        }
      );
    }
    type Reply = { data: Record<string, unknown>; error: null };
    let resolveRecent: ((result: Reply) => void) | undefined;
    let resolveFee: ((result: Reply) => void) | undefined;
    let feeArgs: Record<string, unknown> = {};
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2' && args?.p_limit === 100) {
        return new Promise<Reply>((resolve) => {
          resolveRecent = resolve;
        });
      }
      if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
      if (fn === 'ca_club_game_page') {
        feeArgs = args ?? {};
        return new Promise<Reply>((resolve) => {
          resolveFee = resolve;
        });
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });
    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      await screen.findByText('Shark Table One');
      await waitFor(() => expect(resolveRecent).toBeTypeOf('function'));
      fireEvent.click(screen.getByRole('button', { name: 'Highest Fee' }));
      await screen.findByText('Cached Fee Game');
      await waitFor(() => expect(resolveFee).toBeTypeOf('function'));
      await act(async () => {
        resolveRecent?.({
          data: { ...snapshot, rows: [{ ...snapshot.rows[0], name: 'Retired Recent Game' }] },
          error: null,
        });
      });
      expect(screen.getByText('Cached Fee Game')).toBeInTheDocument();
      expect(screen.queryByText('Retired Recent Game')).not.toBeInTheDocument();
      await act(async () => {
        resolveFee?.({
          data: gamePageFor(feeArgs, {
            rows: [{ ...cachedFee, name: 'Verified Fee Game' }],
          }),
          error: null,
        });
      });
      await screen.findByText('Verified Fee Game');
    } finally {
      await act(async () => {
        resolveRecent?.({ data: snapshot, error: null });
        resolveFee?.({ data: gamePageFor(feeArgs), error: null });
      });
    }
  });

  it('keeps new game pagination owned when an old sort prefetch settles', async () => {
    const recentRows = Array.from({ length: 200 }, (_, index) => ({
      ...snapshot.rows[0],
      id: 'recent-owner-' + index,
      name: 'Recent Owner ' + index,
      started_at: new Date(Date.UTC(2026, 7, 30, 12) - index * 1_000).toISOString(),
    }));
    const feeRows = Array.from({ length: 250 }, (_, index) => ({
      ...snapshot.rows[0],
      id: 'fee-owner-' + index,
      name: 'Fee Owner ' + index,
      fee: 10_000 - index,
    }));
    const feeCursor = { value: 9_801, time: 1, kind: 'CASH', id: 'fee-owner-199' };
    type Reply = { data: Record<string, unknown>; error: null };
    let resolveRecent: ((result: Reply) => void) | undefined;
    let resolveFeePage: ((result: Reply) => void) | undefined;
    let recentArgs: Record<string, unknown> = {};
    let feePageArgs: Record<string, unknown> = {};
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2')
        return {
          data: snapshotWithRows(recentRows.slice(0, 100), 250),
          error: null,
        };
      if (fn === 'ca_club_game_page' && args?.p_sort === 'recent') {
        recentArgs = args;
        return new Promise<Reply>((resolve) => {
          resolveRecent = resolve;
        });
      }
      if (fn === 'ca_club_game_page' && args?.p_cursor) {
        feePageArgs = args;
        return new Promise<Reply>((resolve) => {
          resolveFeePage = resolve;
        });
      }
      if (fn === 'ca_club_game_page')
        return {
          data: gamePageFor(args, {
            rows: feeRows.slice(0, 200),
            next_cursor: feeCursor,
            has_more: true,
            filtered_count: 250,
          }),
          error: null,
        };
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });
    try {
      render(<ClubDataPage />);
      fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
      const first = await screen.findByRole('button', { name: 'Load More Games - 100 Of 250' });
      await waitFor(() => expect(resolveRecent).toBeTypeOf('function'));
      fireEvent.click(first);
      await screen.findByRole('button', { name: 'Loading More Games' });
      fireEvent.click(screen.getByRole('button', { name: 'Highest Fee' }));
      await screen.findByText('Fee Owner 0');
      const cachedPage = screen.getByRole('button', { name: 'Load More Games - 100 Of 250' });
      await waitFor(() => expect(cachedPage).toBeEnabled());
      fireEvent.click(cachedPage);
      fireEvent.click(await screen.findByRole('button', { name: 'Load More Games - 200 Of 250' }));
      await waitFor(() => expect(resolveFeePage).toBeTypeOf('function'));
      await act(async () => {
        resolveRecent?.({
          data: gamePageFor(recentArgs, {
            rows: recentRows.slice(100),
            has_more: true,
            filtered_count: 250,
          }),
          error: null,
        });
      });
      const pending = screen.getByRole('button', { name: 'Loading More Games' });
      expect(pending).toBeDisabled();
      fireEvent.click(pending);
      const feePages = rpcMock.mock.calls.filter(
        ([fn, args]) => fn === 'ca_club_game_page' && args?.p_sort === 'fee' && args?.p_cursor
      );
      expect(feePages).toHaveLength(1);
      expect(feePages[0][1].p_cursor).toEqual(feeCursor);
      expect(screen.queryByText('Recent Owner 0')).not.toBeInTheDocument();
      await act(async () => {
        resolveFeePage?.({
          data: gamePageFor(feePageArgs, {
            rows: feeRows.slice(200),
            filtered_count: 250,
          }),
          error: null,
        });
      });
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: /Load More Games|Loading More Games/ })
        ).not.toBeInTheDocument()
      );
      expect(screen.getByText('Fee Owner 0')).toBeInTheDocument();
    } finally {
      await act(async () => {
        resolveRecent?.({ data: gamePageFor(recentArgs), error: null });
        resolveFeePage?.({ data: gamePageFor(feePageArgs), error: null });
      });
    }
  });

  it('retires stale game pagination when a sort establishes a new cursor', async () => {
    const recentRows = Array.from({ length: 200 }, (_, index) => ({
      ...snapshot.rows[0],
      id: `recent-race-${index + 1}`,
      name: `Recent Race ${index + 1}`,
      started_at: new Date(Date.UTC(2026, 7, 30, 12, 0, 0) - index * 1_000).toISOString(),
    }));
    const rankedRows = Array.from({ length: 200 }, (_, index) => ({
      ...snapshot.rows[0],
      id: `ranked-race-${index + 1}`,
      name: `Ranked Race ${index + 1}`,
      fee: 10_000 - index,
    }));
    let resolveRecent!: (result: { data: Record<string, unknown>; error: null }) => void;
    let resolveRanked!: (result: { data: Record<string, unknown>; error: null }) => void;
    let recentArgs: Record<string, unknown> = {};
    let rankedArgs: Record<string, unknown> = {};
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        return {
          data: snapshotWithRows(recentRows.slice(0, 100), 250),
          error: null,
        };
      }
      if (fn === 'ca_club_game_page' && args?.p_sort === 'recent') {
        recentArgs = args;
        return new Promise((resolve) => {
          resolveRecent = resolve;
        });
      }
      if (fn === 'ca_club_game_page' && args?.p_sort === 'fee') {
        rankedArgs = args;
        return new Promise((resolve) => {
          resolveRanked = resolve;
        });
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));

    const recentLoadMore = await screen.findByRole('button', {
      name: 'Load More Games - 100 Of 250',
    });
    await waitFor(() => expect(resolveRecent).toBeTypeOf('function'));
    fireEvent.click(recentLoadMore);
    await screen.findByRole('button', { name: 'Loading More Games' });

    fireEvent.click(screen.getByRole('button', { name: 'Highest Fee' }));
    await waitFor(() => expect(resolveRanked).toBeTypeOf('function'));
    // A new uncached sort retires the old rows and their cursor entirely.
    expect(
      screen.queryByRole('button', { name: /Load More Games|Loading More Games/ })
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Recent Race 1')).not.toBeInTheDocument();

    act(() => {
      resolveRanked({
        data: gamePageFor(rankedArgs, {
          rows: rankedRows,
          next_cursor: { value: 9_801, time: 1, kind: 'CASH', id: 'ranked-race-200' },
          has_more: true,
          filtered_count: 250,
        }),
        error: null,
      });
      resolveRecent({
        data: gamePageFor(recentArgs, {
          rows: recentRows.slice(100),
          next_cursor: { value: 1, time: 1, kind: 'CASH', id: 'recent-race-200' },
          has_more: true,
          filtered_count: 250,
        }),
        error: null,
      });
    });

    const rankedLoadMore = await screen.findByRole('button', {
      name: 'Load More Games - 100 Of 250',
    });
    await waitFor(() => expect(rankedLoadMore).toBeEnabled());
    fireEvent.click(rankedLoadMore);
    // Two hundred ledger rows render after the page lands; under a loaded CI
    // runner that took longer than the default 1s (publish run 38981365558).
    await screen.findByRole('button', { name: 'Load More Games - 200 Of 250' }, { timeout: 5000 });
  });

  it('retires stale player pagination when a sort establishes a new cursor', async () => {
    const playerRows = Array.from({ length: 200 }, (_, index) => ({
      ...playerBreakdown.players[0],
      user_id: `player-race-${index + 1}`,
      username: `Player Race ${index + 1}`,
      net: 1_000 - index,
      cash_net: 1_000 - index,
    }));
    let resolveOldPage!: (result: { data: Record<string, unknown>; error: null }) => void;
    let resolveLosers!: (result: { data: Record<string, unknown>; error: null }) => void;
    let oldPageArgs: Record<string, unknown> = {};
    let losersArgs: Record<string, unknown> = {};
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') return { data: snapshot, error: null };
      if (fn === 'ca_club_game_page') return { data: gamePage, error: null };
      if (fn === 'ca_club_player_breakdown') {
        return {
          data: playerBreakdownWithRows([], 250),
          error: null,
        };
      }
      if (fn === 'ca_club_player_page' && args?.p_cursor) {
        oldPageArgs = args;
        return new Promise((resolve) => {
          resolveOldPage = resolve;
        });
      }
      if (fn === 'ca_club_player_page' && args?.p_sort === 'losers') {
        losersArgs = args;
        return new Promise((resolve) => {
          resolveLosers = resolve;
        });
      }
      if (fn === 'ca_club_player_page') {
        return {
          data: playerPageFor(args, {
            rows: playerRows.slice(0, 100),
            next_cursor: { value: 901, id: 'player-race-100' },
            has_more: true,
            filtered_count: 250,
          }),
          error: null,
        };
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Players' }));

    const loadMore = await screen.findByRole('button', {
      name: 'Load More Players - 100 Of 250',
    });
    fireEvent.click(loadMore);
    await waitFor(() => expect(resolveOldPage).toBeTypeOf('function'));
    await screen.findByRole('button', { name: 'Loading More Players' });

    fireEvent.click(screen.getByRole('button', { name: 'Biggest Losers' }));
    await waitFor(() => expect(resolveLosers).toBeTypeOf('function'));
    act(() => {
      resolveLosers({
        data: playerPageFor(losersArgs, {
          rows: playerRows.slice(0, 100).reverse(),
          next_cursor: { value: 901, id: 'player-race-1' },
          has_more: true,
          filtered_count: 250,
        }),
        error: null,
      });
      resolveOldPage({
        data: playerPageFor(oldPageArgs, {
          rows: playerRows.slice(100),
          next_cursor: { value: 801, id: 'player-race-200' },
          has_more: true,
          filtered_count: 250,
        }),
        error: null,
      });
    });

    const sortedLoadMore = await screen.findByRole('button', {
      name: 'Load More Players - 100 Of 250',
    });
    await waitFor(() => expect(sortedLoadMore).toBeEnabled());
  });

  it('retires the outgoing Recent prefetch retry when the sort changes', async () => {
    let recentCalls = 0;
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        return { data: snapshotWithRows(snapshot.rows, 250), error: null };
      }
      if (fn === 'ca_club_game_page') {
        if (args?.p_sort === 'recent') {
          recentCalls += 1;
          // A cold-cache cancellation: retryable, so coldRead backs off and
          // tries again - but only while the Recent view is still the one shown.
          return {
            data: null,
            error: { message: 'canceling statement due to statement timeout', code: '57014' },
          };
        }
        return {
          data: gamePageFor(args, {
            rows: [],
            next_cursor: null,
            has_more: false,
            filtered_count: 250,
            generated_at: snapshot.generated_at,
          }),
          error: null,
        };
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    await screen.findByText(snapshot.rows[0].name);
    await waitFor(() => expect(recentCalls).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Highest Fee' }));
    // Longer than the 350ms first backoff, so an orphan retry would have fired.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(recentCalls).toBe(1);
  });

  it('serves the first metric-sorted continuation from the initial ranked query', async () => {
    const rankedRows = Array.from({ length: 200 }, (_, index) => ({
      ...snapshot.rows[0],
      id: `ranked-game-${index + 1}`,
      name: `Ranked Game ${index + 1}`,
      fee: 10_000 - index,
      started_at: new Date(Date.UTC(2026, 7, 30, 12, 0, 0) - index * 1_000).toISOString(),
    }));
    const rankedCursor = { value: 9_801, time: 1_777_463_801, kind: 'CASH', id: 'ranked-game-200' };
    rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'ca_club_data_snapshot_v2') {
        return { data: snapshotWithRows(snapshot.rows, 250), error: null };
      }
      if (fn === 'ca_club_game_page' && args?.p_sort === 'fee') {
        expect(args?.p_limit).toBe(200);
        return {
          data: gamePageFor(args, {
            rows: rankedRows,
            next_cursor: rankedCursor,
            has_more: true,
            filtered_count: 250,
            generated_at: snapshot.generated_at,
          }),
          error: null,
        };
      }
      // Before the operator picks Highest Fee, the Recent first paint asks for
      // its 100-row continuation (the warm-up, and the auto-loader, because
      // this fixture's first page is short). Answer those as Recent pages.
      // They used to fall into the ranked branch, whose p_limit expectation
      // threw; coldRead retried them 350 ms later, and on a loaded runner a
      // retry landed between the two ranked-call counts below (publish runs
      // 42334976144, 42335895370, 42337309644).
      if (fn === 'ca_club_game_page') {
        return {
          data: gamePageFor(args, { rows: [], has_more: false, next_cursor: null }),
          error: null,
        };
      }
      if (fn === 'ca_club_union_invoices') return { data: [], error: null };
      return { data: null, error: null };
    });
    const rankedPageCalls = () =>
      rpcMock.mock.calls.filter(
        ([fn, args]) => fn === 'ca_club_game_page' && args?.p_sort === 'fee'
      );

    render(<ClubDataPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
    await screen.findByText(snapshot.rows[0].name);
    const snapshotsBeforeSort = rpcMock.mock.calls.filter(
      ([fn]) => fn === 'ca_club_data_snapshot_v2'
    ).length;
    fireEvent.click(screen.getByRole('button', { name: 'Highest Fee' }));

    const loadMore = await screen.findByRole('button', {
      name: 'Load More Games - 100 Of 250',
    });
    expect(rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_data_snapshot_v2')).toHaveLength(
      snapshotsBeforeSort
    );
    expect(rankedPageCalls()).toHaveLength(1);
    fireEvent.click(loadMore);

    // Two hundred ledger rows render after the page lands; under a loaded CI
    // runner that took longer than the default 1s (publish run 38981365558).
    await screen.findByRole('button', { name: 'Load More Games - 200 Of 250' }, { timeout: 5000 });
    // The second hundred came from the first ranked read: no ranked request
    // was repeated. Counted by sort, so an unrelated Recent read cannot move it.
    expect(rankedPageCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Club Ledger' }));
    await waitFor(() =>
      expect(rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_data_snapshot_v2')).toHaveLength(
        snapshotsBeforeSort + 1
      )
    );
  });
});

it('updates an open report from legacy exclusive links to inclusive single-day navigation', async () => {
  vi.setSystemTime(new Date('2026-11-16T18:00:00Z'));
  routeState.search = new URLSearchParams('dataStart=2026-11-09&dataUntil=2026-11-16');
  rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
    if (fn === 'ca_club_data_snapshot_v2') {
      const start = String(args!.p_start);
      const end = String(args!.p_end);
      const days =
        Math.round((Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000) +
        1;
      const previousEnd = new Date(start + 'T00:00:00Z');
      previousEnd.setUTCDate(previousEnd.getUTCDate() - 1);
      const previousStart = new Date(previousEnd);
      previousStart.setUTCDate(previousStart.getUTCDate() + 1 - days);
      return {
        data: {
          ...snapshot,
          range: { start, end, days },
          previous_range: {
            start: previousStart.toISOString().slice(0, 10),
            end: previousEnd.toISOString().slice(0, 10),
            days,
          },
        },
        error: null,
      };
    }
    if (fn === 'ca_club_union_invoices') return { data: [], error: null };
    return { data: null, error: null };
  });
  const view = render(<ClubDataPage />);
  await screen.findByText('Shark Table One');
  expect(rpcMock).toHaveBeenCalledWith(
    'ca_club_data_snapshot_v2',
    expect.objectContaining({ p_start: '2026-11-09', p_end: '2026-11-15' })
  );
  routeState.search = new URLSearchParams('dataStart=2026-11-10&dataEnd=2026-11-10');
  view.rerender(<ClubDataPage />);
  await waitFor(() =>
    expect(
      rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_data_snapshot_v2').at(-1)?.[1]
    ).toMatchObject({ p_start: '2026-11-10', p_end: '2026-11-10' })
  );
});

it('rejects a future Pacific date before its first read', async () => {
  vi.setSystemTime(new Date('2026-11-16T07:30:00Z'));
  routeState.search = new URLSearchParams('dataStart=2026-11-16&dataEnd=2026-11-16');
  rpcMock.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
    if (fn === 'ca_club_data_snapshot_v2') {
      const start = String(args!.p_start);
      const end = String(args!.p_end) > '2026-11-15' ? '2026-11-15' : String(args!.p_end);
      const days =
        Math.round((Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000) +
        1;
      const previousEnd = new Date(start + 'T00:00:00Z');
      previousEnd.setUTCDate(previousEnd.getUTCDate() - 1);
      const previousStart = new Date(previousEnd);
      previousStart.setUTCDate(previousStart.getUTCDate() + 1 - days);
      return {
        data: {
          ...snapshot,
          union_id: 'u-1',
          accounting_basis: 'union_invoice_accounting',
          day_basis: 'America/Chicago 02:00',
          range: { start, end, days },
          previous_range: {
            start: previousStart.toISOString().slice(0, 10),
            end: previousEnd.toISOString().slice(0, 10),
            days,
          },
        },
        error: null,
      };
    }
    if (fn === 'ca_club_union_invoices') return { data: [], error: null };
    return { data: null, error: null };
  });
  render(<ClubDataPage />);
  expect(screen.getByText('Choose Dates On Or Before Today.')).toHaveAttribute('role', 'alert');
  const calls = rpcMock.mock.calls.filter(([fn]) => fn === 'ca_club_data_snapshot_v2');
  expect(calls).toHaveLength(0);
});

it('clears Advanced totals and cached rows when Pacific source coverage becomes incomplete', async () => {
  render(<ClubDataPage />);
  fireEvent.click(screen.getByRole('button', { name: 'Report Tools', exact: true }));
  await screen.findByText('Shark Table One');
  expect(Object.keys(sessionStorage).some((key) => key.includes('kind=games'))).toBe(true);
  const previousRpc = rpcMock.getMockImplementation()!;
  rpcMock.mockImplementation(async (name: string, args?: Record<string, unknown>) =>
    name === 'ca_club_data_snapshot_v2' || name === 'ca_club_game_page'
      ? { data: null, error: { code: 'P0001', message: 'CLUB_DATA_PACIFIC_WINDOW_INCOMPLETE' } }
      : previousRpc(name, args)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh Club Ledger' }));
  await screen.findByText(
    'Pacific Day Data Is Not Yet Complete. Totals Are Unavailable Until The Selected Days Are Verified.'
  );
  expect(screen.queryByText('Shark Table One')).toBeNull();
  expect(Object.keys(sessionStorage).some((key) => key.includes('kind=games'))).toBe(false);
});
