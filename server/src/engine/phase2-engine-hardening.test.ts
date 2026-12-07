import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockSupabaseFrom = vi.hoisted(() => vi.fn());
const mockSupabaseRpc = vi.hoisted(() => vi.fn());
const mockLoadSeatedPlayers = vi.hoisted(() => vi.fn());
const mockLoadSeatHoldIdentity = vi.hoisted(() => vi.fn());
const mockProcessLeavePending = vi.hoisted(() => vi.fn());
const mockReleaseTables = vi.hoisted(() => vi.fn());
const mockPendingSeatMoves = vi.hoisted(() => vi.fn());

vi.mock('../services/supabase/client.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  const mockClient = {
    from: mockSupabaseFrom,
    rpc: mockSupabaseRpc,
  };
  return {
    ...actual,
    supabase: mockClient,
    seedingSupabase: mockClient,
  };
});

vi.mock('../services/supabase.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    loadSeatedPlayers: mockLoadSeatedPlayers,
    loadSeatHoldIdentity: mockLoadSeatHoldIdentity,
    processLeavePending: mockProcessLeavePending,
  };
});

vi.mock('../services/supabase/seats.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    processLeavePending: mockProcessLeavePending,
  };
});

vi.mock('../services/supabase/seatMoves.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    pendingSeatMoves: mockPendingSeatMoves,
  };
});

vi.mock('../services/tableLease.js', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    releaseTables: mockReleaseTables,
  };
});

import { LIGHTNING_LANE_IDLE_TIMEOUT_MS } from '../services/lightningLaneSession.js';
import { LIGHTNING_FOLD_IDLE_TIMEOUT_MS } from '../services/lightningFoldSession.js';
import {
  LIGHTNING_LATENCY_WINDOW_DEFAULT_MS,
  parseLightningLatencyConfig,
} from '../lightning/LightningConfig.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { SeatArrivalDisplay } from './SeatArrivalDisplay.js';
import { GameServer } from '../GameServer.js';
import { tableStateHub } from '../transport/TableStateHub.js';
import { HorseFleetManager } from '../services/HorseFleetManager.js';
import {
  noteLoneHumanSeated,
  onLoneHumanSeated,
  onWakeCashTable,
} from '../cluster/cashSeatCommittedSignal.js';
import { EMPTY_REJOIN_CONSTRAINTS } from '../services/HorseRejoinConstraints.js';
import { availableNow } from '../services/HorseRegulars.js';

const readServerFile = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8');

describe('Phase 2 Stream 3: Club Arena engine hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    onLoneHumanSeated(null);
    onWakeCashTable(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('1. Idle pool recycling', () => {
    it('sets idleTimeoutMillis to 120_000 on both Lightning pg pools while keeping :5432 session mode', () => {
      expect(LIGHTNING_LANE_IDLE_TIMEOUT_MS).toBe(120_000);
      expect(LIGHTNING_FOLD_IDLE_TIMEOUT_MS).toBe(120_000);

      const laneSrc = readServerFile('../services/lightningLaneSession.ts');
      const foldSrc = readServerFile('../services/lightningFoldSession.ts');
      expect(laneSrc).toContain('idleTimeoutMillis: LIGHTNING_LANE_IDLE_TIMEOUT_MS');
      expect(laneSrc).not.toContain('idleTimeoutMillis: 0');
      expect(laneSrc).toContain("url.port !== '5432'");
      expect(foldSrc).toContain('idleTimeoutMillis: LIGHTNING_FOLD_IDLE_TIMEOUT_MS');
      expect(foldSrc).not.toContain('idleTimeoutMillis: 0');
      expect(foldSrc).toContain("url.port !== '5432'");
    });
  });

  describe('2. Dormant cash table zero-chatter', () => {
    it('backs off 0-seat cash tables (5s -> 10s -> 20s -> 30s) and resets on roster change or seated player', () => {
      const engine = Object.create(ServerTableEngine.prototype) as any;
      engine.waitForPlayersPollMs = 5_000;
      engine.isTournamentTable = () => false;
      engine.seatedPlayers = [];

      expect(engine.nextWaitForPlayersPollMs(false)).toBe(5_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(10_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(20_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(30_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(30_000);

      // Roster change resets immediately to 5s.
      expect(engine.nextWaitForPlayersPollMs(true)).toBe(5_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(5_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(10_000);

      // A seated player resets immediately to 5s.
      engine.seatedPlayers = [{ user_id: 'u1' }];
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(5_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(5_000);
    });

    it('preserves tournament backoff (5s -> 10s -> 20s -> 40s -> 60s)', () => {
      const engine = Object.create(ServerTableEngine.prototype) as any;
      engine.waitForPlayersPollMs = 5_000;
      engine.isTournamentTable = () => true;
      engine.seatedPlayers = [{ user_id: 'u1' }];

      expect(engine.nextWaitForPlayersPollMs(false)).toBe(5_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(10_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(20_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(40_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(60_000);
      expect(engine.nextWaitForPlayersPollMs(false)).toBe(60_000);
      expect(engine.nextWaitForPlayersPollMs(true)).toBe(5_000);
    });

    it('guards takePreparedLeavePending when 0 players are seated and no prepared sweep exists', async () => {
      const engine = Object.create(ServerTableEngine.prototype) as any;
      engine.tableId = 'table-empty';
      engine.tableInfo = { club_id: 'club-1' };
      engine.preparedLeavePending = null;
      engine.seatedPlayers = [];

      const departed = await engine.takePreparedLeavePending();
      expect(departed).toEqual([]);
      expect(mockProcessLeavePending).not.toHaveBeenCalled();
    });

    it('evicts a non-tournament, non-dealing cash engine after 180s with 0 seats & 0 subscribers and releases its DB lease', async () => {
      const server = Object.create(GameServer.prototype) as any;
      server.running = true;
      server.tableEngines = new Map();
      server.tournamentOwnedTables = new Set();
      server.idleCashTableSince = new Map();
      server.evictingIdleCashTables = new Set();
      server.directTableAdmissionOperations = new Map();
      server.releaseWeeklyPayout = vi.fn();
      server.clearDirectTableRecovery = vi.fn();
      server.directTableRestartBackoffStore = { forget: vi.fn() };

      const stop = vi.fn().mockResolvedValue(undefined);
      const engine = {
        isTournament: () => false,
        isRunning: () => true,
        seatedCount: () => 0,
        hasActiveHand: () => false,
        getEngineLeaseAuthority: () => ({
          scope: 'cash' as const,
          verified: true,
          generation: 'gen-1',
        }),
        stop,
        hasReleasedProcessOwnership: () => true,
      };
      server.tableEngines.set('cash-1', engine);

      const subSpy = vi.spyOn(tableStateHub, 'subscriberCount').mockReturnValue(0);
      const dropSpy = vi.spyOn(tableStateHub, 'dropTable').mockImplementation(() => {});
      mockReleaseTables.mockResolvedValue({ status: 'confirmed', attempts: 1 });

      const t0 = 1_000_000;
      expect(await server.sweepIdleCashTables(t0, new Map())).toEqual([]);
      expect(stop).not.toHaveBeenCalled();

      // At 179s, still not evicted.
      expect(await server.sweepIdleCashTables(t0 + 179_000, new Map())).toEqual([]);
      expect(stop).not.toHaveBeenCalled();

      // At 180s, evicted cleanly and DB lease released.
      expect(await server.sweepIdleCashTables(t0 + 180_000, new Map())).toEqual(['cash-1']);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(mockReleaseTables).toHaveBeenCalledWith([
        { tableId: 'cash-1', leaseGeneration: 'gen-1' },
      ]);
      expect(server.tableEngines.has('cash-1')).toBe(false);
      expect(dropSpy).toHaveBeenCalledWith('cash-1');
      expect(subSpy).toHaveBeenCalledWith('cash-1');
    });

    it('never evicts when a player, WS viewer, active hand, or tournament table is present', async () => {
      const server = Object.create(GameServer.prototype) as any;
      server.running = true;
      server.tableEngines = new Map();
      server.tournamentOwnedTables = new Set(['tourn-owned']);
      server.idleCashTableSince = new Map();
      server.evictingIdleCashTables = new Set();
      server.directTableAdmissionOperations = new Map();
      server.releaseWeeklyPayout = vi.fn();
      server.clearDirectTableRecovery = vi.fn();
      server.directTableRestartBackoffStore = { forget: vi.fn() };

      const mkEngine = (overrides: Partial<Record<string, any>> = {}) => ({
        isTournament: () => false,
        isRunning: () => true,
        seatedCount: () => 0,
        hasActiveHand: () => false,
        getEngineLeaseAuthority: () => ({ scope: 'cash', verified: true, generation: 'g' }),
        stop: vi.fn().mockResolvedValue(undefined),
        hasReleasedProcessOwnership: () => true,
        ...overrides,
      });

      const withSeated = mkEngine({ seatedCount: () => 1 });
      const withViewer = mkEngine();
      const withHand = mkEngine({ hasActiveHand: () => true });
      const tournamentOwned = mkEngine();
      const tournamentFlag = mkEngine({ isTournament: () => true });

      server.tableEngines.set('cash-seated', withSeated);
      server.tableEngines.set('cash-viewer', withViewer);
      server.tableEngines.set('cash-hand', withHand);
      server.tableEngines.set('tourn-owned', tournamentOwned);
      server.tableEngines.set('tourn-flag', tournamentFlag);

      vi.spyOn(tableStateHub, 'subscriberCount').mockImplementation((id) =>
        id === 'cash-viewer' ? 1 : 0
      );

      const t0 = 2_000_000;
      expect(await server.sweepIdleCashTables(t0, new Map())).toEqual([]);
      expect(await server.sweepIdleCashTables(t0 + 600_000, new Map())).toEqual([]);

      expect(withSeated.stop).not.toHaveBeenCalled();
      expect(withViewer.stop).not.toHaveBeenCalled();
      expect(withHand.stop).not.toHaveBeenCalled();
      expect(tournamentOwned.stop).not.toHaveBeenCalled();
      expect(tournamentFlag.stop).not.toHaveBeenCalled();
      expect(mockReleaseTables).not.toHaveBeenCalled();
    });
  });

  describe('3. Non-financial telemetry delta-gating & latency window default', () => {
    it('raises default latency_window_ms to 300_000 (5 min)', () => {
      expect(LIGHTNING_LATENCY_WINDOW_DEFAULT_MS).toBe(300_000);
      expect(parseLightningLatencyConfig({}).windowMs).toBe(300_000);
    });

    it('delta-gates HorseFleetManager p_rows, keeps p_beat intact, and full-syncs every 10m or after error', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));

      const fleet = new HorseFleetManager();
      mockSupabaseRpc.mockResolvedValue({ error: null });

      const makeRow = (horse_id: string, stack: number) => ({
        horse_id,
        state: 'seated' as const,
        club_id: 'club-1',
        table_id: 'table-1',
        seat_index: 1,
        stack,
        lane: 'cash',
        stake_band: '1/2',
        bankroll: 500,
      });

      const makeBeat = (rows: ReturnType<typeof makeRow>[]) => ({
        reason: null,
        degraded: false,
        policyVersion: 'v1',
        horsesTotal: rows.length,
        horsesSeated: rows.length,
        tablesSeen: 1,
        tablesSeeded: 1,
        seatsFilled: 0,
        withheldTables: 0,
        disabledGameTables: 0,
        disabledGamesReadFailed: false,
        staleTablesSkipped: 0,
        staleDoorReadFailed: false,
        bookingsReadFailed: false,
        bookedOut: 0,
        horsesSeatedCash: rows.length,
        gates: {},
        openingFeeders: [],
        varietyOwedGames: [],
        varietyOwedSince: {},
        varietyDrainTable: null,
        varietyDrainTables: [],
        cashRoom: null,
        varietyDrainWhy: null,
        varietyCannotStart: [],
        rows,
      });

      const r1 = makeRow('h1', 100);
      const r2 = makeRow('h2', 200);

      // Cycle 1: initial full sync sends both rows + p_beat.
      await (fleet as any).publishFleetState(makeBeat([r1, r2]), 42);
      expect(mockSupabaseRpc).toHaveBeenCalledTimes(1);
      expect(mockSupabaseRpc.mock.calls[0][0]).toBe('fn_ca_fleet_state_upsert');
      expect(mockSupabaseRpc.mock.calls[0][1].p_rows).toEqual([r1, r2]);
      expect(mockSupabaseRpc.mock.calls[0][1].p_beat.cycle_ms).toBe(42);

      // Cycle 2 (30s later, unchanged): sends p_rows: [] and keeps p_beat intact.
      vi.advanceTimersByTime(30_000);
      await (fleet as any).publishFleetState(makeBeat([r1, r2]), 35);
      expect(mockSupabaseRpc).toHaveBeenCalledTimes(2);
      expect(mockSupabaseRpc.mock.calls[1][1].p_rows).toEqual([]);
      expect(mockSupabaseRpc.mock.calls[1][1].p_beat.cycle_ms).toBe(35);

      // Cycle 3 (30s later, only h2 changed): sends only h2.
      vi.advanceTimersByTime(30_000);
      const r2Changed = makeRow('h2', 250);
      await (fleet as any).publishFleetState(makeBeat([r1, r2Changed]), 38);
      expect(mockSupabaseRpc).toHaveBeenCalledTimes(3);
      expect(mockSupabaseRpc.mock.calls[2][1].p_rows).toEqual([r2Changed]);
      expect(mockSupabaseRpc.mock.calls[2][1].p_beat.cycle_ms).toBe(38);

      // Cycle 4 (10 min after last full sync): periodic full sync sends both rows.
      vi.advanceTimersByTime(10 * 60_000);
      await (fleet as any).publishFleetState(makeBeat([r1, r2Changed]), 40);
      expect(mockSupabaseRpc).toHaveBeenCalledTimes(4);
      expect(mockSupabaseRpc.mock.calls[3][1].p_rows).toEqual([r1, r2Changed]);

      // Cycle 5 (upsert error): next cycle forces full sync even when unchanged.
      vi.advanceTimersByTime(30_000);
      mockSupabaseRpc.mockResolvedValueOnce({ error: { message: 'boom' } });
      await (fleet as any).publishFleetState(makeBeat([r1, r2Changed]), 41);

      vi.advanceTimersByTime(30_000);
      mockSupabaseRpc.mockResolvedValueOnce({ error: null });
      await (fleet as any).publishFleetState(makeBeat([r1, r2Changed]), 43);
      expect(mockSupabaseRpc).toHaveBeenCalledTimes(6);
      expect(mockSupabaseRpc.mock.calls[5][1].p_rows).toEqual([r1, r2Changed]);
    });
  });

  describe('4. Instant-start latency for dormant cash games', () => {
    it('noteSeatArrival calls wakeWaitingForPlayers and fires noteLoneHumanSeated when a lone human sits', async () => {
      const engine = Object.create(ServerTableEngine.prototype) as any;
      engine.tableId = 'cash-lone';
      engine.running = true;
      engine.tableInfo = { max_players: 6, auto_start_players: 2 };
      engine.isTournamentTable = () => false;
      engine.minPlayersToDeal = () => 2;
      engine.seatedPlayers = [];
      engine.seatArrivals = new SeatArrivalDisplay();
      engine.publishSeatArrivals = vi.fn();
      engine.wakeWaitingForPlayers = vi.fn();

      const loneEvents: string[] = [];
      onLoneHumanSeated((id) => loneEvents.push(id));

      mockLoadSeatedPlayers.mockResolvedValue([
        {
          user_id: 'human-1',
          occupancy_id: 'occ-1',
          seat_number: 2,
          stack: 200,
          username: 'Hero',
          avatar_url: null,
          equipped_frame: null,
          equipped_aura: null,
          is_horse: false,
        },
      ]);

      const res = await engine.noteSeatArrival('human-1', { state: 'seated' });
      expect(res).toEqual({ ok: true });
      expect(engine.wakeWaitingForPlayers).toHaveBeenCalledTimes(1);
      expect(loneEvents).toEqual(['cash-lone']);

      // ServerTableEngine stays blind to horse identity (Law 10.5): any lone seated arrival
      // notifies the fleet, and HorseFleetManager decides rescue eligibility via humanNeedsRescue.
      loneEvents.length = 0;
      mockLoadSeatedPlayers.mockResolvedValue([
        {
          user_id: 'player-2',
          occupancy_id: 'occ-2',
          seat_number: 3,
          stack: 200,
          username: 'PlayerTwo',
          avatar_url: null,
          equipped_frame: null,
          equipped_aura: null,
          is_horse: true,
        },
        {
          user_id: 'human-1',
          occupancy_id: 'occ-1',
          seat_number: 2,
          stack: 200,
          username: 'Hero',
          avatar_url: null,
          equipped_frame: null,
          equipped_aura: null,
          is_horse: false,
        },
      ]);
      const resSecond = await engine.noteSeatArrival('player-2', { state: 'seated' });
      expect(resSecond).toEqual({ ok: true });
      expect(engine.wakeWaitingForPlayers).toHaveBeenCalledTimes(2);
      expect(loneEvents).toEqual([]);
    });

    it('waitForPlayersPause(3000) wakes immediately when wakeWaitingForPlayers is called', async () => {
      const dealingSrc = readServerFile('./ServerTableEngineDealing.ts');
      expect(dealingSrc).toContain('await this.waitForPlayersPause(3000);');

      const engine = Object.create(ServerTableEngine.prototype) as any;
      engine.tournamentMovePauseOwners = new Set();
      engine.waitForPlayersWake = null;
      engine.waitForPlayersPollMs = 30_000;
      vi.useFakeTimers();
      let sleepDone = false;
      engine.sleep = (ms: number) =>
        new Promise<void>((r) =>
          setTimeout(() => {
            sleepDone = true;
            r();
          }, ms)
        );

      const pause = engine.waitForPlayersPause(3_000);
      engine.wakeWaitingForPlayers();
      await pause;
      expect(sleepDone).toBe(false);
      expect(engine.waitForPlayersPollMs).toBe(5_000);
    });

    it('noteLoneHumanSeated triggers debounced targeted rescue and calls wakeCashTable right after seating', async () => {
      vi.useFakeTimers();
      // The rescue seats only a horse that is on shift (HorseWorkSchedule.onDuty),
      // and 'horse-1' is off shift from 05:00 to 15:00 UTC every day. Unpinned,
      // this test read the real clock and failed for those ten hours
      // (23:00-09:00 Chicago), which failed every engine build's qualification
      // overnight. The clock is pinned inside the horse's shift and the shift
      // is asserted, so a schedule change says so here instead of as
      // "seatHorse called 0 times".
      const insideShift = new Date('2026-12-06T18:00:00Z');
      vi.setSystemTime(insideShift);
      expect(availableNow('horse-1', insideShift.getTime())).toBe(true);

      const wokenTables: string[] = [];
      const fleet = new HorseFleetManager({
        wakeCashTable: (id) => wokenTables.push(id),
      });
      const signalWoken: string[] = [];
      onWakeCashTable((id) => signalWoken.push(id));

      (fleet as any).isRunning = true;
      (fleet as any).lifecycleGeneration = 1;
      (fleet as any).loneHumanRescueContext = {
        horseIds: ['horse-1'],
        horseIdSet: new Set(['horse-1']),
        membership: {
          memberships: new Map([['horse-1', new Set(['club-1'])]]),
          unionClubs: new Map(),
          loaded: true,
        },
        bankrolls: new Map([['horse-1:club-1', 1000]]),
        bankrollsLoaded: true,
        rejoin: EMPTY_REJOIN_CONSTRAINTS,
        disabledGameIds: new Set(),
        diamondTableIds: new Set(),
      };
      (fleet as any).sitsWithAutoTopUp = vi.fn().mockResolvedValue(false);
      (fleet as any).lightningClusterIds = vi.fn().mockResolvedValue(new Set());
      const seatHorseSpy = vi.spyOn(fleet as any, 'seatHorse').mockResolvedValue(true);
      vi.spyOn(fleet as any, 'resolveSeatClub').mockReturnValue('club-1');
      vi.spyOn(fleet as any, 'computeHorseBuyIn').mockReturnValue(200);

      mockSupabaseFrom.mockImplementation((tableName: string) => {
        if (tableName === 'tables') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: 'cash-rescue-1',
                    name: 'NLH 1/2',
                    club_id: 'club-1',
                    union_id: null,
                    cluster_id: null,
                    game_variant: 'nlh',
                    small_blind: 1,
                    big_blind: 2,
                    min_buy_in: 40,
                    max_buy_in: 200,
                    max_players: 6,
                    status: 'active',
                    is_deleted: false,
                    lifecycle: 'active',
                    tournament_id: null,
                    auto_start_players: 2,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (tableName === 'table_seats') {
          return {
            select: () => ({
              eq: () => ({
                is: async () => ({
                  data: [{ user_id: 'human-1', seat_number: 1 }],
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${tableName}`);
      });

      onLoneHumanSeated((id) => fleet.rescueLoneHumanOnArrival(id));

      // Burst of two signals coalesces into one debounced targeted rescue.
      noteLoneHumanSeated('cash-rescue-1');
      noteLoneHumanSeated('cash-rescue-1');
      expect(seatHorseSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(HorseFleetManager.LONE_HUMAN_RESCUE_DEBOUNCE_MS + 10);

      expect(seatHorseSpy).toHaveBeenCalledTimes(1);
      expect(seatHorseSpy.mock.calls[0][0]).toBe('cash-rescue-1');
      expect(seatHorseSpy.mock.calls[0][1]).toBe('horse-1');
      expect(wokenTables).toEqual(['cash-rescue-1']);
      expect(signalWoken).toEqual(['cash-rescue-1']);
    });
  });
});
