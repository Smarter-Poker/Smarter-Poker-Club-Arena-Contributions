// @vitest-environment happy-dom
/**
 * LAW: a satellite nobody entered, cancelled a minute after its start, leaves
 * every list a player joins games from, and never advertises a guarantee it
 * does not have.
 *
 * Why this is pinned (cost programme, 2026-12-07). Scheduled MTT-format
 * satellites now wait for a person; one that nobody enters is cancelled one
 * minute after its start time (server/src/services/humanDemandHorseSupply.ts).
 * About twenty a day end that way. The first was "Satellite Into 40 Chip
 * Freezeout (NLH)", start 2026-12-07 09:45 Chicago, cancelled 09:46:03 with no
 * entry; its row is the fixture below, as production holds it.
 *
 * What a player sees, in order:
 *   before the start   an ordinary open satellite counting down ("Starts In"),
 *                      0 entered, no guarantee line (it has none);
 *   the minute after   the same card reading "Start Pending" (the start time
 *                      has passed and nothing has cancelled or started it);
 *   once cancelled     nothing: the club lobby drops the card on the live
 *                      update and never fetches it again, the tournament
 *                      schedule's default "upcoming" view never reads finished
 *                      events, and the tournament service lists only events
 *                      that can be entered.
 * A cancelled event is still printed as "Cancelled", with no way to enter, on
 * the surfaces that list history on purpose (the tournament schedule's "All"
 * view and an event's own page), so a person who WAS registered in a cancelled
 * event still finds it and its refund.
 *
 * If you change any of these, you are changing what the lobby shows about
 * twenty times a day. Move the pin with the change, in the same commit.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../src/services/TournamentService', () => ({
  tournamentService: { getTournament: vi.fn(async () => null) },
}));
vi.mock('../src/services/GameServerAPI', () => ({ getServerStatus: vi.fn(async () => null) }));
vi.mock('../src/services/EngineStateClient', () => ({
  engineChannelClient: { onStatusChange: () => () => {} },
}));
vi.mock('../src/services/RealtimeChannelService', () => ({
  realtimeChannelService: {
    subscribeToTournament: () => () => {},
    subscribeToLobby: () => () => {},
  },
}));
vi.mock('../src/utils/serverClock', () => ({ serverNow: () => Date.now() }));
vi.mock('../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: () => {},
}));
vi.mock('../src/components/common/Toast', () => ({ useToast: () => ({ info: vi.fn() }) }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ id: 'viewer-1' }),
}));
vi.mock('../src/services/tableWarmup', () => ({
  warmTable: vi.fn(),
  observeLobbyTableWarmups: () => () => {},
}));
vi.mock('../src/hooks/useSpinTierAvailability', () => ({
  useSpinTierAvailability: () => ({ can_draw_100x: false }),
}));

import {
  mttPhaseText,
  tournamentEntry,
  tournamentStatus,
  type LobbyTournamentRow,
} from '../src/components/lobby/lobbyEntries';
import { isCurrentMttScheduleEvent } from '../src/utils/tournamentScheduleVisibility';
import {
  isTournamentEntryUnavailable,
  tournamentClosingStatus,
} from '../src/utils/tournamentPresentation';
import TournamentLobbyCard from '../src/components/tournament/TournamentLobbyCard';

const ROOT = resolve(__dirname, '..');
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const START = '2026-12-07T15:45:00.000Z'; // 09:45 Chicago
const START_MS = Date.parse(START);

/** The production row, 270af9f1, before and after its cancellation. */
function satellite(overrides: Record<string, unknown> = {}): LobbyTournamentRow {
  return {
    id: '270af9f1-2ee0-436b-a4b4-08e3eb69a647',
    name: 'Satellite Into 40 Chip Freezeout (NLH)',
    game_type: 'NLH',
    tournament_type: 'MTT',
    format_contract: 'mtt-v2',
    buy_in_amount: 4.5,
    buy_in_fee: 0,
    guaranteed_prize: 0,
    prize_pool: 0,
    start_time: START,
    started_at: null,
    status: 'REGISTERING',
    current_players: 0,
    max_players: null,
    min_players: 9,
    starting_chips: 10000,
    late_reg_mins: 0,
    satellite_seats: 1,
    satellite_target_id: '11111111-1111-4111-8111-111111111111',
    ...overrides,
  } as unknown as LobbyTournamentRow;
}

afterEach(() => cleanup());

describe('before its start an empty satellite is an ordinary open event', () => {
  it('counts down, shows nobody entered and prints no guarantee', () => {
    const now = START_MS - 10 * 60_000;
    const entry = tournamentEntry(satellite(), 'mtt');
    expect(tournamentStatus(satellite(), now).label).not.toBe('Cancelled');
    expect(entry.players).toBe(0);
    // No "0 GTD": a satellite has no guarantee, so the card prints no guarantee line.
    expect(entry.guaranteeLabel).toBeNull();
    expect(mttPhaseText(entry, now)).toBe('Starts In 10:00');
    expect(isCurrentMttScheduleEvent(satellite(), now)).toBe(true);
  });

  it('reads Start Pending for the minute between its start time and its cancellation', () => {
    const now = START_MS + 30_000;
    const entry = tournamentEntry(satellite(), 'mtt');
    expect(mttPhaseText(entry, now)).toBe('Start Pending');
    expect(isCurrentMttScheduleEvent(satellite(), now)).toBe(true);
  });
});

describe('once cancelled it is on no list a player joins from', () => {
  const cancelled = satellite({ status: 'CANCELLED', ended_at: '2026-12-07T15:46:03.780Z' });

  it('is closed, says Cancelled and admits nobody', () => {
    expect(tournamentStatus(cancelled, START_MS + 120_000)).toEqual({
      key: 'closed',
      label: 'Cancelled',
    });
    expect(tournamentClosingStatus(cancelled.status)).toBe('Cancelled');
    expect(isTournamentEntryUnavailable(cancelled, 0)).toBe(true);
    expect(mttPhaseText(tournamentEntry(cancelled, 'mtt'), START_MS + 120_000)).toBe('Cancelled');
  });

  it('is not part of the current schedule', () => {
    expect(isCurrentMttScheduleEvent(cancelled, START_MS + 120_000)).toBe(false);
  });

  it('the club lobby fetches only joinable events and drops a card the moment it stops being one', () => {
    const home = readSrc('src/pages/ClubHomePage.tsx');
    const statuses = home.match(/const LOBBY_TOURNAMENT_STATUSES = \[([^\]]*)\]/);
    expect(statuses).not.toBeNull();
    expect(statuses![1]).not.toMatch(/CANCEL/);
    expect(home).toContain(".in('status', LOBBY_TOURNAMENT_STATUSES)");
    expect(home).toContain(
      'if (!LOBBY_TOURNAMENT_STATUSES.includes(String(row.status))) return false;'
    );
    // The live UPDATE that turns it CANCELLED removes the card; it is not merged in place.
    expect(home).toMatch(
      /if \(!listed\) \{\s*setTournaments\(\(prev\) => prev\.filter\(\(t\) => t\.id !== updated\.id\)\);/
    );
  });

  it('the tournament service lists only events that can be entered', () => {
    const service = readSrc('src/services/TournamentService.ts');
    expect(service).toContain(".in('status', ['REGISTERING', 'RUNNING', 'BAGGED'])");
  });

  it('the tournament schedule opens on Upcoming, which never reads finished events', () => {
    const page = readSrc('src/pages/tournament/TournamentLobbyPage.tsx');
    expect(page).toMatch(/'TournamentLobbyPage:status',\s*'upcoming'/);
    expect(page).toContain(
      "const completed = statusFilter === 'upcoming' ? [] : completedRes.data || [];"
    );
    expect(page).toContain(".in('status', ['ANNOUNCED', 'REGISTERING', 'RUNNING', 'BAGGED'])");
  });
});

describe('where history is listed on purpose, the real card says Cancelled and offers no entry', () => {
  it('renders Cancelled with nobody entered, no Register control and no guarantee', () => {
    const { container } = render(
      <MemoryRouter>
        <TournamentLobbyCard
          tournament={{
            id: '270af9f1-2ee0-436b-a4b4-08e3eb69a647',
            name: 'Satellite Into 40 Chip Freezeout (NLH)',
            format_contract: 'mtt-v2' as const,
            type: 'satellite' as const,
            buyIn: 4.5,
            prizePool: 0,
            maxPlayers: 0,
            registeredPlayers: 0,
            startsAt: START,
            status: 'cancelled' as const,
            blindStructure: 'Standard',
          }}
          knownRegistration={false}
          unframed
        />
      </MemoryRouter>
    );
    const text = container.textContent ?? '';
    expect(text).toContain('Cancelled');
    expect(text).not.toMatch(/GTD/);
    expect(text).not.toMatch(/Starts In|Start Pending/);
    const controls = Array.from(container.querySelectorAll('button')).map((b) =>
      (b.textContent ?? '').trim()
    );
    expect(
      controls.filter((label) => /^(Register|Join|Late Register|Unregister)/i.test(label))
    ).toEqual([]);
  });
});
