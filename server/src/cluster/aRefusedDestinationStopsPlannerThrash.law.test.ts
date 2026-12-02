/**
 * LAW: a cash cluster destination that refuses entry (`destination_refused` /
 * `OPERATOR_FLOOR_PARKED`) stops `ClusterController` from thrashing doomed
 * `must_move` plans every 2.5 seconds (2026-12-01, Backup certification
 * blocker on 47019cb9eb: runs 46757274137 and 46772538476).
 *
 * While a destination table is in bounded `destination_refused` cooldown or
 * operator-floor parked:
 *   1. `ClusterController.wake(gameId)` skips `fn_cash_cluster_tick_uncapped`
 *      instead of planning another doomed move after every feeder hand;
 *   2. `ClusterController.tick()` excludes the refused destination from
 *      `p_eligible` and suppresses `noteMovesPlanned` so running feeders' 2 s
 *      rests are not aborted by doomed plans;
 *   3. Unrelated games continue waking, ticking, and signalling normally;
 *   4. Once `DESTINATION_REFUSED_COOLDOWN_MS` elapses or a move lands at the
 *      destination, normal feeding resumes automatically.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ClusterController,
  CLUSTER_WAKE_DEBOUNCE_MS,
  type ClusterControllerDeps,
} from './ClusterController.js';
import {
  clearSeatMoveDestinationRefusal,
  DESTINATION_REFUSED_COOLDOWN_MS,
  isClusterGameDestinationRefused,
  noteSeatMoveDestinationRefused,
  resetDestinationRefusalCooldownForTest,
  setOperatorFloorParkedDestination,
} from './destinationRefusalCooldown.js';
import {
  movesPlannedGeneration,
  resetSeatBoundarySignalsForTest,
  tableMovesPlannedGeneration,
} from './seatBoundarySignals.js';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

type Rpc = ClusterControllerDeps['rpc'];

const parkedGame = 'game-parked';
const healthyGame = 'game-healthy';
const parkedMain1 = 'dbbc148e-0000-4000-8000-000000000001';
const healthyMain1 = 'aaaaaaaa-0000-4000-8000-000000000002';
const parkedFeeder = 'c22be3dd-0000-4000-8000-000000000003';
const healthyFeeder = 'bbbbbbbb-0000-4000-8000-000000000004';

const passResult = () => ({
  ok: true,
  games: 2,
  ticked: 2,
  errors: 0,
  rested: 0,
  rested_games: [],
  results: [
    {
      game_id: parkedGame,
      main1_table_id: parkedMain1,
      enabled: true,
      result: {
        ok: true,
        seated_total: 4,
        actions: [{ moves_planned: 1, source_table_ids: [parkedFeeder] }],
      },
    },
    {
      game_id: healthyGame,
      main1_table_id: healthyMain1,
      enabled: true,
      result: {
        ok: true,
        seated_total: 4,
        actions: [{ moves_planned: 1, source_table_ids: [healthyFeeder] }],
      },
    },
  ],
});

function buildController(over: Partial<ClusterControllerDeps> = {}) {
  const calls: Array<{ fn: string; args?: Record<string, unknown> }> = [];
  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    calls.push({ fn, args });
    if (fn === 'fn_cash_clusters_tick_all_uncapped') {
      return { data: passResult(), error: null };
    }
    return {
      data: {
        ok: true,
        seated_total: 4,
        actions: [{ moves_planned: 1, source_table_ids: [parkedFeeder] }],
      },
      error: null,
    };
  }) as unknown as Rpc;

  const controller = new ClusterController({
    eligibleHorseCount: () => 2,
    eligibleCounts: () =>
      new Map([
        [parkedMain1, 3],
        [healthyMain1, 2],
      ]),
    ensureEngine: vi.fn(async () => true),
    hasEngine: () => true,
    seatedCount: async () => 0,
    frozen: () => false,
    rpc,
    ...over,
  });

  return { controller, calls };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T20:00:00Z'));
  resetDestinationRefusalCooldownForTest();
  resetSeatBoundarySignalsForTest();
});

afterEach(() => {
  resetDestinationRefusalCooldownForTest();
  resetSeatBoundarySignalsForTest();
  vi.useRealTimers();
});

describe('ClusterController stops thrashing when a destination is refused or operator-parked', () => {
  it('skips wake ticks for a game whose Main 1 hit destination_refused, then resumes after cooldown expires', async () => {
    const { controller, calls } = buildController();
    await controller.tick();
    calls.length = 0;

    noteSeatMoveDestinationRefused(parkedMain1, parkedGame, 'destination_refused');

    controller.start();
    try {
      // Simulate repeated feeder hand_complete / vacancy wakes every 2.5 s.
      for (let i = 0; i < 4; i++) {
        controller.wake(parkedGame, { now: i % 2 === 1 });
        await vi.advanceTimersByTimeAsync(CLUSTER_WAKE_DEBOUNCE_MS);
      }
      expect(calls.filter((c) => c.fn === 'fn_cash_cluster_tick_uncapped')).toHaveLength(0);

      // Healthy games still wake normally.
      controller.wake(healthyGame);
      await vi.advanceTimersByTimeAsync(CLUSTER_WAKE_DEBOUNCE_MS);
      expect(calls.filter((c) => c.fn === 'fn_cash_cluster_tick_uncapped')).toEqual([
        {
          fn: 'fn_cash_cluster_tick_uncapped',
          args: { p_game_id: healthyGame, p_eligible_horses: 2 },
        },
      ]);

      // Once the bounded cooldown elapses, the game resumes waking normally.
      await vi.advanceTimersByTimeAsync(DESTINATION_REFUSED_COOLDOWN_MS);
      calls.length = 0;
      controller.wake(parkedGame);
      await vi.advanceTimersByTimeAsync(CLUSTER_WAKE_DEBOUNCE_MS);
      expect(calls.filter((c) => c.fn === 'fn_cash_cluster_tick_uncapped')).toEqual([
        {
          fn: 'fn_cash_cluster_tick_uncapped',
          args: { p_game_id: parkedGame, p_eligible_horses: 2 },
        },
      ]);
    } finally {
      await controller.stop();
    }
  });

  it('skips wake ticks even before the first 5 s pass populates rowByGame when gameId was recorded with the refusal', async () => {
    const { controller, calls } = buildController();
    noteSeatMoveDestinationRefused(parkedMain1, parkedGame, 'destination_refused');

    controller.start();
    try {
      controller.wake(parkedGame, { now: true });
      await vi.advanceTimersByTimeAsync(CLUSTER_WAKE_DEBOUNCE_MS);
      expect(calls.filter((c) => c.fn === 'fn_cash_cluster_tick_uncapped')).toHaveLength(0);

      // Landing a move clears the cooldown immediately without waiting for TTL.
      clearSeatMoveDestinationRefusal(parkedMain1);
      controller.wake(parkedGame, { now: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.filter((c) => c.fn === 'fn_cash_cluster_tick_uncapped')).toHaveLength(1);
    } finally {
      await controller.stop();
    }
  });

  it('excludes refused or operator-parked destinations from p_eligible and suppresses noteMovesPlanned during the 5 s pass', async () => {
    const { controller, calls } = buildController();
    setOperatorFloorParkedDestination(parkedMain1, true, parkedGame);

    await controller.tick();

    expect(calls[0]).toEqual({
      fn: 'fn_cash_clusters_tick_all_uncapped',
      args: { p_eligible: { [healthyMain1]: 2 } },
    });
    expect(movesPlannedGeneration(parkedGame)).toBe(0);
    expect(tableMovesPlannedGeneration(parkedFeeder)).toBe(0);
    // Healthy game still receives its committed plan signal.
    expect(movesPlannedGeneration(healthyGame)).toBe(1);
    expect(tableMovesPlannedGeneration(healthyFeeder)).toBe(1);
  });

  it('does NOT arm cooldown on a normal destination_full race', async () => {
    const { controller, calls } = buildController();
    await controller.tick();
    calls.length = 0;

    noteSeatMoveDestinationRefused(parkedMain1, parkedGame, 'destination_full');

    controller.start();
    try {
      controller.wake(parkedGame, { now: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.filter((c) => c.fn === 'fn_cash_cluster_tick_uncapped')).toHaveLength(1);
    } finally {
      await controller.stop();
    }
  });

  it('skips a parked Main 2 when targeting Main 2 even while Main 1 is healthy', async () => {
    const multiGame = 'game-multi-main-2-parked';
    const main1 = 'dddddddd-0000-4000-8000-000000000001';
    const main2 = 'dddddddd-0000-4000-8000-000000000002';
    const feeder = 'dddddddd-0000-4000-8000-000000000003';
    const calls: Array<{ fn: string; args?: Record<string, unknown> }> = [];
    const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === 'fn_cash_clusters_tick_all_uncapped') {
        return {
          data: {
            ok: true,
            games: 1,
            ticked: 1,
            errors: 0,
            rested: 0,
            rested_games: [],
            results: [
              {
                game_id: multiGame,
                main1_table_id: main1,
                enabled: true,
                result: {
                  ok: true,
                  seated_total: 10,
                  tables: 3,
                  actions: [{ moves_planned: 1, source_table_ids: [feeder] }],
                },
              },
            ],
          },
          error: null,
        };
      }
      return {
        data: {
          ok: true,
          seated_total: 10,
          tables: 3,
          actions: [{ moves_planned: 1, source_table_ids: [feeder] }],
        },
        error: null,
      };
    }) as unknown as Rpc;

    const { controller } = buildController({
      rpc,
      eligibleCounts: () =>
        new Map([
          [main1, 2],
          [main2, 2],
        ]),
    });

    await controller.tick();
    calls.length = 0;

    setOperatorFloorParkedDestination(main2, true, multiGame);
    expect(isClusterGameDestinationRefused(multiGame, main1, { targetTableId: main2 })).toBe(true);
    expect(isClusterGameDestinationRefused(multiGame, main1, { targetTableId: main1 })).toBe(false);

    controller.start();
    try {
      // Targeting the parked Main 2 is skipped.
      controller.wake(multiGame, { now: true, targetTableId: main2 });
      await vi.advanceTimersByTimeAsync(CLUSTER_WAKE_DEBOUNCE_MS);
      expect(calls.filter((c) => c.fn === 'fn_cash_cluster_tick_uncapped')).toHaveLength(0);

      // Healthy Main 1 still wakes normally.
      controller.wake(multiGame, { now: true, targetTableId: main1 });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.filter((c) => c.fn === 'fn_cash_cluster_tick_uncapped')).toHaveLength(1);
    } finally {
      await controller.stop();
    }
  });

  it('does NOT suppress wakes for healthy Main 2 tables or vacancies when Main 1 is parked in a multi-main game', async () => {
    const multiGame = 'game-multi-main-1-parked';
    const main1 = 'eeeeeeee-0000-4000-8000-000000000001';
    const main2 = 'eeeeeeee-0000-4000-8000-000000000002';
    const feeder = 'eeeeeeee-0000-4000-8000-000000000003';
    const calls: Array<{ fn: string; args?: Record<string, unknown> }> = [];
    const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === 'fn_cash_clusters_tick_all_uncapped') {
        return {
          data: {
            ok: true,
            games: 1,
            ticked: 1,
            errors: 0,
            rested: 0,
            rested_games: [],
            results: [
              {
                game_id: multiGame,
                main1_table_id: main1,
                enabled: true,
                result: {
                  ok: true,
                  seated_total: 10,
                  tables: 3,
                  actions: [{ moves_planned: 1, source_table_ids: [feeder] }],
                },
              },
            ],
          },
          error: null,
        };
      }
      return {
        data: {
          ok: true,
          seated_total: 10,
          tables: 3,
          actions: [{ moves_planned: 1, source_table_ids: [feeder] }],
        },
        error: null,
      };
    }) as unknown as Rpc;

    const { controller } = buildController({
      rpc,
      eligibleHorseCount: (tableId) => (tableId === main2 ? 3 : 2),
      eligibleCounts: () =>
        new Map([
          [main1, 2],
          [main2, 3],
        ]),
    });

    await controller.tick();
    calls.length = 0;
    resetSeatBoundarySignalsForTest();

    // Park Main 1 while Main 2 remains healthy.
    noteSeatMoveDestinationRefused(main1, multiGame, 'destination_refused');

    expect(isClusterGameDestinationRefused(multiGame, main1, { targetTableId: main2 })).toBe(false);
    expect(isClusterGameDestinationRefused(multiGame, main1, { tableCount: 3 })).toBe(false);

    controller.start();
    try {
      // Explicit wake targeting healthy Main 2 proceeds and delivers noteMovesPlanned.
      controller.wake(multiGame, { now: true, targetTableId: main2 });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.filter((c) => c.fn === 'fn_cash_cluster_tick_uncapped')).toEqual([
        {
          fn: 'fn_cash_cluster_tick_uncapped',
          args: { p_game_id: multiGame, p_eligible_horses: 3 },
        },
      ]);
      expect(tableMovesPlannedGeneration(feeder)).toBe(1);

      // Generic wake (e.g. feeder hand_complete) also proceeds while Main 2 is healthy.
      calls.length = 0;
      controller.wake(multiGame, { now: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.filter((c) => c.fn === 'fn_cash_cluster_tick_uncapped')).toHaveLength(1);

      // Once BOTH Main 1 and Main 2 are parked, wakes are suppressed.
      calls.length = 0;
      setOperatorFloorParkedDestination(main2, true, multiGame);
      expect(isClusterGameDestinationRefused(multiGame, main1, { tableCount: 3 })).toBe(true);
      controller.wake(multiGame, { now: true });
      await vi.advanceTimersByTimeAsync(CLUSTER_WAKE_DEBOUNCE_MS);
      expect(calls.filter((c) => c.fn === 'fn_cash_cluster_tick_uncapped')).toHaveLength(0);
    } finally {
      await controller.stop();
    }
  });
});
