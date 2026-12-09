/**
 * The ranking host carries a satellite bust from its provisional figures to the
 * settled ones on the tournament's own committed event (Dan 2026-12-08,
 * satellite 414b178c: "19th, 0" on screen, "20th, 2" recorded).
 */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({
  event: null as Record<string, unknown> | null,
  entry: null as Record<string, unknown> | null,
  readEntry: vi.fn(),
  userId: 'hero',
  plan: null as unknown,
  payout: null as Record<string, unknown> | null,
  listeners: [] as Array<() => void>,
  report: vi.fn(),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: io.report }));
vi.mock('../../src/lib/authUtils', () => ({ readLocalSession: () => ({ userId: io.userId }) }));
vi.mock('../../src/services/tournamentStandingsUpdates', () => ({
  subscribeTournamentStandings: (_id: string, listener: () => void) => {
    io.listeners.push(listener);
    return () => {
      io.listeners = io.listeners.filter((l) => l !== listener);
    };
  },
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      const b: any = {
        select: () => b,
        eq: (column: string, value: unknown) => {
          filters[column] = value;
          return b;
        },
        abortSignal: () => b,
        maybeSingle: () =>
          (table === 'tournament_players' && io.readEntry()) ||
          Promise.resolve({
            data:
              table === 'tournaments'
                ? io.event
                : table === 'tournament_players'
                  ? io.entry
                  : table === 'tournament_payouts' &&
                      io.payout &&
                      Object.entries(filters).every(([key, value]) => io.payout?.[key] === value)
                    ? io.payout
                    : null,
            error: null,
          }),
      };
      return b;
    },
    rpc: () => ({ abortSignal: () => Promise.resolve({ data: io.plan, error: null }) }),
  },
}));
vi.mock('../../src/components/tournament/TournamentRankingCard', () => ({
  default: ({ result }: any) => (
    <output data-testid="rank">
      {result.resultProvisional ? 'pending' : `${result.finishPlace ?? 'unknown'}:${result.prize}`}
    </output>
  ),
}));
import TournamentRankingHost from '../../src/components/tournament/TournamentRankingHost';
import {
  clearSessionSummary,
  peekSessionSummary,
  publishSessionSummary,
} from '../../src/services/pendingSessionSummary';

const SATELLITE = {
  variant: 'satellite',
  tournament_type: 'MTT',
  satellite_target_id: '05d8b904-2264-4627-9bb2-811111016e07',
};
const PLAN = {
  ok: true,
  ready: true,
  seats: 19,
  ticket_value: 25,
  source_pool: 477,
  remainder_value: 2,
  remainder_position: 20,
};
const publish = (finishPlace: number, isSatellite = true, finishSequence?: string) =>
  publishSessionSummary({
    duration: 0,
    handsPlayed: 0,
    handsWon: 0,
    totalRebuys: 0,
    profitLoss: 0,
    biggestPot: 0,
    peakStack: 0,
    tournament: {
      tournamentId: '414b178c',
      userId: io.userId,
      finishSequence,
      name: 'Satellite Into 25 Chip Bankroll Builder',
      finishPlace,
      entrants: 43,
      prize: 0,
      bountyWinnings: 0,
      knockouts: 0,
      rebuys: 0,
      addOns: 0,
      isSatellite,
    },
  });
const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 25; i++) await Promise.resolve();
  });
};
beforeEach(() => {
  io.userId = 'hero';
  clearSessionSummary();
  io.readEntry.mockReset();
  io.listeners = [];
  io.report.mockReset();
  io.plan = PLAN;
  io.payout = null;
});
afterEach(() => {
  cleanup();
  clearSessionSummary();
});

const mount = () =>
  render(
    <MemoryRouter>
      <TournamentRankingHost />
    </MemoryRouter>
  );

it('holds a bust inside the paid places as Pending, then prints the settled place and left over', async () => {
  io.event = { ...SATELLITE, status: 'RUNNING' };
  io.entry = { position: 19, prize: 0 };
  mount();
  await act(async () => publish(19));
  await flush();
  await waitFor(() => expect(screen.getByTestId('rank')).toHaveTextContent('pending'));
  // The feed is loaded on demand (the host is in the entry chunk).
  await waitFor(() => expect(io.listeners).toHaveLength(1));

  io.event = { ...SATELLITE, status: 'COMPLETED' };
  io.entry = { position: 20, prize: '2.00' };
  await act(async () => io.listeners[0]());
  await flush();
  await waitFor(() => expect(screen.getByTestId('rank')).toHaveTextContent('20:2'));
  expect(io.listeners).toHaveLength(0);
});

it('leaves a bust far below the paid places as recorded and stops listening', async () => {
  io.event = { ...SATELLITE, status: 'RUNNING' };
  io.entry = { position: 35, prize: 0 };
  mount();
  await act(async () => publish(35));
  await flush();
  await waitFor(() => expect(screen.getByTestId('rank')).toHaveTextContent('35:0'));
  // Give the on-demand feed import time to land, then prove nothing listens.
  await new Promise((r) => setTimeout(r, 50));
  expect(io.listeners).toHaveLength(0);
});

it('never reads or listens for a card that is not a satellite', async () => {
  io.event = { status: 'RUNNING', variant: 'freezeout', tournament_type: 'MTT' };
  mount();
  await act(async () => publish(7, false));
  await flush();
  expect(screen.getByTestId('rank')).toHaveTextContent('7:0');
  expect(io.listeners).toHaveLength(0);
});

const PAID = {
  id: 'recorded-payout',
  tournament_id: '414b178c',
  user_id: 'hero',
  source: 'satellite_remainder',
  position: 20,
  amount: 2,
  idempotency_key: 'tourney:414b178c:satellite_remainder:place:20',
};

it('shows the exact paid left over while the satellite is still running', async () => {
  io.event = { ...SATELLITE, status: 'RUNNING' };
  io.entry = { position: 20, prize: '2.00' };
  io.payout = PAID;
  mount();
  await act(async () => publish(19));
  await flush();
  await waitFor(() => expect(screen.getByTestId('rank')).toHaveTextContent('20:2'));
  expect(io.listeners).toHaveLength(0);
});

it('waits for a missing completed prize and then accepts a recorded zero', async () => {
  io.event = { ...SATELLITE, status: 'COMPLETED' };
  io.entry = { position: 21, prize: null };
  mount();
  await act(async () => publish(21));
  await flush();
  await waitFor(() => expect(screen.getByTestId('rank')).toHaveTextContent('pending'));
  io.entry = { position: 21, prize: 0 };
  await act(async () => io.listeners[0]());
  await flush();
  await waitFor(() => expect(screen.getByTestId('rank')).toHaveTextContent('21:0'));
});

it.each([
  ['a different tournament', { tournament_id: 'other-event' }],
  ['a different payee', { user_id: 'other-player' }],
  ['a different place', { position: 19 }],
  ['a different amount', { amount: 2.01 }],
  ['a seat instead of cash', { source: 'satellite_seat' }],
  ['a different receipt key', { idempotency_key: 'wrong-key' }],
  ['an unpaid Diamond left over', null],
])('keeps the card pending with %s', async (_description, difference) => {
  io.event = { ...SATELLITE, status: 'RUNNING' };
  io.entry = { position: 20, prize: '2.00' };
  io.payout = difference ? { ...PAID, ...difference } : null;
  mount();
  await act(async () => publish(20));
  await flush();
  await waitFor(() => expect(screen.getByTestId('rank')).toHaveTextContent('pending'));
  expect(io.listeners).toHaveLength(1);
});

it('keeps a sequenced card pending until its own standing and exact receipt agree', async () => {
  io.event = { ...SATELLITE, status: 'RUNNING' };
  io.entry = { position: 20, prize: 2, elimination_sequence: 70 };
  io.payout = PAID;
  mount();
  await act(async () => publish(19, true, '71'));
  await waitFor(() => expect(screen.getByTestId('rank')).toHaveTextContent('pending'));
  expect(io.listeners).toHaveLength(1);

  io.entry = { ...io.entry, elimination_sequence: 71 };
  await act(async () => io.listeners[0]());
  await waitFor(() => expect(screen.getByTestId('rank')).toHaveTextContent('20:2'));
  expect(io.listeners).toHaveLength(0);
});

function deferFirstStanding() {
  let resolve!: (row: { data: Record<string, unknown>; error: null }) => void;
  io.readEntry.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    })
  );
  return (position: number, prize: number, sequence: number) =>
    resolve({ data: { position, prize, elimination_sequence: sequence }, error: null });
}

it('switches the on-screen watcher when the next entry in the same event becomes visible', async () => {
  io.event = { ...SATELLITE, status: 'COMPLETED' };
  const finishFirst = deferFirstStanding();
  io.entry = { position: 20, prize: 2, elimination_sequence: 72 };
  mount();
  await act(async () => publish(31, true, '71'));
  await waitFor(() => expect(io.readEntry).toHaveBeenCalledTimes(1));

  // The second exit waits in the report queue until the first is cleared.
  await act(async () => {
    publish(19, true, '72');
    clearSessionSummary();
  });
  await act(async () => finishFirst(31, 0, 71));
  await waitFor(() => expect(screen.getByTestId('rank')).toHaveTextContent('20:2'));
  expect(peekSessionSummary()?.tournament?.finishSequence).toBe('72');
  expect(io.readEntry).toHaveBeenCalledTimes(2);
  expect(io.listeners).toHaveLength(0);
});

it.each(['another owner', 'another entry'])(
  'discards an in-flight standing when %s takes over the same event before host cleanup',
  async (replacement) => {
    const { watchSatelliteBust } = await import('../../src/services/satelliteBustWatch');
    io.event = { ...SATELLITE, status: 'COMPLETED' };
    const finishFirst = deferFirstStanding();
    publish(31, true, '71');
    const stop = watchSatelliteBust('414b178c', io.userId, '71');
    try {
      await waitFor(() => expect(io.readEntry).toHaveBeenCalledTimes(1));
      if (replacement === 'another owner') io.userId = 'second-player';
      publish(19, true, replacement === 'another owner' ? '71' : '72');
      if (replacement === 'another entry') clearSessionSummary();
      finishFirst(31, 0, 71);
      await flush();
      expect(peekSessionSummary()?.tournament).toMatchObject({
        finishPlace: 19,
        prize: 0,
        userId: io.userId,
        finishSequence: replacement === 'another owner' ? '71' : '72',
      });
      expect(io.listeners).toHaveLength(0);
    } finally {
      stop();
    }
  }
);
