import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  isSatelliteEvent,
  type SatelliteIdentity,
} from '../../server/src/tournament/isSatelliteEvent';
import { isSatelliteTournament } from '../../src/utils/tournamentFilters';
import { tournamentPaidPlaces } from '../../src/lib/tournamentPaidPlaces';

describe('the satellite identity that owns a tournament payout', () => {
  const identities: SatelliteIdentity[] = [
    { variant: 'Satellite' },
    { tournament_type: 'satellite' },
    { satellite_target_id: 'target' },
    { satellite_target: 'target' },
    { format_contract: 'seat-first-satellite-v1' },
    { format_contract: 'mtt-v2', tournament_type: 'MTT', satellite_target: 'target' },
  ];

  it.each(identities)(
    'routes each persisted identity away from the ordinary payout ladder',
    (row) => {
      expect(isSatelliteEvent(row)).toBe(true);
      expect(isSatelliteTournament({ ...row })).toBe(true);
      expect(
        tournamentPaidPlaces({ prize_pool_finalized: true, ...row } as Parameters<
          typeof tournamentPaidPlaces
        >[0])
      ).toBeNull();
    }
  );

  it('does not treat a title or an advertised number of seats as a financial contract', () => {
    for (const row of [
      null,
      undefined,
      {},
      { variant: 'freezeout', satellite_seats: 19 },
      { format_contract: 'mtt-v2', name: 'Satellite Reunion' },
      { satellite_target: '' },
    ]) {
      expect(isSatelliteEvent(row)).toBe(false);
    }
  });

  it('can be imported by player screens without loading engine or database modules', () => {
    const source = readFileSync('server/src/tournament/isSatelliteEvent.ts', 'utf8');
    expect(source).not.toMatch(/^\s*(?:import\b|export\s+.*?\s+from\s+['"])/m);
  });

  it('keeps independent marker comparisons out of payout, recovery and display paths', () => {
    for (const path of [
      'server/src/tournament/TournamentManagerEliminations.ts',
      'server/src/tournament/tournamentRecovery.ts',
      'server/src/services/TournamentBrainContext.ts',
      'src/lib/tournamentPaidPlaces.ts',
      'src/services/satelliteBustResult.ts',
      'src/pages/TournamentPage.tsx',
      'src/pages/tournament/TournamentResultsPage.tsx',
      'src/components/lobby/GameLobbyPanel.tsx',
      'src/components/tournament/TournamentInfoPanel.tsx',
      ...[
        'DetailOverviewTab.tsx',
        'RankingTab.tsx',
        'RewardsTab.tsx',
        'useSatelliteAwards.ts',
        'useSatelliteAwardPlan.ts',
      ].map((name) => 'src/components/tournament/details/' + name),
    ]) {
      const code = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
      expect(code, path).toMatch(/\bisSatelliteEvent\(/);
      expect(code, path).not.toMatch(
        /(?:variant|tournament_type)[^\n;]{0,100}===\s*['"]satellite['"]/i
      );
    }
  });
});
