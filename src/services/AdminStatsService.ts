/**
 * ADMIN STATS SERVICE — Engine/tournament dashboard telemetry
 *
 * Replaces the client-side `cashGameOrchestrator` and `tournamentOrchestrator`
 * singletons (Phase U2 Stage B, 2026-04-23). Those singletons were the last
 * client-authoritative engine code referenced outside `src/engine/`. The
 * Hetzner game server is now the single source of game truth — the admin
 * dashboard reads durable state from Supabase instead.
 *
 * start()/stop() are intentionally no-ops on the client: engine lifecycle is
 * managed by the Hetzner `club-arena-engine` container (SSH/systemd). The
 * existing `POST /admin/pause` + `POST /admin/resume` endpoints on
 * engine.smarter.poker are the right mutation surface and should be called
 * from a separate admin action if/when that flow is needed from the UI.
 */

import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';

export interface CashEngineStats {
  running: boolean;
  available: boolean;
  activeTables: number;
  totalHandsDealt: number;
  error: string | null;
}

export interface TournamentEngineStats {
  running: boolean;
  available: boolean;
  activeTournaments: number;
  totalPlayers: number;
  error: string | null;
}

export const ACTIVE_TOURNAMENT_STATUSES = ['REGISTERING', 'RUNNING', 'BAGGED'] as const;

// Cached latest values so synchronous reads return the most recent verified
// snapshot. An unverified or failed read marks `available: false` rather than
// masquerading as an online engine with zero tables or zero tournaments.
const cache = {
  cash: {
    running: false,
    available: false,
    activeTables: 0,
    totalHandsDealt: 0,
    error: null,
  } as CashEngineStats,
  tournament: {
    running: false,
    available: false,
    activeTournaments: 0,
    totalPlayers: 0,
    error: null,
  } as TournamentEngineStats,
};

/** Refresh cash stats from Supabase. Returns the new snapshot. */
export async function refreshCashStats(): Promise<CashEngineStats> {
  try {
    const [tablesRes, handsRes] = await Promise.all([
      supabase.from('tables').select('id', { count: 'exact', head: true }).eq('status', 'active'),
      supabase.from('hand_history_for_viewer').select('id', { count: 'exact', head: true }),
    ]);
    if (tablesRes.error || handsRes.error) {
      const failure = tablesRes.error ?? handsRes.error;
      reportError(failure, 'AdminStatsService.refreshCashStats');
      cache.cash = {
        ...cache.cash,
        running: false,
        available: false,
        error: 'Cash Telemetry Could Not Be Read',
      };
      return getCashStats();
    }
    if (typeof tablesRes.count !== 'number' || typeof handsRes.count !== 'number') {
      const failure = new Error('Cash stats head query returned no count');
      reportError(failure, 'AdminStatsService.refreshCashStats');
      cache.cash = {
        ...cache.cash,
        running: false,
        available: false,
        error: 'Cash Telemetry Count Was Incomplete',
      };
      return getCashStats();
    }
    cache.cash = {
      running: true,
      available: true,
      activeTables: tablesRes.count,
      totalHandsDealt: handsRes.count,
      error: null,
    };
  } catch (err) {
    reportError(err, 'AdminStatsService.refreshCashStats');
    cache.cash = {
      ...cache.cash,
      running: false,
      available: false,
      error: 'Cash Telemetry Could Not Be Read',
    };
  }
  return getCashStats();
}

/** Refresh tournament stats from Supabase. Returns the new snapshot. */
export async function refreshTournamentStats(): Promise<TournamentEngineStats> {
  try {
    const [tournamentsRes, playersRes] = await Promise.all([
      supabase
        .from('tournaments')
        .select('id', { count: 'exact', head: true })
        .in('status', [...ACTIVE_TOURNAMENT_STATUSES]),
      supabase.from('tournament_players').select('id', { count: 'exact', head: true }),
    ]);
    if (tournamentsRes.error || playersRes.error) {
      const failure = tournamentsRes.error ?? playersRes.error;
      reportError(failure, 'AdminStatsService.refreshTournamentStats');
      cache.tournament = {
        ...cache.tournament,
        running: false,
        available: false,
        error: 'Tournament Telemetry Could Not Be Read',
      };
      return getTournamentStats();
    }
    if (typeof tournamentsRes.count !== 'number' || typeof playersRes.count !== 'number') {
      const failure = new Error('Tournament stats head query returned no count');
      reportError(failure, 'AdminStatsService.refreshTournamentStats');
      cache.tournament = {
        ...cache.tournament,
        running: false,
        available: false,
        error: 'Tournament Telemetry Count Was Incomplete',
      };
      return getTournamentStats();
    }
    cache.tournament = {
      running: true,
      available: true,
      activeTournaments: tournamentsRes.count,
      totalPlayers: playersRes.count,
      error: null,
    };
  } catch (err) {
    reportError(err, 'AdminStatsService.refreshTournamentStats');
    cache.tournament = {
      ...cache.tournament,
      running: false,
      available: false,
      error: 'Tournament Telemetry Could Not Be Read',
    };
  }
  return getTournamentStats();
}

/** Synchronous read of the most recent cached snapshot. */
export function getCashStats(): CashEngineStats {
  return { ...cache.cash };
}

/** Synchronous read of the most recent cached snapshot. */
export function getTournamentStats(): TournamentEngineStats {
  return { ...cache.tournament };
}

/** Reset module cache in isolated unit tests. */
export function resetAdminStatsCacheForTests(): void {
  cache.cash = {
    running: false,
    available: false,
    activeTables: 0,
    totalHandsDealt: 0,
    error: null,
  };
  cache.tournament = {
    running: false,
    available: false,
    activeTournaments: 0,
    totalPlayers: 0,
    error: null,
  };
}
