/**
 * LAW: a terminally refused must-move does not stall the dealing loop behind
 * the 3-second unresolved-move sleep (2026-12-01, Backup certification blocker
 * on 47019cb9eb: runs 46757274137 and 46772538476, hand_gap_unintended_delay).
 *
 * When a destination table refuses entry (for example OPERATOR_FLOOR_PARKED
 * from fn_ca_operator_floor_entry_guard), fn_cash_seat_move_execute terminally
 * cancels the cash_seat_moves row and returns `{ ok: false, reason: 'destination_refused' }`.
 * The player explicitly keeps their chair. Returning `false` from
 * `announcePendingSeatMoves()` treated that terminal refusal like an unresolved
 * or frozen transfer, forcing `ServerTableEngineDealing` into `await this.sleep(3000)`
 * while the cluster planner queued another doomed move (9-15 s hand gap).
 *
 * Conversely, genuinely unresolved, held, frozen, or transiently failed moves
 * MUST keep returning `false` so the player is never dealt into another hand
 * while an active transfer is still pending.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../services/supabase/client.js', () => ({
  supabase: transport,
  maintenanceSupabase: transport,
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

import { ServerTableEngine } from './ServerTableEngine.js';
import type { PendingSeatMove } from '../services/supabase/seatMoves.js';
import {
  DESTINATION_REFUSED_COOLDOWN_MS,
  isSeatMoveDestinationRefused,
  resetDestinationRefusalCooldownForTest,
} from '../cluster/destinationRefusalCooldown.js';
import { __resetVarietyDrain, publishVarietyDrain } from '../services/HorseVarietyFirst.js';

const feeder = '11111111-1111-4111-8111-111111111111';
const parkedMain = '22222222-2222-4222-8222-222222222222';
const otherMain = '22222222-2222-4222-8222-222222222223';
const sourceStay = '33333333-3333-4333-8333-333333333333';
const secondStay = '33333333-3333-4333-8333-333333333334';
const destinationStay = '44444444-4444-4444-8444-444444444444';
const player = '55555555-5555-4555-8555-555555555555';
const secondPlayer = '55555555-5555-4555-8555-555555555556';
const moveId = '66666666-6666-4666-8666-666666666666';
const secondMoveId = '77777777-7777-4777-8777-777777777777';
const gameId = 'game-parked-dest-1';

function makeMove(over: Partial<PendingSeatMove> = {}): PendingSeatMove {
  return {
    move_id: moveId,
    player_id: player,
    source_occupancy_id: sourceStay,
    to_table_id: parkedMain,
    to_table_name: 'Main 1',
    to_role: 'main',
    to_main_index: 1,
    reason: 'must_move',
    announced_at: null,
    swap_move_id: null,
    ready_at: null,
    ...over,
  };
}

function makeReceipt(over: Record<string, unknown> = {}) {
  return {
    ok: true,
    move_id: moveId,
    player_id: player,
    from_table_id: feeder,
    to_table_id: otherMain,
    source_occupancy_id: sourceStay,
    destination_occupancy_id: destinationStay,
    source_seat_number: 1,
    to_seat_number: 2,
    stack: 100,
    idempotency_key: 'seatmove:' + moveId,
    ...over,
  };
}

function feederEngine(pending: PendingSeatMove[]) {
  const engine = Object.create(ServerTableEngine.prototype) as any;
  engine.tableId = feeder;
  engine.tableInfo = { cluster_id: gameId, role: 'feeder', main_index: null };
  engine.lifecycleCanMutate = vi.fn(() => true);
  engine.isTournamentTable = vi.fn(() => false);
  engine.seatedPlayers = [
    { user_id: player, occupancy_id: sourceStay, seat_number: 1 },
    { user_id: secondPlayer, occupancy_id: secondStay, seat_number: 2 },
  ];
  engine.announcedSeatMoves = new Set<string>();
  engine.heldForSwap = new Set<string>();
  engine.heldDepartures = new Map();
  engine.leaveHeldByClock = new Map();
  engine.depositPresenceForMove = vi.fn();
  engine.disconnectEngine = { unregisterPlayer: vi.fn() };
  engine.timeBankEngine = { removePlayer: vi.fn() };
  engine.timeBankMeta = new Map();
  engine.straddleEngine = { removePlayer: vi.fn() };
  engine.preActionEngine = { removePlayer: vi.fn() };
  engine.chipContinuity = { forget: vi.fn() };
  engine.hub = { emitEvent: vi.fn() };
  engine.broadcastCurrentState = vi.fn(async () => {});
  engine.wakeClusterGame = vi.fn();
  engine.readPendingSeatMoves = vi.fn(async () => pending);
  return engine;
}

beforeEach(() => {
  vi.resetAllMocks();
  resetDestinationRefusalCooldownForTest();
  __resetVarietyDrain();
});

afterEach(() => {
  resetDestinationRefusalCooldownForTest();
  __resetVarietyDrain();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('announcePendingSeatMoves handles terminal refusals without a 3-second deal defer', () => {
  it('returns true immediately on terminal destination_refused and does not re-announce the cancelled move', async () => {
    const move = makeMove();
    const engine = feederEngine([move]);
    transport.rpc.mockResolvedValueOnce({
      data: { ok: false, reason: 'destination_refused', detail: 'OPERATOR_FLOOR_PARKED' },
      error: null,
    });

    const readyToDeal = await engine.announcePendingSeatMoves();

    expect(readyToDeal).toBe(true);
    expect(engine.seatedPlayers.map((p: any) => p.user_id)).toEqual([player, secondPlayer]);
    expect(engine.hub.emitEvent).toHaveBeenCalledWith(
      feeder,
      expect.objectContaining({
        type: 'seat_move_cancelled',
        user_id: player,
        move_id: moveId,
        reason: 'destination_refused',
      })
    );
    expect(
      engine.hub.emitEvent.mock.calls.filter(
        ([, evt]: [string, any]) => evt.type === 'seat_move_pending'
      )
    ).toHaveLength(0);
    expect(
      transport.rpc.mock.calls.filter(([name]) => name === 'fn_cash_seat_move_announce')
    ).toHaveLength(0);
    expect(engine.announcedSeatMoves.has(moveId)).toBe(false);
  });

  it('returns true on destination_full and still announces other unrelated pending moves', async () => {
    const refusedMove = makeMove({ to_table_id: otherMain });
    const optionalMove = makeMove({
      move_id: secondMoveId,
      player_id: secondPlayer,
      source_occupancy_id: secondStay,
      to_table_id: otherMain,
      reason: 'seat_change',
    });
    const engine = feederEngine([refusedMove, optionalMove]);
    transport.rpc
      .mockResolvedValueOnce({
        data: { ok: false, reason: 'destination_full' },
        error: null,
      })
      .mockResolvedValueOnce({ data: 1, error: null });

    const readyToDeal = await engine.announcePendingSeatMoves();

    expect(readyToDeal).toBe(true);
    expect(engine.hub.emitEvent).toHaveBeenCalledWith(
      feeder,
      expect.objectContaining({ type: 'seat_move_cancelled', user_id: player, move_id: moveId })
    );
    expect(engine.hub.emitEvent).toHaveBeenCalledWith(
      feeder,
      expect.objectContaining({ type: 'seat_move_pending', user_id: secondPlayer })
    );
    expect(transport.rpc).toHaveBeenCalledWith('fn_cash_seat_move_announce', {
      p_move_ids: [secondMoveId],
    });
  });

  it('returns true when one must-move lands and another is terminally refused', async () => {
    const landedMove = makeMove({ to_table_id: otherMain });
    const refusedMove = makeMove({
      move_id: secondMoveId,
      player_id: secondPlayer,
      source_occupancy_id: secondStay,
      to_table_id: parkedMain,
    });
    const engine = feederEngine([landedMove, refusedMove]);
    transport.rpc
      .mockResolvedValueOnce({ data: makeReceipt(), error: null })
      .mockResolvedValueOnce({
        data: { ok: false, reason: 'destination_refused', detail: 'OPERATOR_FLOOR_PARKED' },
        error: null,
      });

    expect(await engine.announcePendingSeatMoves()).toBe(true);
    expect(engine.seatedPlayers.map((p: any) => p.user_id)).toEqual([secondPlayer]);
  });

  it.each(['platform_frozen', 'frozen', 'transient', 'done'])(
    'STILL returns false (keeps 3s defer) on non-terminal reason %s',
    async (reason) => {
      const engine = feederEngine([makeMove({ to_table_id: otherMain })]);
      transport.rpc.mockResolvedValueOnce({
        data: { ok: false, reason },
        error: null,
      });

      expect(await engine.announcePendingSeatMoves()).toBe(false);
      expect(engine.seatedPlayers.map((p: any) => p.user_id)).toContain(player);
    }
  );

  it('STILL returns false when one must-move is terminally refused but another is transiently unresolved', async () => {
    const refusedMove = makeMove({ to_table_id: parkedMain });
    const transientMove = makeMove({
      move_id: secondMoveId,
      player_id: secondPlayer,
      source_occupancy_id: secondStay,
      to_table_id: otherMain,
    });
    const engine = feederEngine([refusedMove, transientMove]);
    transport.rpc
      .mockResolvedValueOnce({
        data: { ok: false, reason: 'destination_refused', detail: 'OPERATOR_FLOOR_PARKED' },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { ok: false, reason: 'transient' },
        error: null,
      });

    expect(await engine.announcePendingSeatMoves()).toBe(false);
  });

  it('excludes heldDepartures from mainMoves and announcements so an unconfirmed cashout never livelocks the table behind 3s sleeps (run 46810284755)', async () => {
    // Regression for live Backup run 46810284755 (table 37dc02e9, 21s-29s breach):
    // executePendingSeatMoves filters out heldDepartures (they are cashed out by
    // the departure sweep, never moved, and already excluded from activePlayers).
    // Leaving them in mainMoves caused executePendingSeatMoves to skip them
    // without adding them to refusedMoveIds, making announcePendingSeatMoves
    // return false -> sleep(3000) repeatedly until the move row expired (10 min).
    const move = makeMove({ to_table_id: parkedMain });
    const engine = feederEngine([move]);
    engine.heldDepartures = new Map([[sourceStay, { userId: player, seatNumber: 1 }]]);

    expect(await engine.announcePendingSeatMoves()).toBe(true);
    expect(transport.rpc).not.toHaveBeenCalled();
    expect(engine.hub.emitEvent).not.toHaveBeenCalled();
  });

  it('STILL returns false when a move is held waiting_partner', async () => {
    const move = makeMove({ to_table_id: otherMain });
    const engine = feederEngine([move]);
    transport.rpc.mockResolvedValueOnce({
      data: {
        ...makeReceipt({ to_table_id: otherMain }),
        ok: false,
        reason: 'waiting_partner',
        held: true,
        partner_id: destinationStay,
      },
      error: null,
    });

    expect(await engine.announcePendingSeatMoves()).toBe(false);
    expect(engine.heldForSwap.has(player)).toBe(true);
  });

  it('arms a bounded per-destination cooldown on destination_refused, skips doomed re-attempts, and probes again after TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T20:00:00Z'));

    const move = makeMove({ to_table_id: parkedMain });
    const engine = feederEngine([move]);
    transport.rpc.mockResolvedValueOnce({
      data: { ok: false, reason: 'destination_refused', detail: 'OPERATOR_FLOOR_PARKED' },
      error: null,
    });

    // First refusal: executes once, cancels cleanly, returns true (0ms defer), arms cooldown.
    expect(await engine.announcePendingSeatMoves()).toBe(true);
    expect(transport.rpc).toHaveBeenCalledTimes(1);
    expect(isSeatMoveDestinationRefused(parkedMain)).toBe(true);

    // Next hand inside cooldown: skips fn_cash_seat_move_execute and bogus announcement, returns true.
    engine.hub.emitEvent.mockClear();
    expect(await engine.announcePendingSeatMoves()).toBe(true);
    expect(transport.rpc).toHaveBeenCalledTimes(1);
    expect(engine.hub.emitEvent).not.toHaveBeenCalled();

    // After TTL elapses, the next boundary probes once; when it lands, cooldown clears immediately.
    await vi.advanceTimersByTimeAsync(DESTINATION_REFUSED_COOLDOWN_MS);
    transport.rpc.mockResolvedValueOnce({
      data: makeReceipt({ to_table_id: parkedMain }),
      error: null,
    });
    expect(await engine.announcePendingSeatMoves()).toBe(true);
    expect(transport.rpc).toHaveBeenCalledTimes(2);
    expect(isSeatMoveDestinationRefused(parkedMain)).toBe(false);
    expect(engine.seatedPlayers.map((p: any) => p.user_id)).toEqual([secondPlayer]);
  });

  it('marks a cash table as operator-floor parked from refreshOperatorFloor without clearing an independent destination_refused TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T20:00:00Z'));

    const mainEngine = feederEngine([]);
    mainEngine.tableId = parkedMain;
    mainEngine.tableInfo = { cluster_id: gameId, role: 'main', main_index: 1 };
    mainEngine.isNextHandPaused = () => false;

    transport.rpc.mockResolvedValueOnce({
      data: { hold: { mode: 'park', reason: 'Operator park' }, close: null },
      error: null,
    });
    await mainEngine.refreshOperatorFloor();
    expect(isSeatMoveDestinationRefused(parkedMain)).toBe(true);

    // Lifting the hold clears the operator-floor park signal immediately.
    transport.rpc.mockResolvedValueOnce({
      data: { hold: null, close: null },
      error: null,
    });
    await mainEngine.refreshOperatorFloor();
    expect(isSeatMoveDestinationRefused(parkedMain)).toBe(false);

    // If a move hits destination_refused (e.g. ca_operator_table_closes.status='closed'),
    // a clean refreshOperatorFloor() read does NOT prematurely clear the TTL cooldown.
    const feederTbl = feederEngine([makeMove({ to_table_id: parkedMain })]);
    transport.rpc.mockResolvedValueOnce({
      data: { ok: false, reason: 'destination_refused', detail: 'OPERATOR_FLOOR_PARKED' },
      error: null,
    });
    expect(await feederTbl.announcePendingSeatMoves()).toBe(true);
    expect(isSeatMoveDestinationRefused(parkedMain)).toBe(true);

    transport.rpc.mockResolvedValueOnce({
      data: { hold: null, close: null },
      error: null,
    });
    await mainEngine.refreshOperatorFloor();
    expect(isSeatMoveDestinationRefused(parkedMain)).toBe(true);
  });

  it('does not defer the deal when a multi-move batch has a heldDeparture alongside a destination_refused move', async () => {
    const move1 = makeMove({
      move_id: moveId,
      player_id: player,
      source_occupancy_id: sourceStay,
      to_table_id: parkedMain,
    });
    const move2 = makeMove({
      move_id: secondMoveId,
      player_id: secondPlayer,
      source_occupancy_id: secondStay,
      to_table_id: parkedMain,
    });
    const engine = feederEngine([move1, move2]);
    engine.heldDepartures = new Map([[secondStay, { userId: secondPlayer, seatNumber: 2 }]]);
    transport.rpc.mockResolvedValueOnce({
      data: { ok: false, reason: 'destination_refused', detail: 'OPERATOR_FLOOR_PARKED' },
      error: null,
    });

    const readyToDeal = await engine.announcePendingSeatMoves();

    expect(readyToDeal).toBe(true);
    expect(transport.rpc).toHaveBeenCalledTimes(1);
    expect(isSeatMoveDestinationRefused(parkedMain)).toBe(true);
  });

  it('returns true immediately without 3s sleep or announcement when a must_move is drain-held by feederStartWaitsForVariety', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T20:00:00Z'));

    publishVarietyDrain(otherMain, Date.now(), new Set([player]));
    const move = makeMove({ to_table_id: otherMain, reason: 'must_move' });
    const engine = feederEngine([move]);

    const readyToDeal = await engine.announcePendingSeatMoves();

    expect(readyToDeal).toBe(true);
    expect(transport.rpc).not.toHaveBeenCalled();
    expect(engine.hub.emitEvent).not.toHaveBeenCalled();
    expect(engine.announcedSeatMoves.has(moveId)).toBe(false);
  });

  it('does NOT arm destination refusal cooldown on to_table_id when a swap move receives destination_refused', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T20:00:00Z'));

    const swapMove = makeMove({
      to_table_id: otherMain,
      reason: 'seat_change',
      swap_move_id: '88888888-8888-4888-8888-888888888888',
      announced_at: '2026-12-01T19:59:59Z',
    });
    const engine = feederEngine([swapMove]);
    transport.rpc.mockResolvedValueOnce({
      data: { ok: false, reason: 'destination_refused', detail: 'OPERATOR_FLOOR_PARKED' },
      error: null,
    });

    await engine.executePendingSeatMoves({ announcedOnly: false }, [swapMove]);

    expect(transport.rpc).toHaveBeenCalledTimes(1);
    expect(isSeatMoveDestinationRefused(otherMain)).toBe(false);
  });
});
