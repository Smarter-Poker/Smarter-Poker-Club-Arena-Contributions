// @vitest-environment happy-dom
/**
 * What a player sees of a scheduled satellite nobody entered (2026-12-07).
 *
 * Since 2026-12-07 a scheduled MTT-format satellite waits for a person, and
 * one nobody entered is cancelled about one minute after its start (engine:
 * server/src/services/humanDemandHorseSupply.ts). About twenty a day end that
 * way. This pins, with the real lobby code and a row copied from production
 * (the 09:45 AM Chicago "Satellite Into 40 Chip Freezeout (NLH)" of
 * 2026-12-07, cancelled at 09:46:03), what the lobby shows at each moment:
 *
 *   before the start  a normal upcoming satellite: "Starts In", no "0 GTD";
 *   start to cancel   "Start Pending" (never "Running" or "Late Reg");
 *   after the cancel  gone from every default list: each lobby read asks only
 *                     for live statuses, the club lobby drops it on the
 *                     realtime UPDATE, and /tournaments re-reads every 20 s.
 *                     A row drawn anyway is labelled "Cancelled".
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../src/hooks/useMttLobbyEntryCounts', () => ({
  useMttLobbyEntryCounts: (rows: unknown[]) => rows,
}));
vi.mock('../src/services/tableWarmup', () => ({
  warmTable: vi.fn(),
  observeLobbyTableWarmups: () => () => {},
}));
vi.mock('../src/hooks/useSpinTierAvailability', () => ({
  useSpinTierAvailability: () => ({ can_draw_100x: false }),
}));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/utils/serverClock', () => ({ serverNow: () => Date.now() }));

import LobbyTable from '../src/components/lobby/LobbyTable';
import {
  mttPhaseText,
  tournamentEntry,
  tournamentStatus,
  type LobbyTournamentRow,
} from '../src/components/lobby/lobbyEntries';
import { isCurrentMttScheduleEvent } from '../src/utils/tournamentScheduleVisibility';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

const START = '2026-12-07T15:45:00Z';
const satellite = (over: Partial<LobbyTournamentRow> & Record<string, unknown> = {}) =>
  ({
    id: '270af9f1-2ee0-436b-a4b4-08e3eb69a647',
    name: 'Satellite Into 40 Chip Freezeout (NLH)',
    game_type: 'NLH',
    format_contract: 'mtt-v2',
    tournament_type: 'MTT',
    variant: 'satellite',
    satellite_target_id: 'target-1',
    satellite_seats: 1,
    buy_in_amount: 4.5,
    buy_in_fee: 0.5,
    guaranteed_prize: 0,
    prize_pool: 0,
    start_time: START,
    started_at: null,
    status: 'REGISTERING',
    current_players: 0,
    max_players: null,
    min_players: 9,
    starting_chips: 5000,
    ...over,
  }) as LobbyTournamentRow;

function draw(row: LobbyTournamentRow) {
  return render(
    <MemoryRouter>
      <LobbyTable
        entries={[tournamentEntry(row, 'mtt')]}
        category="SATELLITE"
        selectedId={null}
        onSelect={vi.fn()}
        onActivate={vi.fn()}
        ctx={{
          waitlistedIds: new Set(),
          seatedIds: new Set(),
          registeredIds: new Set(),
          favoriteIds: new Set(),
          inviteCode: 'ABC2345',
          onRegister: vi.fn(),
        }}
      />
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a scheduled satellite nobody entered, as the lobby shows it', () => {
  it('before its start it is an ordinary upcoming satellite with no zero guarantee', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T15:35:00Z'));
    const entry = tournamentEntry(satellite(), 'mtt');
    expect(entry.guaranteeLabel).toBeNull();
    expect(mttPhaseText(entry, Date.now())).toMatch(/^Starts In /);
    const view = draw(satellite());
    const text = view.container.textContent ?? '';
    expect(text).not.toMatch(/\b0 GTD\b/);
    expect(view.queryByRole('button', { name: /^register\b(?!ed)/i })).not.toBeNull();
    expect(text).not.toContain('Cancelled');
  });

  it('between its start and the cancel it reads Start Pending, never Running', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T15:45:40Z'));
    const row = satellite();
    expect(tournamentStatus(row).key).toBe('starting_soon');
    expect(mttPhaseText(tournamentEntry(row, 'mtt'), Date.now())).toBe('Start Pending');
    expect(isCurrentMttScheduleEvent(row)).toBe(true);
  });

  it('once cancelled it is not a current schedule event, and a row drawn anyway says Cancelled', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T15:47:00Z'));
    const row = satellite({ status: 'CANCELLED', ended_at: '2026-12-07T15:46:03Z' });
    expect(tournamentStatus(row)).toEqual({ key: 'closed', label: 'Cancelled' });
    expect(isCurrentMttScheduleEvent(row)).toBe(false);
    const view = draw(row);
    const text = view.container.textContent ?? '';
    expect(text).toContain('Cancelled');
    expect(text).not.toMatch(/\b0 GTD\b/);
    // LobbyTable's action cell would still offer Register on a 'closed' row; that
    // is unreachable for a cancelled event because the board's only caller
    // (ClubHomePage) never hands it one (next test). Pinned so it stays so.
    const callers = [
      'src/pages/ClubHomePage.tsx',
      'src/pages/XMTTPage.tsx',
      'src/pages/TournamentPage.tsx',
    ].filter((f) => read(f).includes('<LobbyTable'));
    expect(callers).toEqual(['src/pages/ClubHomePage.tsx']);
  });

  it('every default lobby read asks only for live statuses, so a cancelled event never reaches it', () => {
    const club = read('src/pages/ClubHomePage.tsx');
    const live = club.match(/const LOBBY_TOURNAMENT_STATUSES = \[([^\]]*)\]/)?.[1] ?? '';
    expect(live).toContain("'REGISTERING'");
    expect(live).not.toContain('CANCEL');
    expect(club).toContain(".in('status', LOBBY_TOURNAMENT_STATUSES)");
    // The club lobby drops a row the moment its realtime UPDATE leaves those statuses.
    expect(club).toContain(
      'if (!LOBBY_TOURNAMENT_STATUSES.includes(String(row.status))) return false;'
    );
    expect(club).toContain('setTournaments((prev) => prev.filter((t) => t.id !== updated.id));');

    // TournamentService (club tournament page and Quick Join).
    expect(read('src/services/TournamentService.ts')).toContain(
      ".in('status', ['REGISTERING', 'RUNNING', 'BAGGED'])"
    );

    // /tournaments: the default tab is Upcoming, whose reads are live-only and
    // re-run every 20 seconds; only the All tab appends recent finished events.
    const page = read('src/pages/tournament/TournamentLobbyPage.tsx');
    expect(page).toMatch(/'TournamentLobbyPage:status',\s*'upcoming'/);
    expect(
      page.split(".in('status', ['ANNOUNCED', 'REGISTERING', 'RUNNING', 'BAGGED'])").length
    ).toBe(3);
    expect(page).toContain(
      "const completed = statusFilter === 'upcoming' ? [] : completedRes.data || [];"
    );
    expect(page).toContain('const LOBBY_REFRESH_MS = 20_000;');

    // A target event's Satellites tab.
    expect(read('src/components/tournament/details/useSatellites.ts')).toContain(
      "const LIVE_STATUSES = ['ANNOUNCED', 'REGISTERING', 'LATE_REG', 'RUNNING', 'BAGGED'] as const;"
    );
  });
});
