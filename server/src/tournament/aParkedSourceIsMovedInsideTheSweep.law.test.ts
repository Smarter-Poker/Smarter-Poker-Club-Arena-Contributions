/**
 * A PARKED SOURCE IS MOVED INSIDE THE SWEEP THAT HOLDS THE MANAGER
 * (2026-12-01, incident 5dce66d5: fn_ca_hand_gap_watch).
 *
 * Midday Free Buy 0e8805aa, 60 tables, 19:10-19:40 UTC: tournament hands
 * whose next hand followed a seat move ran after_seat_move_unintended_p95_ms
 * of 977 to 10,203 ms while every other tournament hand stayed at 4-16 ms.
 * The fenced source parked at its boundary and asked for its move, but the
 * boundary drain never runs beside a sweep and the sweep only yielded after
 * balanceStage: 83a0e3ad parked at 19:31:13.75 while the bust stage recorded
 * 13 busts (~1.4 s each) and was moved at 19:31:26.8.
 *
 * The law: a source parked while a sweep holds the manager is moved by that
 * sweep at its next stage boundary or between two busts, not after the
 * sweep; with nothing parked the sweep reads nothing; an expired work budget
 * keeps the park for the drain instead of releasing the table unbalanced.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TournamentManager } from './TournamentManager.js';
import { TournamentManagerEliminations } from './TournamentManagerEliminations.js';
import { TournamentSweepWorkCursor } from './TournamentSweepWorkCursor.js';
import type { BalancerTable, MoveInstruction } from '../engine/TableBalancer.js';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EVENT = id(1);
const GENERATION = id(9);

function table(n: number, players: number): BalancerTable {
  return {
    tableId: id(2000 + n),
    playerCount: players,
    maxSeats: 9,
    players: Array.from({ length: players }, (_, i) => ({
      userId: id(3000 + n * 10 + i),
      stack: 10_000,
      seat: i + 1,
    })),
  };
}

function fakeEngine() {
  return {
    dealing: true,
    parkForTournamentMove: vi.fn(async () => false),
    releaseTournamentMovePause: vi.fn(),
    awaitsTournamentMoveClaim: vi.fn(() => false),
    hasClaimedTournamentMoveBoundary: vi.fn(() => false),
    isBetweenHands: () => false,
    hasSettlementInFlight: () => false,
    getCurrentButtonSeat: () => 0,
    wakeWaitingForPlayers: vi.fn(),
  };
}

function manager(board: BalancerTable[]) {
  const m: any = new TournamentManager(EVENT, {} as any, GENERATION, performance.now() + 60_000);
  m.running = true;
  m.lifecycleEpoch.begin();
  m.eliminationSweepDeadlineAt = 0;
  m.eliminationMutationAllowed = () => true;
  m.requestUrgentEliminationSweepAfter = vi.fn();
  m.requestEliminationSweep = vi.fn();
  m.recoverF06OriginalAdmissions = vi.fn(async () => {});
  m.visitTournamentBreakPage = vi.fn(async () => true);
  m.redrivePendingTournamentSeatMoveOutcomes = vi.fn(async () => true);
  m.tournamentBreakDiscoveryComplete = true;
  m.isFinalTable = true;
  m.isOnBreak = () => false;
  m.gameServer = { ownsTournamentTableEngine: () => true };
  m.broadcast = vi.fn(async () => true);
  const engines = new Map<string, ReturnType<typeof fakeEngine>>();
  for (const t of board) engines.set(t.tableId, fakeEngine());
  m.tableEngines = engines;
  m.waitForHandComplete = vi.fn(async (tableId: string) => !engines.get(tableId)!.dealing);
  m.liveTournamentTableIdsWithPlayers = vi.fn(async () =>
    board.filter((t) => t.playerCount > 0).map((t) => t.tableId)
  );
  m.loadBalancerTables = vi.fn(async (ids: string[]) =>
    board
      .filter((t) => ids.includes(t.tableId))
      .map((t) => ({ ...t, players: t.players.map((p) => ({ ...p })) }))
  );
  m.executePlayerMoves = vi.fn(async (moves: unknown[]) => moves.length);
  const park = (tableId: string) => {
    const engine = engines.get(tableId)!;
    engine.dealing = false;
    engine.awaitsTournamentMoveClaim.mockReturnValue(true);
  };
  return { m, engines, park };
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

afterEach(() => vi.restoreAllMocks());

describe('a parked source is moved inside the sweep that holds the manager', () => {
  it("moves the parked source at the sweep's next yield point, not after the sweep", async () => {
    const big = table(0, 8);
    const short = table(1, 3);
    const { m, park } = manager([big, short]);
    await m.checkTableBalance();
    expect(m.gapBalanceFencedSources.has(big.tableId)).toBe(true);
    m.executePlayerMoves.mockClear();

    // A sweep holds the manager (recording a batch of busts) when the hold ends.
    m.isProcessingEliminations = true;
    park(big.tableId);
    expect(m.claimGapBalanceAtBoundary(big.tableId)).toBe(true);
    await settle();
    // The drain cannot run beside the sweep: before this law the table sat
    // here until the sweep finished balanceStage.
    expect(m.executePlayerMoves).not.toHaveBeenCalled();

    // The sweep reaches its next stage boundary or its next bust.
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.executePlayerMoves).toHaveBeenCalledTimes(1);
    const moves = m.executePlayerMoves.mock.calls[0][0] as MoveInstruction[];
    expect(moves.length).toBeGreaterThan(0);
    for (const move of moves) expect(move.fromTableId).toBe(big.tableId);
    expect(m.gapBalanceFencedSources.has(big.tableId)).toBe(false);

    // When the sweep settles there is nothing left for the drain to move.
    m.isProcessingEliminations = false;
    m.onEliminationSweepSettled();
    await settle();
    expect(m.executePlayerMoves).toHaveBeenCalledTimes(1);
  });

  it('does nothing, and reads nothing, when no fenced source is parked', async () => {
    const big = table(0, 8);
    const short = table(1, 3);
    const { m } = manager([big, short]);
    await m.checkTableBalance();
    m.executePlayerMoves.mockClear();
    m.loadBalancerTables.mockClear();
    m.liveTournamentTableIdsWithPlayers.mockClear();
    m.isProcessingEliminations = true;
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.executePlayerMoves).not.toHaveBeenCalled();
    expect(m.loadBalancerTables).not.toHaveBeenCalled();
    expect(m.liveTournamentTableIdsWithPlayers).not.toHaveBeenCalled();
  });

  it('an expired work budget leaves the source parked for the drain after the sweep yields', async () => {
    const big = table(0, 8);
    const short = table(1, 3);
    const { m, park, engines } = manager([big, short]);
    await m.checkTableBalance();
    m.executePlayerMoves.mockClear();
    m.isProcessingEliminations = true;
    park(big.tableId);
    m.claimGapBalanceAtBoundary(big.tableId);
    m.eliminationMutationAllowed = () => false;
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.executePlayerMoves).not.toHaveBeenCalled();
    // Not released to deal on unbalanced: still fenced and parked.
    expect(m.gapBalanceFencedSources.has(big.tableId)).toBe(true);
    expect(engines.get(big.tableId)!.releaseTournamentMovePause).not.toHaveBeenCalled();

    m.eliminationMutationAllowed = () => true;
    m.isProcessingEliminations = false;
    m.onEliminationSweepSettled();
    await settle();
    expect(m.executePlayerMoves).toHaveBeenCalledTimes(1);
  });

  it('a failed in-sweep move is reported and redriven without ending the sweep', async () => {
    const big = table(0, 8);
    const short = table(1, 3);
    const { m, park } = manager([big, short]);
    await m.checkTableBalance();
    m.isProcessingEliminations = true;
    park(big.tableId);
    m.claimGapBalanceAtBoundary(big.tableId);
    m.executePlayerMoves = vi.fn(async () => {
      throw new Error('door unreachable');
    });
    m.requestUrgentEliminationSweepAfter.mockClear();
    await expect(m.serveParkedBoundaryBalanceWithinSweep()).resolves.toBeUndefined();
    expect(m.requestUrgentEliminationSweepAfter).toHaveBeenCalled();
  });
});

describe('the sweep serves parked sources before every stage ahead of balance', () => {
  it('calls the hook at the top of the final-deal and add-on stages, before checkTableBalance', async () => {
    const order: string[] = [];
    const manager = Object.create(TournamentManagerEliminations.prototype) as any;
    Object.assign(manager, {
      tournamentId: 'aaaaaaaa-0000-4000-8000-000000000001',
      running: true,
      pendingManagerWakes: new Map(),
      pendingManagerWakeGenerations: new Map(),
      eliminationSweepCursor: new TournamentSweepWorkCursor(),
      resumeCommittedTerminalCleanup: vi.fn().mockResolvedValue(false),
      requestEliminationSweep: vi.fn(),
      requestUrgentEliminationSweepAfter: vi.fn(),
      tableEngines: new Map(),
      checkFinalTableDeal: vi.fn(async () => {
        order.push('finalDeal');
        return true;
      }),
      serveParkedBoundaryBalanceWithinSweep: vi.fn(async () => {
        order.push('serve');
      }),
      checkTableBalance: vi.fn(async () => {
        order.push('balance');
      }),
      checkDynamicTableExpansion: vi.fn().mockResolvedValue(true),
    });
    manager.eliminationSweepCursor.advanceTo(3);
    await manager.runEliminationSweep(new AbortController().signal);
    expect(order.slice(0, 4)).toEqual(['serve', 'finalDeal', 'serve', 'balance']);
  });

  it('the bust batch serves a parked source between two busts, and every pre-balance stage serves one first', () => {
    const src = readFileSync(
      fileURLToPath(new URL('./TournamentManagerEliminations.ts', import.meta.url)),
      'utf8'
    );
    const loopAt = src.indexOf('for (let i = 0; i < bustedOrdered.length; i++) {');
    expect(loopAt).toBeGreaterThan(0);
    const loop = src.slice(loopAt, src.indexOf('this.eliminatePlayer(', loopAt));
    expect(loop).toMatch(
      /if \(i > 0\) \{\s*await this\.serveParkedBoundaryBalanceWithinSweep\(\);\s*if \(sweepStopped\(\)\) return;/
    );
    for (const [stage, gate] of [
      ['bustStage', '1'],
      ['finishStage', 'FINISH_STAGE'],
      ['finalDealStage', '3'],
      ['addOnStage', '4'],
    ]) {
      expect(src).toMatch(
        new RegExp(
          `${stage}: \\{\\s*if \\(this\\.eliminationSweepCursor\\.nextStage > ${gate}\\) break ${stage};[\\s\\S]{0,200}?await this\\.serveParkedBoundaryBalanceWithinSweep\\(\\);\\s*if \\(sweepStopped\\(\\)\\) return;`
        )
      );
    }
  });
});
