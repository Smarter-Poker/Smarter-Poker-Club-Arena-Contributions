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
  plan: null as unknown,
  listeners: [] as Array<() => void>,
  report: vi.fn(),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: io.report }));
vi.mock('../../src/lib/authUtils', () => ({ readLocalSession: () => ({ userId: 'hero' }) }));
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
      const b: any = {
        select: () => b,
        eq: () => b,
        abortSignal: () => b,
        maybeSingle: () =>
          Promise.resolve({
            data:
              table === 'tournaments' ? io.event : table === 'tournament_players' ? io.entry : null,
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
const publish = (finishPlace: number, isSatellite = true) =>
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
      userId: 'hero',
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
  clearSessionSummary();
  io.listeners = [];
  io.report.mockReset();
  io.plan = PLAN;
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
