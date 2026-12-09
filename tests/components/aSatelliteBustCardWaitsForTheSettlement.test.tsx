/**
 * A SATELLITE BUST CARD WAITS FOR THE SATELLITE (Dan 2026-12-08).
 *
 * "IT SAID THE BUBBLE BURST AND WE WERE IN THE MONEY, THEN AWARDED ME ZERO
 * PRIZE?" Satellite 414b178c: KingFish busted with 20 left; the card read
 * "19th, Total Payout 0". The bust commit's place is provisional in a
 * satellite, and the satellite settlement, 40 seconds later, ranked every bust
 * again and paid the 2-chip left over: "20th, 2" is what was recorded. The card
 * had taken the provisional figures as the result and never looked again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import TournamentRankingCard from '../../src/components/tournament/TournamentRankingCard';
import type { TournamentResult } from '../../src/services/pendingSessionSummary';
import { CHIP_UNIT_CENTS } from '../../server/src/tournament/tournamentUnit';

const h = vi.hoisted(() => ({
  event: null as Record<string, unknown> | null,
  entry: null as Record<string, unknown> | null,
  plan: null as unknown,
  tables: [] as string[],
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      h.tables.push(table);
      const data =
        table === 'tournaments' ? h.event : table === 'tournament_players' ? h.entry : null;
      const q: any = {
        select: () => q,
        eq: () => q,
        abortSignal: () => q,
        maybeSingle: () => Promise.resolve({ data, error: null }),
      };
      return q;
    },
    rpc: () => ({ abortSignal: () => Promise.resolve({ data: h.plan, error: null }) }),
  },
}));
vi.mock('../../src/lib/authUtils', () => ({ readLocalSession: () => null }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));

import { readSatelliteBustResult } from '../../src/services/satelliteBustResult';

const KINGFISH_PROVISIONAL: TournamentResult = {
  name: 'Satellite Into 25 Chip Bankroll Builder',
  finishPlace: 19,
  entrants: 43,
  prize: 0,
  bountyWinnings: 0,
  knockouts: 0,
  rebuys: 0,
  addOns: 0,
  isSpin: false,
};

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

beforeEach(() => {
  cleanup();
  h.event = null;
  h.entry = null;
  h.plan = null;
  h.tables = [];
});

describe('the card does not present a provisional satellite result as final', () => {
  it('says Pending for the place and the payout while the result is provisional', () => {
    render(
      <TournamentRankingCard
        result={{ ...KINGFISH_PROVISIONAL, resultProvisional: true }}
        onDismiss={vi.fn()}
        unitCents={CHIP_UNIT_CENTS}
      />
    );
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('19th');
    // Place, Prize and Total Payout all wait for the settlement.
    expect(text.match(/Pending/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it('prints the settled place and the left over once the satellite settles', () => {
    render(
      <TournamentRankingCard
        result={{ ...KINGFISH_PROVISIONAL, finishPlace: 20, prize: 2, resultProvisional: false }}
        onDismiss={vi.fn()}
        unitCents={CHIP_UNIT_CENTS}
      />
    );
    const text = document.body.textContent ?? '';
    expect(text).toContain('20th');
    expect(text).not.toContain('Pending');
  });
});

describe('readSatelliteBustResult', () => {
  const signal = new AbortController().signal;

  it('is open, with the plan depth and the recorded place, while the satellite runs', async () => {
    h.event = { ...SATELLITE, status: 'RUNNING' };
    h.entry = { position: 19, prize: 0 };
    h.plan = PLAN;
    await expect(readSatelliteBustResult('t', 'u', signal)).resolves.toEqual({
      state: 'open',
      awardDepth: 20,
      recordedPlace: 19,
    });
  });

  it('counts no left-over place when the pool divides exactly', async () => {
    h.event = { ...SATELLITE, status: 'RUNNING' };
    h.entry = { position: 25, prize: 0 };
    h.plan = { ...PLAN, source_pool: 475, remainder_value: 0, remainder_position: null };
    await expect(readSatelliteBustResult('t', 'u', signal)).resolves.toMatchObject({
      state: 'open',
      awardDepth: 19,
    });
  });

  it('returns the recorded place and prize once the satellite completes', async () => {
    h.event = { ...SATELLITE, status: 'COMPLETED' };
    h.entry = { position: 20, prize: '2.00' };
    await expect(readSatelliteBustResult('t', 'u', signal)).resolves.toEqual({
      state: 'settled',
      place: 20,
      prize: 2,
    });
  });

  it('keeps a completed entry with an unread prize pending', async () => {
    h.event = { ...SATELLITE, status: 'COMPLETED' };
    h.entry = { position: 20, prize: null };
    await expect(readSatelliteBustResult('t', 'u', signal)).resolves.toEqual({
      state: 'awaiting_result',
    });
  });

  it.each([
    ['RUNNING', 72],
    ['COMPLETED', 72],
    ['COMPLETED', null],
  ])(
    'waits for the requested entry when a %s standing has sequence %s',
    async (status, sequence) => {
      h.event = { ...SATELLITE, status };
      h.entry = { position: 20, prize: 2, elimination_sequence: sequence };
      await expect(readSatelliteBustResult('t', 'u', signal, '71')).resolves.toEqual({
        state: 'awaiting_result',
      });
    }
  );

  it('keeps historical reports without a finish sequence readable', async () => {
    h.event = { ...SATELLITE, status: 'COMPLETED' };
    h.entry = { position: 20, prize: '2.00', elimination_sequence: 71 };
    await expect(readSatelliteBustResult('t', 'u', signal)).resolves.toEqual({
      state: 'settled',
      place: 20,
      prize: 2,
    });
  });

  it('leaves every other event alone', async () => {
    h.event = { status: 'RUNNING', variant: 'freezeout', tournament_type: 'MTT' };
    await expect(readSatelliteBustResult('t', 'u', signal)).resolves.toEqual({
      state: 'not_satellite',
    });
    expect(h.tables).toEqual(['tournaments']);
  });
});
