/**
 * A SATELLITE'S REWARDS TAB SHOWS SEATS (2026-10-04).
 *
 * The Rewards tab priced `payout_structure` for every event. A satellite does
 * not pay that ladder: `fn_ca_settle_satellite_cohort` awards
 * floor(prize_pool / (target buy-in + target fee)) seats and pays the
 * remainder to the next finisher. FE93D011 (pool 810, target entry 100) read
 * "2 Paid Places, Money Bubble 3rd, 1st 63.52% 515, 2nd 36.48% 295" while the
 * recorded outcome was seven seat winners at 100, 8th at 100 and 9th at 10.
 *
 * The client does not hold the target's price, so nothing is computed here:
 * a finished satellite prints what was recorded, an unfinished one says it
 * awards seats, and every other event keeps its ladder.
 */
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  TournamentEntry,
  TournamentTabProps,
} from '../../src/components/tournament/details/types';

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  error: null as { message: string } | null,
  pending: null as Promise<{
    data: Array<Record<string, unknown>> | null;
    error: { message: string } | null;
  }> | null,
  pages: null as Array<{
    data: Array<Record<string, unknown>> | null;
    error: { message: string } | null;
  }> | null,
  from: vi.fn(),
  rpc: vi.fn(),
  plan: { data: null, error: null } as { data: unknown; error: { message: string } | null },
  session: { userId: 'viewer' } as { userId: string } | null,
  standings: new Map<string, Set<() => void>>(),
}));
vi.mock('../../src/services/tournamentStandingsUpdates', () => ({
  subscribeTournamentStandings: (id: string, listener: () => void) => {
    const set = h.standings.get(id) ?? new Set<() => void>();
    set.add(listener);
    h.standings.set(id, set);
    return () => set.delete(listener);
  },
}));
vi.mock('../../src/lib/authUtils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/authUtils')>()),
  readLocalSession: () => h.session,
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { from: h.from, rpc: h.rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/components/tournament/MysteryBountyPanel', () => ({ default: () => null }));

import RewardsTab from '../../src/components/tournament/details/RewardsTab';

afterEach(cleanup);

const TARGET = '57b8642a-a398-4bd7-a878-17c1043b7171';

const entry = (
  i: number,
  username: string,
  status: TournamentEntry['status'],
  chips: number,
  position: number | undefined,
  prize: number
): TournamentEntry =>
  ({
    id: `p${i}`,
    user_id: `u${i}`,
    username,
    avatar_url: null,
    chips,
    position,
    prize,
    status,
  }) as TournamentEntry;

/** FE93D011 as production recorded it. */
const SEAT_WINNERS: Array<[string, number]> = [
  ['TURN', 65937],
  ['CactusDenim', 11077],
  ['OldPriya', 7708],
  ['LoneDrawFox', 31015],
  ['slow_cocoa', 29932],
  ['DCDonkey', 5710],
  ['float', 28621],
];
const BUSTED: Array<[string, number, number]> = [
  ['areyes', 8, 100],
  ['tali', 9, 10],
  ['drew.kelly', 10, 0],
  ['Jen96', 11, 0],
  ['boatViking', 12, 0],
  ['Bink44', 13, 0],
  ['ChipGrinder', 14, 0],
  ['RIVER', 15, 0],
  ['MuckSheriff', 16, 0],
  ['MSPHank', 17, 0],
  ['FISH', 18, 0],
];
const ENTRIES: TournamentEntry[] = [
  ...SEAT_WINNERS.map(([name, chips], i) => entry(i, name, 'winner', chips, undefined, 100)),
  ...BUSTED.map(([name, position, prize], i) =>
    entry(100 + i, name, 'eliminated', 0, position, prize)
  ),
];

function props(
  overrides: Record<string, unknown> = {},
  entries: TournamentEntry[] = ENTRIES
): TournamentTabProps {
  return {
    tournament: {
      id: 'fe93d011-d3f3-4e41-82e4-f7b5ca98547b',
      name: 'Sunday Funday Main Event Satellite',
      status: 'COMPLETED',
      format_contract: 'mtt-v2',
      variant: 'satellite',
      tournament_type: 'SATELLITE',
      satellite_target_id: TARGET,
      satellite_target: null,
      satellite_seats: 1,
      current_players: 0,
      prize_pool: 810,
      prize_pool_finalized: true,
      guaranteed_prize: 0,
      buy_in_amount: 45,
      buy_in_fee: 5,
      payout_structure: JSON.stringify([
        { place: 1, percentage: 63.52 },
        { place: 2, percentage: 36.48 },
      ]),
      arena: { id: 'club', asset: 'chips', is_platform: false, union_id: null },
      ...overrides,
    } as unknown as TournamentTabProps['tournament'],
    entries,
    tables: [],
    blindLevels: [],
    currentUserId: 'nobody',
    isRegistered: false,
  };
}

const receipts = (tournamentId = 'fe93d011-d3f3-4e41-82e4-f7b5ca98547b', amount = 100) =>
  ENTRIES.filter((e) => Number(e.prize) > 0).map((e, i) => ({
    id: `receipt${i}`,
    tournament_id: tournamentId,
    user_id: e.user_id,
    source: i < 7 ? 'satellite_seat' : i === 7 ? 'satellite_ticket' : 'satellite_remainder',
    amount: i < 7 ? amount : e.prize,
    recorded_by: i < 7 ? 'fn_settle_satellite_tournament' : 'credit_and_log',
    metadata: i < 7 ? { satellite_target_id: TARGET } : {},
  }));
beforeEach(() => {
  h.rows = receipts();
  h.error = null;
  h.pending = null;
  h.pages = null;
  h.plan = { data: null, error: null };
  h.session = { userId: 'viewer' };
  h.standings.clear();
  h.rpc.mockReset();
  h.rpc.mockImplementation(() => ({ abortSignal: () => Promise.resolve(h.plan) }));
  h.from.mockReset();
  h.from.mockImplementation(() => {
    const result =
      h.pending ?? Promise.resolve(h.pages?.shift() ?? { data: h.rows.slice(), error: h.error });
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'in', 'order', 'limit', 'gt', 'abortSignal'])
      builder[method] = () => builder;
    builder.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
      result.then(resolve, reject);
    return builder;
  });
});

const tiles = (container: HTMLElement) =>
  Object.fromEntries(
    [...container.querySelectorAll('.tl-stat')].map((tile) => [
      tile.querySelector('.tl-stat__label')?.textContent ?? '',
      tile.querySelector('.tl-stat__value')?.textContent ?? '',
    ])
  );

const rows = (container: HTMLElement) =>
  [...container.querySelectorAll('.rw-row')].map((row) => [
    row.querySelector('.rw-rank')?.textContent ?? '',
    row.querySelector('.tl-name')?.textContent ?? '',
    row.querySelector('.rw-prize')?.textContent ?? '',
  ]);

describe('Rewards on a finished satellite', () => {
  it('does not print the percentage ladder the settlement never paid', async () => {
    const { container } = render(<RewardsTab {...props()} />);
    await waitFor(() => expect(container.textContent).toContain('Registered Seat (100)'));
    const text = container.textContent ?? '';
    expect(text).not.toContain('63.52%');
    expect(text).not.toContain('36.48%');
    expect(text).not.toContain('515');
    expect(text).not.toContain('295');
    expect(text).not.toContain('Paid Places');
    expect(text).not.toContain('Money Bubble');
    expect(text).not.toContain('Of The Field Paid');
  });

  it('prints registered seats, cash substitutions and the leftover', async () => {
    const { container } = render(<RewardsTab {...props()} />);
    await waitFor(() => expect(container.textContent).toContain('Registered Seat (100)'));
    expect(tiles(container)).toMatchObject({ 'Total Prize Pool': '810', 'Qualified Players': '7' });
    expect(container.textContent).toContain('9 Players Awarded');
    expect(container.textContent).toContain('Satellite Awards');
    expect(container.querySelectorAll('.rw-tag')).toHaveLength(8);
    expect(container.textContent).toContain('Registered');

    const list = rows(container);
    expect(list).toHaveLength(9);
    expect(
      list
        .slice(0, 7)
        .every(([rank, , prize]) => rank === 'Seat' && prize === 'Registered Seat (100)')
    ).toBe(true);
    expect(
      list
        .slice(0, 7)
        .map(([, name]) => name)
        .sort()
    ).toEqual(SEAT_WINNERS.map(([name]) => name).sort());
    expect(list[7]).toEqual(['8th', 'areyes', 'Cash 100']);
    expect(list[8]).toEqual(['9th', 'tali', '10']);
  });

  it('shows the exact recorded cash in the finishing row and the hero result', async () => {
    const payee = ENTRIES.find((e) => e.position === 9)!;
    const entries = ENTRIES.map((e) => (e === payee ? { ...e, prize: 10.5 } : e));
    h.rows = h.rows.map((r) => (r.user_id === payee.user_id ? { ...r, amount: 10.5 } : r));
    const { container } = render(
      <RewardsTab {...props({}, entries)} currentUserId={payee.user_id} />
    );
    await waitFor(() =>
      expect(container.querySelector('.rw-row.tl-row--hero .rw-prize')?.textContent).toBe('10.50')
    );
    expect(container.querySelector('.rw-hero .tl-num')?.textContent).toBe('Left Over 10.50');
    expect(container.querySelector('.rw-hero .tl-num--accent')?.textContent).toBe('10.50');
  });

  it('identifies a settled Diamond remainder and the seat registered into the target', async () => {
    const entries = [
      entry(1, 'Seat Player', 'winner', 100, 1, 2000),
      entry(2, 'Bubble Player', 'eliminated', 0, 2, 160),
    ];
    const event = props(
      { prize_pool: 2160, arena: { asset: 'diamonds', is_platform: true, union_id: null } },
      entries
    );
    h.rows = [
      {
        id: 'a',
        tournament_id: event.tournament.id,
        user_id: entries[0].user_id,
        source: 'satellite_seat',
        amount: '2000.00',
        recorded_by: 'settlement',
        metadata: { satellite_target_id: TARGET },
      },
      {
        id: 'b',
        tournament_id: event.tournament.id,
        user_id: entries[1].user_id,
        source: 'satellite_remainder',
        amount: '160.00',
        recorded_by: 'settlement',
        metadata: {},
      },
    ];
    const { container } = render(<RewardsTab {...event} currentUserId={entries[1].user_id} />);
    await waitFor(() =>
      expect(container.querySelector('.rw-hero .tl-num')?.textContent).toBe(
        'Left Over 160 Diamonds'
      )
    );
    expect(container.querySelector('.rw-hero .tl-num--accent')?.textContent).toBe('160 Diamonds');
    expect(container.querySelector('.rw-row.tl-row--hero .rw-prize')?.textContent).toBe(
      '160 Diamonds'
    );
    expect(container.querySelector('.rw-row.tl-row--hero')?.textContent).toContain('Left Over');
    expect(container.textContent).toContain('Registered Seat (2,000 Diamonds)');
    expect(container.textContent).not.toContain('Cash 160');
  });

  it('shows both recorded components when a capped field pays its left over to the last seat', async () => {
    const entries = Array.from({ length: 33 }, (_, i) =>
      entry(i + 1, `Player ${i + 1}`, 'winner', 100, i + 1, i === 32 ? 417 : 10)
    );
    const payee = entries[32];
    const event = props({ prize_pool: 737, satellite_seats: 33 }, entries);
    h.rows = entries.map((e, i) => ({
      id: String(i + 1).padStart(3, '0'),
      tournament_id: event.tournament.id,
      user_id: e.user_id,
      position: i + 1,
      source: 'satellite_seat',
      amount: '10.00',
      recorded_by: 'settlement',
      metadata: { satellite_target_id: TARGET },
    }));
    h.rows.push({
      id: '034',
      tournament_id: event.tournament.id,
      user_id: payee.user_id,
      position: 33,
      source: 'satellite_remainder',
      amount: '407.00',
      recorded_by: 'credit_and_log',
      metadata: {},
    });
    const { container } = render(<RewardsTab {...event} currentUserId={payee.user_id} />);
    const expected = 'Registered Seat (10) + Left Over 407';
    await waitFor(() =>
      expect(container.querySelector('.rw-hero .tl-num')?.textContent).toBe(expected)
    );
    expect(container.querySelector('.rw-row.tl-row--hero .rw-prize')?.textContent).toBe(expected);
    expect(container.querySelector('.rw-hero .tl-num--accent')?.textContent).toBe('417');
    expect(container.querySelectorAll('.rw-row.tl-row--hero')).toHaveLength(1);
  });

  it('says it awards seats, and no more, when no award was recorded per player', () => {
    const { container } = render(
      <RewardsTab
        {...props(
          {},
          ENTRIES.map((e) => ({ ...e, prize: undefined }))
        )}
      />
    );
    const text = container.textContent ?? '';
    expect(text).toContain('This Satellite Awards Tickets Into The Target Event');
    expect(text).not.toContain('63.52%');
    expect(text).not.toContain('515');
    expect(rows(container)).toHaveLength(0);
  });
});

describe('satellite award delivery is proven, not guessed from qualification', () => {
  it('shows cash for an unranked qualifier paid by the cash writer', async () => {
    h.rows[0] = {
      ...h.rows[0],
      source: 'satellite_ticket',
      recorded_by: 'credit_and_log',
      metadata: {},
    };
    const { container } = render(<RewardsTab {...props()} />);
    await waitFor(() => expect(container.textContent).toContain('Cash 100'));
    const turn = [...container.querySelectorAll('.rw-row')].find((row) =>
      row.textContent?.includes('TURN')
    );
    expect(turn?.textContent).toContain('Cash Award');
    expect(turn?.textContent).toContain('Cash 100');
    expect(turn?.textContent).not.toContain('1 Ticket');
  });
  it('does not claim tickets when RLS supplies no receipt rows', async () => {
    h.rows = [];
    const { container } = render(<RewardsTab {...props()} />);
    await waitFor(() => expect(container.textContent).toContain('Award Details Are Unavailable'));
    expect(container.textContent).toContain('Value 100');
    expect(container.textContent).not.toContain('1 Ticket');
  });
  it('reports a failed read and keeps recorded values without a ticket claim', async () => {
    h.error = { message: 'receipt read unavailable' };
    const { container } = render(<RewardsTab {...props()} />);
    await waitFor(() => expect(container.textContent).toContain('Award Details Are Unavailable'));
    expect(container.textContent).not.toContain('1 Ticket');
  });
  it('keeps a completed prize unclassified when a same-owner receipt disagrees with its place', async () => {
    const payee = ENTRIES.find((e) => e.position === 9)!;
    h.rows = h.rows.map((row) => (row.user_id === payee.user_id ? { ...row, position: 8 } : row));
    h.plan = {
      data: {
        ok: true,
        ready: true,
        seats: 8,
        ticket_value: 100,
        source_pool: 810,
        remainder_value: 10,
        remainder_position: 9,
      },
      error: null,
    };
    const { container } = render(<RewardsTab {...props()} currentUserId={payee.user_id} />);
    await waitFor(() =>
      expect(container.querySelector('.rw-hero .tl-num')?.textContent).toBe('Value 10')
    );
    expect(container.querySelector('.rw-row.tl-row--hero .rw-prize')?.textContent).toBe('Value 10');
    expect(container.querySelector('[data-testid="satellite-left-over-badge"]')).toBeNull();
  });

  it('does not let an old event response erase the new event receipt', async () => {
    let finishOld!: (value: { data: Array<Record<string, unknown>>; error: null }) => void;
    h.pending = new Promise((resolve) => {
      finishOld = resolve;
    });
    const { container, rerender } = render(<RewardsTab {...props()} />);
    await waitFor(() => expect(h.from).toHaveBeenCalledTimes(1));
    const next = 'aaaaaaaa-1111-4111-8111-111111111111';
    h.pending = null;
    h.rows = receipts(next, 45);
    rerender(
      <RewardsTab
        {...props(
          { id: next },
          ENTRIES.map((e) => ({ ...e, prize: e.status === 'winner' ? 45 : e.prize }))
        )}
      />
    );
    await waitFor(() => expect(container.textContent).toContain('Registered Seat (45)'));
    await act(async () => {
      finishOld({ data: receipts(), error: null });
    });
    expect(container.textContent).toContain('Registered Seat (45)');
    expect(container.textContent).not.toContain('Registered Seat (100)');
  });
});

describe('Rewards on a satellite that has not finished', () => {
  it('states that seats are awarded and quotes only the advertised count', () => {
    const running = ENTRIES.map((e) => ({
      ...e,
      status: 'playing' as const,
      position: undefined,
      prize: undefined,
      chips: 10000,
    }));
    const { container } = render(
      <RewardsTab {...props({ status: 'RUNNING', prize_pool_finalized: false }, running)} />
    );
    const text = container.textContent ?? '';
    expect(text).toContain('This Satellite Awards Tickets Into The Target Event');
    expect(tiles(container)).toMatchObject({ 'Seats Advertised': '1' });
    expect(text).not.toContain('63.52%');
    expect(text).not.toContain('515');
    expect(text).not.toContain('Money Bubble');
    expect(text).not.toContain('Qualified Players');
    expect(rows(container)).toHaveLength(0);
  });
});

describe('Rewards on an ordinary finished event', () => {
  it('still prints its ladder, its paid places and its bubble', () => {
    const { container } = render(
      <RewardsTab
        {...props({
          variant: 'standard',
          tournament_type: 'MTT',
          satellite_target_id: null,
          satellite_seats: null,
        })}
      />
    );
    const text = container.textContent ?? '';
    expect(text).toContain('2 Paid Places');
    expect(text).toContain('63.52%');
    expect(text).toContain('36.48%');
    expect(text).toContain('515');
    expect(text).toContain('295');
    expect(tiles(container)).toMatchObject({ 'Money Bubble': '3rd' });
    expect(text).not.toContain('Qualified Players');
    expect(text).not.toContain('Satellite Awards');
  });
});

describe('page-owned satellite evidence', () => {
  it('uses the shared evidence without fetching it again on a tab mount', () => {
    const { container } = render(
      <RewardsTab
        {...props()}
        satelliteAwards={{
          ready: true,
          failed: false,
          awardFor: (_userId, value) => ({
            kind: 'ticket',
            amount: Number(value),
            remainderAmount: 0,
          }),
        }}
      />
    );
    expect(container.textContent).toContain('1 Ticket (100)');
    expect(h.from).not.toHaveBeenCalled();
  });
  it('never labels an award from a partial receipt read', async () => {
    const first = receipts()[0];
    h.pages = [
      {
        data: Array.from({ length: 1000 }, (_, i) => ({
          ...first,
          id: String(i).padStart(4, '0'),
          user_id: i === 0 ? first.user_id : `other${i}`,
        })),
        error: null,
      },
      { data: null, error: { message: 'second page unavailable' } },
    ];
    const { container } = render(<RewardsTab {...props()} />);
    await waitFor(() => expect(container.textContent).toContain('Details Are Unavailable'));
    expect(container.textContent).not.toContain('1 Ticket');
    expect(h.from).toHaveBeenCalledTimes(2);
  });
});

it('retires receipt evidence when the viewer changes without changing the event', async () => {
  let resolveOld!: (value: { data: Array<Record<string, unknown>>; error: null }) => void;
  h.pending = new Promise((resolve) => {
    resolveOld = resolve;
  });
  const { container, rerender } = render(<RewardsTab {...props()} />);
  await waitFor(() => expect(h.from).toHaveBeenCalledTimes(1));
  h.pending = null;
  h.rows = [];
  rerender(<RewardsTab {...props()} currentUserId="other-viewer" />);
  await waitFor(() => expect(h.from).toHaveBeenCalledTimes(2));
  await act(async () => {
    resolveOld({ data: receipts(), error: null });
  });
  expect(container.textContent).not.toContain('1 Ticket');
  expect(container.textContent).toContain('Details Are Unavailable');
});

/**
 * THE FROZEN PLAN, ONCE ENTRY CLOSES (Dan 2026-12-08).
 *
 * "the rewards inside of satellites is broken. it doesn't show how many places
 * are paid out after the rebuy period ends" / "there was a smaller left over
 * amount, but that needs to be displayed inside the 'rewards'". Satellite
 * 414b178c closed entry with a 477 pool and a 25 ticket: the database froze 19
 * seats and 2 chips left over to 20th, and Rewards still read "1 Seat Is
 * Advertised". The plan is read, never recomputed.
 */
describe('Rewards on a satellite after entry closes', () => {
  const running = ENTRIES.slice(0, 12).map((e) => ({
    ...e,
    status: 'playing' as const,
    position: undefined,
    prize: undefined,
    chips: 10000,
  }));
  const live = (overrides: Record<string, unknown> = {}) =>
    props(
      { status: 'RUNNING', prize_pool: 477, prize_pool_finalized: true, ...overrides },
      running
    );
  const PLAN_414B178C = {
    ok: true,
    ready: true,
    seats: 19,
    ticket_value: 25,
    source_pool: 477,
    remainder_value: 2,
    remainder_position: 20,
  };

  it('prints the seats awarded and the left over with the place it pays', async () => {
    h.plan = { data: PLAN_414B178C, error: null };
    const { container } = render(<RewardsTab {...live()} />);
    await waitFor(() => expect(tiles(container)).toMatchObject({ 'Seats Awarded': '19' }));
    expect(h.rpc).toHaveBeenCalledWith('fn_ca_satellite_award_plan', {
      p_tournament_id: 'fe93d011-d3f3-4e41-82e4-f7b5ca98547b',
    });
    expect(tiles(container)).toMatchObject({ 'Left Over': '2' });
    expect(tiles(container)).not.toHaveProperty('Seats Advertised');
    const text = container.textContent ?? '';
    expect(text).toContain('19 Seats Into The Target Event');
    expect(text).toContain('Paid To 20th Place');
    expect(text).not.toContain('Advertised');
    expect(rows(container)).toEqual([
      ['1st - 19th', '19 Seats Into The Target Event', '25 Ticket'],
      ['20th', 'Left Over Prize Pool', '2'],
    ]);
  });

  it('prints no left over line when the pool divides exactly', async () => {
    h.plan = {
      data: { ...PLAN_414B178C, source_pool: 475, remainder_value: 0, remainder_position: null },
      error: null,
    };
    const { container } = render(<RewardsTab {...live({ prize_pool: 475 })} />);
    await waitFor(() => expect(tiles(container)).toMatchObject({ 'Seats Awarded': '19' }));
    expect(tiles(container)).not.toHaveProperty('Left Over');
    expect(rows(container)).toEqual([
      ['1st - 19th', '19 Seats Into The Target Event', '25 Ticket'],
    ]);
  });

  it('asks for the projection, not the frozen plan, while entry is still open', async () => {
    const { container } = render(<RewardsTab {...live({ prize_pool_finalized: false })} />);
    await waitFor(() =>
      expect(h.rpc).toHaveBeenCalledWith('fn_ca_satellite_projected_plan', {
        p_tournament_id: 'fe93d011-d3f3-4e41-82e4-f7b5ca98547b',
      })
    );
    expect(h.rpc).not.toHaveBeenCalledWith('fn_ca_satellite_award_plan', expect.anything());
    // No projection yet (null answer): the advertised count and the rule stand.
    expect(tiles(container)).toMatchObject({ 'Seats Advertised': '1' });
    expect(container.textContent).toContain('When Late Registration And Rebuys Close');
  });

  it('keeps the advertised count for a guest, who is not granted the plan', () => {
    h.session = null;
    h.plan = { data: PLAN_414B178C, error: null };
    const { container } = render(<RewardsTab {...live()} />);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(tiles(container)).toMatchObject({ 'Seats Advertised': '1' });
    expect(container.textContent).not.toContain('Could Not Be Read');
  });

  it('says the seat count could not be read instead of guessing one', async () => {
    h.plan = { data: null, error: { message: 'plan unavailable' } };
    const { container } = render(<RewardsTab {...live()} />);
    await waitFor(() =>
      expect(container.textContent).toContain('The Seat Count Could Not Be Read')
    );
    expect(tiles(container)).not.toHaveProperty('Seats Awarded');
    expect(rows(container)).toHaveLength(0);
  });
});

describe('parseSatelliteAwardPlan', () => {
  it('accepts only a frozen, well formed plan', async () => {
    const { parseSatelliteAwardPlan } =
      await import('../../src/components/tournament/details/useSatelliteAwardPlan');
    expect(
      parseSatelliteAwardPlan({
        ok: true,
        ready: true,
        seats: 19,
        ticket_value: 25,
        source_pool: 477,
        remainder_value: 2,
        remainder_position: 20,
      })
    ).toEqual({
      seats: 19,
      ticketValue: 25,
      sourcePool: 477,
      remainderValue: 2,
      remainderPosition: 20,
      provisional: false,
      nextSeatGap: null,
    });
    expect(parseSatelliteAwardPlan({ ok: true, ready: false })).toBeNull();
    expect(parseSatelliteAwardPlan({ ok: false, reason: 'not_found' })).toBeNull();
    expect(parseSatelliteAwardPlan(null)).toBeNull();
    expect(
      parseSatelliteAwardPlan({
        ok: true,
        ready: true,
        seats: 'x',
        ticket_value: 25,
        source_pool: 1,
        remainder_value: 0,
      })
    ).toBeNull();
  });
});

/**
 * SEATS AT THE CURRENT POOL, THE NEXT SEAT, IF YOU BUST NOW AND THE LEFT OVER
 * ROW (2026-12-09). While late registration and rebuys are open Rewards prints
 * the plan the current pool would freeze to (fn_ca_satellite_projected_plan),
 * labelled Provisional, re-read on every standings event; once entry closes
 * the frozen plan replaces it. A live player's card says what busting now
 * pays from the frozen plan, and a finished satellite labels its left-over row.
 */
describe('Rewards on a satellite while entry is open', () => {
  const live = (n: number, overrides: Record<string, unknown> = {}, heroIn = false) =>
    props(
      { status: 'RUNNING', prize_pool: 435.5, prize_pool_finalized: false, ...overrides },
      Array.from({ length: n }, (_, i) => entry(i, `P${i}`, 'playing', 10000, undefined, 0)).map(
        (e) => ({ ...e, prize: undefined })
      )
    ) as TournamentTabProps & { currentUserId: string };
  const PROJECTION = {
    ok: true,
    ready: true,
    provisional: true,
    seats: 17,
    ticket_value: 25,
    source_pool: 435.5,
    remainder_value: 10.5,
    remainder_position: 18,
    next_seat_gap: 14.5,
    field: 40,
  };

  it('prints the seats the current pool funds, the left over and the next seat, as Provisional', async () => {
    h.plan = { data: PROJECTION, error: null };
    const { container } = render(<RewardsTab {...live(40)} />);
    await waitFor(() => expect(tiles(container)).toMatchObject({ 'Seats At Current Pool': '17' }));
    expect(tiles(container)).toMatchObject({ 'Left Over': '10.50', 'Next Seat': '14.50' });
    expect(tiles(container)).not.toHaveProperty('Seats Advertised');
    expect(tiles(container)).not.toHaveProperty('Seats Awarded');
    const text = container.textContent ?? '';
    expect(text).toContain('Provisional Satellite Awards');
    expect(text).toContain('17 Seats At Current Pool');
    expect(text).toContain('14.50 More In The Pool Adds Another Seat');
    expect(text).toContain('Provisional. Paid To 18th Place');
    expect(rows(container)).toEqual([
      ['1st - 17th', '17 Seats At Current Pool', '25 Ticket'],
      ['18th', 'Left Over Prize Pool', '10.50'],
    ]);
    // A projection prices no bust: the pool can still move.
    expect(text).not.toContain('If You Bust Now');
  });

  it('re-reads the projection on a standings event, with no timer', async () => {
    h.plan = { data: PROJECTION, error: null };
    const { container } = render(<RewardsTab {...live(40)} />);
    await waitFor(() => expect(tiles(container)).toMatchObject({ 'Seats At Current Pool': '17' }));
    const listeners = h.standings.get('fe93d011-d3f3-4e41-82e4-f7b5ca98547b');
    expect(listeners?.size).toBe(1);
    h.plan = {
      data: {
        ...PROJECTION,
        seats: 18,
        source_pool: 460.5,
        remainder_value: 10.5,
        remainder_position: 19,
      },
      error: null,
    };
    await act(async () => {
      for (const notify of listeners ?? []) notify();
    });
    await waitFor(() => expect(tiles(container)).toMatchObject({ 'Seats At Current Pool': '18' }));
    expect(h.rpc).toHaveBeenCalledTimes(2);
  });

  it('keeps the last projection when a refresh fails', async () => {
    h.plan = { data: PROJECTION, error: null };
    const { container } = render(<RewardsTab {...live(40)} />);
    await waitFor(() => expect(tiles(container)).toMatchObject({ 'Seats At Current Pool': '17' }));
    h.plan = { data: null, error: { message: 'network' } };
    await act(async () => {
      for (const notify of h.standings.get('fe93d011-d3f3-4e41-82e4-f7b5ca98547b') ?? []) notify();
    });
    expect(tiles(container)).toMatchObject({ 'Seats At Current Pool': '17' });
    expect(container.textContent).not.toContain('Could Not Be Read');
  });

  it('replaces the projection with the frozen plan once entry closes', async () => {
    h.plan = { data: PROJECTION, error: null };
    const view = render(<RewardsTab {...live(40)} />);
    await waitFor(() =>
      expect(tiles(view.container)).toMatchObject({ 'Seats At Current Pool': '17' })
    );
    h.plan = {
      data: {
        ok: true,
        ready: true,
        seats: 19,
        ticket_value: 25,
        source_pool: 477,
        remainder_value: 2,
        remainder_position: 20,
      },
      error: null,
    };
    view.rerender(<RewardsTab {...live(40, { prize_pool: 477, prize_pool_finalized: true })} />);
    await waitFor(() => expect(tiles(view.container)).toMatchObject({ 'Seats Awarded': '19' }));
    expect(h.rpc).toHaveBeenLastCalledWith('fn_ca_satellite_award_plan', {
      p_tournament_id: 'fe93d011-d3f3-4e41-82e4-f7b5ca98547b',
    });
    expect(tiles(view.container)).not.toHaveProperty('Seats At Current Pool');
    expect(tiles(view.container)).not.toHaveProperty('Next Seat');
    expect(view.container.textContent).not.toContain('Provisional');
    // The frozen plan is read once: no standings subscription is left behind.
    expect(h.standings.get('fe93d011-d3f3-4e41-82e4-f7b5ca98547b')?.size ?? 0).toBe(0);
  });

  it('prints every figure in Diamonds on a Diamond satellite', async () => {
    const diamond = { arena: { id: 'da', asset: 'diamonds', is_platform: true, union_id: null } };
    h.plan = {
      data: { ...PROJECTION, ticket_value: 500, remainder_value: 1250.4, next_seat_gap: 75.6 },
      error: null,
    };
    const { container } = render(<RewardsTab {...live(40, diamond)} />);
    await waitFor(() => expect(tiles(container)).toMatchObject({ 'Seats At Current Pool': '17' }));
    // Whole Diamonds through formatPrizeAtUnit, where chips keep cents.
    expect(tiles(container)).toMatchObject({ 'Left Over': '1,250', 'Next Seat': '76' });
    expect(container.textContent).toContain('76 More In The Pool Adds Another Seat');
    expect(rows(container)).toEqual([
      ['1st - 17th', '17 Seats At Current Pool', '500 Ticket'],
      ['18th', 'Left Over Prize Pool', '1,250'],
    ]);
    cleanup();
    const chipView = render(<RewardsTab {...live(40)} />);
    await waitFor(() =>
      expect(tiles(chipView.container)).toMatchObject({ 'Left Over': '1,250.40' })
    );
  });
});

describe('If You Bust Now on a satellite', () => {
  const FROZEN = {
    ok: true,
    ready: true,
    seats: 19,
    ticket_value: 25,
    source_pool: 477,
    remainder_value: 2,
    remainder_position: 20,
  };
  const field = (n: number, diamond = false) => {
    const p = props(
      {
        status: 'RUNNING',
        prize_pool: 477,
        prize_pool_finalized: true,
        ...(diamond
          ? { arena: { id: 'da', asset: 'diamonds', is_platform: true, union_id: null } }
          : {}),
      },
      Array.from({ length: n }, (_, i) => entry(i, `P${i}`, 'playing', 10000, undefined, 0)).map(
        (e) => ({ ...e, prize: undefined })
      )
    );
    return { ...p, currentUserId: 'u0' };
  };
  const heroFigure = (container: HTMLElement) => {
    const figure = container.querySelector('.rw-hero .rk-hero__figure');
    return [
      figure?.querySelector('.tl-stat__label')?.textContent ?? '',
      figure?.querySelector('.tl-num')?.textContent ?? '',
    ];
  };

  it('pays a seat when the players left are inside the seats', async () => {
    h.plan = { data: FROZEN, error: null };
    const { container } = render(<RewardsTab {...field(19)} />);
    await waitFor(() => expect(heroFigure(container)).toEqual(['If You Bust Now', 'Seat']));
  });

  it.each([true, false])(
    'shows a seat and its folded remainder once with entry closed=%s',
    async (closed) => {
      h.plan = {
        data: {
          ...FROZEN,
          provisional: !closed,
          seats: 33,
          ticket_value: 10,
          source_pool: 737,
          remainder_value: 407,
          remainder_position: 33,
          next_seat_gap: null,
        },
        error: null,
      };
      const live = field(33);
      const { container } = render(
        <RewardsTab
          {...live}
          tournament={{
            ...live.tournament,
            prize_pool: 737,
            prize_pool_finalized: closed,
          }}
        />
      );
      await waitFor(() =>
        expect(rows(container)).toEqual([
          [
            '1st - 32nd',
            closed ? '32 Seats Into The Target Event' : '32 Seats At Current Pool',
            '10 Ticket',
          ],
          ['33rd', 'Seat (10) + Left Over 407', '417 Total'],
        ])
      );
      expect(tiles(container)).toMatchObject({
        [closed ? 'Seats Awarded' : 'Seats At Current Pool']: '33',
      });
      if (closed) {
        expect(heroFigure(container)).toEqual([
          'If You Bust Now',
          'Seat (10) + Left Over 407 (417 Total)',
        ]);
      } else {
        expect(container.textContent).not.toContain('If You Bust Now');
      }
    }
  );

  it('shows the folded first-place award in Diamonds without a second seat or a zero-place range', async () => {
    h.plan = {
      data: {
        ...FROZEN,
        seats: 1,
        ticket_value: 50,
        source_pool: 62,
        remainder_value: 12,
        remainder_position: 1,
      },
      error: null,
    };
    const { container } = render(<RewardsTab {...field(1, true)} />);
    await waitFor(() =>
      expect(rows(container)).toEqual([
        ['1st', 'Seat (50 Diamonds) + Left Over 12 Diamonds', '62 Diamonds Total'],
      ])
    );
    expect(heroFigure(container)).toEqual([
      'If You Bust Now',
      'Seat (50 Diamonds) + Left Over 12 Diamonds (62 Diamonds Total)',
    ]);
  });

  it('pays the left over on the left-over place', async () => {
    h.plan = { data: { ...FROZEN, remainder_value: 10.5 }, error: null };
    const { container } = render(<RewardsTab {...field(20)} />);
    await waitFor(() =>
      expect(heroFigure(container)).toEqual(['If You Bust Now', 'Left Over 10.50'])
    );
  });

  it('pays the left over in Diamonds on a Diamond satellite', async () => {
    h.plan = { data: { ...FROZEN, remainder_value: 40 }, error: null };
    const { container } = render(<RewardsTab {...field(20, true)} />);
    await waitFor(() =>
      expect(heroFigure(container)).toEqual(['If You Bust Now', 'Left Over 40 Diamonds'])
    );
  });

  it('pays nothing outside the seats and the left over', async () => {
    h.plan = { data: FROZEN, error: null };
    const { container } = render(<RewardsTab {...field(25)} />);
    await waitFor(() => expect(heroFigure(container)).toEqual(['If You Bust Now', 'Nothing']));
  });
});

describe('a finished satellite labels its left-over row', () => {
  it('badges the recorded left-over recipient shown in the frozen plan', async () => {
    h.plan = {
      data: {
        ok: true,
        ready: true,
        seats: 8,
        ticket_value: 100,
        source_pool: 810,
        remainder_value: 10,
        remainder_position: 9,
      },
      error: null,
    };
    const { container } = render(<RewardsTab {...props()} />);
    await waitFor(() =>
      expect(container.querySelector('[data-testid="satellite-left-over-badge"]')).not.toBeNull()
    );
    const list = rows(container);
    expect(list[7]).toEqual(['8th', 'areyes', 'Cash 100']);
    expect(list[8]).toEqual(['9th', 'tali', '10']);
    const badge = container.querySelector('[data-testid="satellite-left-over-badge"]');
    expect(badge?.textContent).toBe('Left Over');
    expect(badge?.closest('.rw-row')?.textContent).toContain('tali');
  });
});
