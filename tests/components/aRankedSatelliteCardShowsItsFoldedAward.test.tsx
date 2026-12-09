import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TournamentRankingCard from '../../src/components/tournament/TournamentRankingCard';
import type { TournamentResult } from '../../src/services/pendingSessionSummary';
import { CHIP_UNIT_CENTS, DIAMOND_UNIT_CENTS } from '../../server/src/tournament/tournamentUnit';

const scene = vi.hoisted(() => ({
  owner: 'winner',
  receipts: [] as Record<string, unknown>[],
  standing: { position: 33, prize: 417 },
  payoutReads: 0,
}));
vi.mock('../../src/lib/authUtils', () => ({ readLocalSession: () => ({ userId: scene.owner }) }));
vi.mock('../../src/hooks/useSenderInviteCode', () => ({
  useTournamentSenderInviteCode: () => null,
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const data = () => {
        if (table === 'profiles') return { data: null, error: null };
        if (table === 'tournament_players') return { data: scene.standing, error: null };
        scene.payoutReads++;
        return {
          data: scene.receipts.filter((row) =>
            Object.entries(filters).every(([k, v]) => row[k] === v)
          ),
          error: null,
        };
      };
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => {
          filters[k] = v;
          return q;
        },
        in: () => q,
        limit: () => q,
        abortSignal: () => q,
        maybeSingle: async () => data(),
        then: (resolve: (value: unknown) => void) => resolve(data()),
      };
      return q;
    },
  },
}));
const tid = 'event',
  target = 'main';
const base = {
  tournament_id: tid,
  user_id: 'winner',
  position: 33,
  metadata: { satellite_target_id: target },
};
const result: TournamentResult = {
  userId: 'winner',
  tournamentId: tid,
  name: 'Folded seat',
  finishPlace: 33,
  entrants: 33,
  prize: 10,
  bountyWinnings: 0,
  knockouts: 0,
  rebuys: 0,
  addOns: 0,
  isSatellite: true,
  satelliteQualification: { targetId: target, deliveryKind: 'seat', amount: 10 },
};
function mount(input = result, unitCents: number = CHIP_UNIT_CENTS) {
  return render(
    <MemoryRouter>
      <TournamentRankingCard result={input} onDismiss={() => {}} unitCents={unitCents} />
    </MemoryRouter>
  );
}
beforeEach(() => {
  scene.owner = 'winner';
  scene.standing = { position: 33, prize: 417 };
  scene.payoutReads = 0;
  scene.receipts = [
    {
      ...base,
      id: '1',
      source: 'satellite_seat',
      amount: 10,
      recorded_by: 'fn_settle_satellite_tournament',
    },
    { ...base, id: '2', source: 'satellite_remainder', amount: 407, recorded_by: 'credit_and_log' },
  ];
});
afterEach(cleanup);
it('shows the proved primary seat and the folded remainder, even when the cached table report carries only the seat', async () => {
  mount();
  await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('407'));
  expect(screen.getByRole('dialog')).toHaveTextContent('417');
  expect(screen.getByRole('dialog')).toHaveTextContent(/Left Over/i);
  expect(screen.getByRole('dialog')).toHaveTextContent(/Registered Seat/i);
  fireEvent.click(screen.getByRole('button', { name: 'View Session' }));
  expect(screen.getByRole('dialog')).toHaveTextContent(/Registered Seat 10/);
  expect(screen.getByRole('dialog')).toHaveTextContent(/Left Over 407/);
  expect(screen.getByRole('dialog')).toHaveTextContent('417');
});
it('retains the primary award when the component receipts disagree with the standing', async () => {
  scene.standing.prize = 416;
  mount();
  await waitFor(() => expect(scene.payoutReads).toBeGreaterThan(0));
  expect(screen.getByRole('dialog')).not.toHaveTextContent('407');
  expect(screen.getByRole('dialog')).not.toHaveTextContent('417');
});
it('does not read a different account’s receipts', () => {
  scene.owner = 'second';
  mount();
  expect(scene.payoutReads).toBe(0);
  expect(screen.getByRole('dialog')).not.toHaveTextContent('407');
});

it('does not combine receipts from different finishing places for the same player', async () => {
  scene.receipts[1].position = 34;
  mount();
  await waitFor(() => expect(scene.payoutReads).toBeGreaterThan(0));
  expect(screen.getByRole('dialog')).not.toHaveTextContent('417');
});

it('labels a Diamond substitute and its separate remainder in the event currency', async () => {
  scene.receipts[0] = {
    ...scene.receipts[0],
    source: 'satellite_ticket',
    recorded_by: 'credit_and_log',
  };
  mount(
    { ...result, satelliteQualification: { targetId: target, deliveryKind: 'cash', amount: 10 } },
    DIAMOND_UNIT_CENTS
  );
  await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('407 Diamonds'));
  expect(screen.getByRole('dialog')).toHaveTextContent(/Seat Substitute10 Diamonds/i);
  expect(screen.getByRole('dialog')).toHaveTextContent('417 Diamonds');
  fireEvent.click(screen.getByRole('button', { name: 'View Session' }));
  expect(screen.getByRole('dialog')).not.toHaveTextContent('Cash');
});
