import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockFrom = vi.fn();
const mockReportError = vi.fn();

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (...args: unknown[]) => mockFrom(...args),
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

import {
  ACTIVE_TOURNAMENT_STATUSES,
  getCashStats,
  getTournamentStats,
  refreshCashStats,
  refreshTournamentStats,
  resetAdminStatsCacheForTests,
} from '../../src/services/AdminStatsService';

const ROOT = resolve(__dirname, '../..');

describe('AdminStatsService & EngineDashboard reliability hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAdminStatsCacheForTests();
  });

  it('queries active tournaments with canonical uppercase REGISTERING/RUNNING/BAGGED statuses', async () => {
    const inCalls: Array<[string, unknown[]]> = [];
    mockFrom.mockImplementation((table: string) => {
      if (table === 'tournaments') {
        return {
          select: () => ({
            in: (col: string, vals: unknown[]) => {
              inCalls.push([col, vals]);
              return Promise.resolve({ count: 7, error: null });
            },
          }),
        };
      }
      if (table === 'tournament_players') {
        return {
          select: () => Promise.resolve({ count: 142, error: null }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const stats = await refreshTournamentStats();
    expect(ACTIVE_TOURNAMENT_STATUSES).toEqual(['REGISTERING', 'RUNNING', 'BAGGED']);
    expect(inCalls).toEqual([['status', ['REGISTERING', 'RUNNING', 'BAGGED']]]);
    expect(stats).toEqual({
      running: true,
      available: true,
      activeTournaments: 7,
      totalPlayers: 142,
      error: null,
    });
  });

  it('surfaces PostgREST and missing-count errors as unavailable instead of reporting 0 on an online engine', async () => {
    // Seed a valid reading first, then simulate a failed refresh: previous counts
    // stay cached while `available` flips to false and `error` is populated.
    mockFrom.mockImplementation((table: string) => {
      if (table === 'tables') {
        return {
          select: () => ({
            eq: () => Promise.resolve({ count: 14, error: null }),
          }),
        };
      }
      return {
        select: () => Promise.resolve({ count: 9500, error: null }),
      };
    });
    const ok = await refreshCashStats();
    expect(ok).toEqual({
      running: true,
      available: true,
      activeTables: 14,
      totalHandsDealt: 9500,
      error: null,
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === 'tables') {
        return {
          select: () => ({
            eq: () => Promise.resolve({ count: null, error: { code: '42501', message: 'denied' } }),
          }),
        };
      }
      return {
        select: () => Promise.resolve({ count: 9500, error: null }),
      };
    });
    const failed = await refreshCashStats();
    expect(failed.available).toBe(false);
    expect(failed.running).toBe(false);
    expect(failed.error).toBe('Cash Telemetry Could Not Be Read');
    expect(failed.activeTables).toBe(14);
    expect(mockReportError).toHaveBeenCalledWith(
      expect.objectContaining({ code: '42501' }),
      'AdminStatsService.refreshCashStats'
    );
    expect(getCashStats().available).toBe(false);
    expect(getTournamentStats().available).toBe(false);
  });

  it('EngineDashboard removes fake start/stop controls and wires the Owner Reliability Incident Inspector', () => {
    const dashboard = readFileSync(resolve(ROOT, 'src/pages/admin/EngineDashboard.tsx'), 'utf8');
    expect(dashboard).not.toMatch(/SHUTDOWN ENGINE|IGNITE ENGINE|SHUTDOWN DIRECTOR|START DIRECTOR/);
    expect(dashboard).not.toMatch(/handleToggleOrchestrator|handleToggleTournament/);
    expect(dashboard).not.toMatch(/3-Player Min|Persona Rotation|30M CYCLE/);
    expect(dashboard).toContain("supabase.rpc('fn_admin_horse_fleet_counts')");
    expect(dashboard).toContain("supabase.rpc('fn_reliability_incident_for_owner'");
    expect(dashboard).toContain('data-testid="owner-incident-inspector"');
    expect(dashboard).toContain('visibilityState');
  });
});
