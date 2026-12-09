/**
 * A SATELLITE THAT RESTARTS INSIDE ITS SEATS DEALS NO HAND (Dan 2026-12-08).
 *
 * "There should be ZERO HANDS DEALT AFTER" the seats. A manager that recovers
 * a running satellite (engine cutover, lease adoption) resets
 * handForHandActive in resumeLifecycle, so hand-for-hand cannot be what holds
 * a field that is already at or below its seats. What holds it is the
 * satellite qualifier boundary: startManagedTableEngine arms it synchronously
 * for every cohort satellite table before that dealer can deal, and only the
 * qualifier authority lifts it. A qualifying field (live field at or under
 * the tickets) is never lifted: the boundary holds through a refused
 * settlement, and through the settlement and its cleanup.
 *
 * Real TournamentManager methods; only the database and dealers are modelled.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => ({ read: vi.fn(), settle: vi.fn(), report: vi.fn() }));
vi.mock('./satelliteQualifierRpc.js', () => ({
  readSatelliteQualifierState: rpc.read,
  requestSatelliteQualifierReceipt: rpc.settle,
}));
vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => false }));
vi.mock('../services/errorReporter.js', () => ({
  reportError: rpc.report,
  reportWarning: vi.fn(),
  describeError: (value: unknown) => String(value),
}));
vi.mock('../services/financialAlerts.js', async (original) => ({
  ...(await original<any>()),
  raiseFinancialAlert: vi.fn(async () => undefined),
}));

import { TournamentManager } from './TournamentManager.js';
import { supabase } from '../services/supabase.js';
import { SatelliteSettlementRefusedError } from './satelliteSettlementRpc.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EVENT = id(1);
const TABLES = [id(3), id(4)];
// 414b178c at restart: 19 players left for 19 seats.
const QUALIFYING = {
  state: 'qualifying',
  fullTicketCount: 19,
  qualifierIds: Array.from({ length: 19 }, (_, i) => id(100 + i)),
};

function dealer() {
  return {
    isRunning: () => true,
    parkForTerminalCloseout: vi.fn(async () => true),
    isPreparedOriginalHeldAtTerminalCloseout: vi.fn(() => false),
    releaseTerminalCloseoutPause: vi.fn(),
    resumeDealing: vi.fn(),
    start: vi.fn(async () => undefined),
    // The early authoritative-ready edge; the test ends before it.
    ready: new Promise<boolean>(() => undefined),
    getStartupTournamentPolicyRefusal: () => null,
  };
}

function restartedManager() {
  const m: any = new TournamentManager(EVENT, {} as any, id(9), performance.now() + 60000);
  m.running = true;
  m.isRunning = () => true;
  m.eliminationMutationAllowed = () => true;
  m.requestUrgentEliminationSweepAfter = vi.fn();
  m.declareConsolidationOutstanding = vi.fn();
  m.advanceHandForHandBarrier = vi.fn();
  m.holdManagedTableUntilBookedStart = vi.fn();
  m.tournamentCache = {
    id: EVENT,
    format_contract: 'mtt-v2',
    variant: 'satellite',
    tournament_type: 'MTT',
    satellite_target_id: id(7),
    prize_pool_finalized: true,
  };
  m.prizePoolFinalized = true;
  // resumeLifecycle: "Reset hand-for-hand state on resume".
  m.handForHandActive = false;
  m.handForHandAnnounced = false;
  const dealers = TABLES.map(() => dealer());
  TABLES.forEach((tableId, i) => m.tableEngines.set(tableId, dealers[i]));
  m.gameServer.getTableEngine = (tableId: string) => m.tableEngines.get(tableId);
  const query: any = {
    select: () => query,
    eq: () => query,
    in: () => query,
    order: () => query,
    limit: () => query,
    gt: () => query,
    then: (resolve: any, reject: any) =>
      Promise.resolve({ data: TABLES.map((tableId) => ({ id: tableId })), error: null }).then(
        resolve,
        reject
      ),
  };
  vi.spyOn(supabase, 'from').mockReturnValue(query);
  rpc.read.mockResolvedValue(QUALIFYING);
  return { m, dealers };
}

afterEach(() => {
  vi.restoreAllMocks();
  rpc.read.mockReset();
  rpc.settle.mockReset();
  rpc.report.mockReset();
});

describe('a satellite manager restarted inside its seats', () => {
  it('fences every dealer at start, before any hand, although hand-for-hand was reset', () => {
    const { m, dealers } = restartedManager();
    for (const engine of dealers) m.startManagedTableEngine(engine, 'test.resume_table_error');
    expect(m.handForHandActive).toBe(false);
    expect(m.satelliteQualifierBoundaryPending).toBe(true);
    for (const engine of dealers) {
      expect(engine.parkForTerminalCloseout).toHaveBeenCalledWith(0);
      expect(engine.releaseTerminalCloseoutPause).not.toHaveBeenCalled();
      expect(engine.resumeDealing).not.toHaveBeenCalled();
    }
  });

  it('keeps the field fenced through a refused settlement, then settles without reopening the deal', async () => {
    const { m, dealers } = restartedManager();
    for (const engine of dealers) m.startManagedTableEngine(engine, 'test.resume_table_error');
    rpc.settle.mockRejectedValueOnce(
      new SatelliteSettlementRefusedError('target registration still activating')
    );
    expect(await m.checkSatelliteQualifierCompletion()).toBe('pending');
    expect(m.satelliteQualifierBoundaryPending).toBe(true);
    for (const engine of dealers)
      expect(engine.releaseTerminalCloseoutPause).not.toHaveBeenCalled();

    const receipt = { tournamentId: EVENT, qualifierIds: QUALIFYING.qualifierIds };
    rpc.settle.mockResolvedValueOnce(receipt);
    m.cleanupCommittedSatelliteQualifiers = vi.fn(async () => true);
    expect(await m.checkSatelliteQualifierCompletion()).toBe('complete');
    expect(m.cleanupCommittedSatelliteQualifiers).toHaveBeenCalledWith(receipt);
    for (const engine of dealers) {
      expect(engine.releaseTerminalCloseoutPause).not.toHaveBeenCalled();
      expect(engine.resumeDealing).not.toHaveBeenCalled();
    }
  });
});
