import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  userId: 'hero',
  leaderboard: vi.fn(),
  awards: vi.fn(),
  report: vi.fn(),
}));
type Reply = { data: unknown; error: unknown };
function chain(table: string) {
  const args: Record<string, unknown> = {};
  const query: Record<string, any> = {
    then: (ok: (value: Reply) => unknown, fail: (error: unknown) => unknown) =>
      Promise.resolve(mocks.query(table, args)).then(ok, fail),
  };
  for (const method of [
    'select',
    'eq',
    'in',
    'gte',
    'gt',
    'order',
    'limit',
    'maybeSingle',
    'abortSignal',
  ]) {
    query[method] = (...values: unknown[]) => {
      if (method === 'eq' || method === 'gte') args[String(values[0])] = values[1];
      else if (method === 'gt') args.gt = values[1];
      else args[method] = values[0];
      return query;
    };
  }
  return query;
}
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: chain,
    rpc: vi.fn(async () => ({ data: {}, error: null })),
  },
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    getOrCreateChannel: vi.fn(() => {
      const channel = { on: () => channel, subscribe: () => channel };
      return channel;
    }),
    removeRegisteredChannel: vi.fn(),
  },
}));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: mocks.userId } }),
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: mocks.report }));
vi.mock('../../src/components/rewards/RewardsSurfaceHeader', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/TournamentPaymentStatus', () => ({
  default: ({ tournamentId }: { tournamentId: string }) => (
    <div data-testid="payment-event">{tournamentId}</div>
  ),
}));
vi.mock('../../src/services/MysteryBountyService', async (original) => ({
  ...(await original<typeof import('../../src/services/MysteryBountyService')>()),
  MysteryBountyService: { getLeaderboard: mocks.leaderboard, getAllAwards: mocks.awards },
}));
import TournamentResultsPage from '../../src/pages/tournament/TournamentResultsPage';

const tournament = (id: string, extra = {}) => ({
  id,
  name: `Event ${id}`,
  variant: 'freezeout',
  tournament_type: 'mtt',
  game_type: 'NLH',
  buy_in_amount: 9,
  buy_in_fee: 1,
  prize_pool: 90,
  current_players: 10,
  max_players: 10,
  status: 'COMPLETED',
  started_at: null,
  ended_at: null,
  is_xmtt: false,
  is_bounty: false,
  is_pko: false,
  is_mystery_bounty: false,
  spin_multiplier: null,
  ...extra,
});
const winner = (name: string, prize = 90) => ({
  user_id: name,
  username: name,
  position: 1,
  prize,
  bounty_winnings: 0,
  bounties_collected: 0,
  status: 'winner',
});
const success = (data: unknown): Reply => ({ data, error: null });
function deferred() {
  let resolve!: (reply: Reply) => void;
  const promise = new Promise<Reply>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function mount(path = '/tournament-results') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <TournamentResultsPage />
    </MemoryRouter>
  );
}
async function select(id: string) {
  fireEvent.click(await screen.findByText(`Event ${id}`));
}

beforeEach(() => {
  mocks.query
    .mockReset()
    .mockImplementation((table) =>
      success(table === 'tournaments' ? [tournament('A'), tournament('B')] : [])
    );
  mocks.leaderboard.mockReset().mockResolvedValue([]);
  mocks.awards.mockReset().mockResolvedValue({ rows: [] });
  mocks.report.mockClear();
  mocks.userId = 'hero';
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('recorded satellite qualifier archive', () => {
  const target = 'a1000000-0000-4000-8000-000000000001';
  const qualifier = (name: string) => ({ ...winner(name, 50), position: null, chips: 2000 });
  const v3 = { format_contract: 'mtt-v2', satellite_target_id: target, satellite_target: target };

  it('keeps equal survivors visible without inventing first and second place', async () => {
    mocks.query.mockImplementation((table) =>
      success(
        table === 'tournaments'
          ? [tournament('A', v3)]
          : [
              qualifier('Qualifier One'),
              qualifier('Qualifier Two'),
              { ...winner('Bubble', 5), status: 'eliminated', position: 3, chips: 0 },
            ]
      )
    );
    mount();
    await select('A');
    await screen.findByText('Qualifier One');
    expect(screen.getAllByText('Qualified')).toHaveLength(2);
    for (const name of ['Qualifier One', 'Qualifier Two']) {
      const row = screen.getByText(name).parentElement!;
      expect(within(row).getByText('Qualified')).toBeTruthy();
      expect(within(row).queryByText(/1st|2nd/)).toBeNull();
    }
    expect(screen.getByText('3rd')).toBeTruthy();
    const eventRead = mocks.query.mock.calls.find(([table]) => table === 'tournaments')!;
    expect(eventRead[1].select).toContain('format_contract');
    expect(eventRead[1].select).toContain('satellite_target_id');
    expect(eventRead[1].select).toContain('satellite_target');
  });

  it.each([
    { format_contract: null },
    { format_contract: 'mtt-v1' },
    { satellite_target: 'a2000000-0000-4000-8000-000000000002' },
    { satellite_target_id: null, satellite_target: null },
    { status: 'COMPLETING' },
  ])('does not label an unproven NULL-place winner qualified: %j', async (invalid) => {
    mocks.query.mockImplementation((table) =>
      success(
        table === 'tournaments'
          ? [tournament('A', { ...v3, ...invalid })]
          : [qualifier('Unproven Player'), winner('Recorded Champion')]
      )
    );
    mount();
    await select('A');
    await screen.findByText('Recorded Champion');
    expect(screen.queryByText('Unproven Player')).toBeNull();
    expect(screen.queryByText('Qualified')).toBeNull();
    expect(screen.getByText('1st')).toBeTruthy();
  });
});

describe('Tournament archive read identity', () => {
  it('reports list read failure instead of inventing an empty archive, and retries', async () => {
    mocks.query
      .mockResolvedValueOnce({ data: null, error: { message: 'offline' } })
      .mockImplementation((table) => success(table === 'tournaments' ? [tournament('A')] : []));
    mount();
    await screen.findByText('Could Not Load Tournament Results. Please Retry.');
    expect(screen.queryByText('No Completed Tournaments Found')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry Results' }));
    await screen.findByText('Event A');
  });

  it('cannot replace the current standings with a delayed previous event', async () => {
    const old = deferred();
    mocks.query.mockImplementation((table, args) =>
      table === 'tournaments'
        ? success([tournament('A'), tournament('B')])
        : table === 'tournament_players_public'
          ? args.tournament_id === 'A'
            ? old.promise
            : success([winner('Current Winner')])
          : success([])
    );
    mount();
    await select('A');
    await select('B');
    await screen.findByText('Current Winner');
    await act(async () => old.resolve(success([winner('Old Winner')])));
    expect(screen.queryByText('Old Winner')).toBeNull();
    expect(screen.getByText('Current Winner')).toBeTruthy();
    expect(screen.getByTestId('payment-event').textContent).toBe('B');
  });

  it('coalesces visibility refreshes and follows an in-flight response with a fresh read', async () => {
    const stale = deferred();
    let reads = 0;
    mocks.query.mockImplementation((table) =>
      table === 'tournaments'
        ? success([tournament('A')])
        : table === 'tournament_players_public'
          ? ++reads === 2
            ? stale.promise
            : success([winner(reads === 1 ? 'Initial Winner' : 'Latest Winner')])
          : success([])
    );
    mount();
    await select('A');
    await screen.findByText('Initial Winner');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(reads).toBe(2);
    await act(async () => stale.resolve(success([winner('Stale Winner')])));
    await screen.findByText('Latest Winner');
    expect(screen.queryByText('Stale Winner')).toBeNull();
    expect(screen.getByText('Latest Winner')).toBeTruthy();
  });

  it('reads completed events and selected standings on visibility without unpublished channels', async () => {
    let updated = false;
    mocks.query.mockImplementation((table) =>
      success(
        table === 'tournaments'
          ? [tournament('A'), ...(updated ? [tournament('B')] : [])]
          : table === 'tournament_players_public'
            ? [winner(updated ? 'Paid Winner' : 'Initial Winner')]
            : []
      )
    );
    mount();
    await select('A');
    await screen.findByText('Initial Winner');
    updated = true;
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await screen.findByText('Event B');
    await screen.findByText('Paid Winner');
  });

  it('has bounded visible cadence and stops archive reads while hidden', async () => {
    vi.useFakeTimers();
    mount();
    await act(async () => {});
    const listReads = () =>
      mocks.query.mock.calls.filter(([table]) => table === 'tournaments').length;
    expect(listReads()).toBe(1);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(listReads()).toBe(2);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(listReads()).toBe(2);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => {});
    expect(listReads()).toBe(3);
  });

  it('aborts and ignores a former account archive read', async () => {
    const stale = deferred();
    mocks.query.mockImplementation((table) =>
      table === 'tournaments' ? stale.promise : success([])
    );
    const view = mount();
    await waitFor(() => expect(mocks.query).toHaveBeenCalled());
    const firstSignal = mocks.query.mock.calls[0][1].abortSignal as AbortSignal;
    mocks.userId = 'next-account';
    mocks.query.mockImplementation((table) =>
      success(table === 'tournaments' ? [tournament('B')] : [])
    );
    view.rerender(
      <MemoryRouter>
        <TournamentResultsPage />
      </MemoryRouter>
    );
    await screen.findByText('Event B');
    expect(firstSignal.aborted).toBe(true);
    await act(async () => stale.resolve(success([tournament('A')])));
    expect(screen.queryByText('Event A')).toBeNull();
  });

  it('reports refused standings without old-event awards and retries without collapsing the event', async () => {
    let refused = true;
    mocks.query.mockImplementation((table, args) =>
      table === 'tournaments'
        ? success([tournament('A'), tournament('B')])
        : table === 'tournament_players_public'
          ? args.tournament_id === 'A'
            ? success([winner('Previous Winner')])
            : refused
              ? { data: null, error: { message: 'permission denied' } }
              : success([winner('Recovered Winner')])
          : success([])
    );
    mount();
    await select('A');
    await screen.findByText('Previous Winner');
    await select('B');
    await screen.findByText('Could Not Load These Standings. Please Retry.');
    expect(screen.queryByText('Previous Winner')).toBeNull();
    expect(screen.queryByText('No Standings Recorded Yet.')).toBeNull();
    refused = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry Standings' }));
    await screen.findByText('Recovered Winner');
    expect(screen.getByTestId('payment-event').textContent).toBe('B');
  });

  it('keeps hand tabs open, distinguishes read failure from no hands, and retries', async () => {
    let refused = true;
    mocks.query.mockImplementation((table) =>
      table === 'tournaments'
        ? success([tournament('A')])
        : table === 'hand_history_for_viewer' && refused
          ? { data: null, error: { message: 'offline' } }
          : success([])
    );
    mount();
    await select('A');
    fireEvent.click(await screen.findByRole('button', { name: 'Hand History (0)' }));
    await screen.findByText('Could Not Load These Hands. Please Retry.');
    expect(screen.queryByText('No Hands Recorded')).toBeNull();
    refused = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry Hands' }));
    await screen.findByText('No Hands Recorded');
  });

  it('does not insert an old event hand into the newly selected hand history', async () => {
    const old = deferred();
    const hand = (number: number) => ({
      id: String(number),
      hand_number: number,
      small_blind: 1,
      big_blind: 2,
      pot_size: 10,
      game_variant: 'NLH',
      community_cards: [],
      winners: [],
      players: [],
      created_at: '2026-09-10T00:00:00Z',
    });
    mocks.query.mockImplementation((table, args) =>
      table === 'tournaments'
        ? success([tournament('A'), tournament('B')])
        : table === 'hand_history_for_viewer'
          ? args.tournament_id === 'A'
            ? old.promise
            : success([hand(202)])
          : success([])
    );
    mount();
    await select('A');
    await select('B');
    fireEvent.click(await screen.findByRole('button', { name: 'Hand History (1)' }));
    await screen.findByText('Hand #202');
    await act(async () => old.resolve(success([hand(101)])));
    expect(screen.queryByText('Hand #101')).toBeNull();
    expect(screen.getByText('Hand #202')).toBeTruthy();
  });

  it('reports mystery failures and recovers without changing the selected event', async () => {
    mocks.query.mockImplementation((table) =>
      success(table === 'tournaments' ? [tournament('A', { is_mystery_bounty: true })] : [])
    );
    mocks.leaderboard.mockRejectedValueOnce(new Error('awards unavailable')).mockResolvedValue([]);
    mount();
    await select('A');
    await screen.findByText('Could Not Load These Mystery Awards. Please Retry.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry Mystery Awards' }));
    await waitFor(() =>
      expect(screen.queryByText('Could Not Load These Mystery Awards. Please Retry.')).toBeNull()
    );
    expect(mocks.leaderboard).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('payment-event').textContent).toBe('A');
  });

  it('loads and renders a direct event link even when the filtered archive is empty', async () => {
    mocks.query.mockImplementation((table, args) =>
      table === 'tournaments'
        ? success(args.id ? tournament('Linked') : [])
        : table === 'tournament_players_public'
          ? success([winner('Linked Winner')])
          : success([])
    );
    mount('/tournament-results?id=Linked');
    await screen.findByText('Event Linked');
    await screen.findByText('Linked Winner');
    expect(screen.getByTestId('payment-event').textContent).toBe('Linked');
  });
});

describe('Biggest Hits uses recorded individual awards', () => {
  it.each([
    [0, 'Won 0'],
    [40, 'Won 40'],
    [null, 'Prize Not Confirmed'],
  ])(
    'renders a recorded %s prize without substituting the full Spin pool',
    async (prize, label) => {
      mocks.query.mockImplementation((table, args) =>
        table === 'tournaments'
          ? success(
              args.spin_multiplier
                ? [{ id: 'S', buy_in_amount: 1, spin_multiplier: 50, ended_at: null }]
                : []
            )
          : table === 'tournament_players_public'
            ? success([{ tournament_id: 'S', username: 'Spin Winner', prize }])
            : success([])
      );
      mount('/tournament-results?type=spin');
      await screen.findByText(`${label} On A 1 Spin`);
      expect(screen.queryByText('Won 50 On A 1 Spin')).toBeNull();
    }
  );
});

describe('satellite archive award denominations', () => {
  const target = 'a1000000-0000-4000-8000-000000000001';
  const field = [
    winner('Ticket Recipient', 35),
    { ...winner('Bubble Recipient', 3), position: 2, status: 'eliminated' },
  ];
  const receipts = [
    {
      id: 'receipt1',
      tournament_id: 'A',
      user_id: 'Ticket Recipient',
      source: 'satellite_seat',
      amount: 35,
      recorded_by: 'fn_settle_satellite_tournament',
      metadata: { satellite_target_id: target },
    },
    {
      id: 'receipt2',
      tournament_id: 'A',
      user_id: 'Bubble Recipient',
      source: 'satellite_remainder',
      amount: 3,
      recorded_by: 'credit_and_log',
      metadata: null,
    },
  ];
  const answer = (awards: typeof receipts) =>
    mocks.query.mockImplementation((table) =>
      success(
        table === 'tournaments'
          ? [tournament('A', { variant: 'satellite', satellite_target_id: target })]
          : table === 'tournament_payouts'
            ? awards
            : table === 'tournament_players_public'
              ? field
              : []
      )
    );
  it('labels the registered seat and the left over in both award and total columns', async () => {
    answer(receipts);
    mount();
    await select('A');
    await waitFor(() => expect(screen.getAllByText('Registered Seat (35)')).toHaveLength(2));
    expect(screen.getAllByText('Left Over 3')).toHaveLength(2);
  });
  it('shows both receipts in Award and counts their combined value once in Total', async () => {
    const players = Array.from({ length: 33 }, (_, i) => ({
      ...winner(`Player ${i + 1}`, i === 32 ? 417 : 10),
      position: i + 1,
    }));
    const seatReceipts = players.map((p, i) => ({
      ...receipts[0],
      id: String(i + 1).padStart(3, '0'),
      user_id: p.user_id,
      position: p.position,
      amount: 10,
    }));
    const awards = [
      ...seatReceipts,
      { ...receipts[1], id: '034', user_id: players[32].user_id, position: 33, amount: 407 },
    ];
    mocks.query.mockImplementation((table) =>
      success(
        table === 'tournaments'
          ? [
              tournament('A', {
                variant: 'satellite',
                satellite_target_id: target,
                prize_pool: 737,
              }),
            ]
          : table === 'tournament_payouts'
            ? awards
            : table === 'tournament_players_public'
              ? players
              : []
      )
    );
    mount();
    await select('A');
    const componentLabel = await screen.findByText('Registered Seat (10) + Left Over 407');
    const row = componentLabel.closest('.tr-standing-row')!;
    expect(row.querySelector('.tr-standing__total--paid')?.textContent).toBe('417');
    expect(screen.queryByText('Value 417')).toBeNull();
  });
  it('does not guess a ticket from standings when receipt access returns no rows', async () => {
    answer([]);
    mount();
    await select('A');
    await waitFor(() => expect(screen.getAllByText('Value 35')).toHaveLength(2));
    expect(screen.queryByText('1 Ticket (35)')).toBeNull();
    expect(await screen.findByText(/Details Are Unavailable/)).toBeTruthy();
  });
});

it('shows unreadable mystery awards instead of an empty successful result', async () => {
  mocks.query.mockImplementation((table) =>
    success(table === 'tournaments' ? [tournament('A', { is_mystery_bounty: true })] : [])
  );
  mocks.awards.mockImplementation(async (_id, opts) => {
    if (opts?.strict) throw new Error('incomplete awards');
    return { total: 0, rows: [] };
  });
  mount();
  await select('A');
  await screen.findByText('Could Not Load These Mystery Awards. Please Retry.');
  expect(mocks.leaderboard).toHaveBeenCalledWith('A', { strict: true });
  expect(mocks.awards).toHaveBeenCalledWith('A', { strict: true });
});

describe('complete archived tournament standings', () => {
  it('reads the finisher beyond the first REST response', async () => {
    const rows = Array.from({ length: 1001 }, (_, index) => ({
      ...winner(`Finisher ${index + 1}`),
      id: String(index + 1).padStart(5, '0'),
      position: index + 1,
    }));
    mocks.query.mockImplementation((table, args) => {
      if (table === 'tournaments') return success([tournament('A')]);
      if (table !== 'tournament_players_public') return success([]);
      const cursor = args.gt ? Number(args.gt) : 0;
      return { data: rows.slice(cursor, cursor + 1000), error: null, count: rows.length };
    });
    mount();
    await select('A');
    await screen.findByText('Finisher 1001');
    expect(
      mocks.query.mock.calls.filter(([table]) => table === 'tournament_players_public')
    ).toHaveLength(2);
  });

  it('refuses partial standings when a later response fails', async () => {
    const rows = Array.from({ length: 1000 }, (_, index) => ({
      ...winner(`First Page ${index + 1}`),
      id: String(index + 1).padStart(5, '0'),
      position: index + 1,
    }));
    mocks.query.mockImplementation((table, args) => {
      if (table === 'tournaments') return success([tournament('A')]);
      if (table !== 'tournament_players_public') return success([]);
      return args.gt
        ? { data: null, error: new Error('later page unavailable') }
        : { data: rows, error: null, count: 1001 };
    });
    mount();
    await select('A');
    await screen.findByText('Could Not Load These Standings. Please Retry.');
    expect(screen.queryByText('First Page 1')).toBeNull();
  });
});

describe('archive read completion and selection ownership', () => {
  it('expires an unanswered hand read and ignores its late result', async () => {
    vi.useFakeTimers();
    const pending = deferred();
    let retry = false;
    mocks.query.mockImplementation((table) =>
      table === 'tournaments'
        ? success([tournament('A')])
        : table === 'hand_history_for_viewer' && !retry
          ? pending.promise
          : success([])
    );
    mount();
    await act(async () => {});
    fireEvent.click(screen.getByText('Event A'));
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Hand History (0)' }));
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(screen.getByText('Could Not Load These Hands. Please Retry.')).toBeTruthy();
    const call = mocks.query.mock.calls.find(([table]) => table === 'hand_history_for_viewer')!;
    expect((call[1].abortSignal as AbortSignal).aborted).toBe(true);
    await act(async () => pending.resolve(success([])));
    expect(screen.getByText('Could Not Load These Hands. Please Retry.')).toBeTruthy();
    retry = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry Hands' }));
    await act(async () => {});
    expect(screen.getByText('No Hands Recorded')).toBeTruthy();
  });

  it.each(['select', 'close'])(
    'does not let a delayed biggest hit replace a later %s',
    async (action) => {
      const pending = deferred();
      mocks.query.mockImplementation((table, args) =>
        table === 'tournaments'
          ? args.id === 'Old'
            ? pending.promise
            : args.spin_multiplier
              ? success([{ id: 'Old', buy_in_amount: 1, spin_multiplier: 50 }])
              : success([tournament('B')])
          : table === 'tournament_players_public' && args.in
            ? success([{ tournament_id: 'Old', username: 'Older Hit', prize: 50 }])
            : success([])
      );
      mount('/tournament-results?type=spin');
      fireEvent.click(await screen.findByText('Older Hit'));
      await select('B');
      if (action === 'close') await select('B');
      await act(async () => pending.resolve(success(tournament('Old'))));
      if (action === 'close') expect(screen.queryByTestId('payment-event')).toBeNull();
      else expect(screen.getByTestId('payment-event').textContent).toBe('B');
    }
  );
});

it('keeps an explicit selection when an earlier deep link finishes late', async () => {
  const pending = deferred();
  mocks.query.mockImplementation((table, args) =>
    table === 'tournaments'
      ? args.id === 'Old'
        ? pending.promise
        : success([tournament('B')])
      : success([])
  );
  mount('/tournament-results?id=Old');
  await select('B');
  await act(async () => pending.resolve(success(tournament('Old'))));
  expect(screen.getByTestId('payment-event').textContent).toBe('B');
  expect(screen.queryByText('Event Old')).toBeNull();
});

describe('the results list prints the TOTAL prize pool (2026-11-07)', () => {
  // tournaments.prize_pool is the places pool net of bounty and rake. The 2.5K
  // 40 Chip Bounty Freezeout paid 1,196 in places and 460 in bounties; the
  // list used to print "1,196 Prize Pool" and never read bounty_pool at all.
  it('reads bounty_pool and prints places plus bounties', async () => {
    mocks.query.mockImplementation((table) =>
      success(
        table === 'tournaments'
          ? [tournament('A', { prize_pool: 1196, bounty_pool: 460, is_bounty: true })]
          : []
      )
    );
    mount();
    await screen.findByText('Event A');
    expect(screen.getByText('1,656 Prize Pool')).toBeTruthy();
    expect(screen.queryByText('1,196 Prize Pool')).toBeNull();
    const eventRead = mocks.query.mock.calls.find(([table]) => table === 'tournaments')!;
    expect(eventRead[1].select).toContain('bounty_pool');
  });

  it('an event with no bounty pool prints its places pool unchanged', async () => {
    mocks.query.mockImplementation((table) =>
      success(
        table === 'tournaments' ? [tournament('A', { prize_pool: 90, bounty_pool: null })] : []
      )
    );
    mount();
    await screen.findByText('Event A');
    expect(screen.getByText('90 Prize Pool')).toBeTruthy();
  });
});
