/**
 * A SATELLITE'S PLAN READS THE SAME ON EVERY SCREEN (2026-12-09).
 *
 * Rewards, the lobby panel, the Details tab, the arena tournaments page and
 * the table HUD print one plan: the frozen plan once entry closes, and the
 * provisional projection of the current pool (fn_ca_satellite_projected_plan)
 * while late registration and rebuys are open. The wording comes from one set
 * of pure functions and every amount from one unit formatter, so a Diamond
 * satellite reads Diamonds everywhere.
 */
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  answer: { data: null as unknown, error: null as { message: string } | null },
  session: { userId: 'viewer' } as { userId: string } | null,
  subscribed: [] as string[],
}));
vi.mock('../../src/lib/authUtils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/authUtils')>()),
  readLocalSession: () => h.session,
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: h.rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/tournamentStandingsUpdates', () => ({
  subscribeTournamentStandings: (id: string) => {
    h.subscribed.push(id);
    return () => {};
  },
}));

import {
  parseSatelliteProjectedPlan,
  useSatellitePlanFor,
  type SatelliteAwardPlan,
} from '../../src/components/tournament/details/useSatelliteAwardPlan';
import {
  satelliteBubbleLine,
  satelliteBustNowLabel,
  satelliteLeftOverLine,
  satelliteNextSeatLine,
  satellitePlanMoney,
  satelliteSeatsLine,
} from '../../src/components/tournament/details/useSatelliteAwardPlan';

afterEach(cleanup);
beforeEach(() => {
  h.rpc.mockReset();
  h.rpc.mockImplementation(() => ({ abortSignal: () => Promise.resolve(h.answer) }));
  h.answer = { data: null, error: null };
  h.session = { userId: 'viewer' };
  h.subscribed = [];
});

const FROZEN: SatelliteAwardPlan = {
  seats: 19,
  ticketValue: 25,
  sourcePool: 477,
  remainderValue: 2,
  remainderPosition: 20,
  provisional: false,
  nextSeatGap: null,
};
const PROJECTED: SatelliteAwardPlan = {
  seats: 17,
  ticketValue: 25,
  sourcePool: 435.5,
  remainderValue: 10.5,
  remainderPosition: 18,
  provisional: true,
  nextSeatGap: 14.5,
};
const chips = satellitePlanMoney(1);
const diamonds = satellitePlanMoney(100);

describe('the plan wording', () => {
  it('says Seats At Current Pool while provisional and Seats Awarded once frozen', () => {
    expect(satelliteSeatsLine(PROJECTED)).toBe('17 Seats At Current Pool');
    expect(satelliteSeatsLine(FROZEN)).toBe('19 Seats Awarded');
    expect(satelliteSeatsLine({ ...FROZEN, seats: 1 })).toBe('1 Seat Awarded');
  });

  it('names the left over and its place, in the event unit', () => {
    expect(satelliteLeftOverLine(PROJECTED, chips)).toBe('Left Over 10.50 To 18th Place');
    expect(satelliteLeftOverLine({ ...PROJECTED, remainderPosition: 17 }, chips)).toBe(
      'Left Over 10.50 Added To The 17th Place Seat'
    );
    expect(satelliteLeftOverLine({ ...PROJECTED, remainderValue: 1250.4 }, diamonds)).toBe(
      'Left Over 1,250 To 18th Place'
    );
    expect(
      satelliteLeftOverLine({ ...FROZEN, remainderValue: 0, remainderPosition: null }, chips)
    ).toBeNull();
  });

  it('says how much more pool adds a seat, only while provisional', () => {
    expect(satelliteNextSeatLine(PROJECTED, chips)).toBe(
      '14.50 More In The Pool Adds Another Seat'
    );
    expect(satelliteNextSeatLine({ ...PROJECTED, nextSeatGap: 75.6 }, diamonds)).toBe(
      '76 More In The Pool Adds Another Seat'
    );
    expect(satelliteNextSeatLine(FROZEN, chips)).toBeNull();
  });

  it('prints the HUD seat bubble', () => {
    expect(satelliteBubbleLine(FROZEN, 22)).toBe('19 Seats · 3 Off The Seats');
    expect(satelliteBubbleLine(FROZEN, 19)).toBe('19 Seats · In The Seats');
    expect(satelliteBubbleLine(FROZEN, 7)).toBe('19 Seats · In The Seats');
  });

  it('prices a bust now from the frozen plan only', () => {
    expect(satelliteBustNowLabel(FROZEN, 19, chips)).toBe('Seat');
    expect(satelliteBustNowLabel(FROZEN, 20, chips)).toBe('Left Over 2');
    expect(satelliteBustNowLabel({ ...FROZEN, remainderValue: 40 }, 20, diamonds)).toBe(
      'Left Over 40'
    );
    expect(satelliteBustNowLabel(FROZEN, 21, chips)).toBe('Nothing');
    expect(satelliteBustNowLabel(PROJECTED, 5, chips)).toBeNull();
    expect(satelliteBustNowLabel(null, 5, chips)).toBeNull();
  });

  it('never prints an em dash or a dollar sign', () => {
    const all = [
      satelliteSeatsLine(PROJECTED),
      satelliteLeftOverLine(PROJECTED, chips),
      satelliteNextSeatLine(PROJECTED, chips),
      satelliteBubbleLine(FROZEN, 22),
      satelliteBustNowLabel(FROZEN, 20, chips),
    ].join(' ');
    expect(all).not.toMatch(/[—$]/);
  });
});

describe('parseSatelliteProjectedPlan', () => {
  it('keeps the provisional label unless the database says the pool is final', () => {
    const raw = {
      ok: true,
      ready: true,
      seats: 17,
      ticket_value: 25,
      source_pool: 435.5,
      remainder_value: 10.5,
      remainder_position: 18,
      next_seat_gap: 14.5,
    };
    expect(parseSatelliteProjectedPlan({ ...raw, provisional: true })).toEqual(PROJECTED);
    expect(parseSatelliteProjectedPlan(raw)?.provisional).toBe(true);
    expect(parseSatelliteProjectedPlan({ ...raw, provisional: false })).toMatchObject({
      provisional: false,
      nextSeatGap: null,
    });
    expect(parseSatelliteProjectedPlan({ ok: true, ready: false })).toBeNull();
    expect(parseSatelliteProjectedPlan({ ...raw, next_seat_gap: -1 })).toBeNull();
  });
});

describe('useSatellitePlanFor picks the phase from the row', () => {
  const sat = (over: Record<string, unknown>) => ({
    id: 'sat-1',
    variant: 'satellite',
    tournament_type: 'SATELLITE',
    satellite_target_id: 'target',
    ...over,
  });

  it('reads nothing before the event starts, for a cancelled one, or for another event', () => {
    renderHook(() => useSatellitePlanFor(sat({ status: 'REGISTERING' })));
    renderHook(() => useSatellitePlanFor(sat({ status: 'CANCELLED', prize_pool_finalized: true })));
    renderHook(() =>
      useSatellitePlanFor({ id: 'mtt', status: 'RUNNING', variant: 'mtt', tournament_type: 'MTT' })
    );
    renderHook(() => useSatellitePlanFor(null));
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('reads the projection while entry is open and follows standings', async () => {
    h.answer = {
      data: {
        ok: true,
        ready: true,
        provisional: true,
        seats: 17,
        ticket_value: 25,
        source_pool: 435.5,
        remainder_value: 10.5,
        remainder_position: 18,
        next_seat_gap: 14.5,
      },
      error: null,
    };
    const { result } = renderHook(() =>
      useSatellitePlanFor(sat({ status: 'RUNNING', prize_pool_finalized: false }))
    );
    await waitFor(() => expect(result.current.plan).toEqual(PROJECTED));
    expect(h.rpc).toHaveBeenCalledWith('fn_ca_satellite_projected_plan', {
      p_tournament_id: 'sat-1',
    });
    expect(h.subscribed).toEqual(['sat-1']);
  });

  it('reads the frozen plan once entry closes, without a subscription', async () => {
    h.answer = {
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
    const { result } = renderHook(() =>
      useSatellitePlanFor(sat({ status: 'RUNNING', prize_pool_finalized: true }))
    );
    await waitFor(() => expect(result.current.plan).toEqual(FROZEN));
    expect(h.rpc).toHaveBeenCalledWith('fn_ca_satellite_award_plan', { p_tournament_id: 'sat-1' });
    expect(h.subscribed).toEqual([]);
  });

  it('reads nothing for a guest', () => {
    h.session = null;
    renderHook(() => useSatellitePlanFor(sat({ status: 'RUNNING' })));
    expect(h.rpc).not.toHaveBeenCalled();
  });
});

describe('every satellite screen reads the plan through the same hook and wording', () => {
  const ROOT = join(__dirname, '..', '..');
  const src = (path: string) =>
    readFileSync(join(ROOT, path), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');

  it.each([
    ['src/components/lobby/GameLobbyPanel.tsx', 'satelliteSeatsLine('],
    ['src/components/tournament/details/DetailOverviewTab.tsx', 'satelliteSeatsLine('],
    ['src/pages/TournamentPage.tsx', 'satelliteSeatsLine('],
    ['src/components/tournament/TournamentHUD.tsx', 'satelliteBubbleLine('],
  ])('%s', (path, wording) => {
    const code = src(path);
    expect(code).toContain('useSatellitePlanFor(');
    expect(code).toContain(wording);
    expect(code).toContain('satellitePlanMoney(');
  });

  it('no screen says the seat count is set when the event ends', () => {
    for (const path of [
      'src/components/lobby/GameLobbyPanel.tsx',
      'src/components/tournament/details/DetailOverviewTab.tsx',
      'src/components/tournament/details/RewardsTab.tsx',
      'src/pages/TournamentPage.tsx',
      'src/components/tournament/TournamentHUD.tsx',
    ]) {
      expect(readFileSync(join(ROOT, path), 'utf8')).not.toMatch(/When The Event Ends/);
    }
  });

  it('the table HUD does not pull the Rewards tab or the details types into the table chunk', () => {
    const hud = readFileSync(join(ROOT, 'src/components/tournament/TournamentHUD.tsx'), 'utf8');
    expect(hud).not.toMatch(/from '\.\/details\/(RewardsTab|types)'/);
    const text = readFileSync(
      join(ROOT, 'src/components/tournament/details/useSatelliteAwardPlan.ts'),
      'utf8'
    );
    const imports = [...text.matchAll(/^import[^;]+from '([^']+)'/gm)].map((m) => m[1]);
    expect(imports.sort()).toEqual(
      [
        'react',
        '../../../lib/supabase',
        '../../../utils/errorReporter',
        '../../../utils/requestDeadline',
        '../../../lib/authUtils',
        '../../../services/tournamentStandingsUpdates',
        '../../../utils/format',
        '../../../../server/src/tournament/tournamentUnit',
        '../../../../server/src/tournament/isSatelliteEvent',
      ].sort()
    );
  });
});
